import fs from "node:fs";
import { randomUUID } from "node:crypto";
import {
  buildCcEvent,
  buildSessionContext,
  CC_HOOK_EVENTS,
  parseCcHookInput,
  sessionStartOutput,
  type CcHookEvent,
} from "./cc-event";
import { readCredentials } from "./credentials";
import { enqueueEvents } from "./emit";
import { spawnBackgroundFlush } from "./flush";
import { repoContext } from "./git";
import { mnlDevTelemetryPaths } from "./paths";

/**
 * Entry point for `node ~/.devpulse/agent.js cc <HookEvent>`, run by Claude
 * Code's hook runner. Same contract as the git hooks: never throw, exit 0.
 *
 * Spool-first: the event is written to the local spool (milliseconds) and a
 * detached `agent.js flush` does the network send. SessionEnd's budget is ~1.5s
 * and `Stop`/`SessionStart` block Claude while they run, while the API can take
 * 2–3s from far regions — so the hook itself must never wait on the network.
 */

const STDIN_BUDGET_MS = 500;

/** Read all of stdin, but never wait longer than the budget (never hang). */
function readStdin(budgetMs: number): Promise<string> {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve("");
    let data = "";
    const done = () => {
      clearTimeout(timer);
      resolve(data);
    };
    const timer = setTimeout(done, budgetMs);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => (data += c));
    process.stdin.on("end", done);
    process.stdin.on("error", done);
  });
}

function readHeartbeatMarker(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8").trim() || null;
  } catch {
    return null;
  }
}

export async function runClaudeCodeHook(name: string | undefined): Promise<void> {
  if (!name || !CC_HOOK_EVENTS.includes(name as CcHookEvent)) return;
  const hook = name as CcHookEvent;

  const paths = mnlDevTelemetryPaths();
  const rawStdin = await readStdin(STDIN_BUDGET_MS);
  const input = parseCcHookInput(rawStdin);
  const ctx = repoContext(input.cwd);
  const ts = new Date().toISOString();

  // SessionStart only: add the tracking guidance to Claude's context. Printed
  // FIRST and synchronously — stdout must be exactly one JSON object, and this
  // process exits via process.exit(), which can truncate async stdout writes.
  // Skipped outside a git repo and when logged out (nothing would be tracked),
  // or when the dev opts out.
  if (
    hook === "SessionStart" &&
    ctx.repo &&
    !process.env.MNL_DEV_TELEMETRY_NO_CONTEXT &&
    readCredentials(paths.credentials)
  ) {
    try {
      fs.writeSync(1, sessionStartOutput(buildSessionContext(ctx)) + "\n");
    } catch {
      /* never let output trouble break the hook */
    }
  }

  const marker = paths.ccLastHeartbeat;
  const event = buildCcEvent(hook, input, ctx, {
    uuid: randomUUID(),
    ts,
    lastHeartbeatAt: hook === "Stop" ? readHeartbeatMarker(marker) : null,
  });
  if (!event) {
    writeBreadcrumb(paths.ccLastHook, { hook, ts, rawStdin, input, ctx, emitted: null, queued: null });
    return;
  }

  if (event.type === "heartbeat") {
    try {
      fs.writeFileSync(marker, ts);
    } catch {
      /* best effort */
    }
  }

  const { loggedIn } = await enqueueEvents([event], { paths });
  const flushing = loggedIn ? spawnBackgroundFlush(paths) : false;
  writeBreadcrumb(paths.ccLastHook, {
    hook,
    ts,
    rawStdin,
    input,
    ctx,
    emitted: loggedIn ? event.type : null,
    queued: loggedIn ? (flushing ? "flushing" : "spooled") : null,
  });
}

/**
 * `status` shows what the last Claude Code hook actually received, so "the hook
 * fired but fields are missing" is diagnosable without guessing. PRIVACY: only
 * structure is stored — the top-level JSON key NAMES and a byte count — never a
 * value, a path, or any stdin text.
 */
function writeBreadcrumb(
  file: string,
  d: {
    hook: string;
    ts: string;
    rawStdin: string;
    input: { cwd?: string; source?: string; reason?: string };
    ctx: { repo: string | null; branch: string | null };
    emitted: string | null;
    /** "flushing" = a detached sender was started; "spooled" = left for the next hook. */
    queued: "flushing" | "spooled" | null;
  },
): void {
  let keys: string[] = [];
  try {
    const v = JSON.parse(d.rawStdin) as unknown;
    if (v && typeof v === "object") keys = Object.keys(v as object).sort();
  } catch {
    /* empty or not JSON: keys stays [] */
  }
  try {
    fs.writeFileSync(
      file,
      JSON.stringify({
        at: d.ts,
        hook: d.hook,
        stdinBytes: Buffer.byteLength(d.rawStdin),
        stdinKeys: keys,
        hadCwd: Boolean(d.input.cwd),
        hadSourceOrReason: Boolean(d.input.source ?? d.input.reason),
        inGitRepo: Boolean(d.ctx.repo),
        emitted: d.emitted,
        queued: d.queued,
      }),
    );
  } catch {
    /* best effort */
  }
}
