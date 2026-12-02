import fs from "node:fs";
import { randomUUID } from "node:crypto";
import {
  buildCcEvent,
  CC_HOOK_EVENTS,
  parseCcHookInput,
  type CcHookEvent,
} from "./cc-event";
import { emitEvents } from "./emit";
import { repoContext } from "./git";
import { mnlDevTelemetryPaths } from "./paths";

/**
 * Entry point for `node ~/.devpulse/agent.js cc <HookEvent>`, run by Claude
 * Code's hook runner. Same contract as the git hooks: never throw, exit 0, spool
 * on failure. SessionEnd has only a ~1.5s default budget and cannot block exit,
 * so the network budget here is shorter than the git hooks' 2s.
 */

const NETWORK_BUDGET_MS = 1200;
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

  const marker = paths.ccLastHeartbeat;
  let result: Awaited<ReturnType<typeof emitEvents>> | null = null;
  const event = buildCcEvent(hook, input, ctx, {
    uuid: randomUUID(),
    ts,
    lastHeartbeatAt: hook === "Stop" ? readHeartbeatMarker(marker) : null,
  });
  if (!event) {
    writeBreadcrumb(paths.ccLastHook, { hook, ts, rawStdin, input, ctx, emitted: null, result: null });
    return;
  }

  if (event.type === "heartbeat") {
    try {
      fs.writeFileSync(marker, ts);
    } catch {
      /* best effort */
    }
  }

  result = await emitEvents([event], { timeoutMs: NETWORK_BUDGET_MS });
  writeBreadcrumb(paths.ccLastHook, {
    hook,
    ts,
    rawStdin,
    input,
    ctx,
    emitted: event.type,
    result,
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
    result: { sent: boolean; remaining: unknown[] } | null;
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
        sent: d.result?.sent ?? null,
        spooled: d.result?.remaining.length ?? null,
      }),
    );
  } catch {
    /* best effort */
  }
}
