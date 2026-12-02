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
  const input = parseCcHookInput(await readStdin(STDIN_BUDGET_MS));
  const ctx = repoContext(input.cwd);
  const ts = new Date().toISOString();

  const marker = `${paths.home}/cc-last-heartbeat`;
  const event = buildCcEvent(hook, input, ctx, {
    uuid: randomUUID(),
    ts,
    lastHeartbeatAt: hook === "Stop" ? readHeartbeatMarker(marker) : null,
  });
  if (!event) return;

  if (event.type === "heartbeat") {
    try {
      fs.writeFileSync(marker, ts);
    } catch {
      /* best effort */
    }
  }

  await emitEvents([event], { timeoutMs: NETWORK_BUDGET_MS });
}
