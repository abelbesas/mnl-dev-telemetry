import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { readCredentials } from "./credentials";
import { collectContext } from "./git";
import { buildEvent, type HookName } from "./event";
import { mnlDevTelemetryPaths } from "./paths";
import { emitEvents, FLUSH_TIMEOUT_MS, flushPending } from "./emit";
import { runClaudeCodeHook } from "./cc-hook";

/**
 * The git-hook agent (`~/.devpulse/agent.js`). Invoked as
 * `node agent.js <hook> [git-args...]`. Design contract (spec §4.3, item 2):
 *
 *  - Never throw out of the process: any error path still exits 0 so git is
 *    unaffected. (The shell wrapper also backgrounds us, so git never waits.)
 *  - 2s network budget via the IngestClient timeout.
 *  - Build the current event, prepend any spooled events, try to send the
 *    batch; on failure (offline, API down) persist everything back to the spool
 *    for the next invocation. Idempotent by event_uuid, so retries are safe.
 */

const VALID_HOOKS: readonly HookName[] = [
  "post-commit",
  "post-checkout",
  "pre-push",
];

async function main(): Promise<void> {
  // `node agent.js flush` — deliver the spool; spawned detached by the hooks.
  if (process.argv[2] === "flush") {
    await flushPending();
    return;
  }

  // `node agent.js cc <SessionStart|SessionEnd|Stop>` — a Claude Code hook.
  if (process.argv[2] === "cc") {
    await runClaudeCodeHook(process.argv[3]);
    return;
  }

  const hook = process.argv[2] as HookName | undefined;
  if (!hook || !VALID_HOOKS.includes(hook)) return;
  const gitArgs = process.argv.slice(3);

  const paths = mnlDevTelemetryPaths();
  const creds = readCredentials(paths.credentials);
  if (!creds) return; // not logged in — silently do nothing

  const fresh = (() => {
    try {
      const ctx = collectContext(hook, gitArgs);
      const event = buildEvent(ctx, {
        uuid: randomUUID(),
        ts: new Date().toISOString(),
      });
      return event ? [event] : [];
    } catch {
      return [];
    }
  })();

  // Same claim → send → settle path as the Claude hooks and the MCP server, so
  // concurrent invocations can't lose each other's spooled events.
  const result = await emitEvents(fresh, {
    // The git hook script already backgrounds this process, so waiting longer
    // costs a commit nothing — and the API takes ~2.5s from far regions.
    timeoutMs: FLUSH_TIMEOUT_MS,
    paths,
    credentials: creds,
  });

  // Small breadcrumb for `status` (best-effort; never fatal).
  try {
    fs.writeFileSync(
      paths.lastSend,
      JSON.stringify({
        at: new Date().toISOString(),
        hook,
        attempted: result.attempted,
        ok: result.sent,
        spooled: result.remaining.length,
        dropped: result.dropped,
      }),
    );
  } catch {
    /* ignore */
  }
}

main()
  .catch(() => {
    /* never surface an error to git */
  })
  .finally(() => {
    process.exit(0);
  });
