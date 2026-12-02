import { IngestClient, type IngestEvent } from "@mnl-dev-telemetry/shared";
import { readCredentials, type Credentials } from "./credentials";
import { mnlDevTelemetryPaths, type MnlDevTelemetryPaths } from "./paths";
import {
  claimBatch,
  mergeEvents,
  readSpool,
  settleBatch,
  withSpoolLock,
  writeSpool,
  type FlushResult,
} from "./spool";

/**
 * The one "send, or spool for next time" path (spec §4.3 item 2). The git hooks,
 * the Claude Code hooks and the MCP server all emit through here, so the
 * never-block / spool-on-failure / idempotent-retry guarantees are defined once.
 *
 * Never throws: with no credentials it does nothing, and any network or disk
 * failure leaves events in the spool for the next invocation.
 */

export interface EmitOptions {
  /** Network budget in ms. Git hooks use 2000; SessionEnd needs less (§ hooks docs: 1.5s default budget). */
  timeoutMs?: number;
  paths?: MnlDevTelemetryPaths;
  /** Test seam: override the send function. */
  send?: (events: IngestEvent[]) => Promise<void>;
  credentials?: Credentials | null;
}

export interface EmitResult extends FlushResult {
  /** False when the dev isn't logged in, so nothing was attempted or spooled. */
  loggedIn: boolean;
}

export async function emitEvents(
  fresh: IngestEvent[],
  opts: EmitOptions = {},
): Promise<EmitResult> {
  const paths = opts.paths ?? mnlDevTelemetryPaths();
  const creds =
    opts.credentials === undefined
      ? readCredentials(paths.credentials)
      : opts.credentials;
  if (!creds) {
    return {
      loggedIn: false,
      attempted: 0,
      sent: false,
      remaining: [],
      dropped: 0,
    } as EmitResult;
  }

  const client = new IngestClient({
    baseUrl: creds.baseUrl,
    token: creds.token,
    timeoutMs: opts.timeoutMs ?? 2000,
  });
  const send =
    opts.send ??
    (async (events: IngestEvent[]) => {
      await client.sendEvents(events);
    });

  // Claim → send (outside any lock) → settle. See the concurrency note in spool.ts.
  const claimed = await claimBatch(paths.spool, fresh);
  if (claimed.batch.length === 0) {
    return {
      loggedIn: true,
      attempted: 0,
      sent: true,
      remaining: [],
      dropped: 0,
    };
  }
  let sent = false;
  try {
    await send(claimed.batch);
    sent = true;
  } catch {
    /* offline / API down: settleBatch spools it for next time */
  }
  let settled: { remaining: IngestEvent[]; dropped: number };
  try {
    settled = await settleBatch(paths.spool, claimed, sent);
  } catch {
    // Disk trouble must never surface to the caller.
    settled = { remaining: sent ? [] : claimed.batch, dropped: 0 };
  }
  const result: FlushResult = {
    attempted: claimed.batch.length,
    sent,
    remaining: settled.remaining,
    dropped: settled.dropped,
  };
  return { ...result, loggedIn: true };
}

/**
 * Spool-first enqueue: durably record events locally and return — no network.
 *
 * Why this exists (found live, 2026-12-02): the dashboard answers in ~2.5s
 * (its function runs in a different region from its database), which is longer
 * than any budget a hook can spend. Sending inline therefore "failed" every
 * time — the request still landed, the client had just stopped waiting — and
 * left the spool permanently full of already-delivered events. Hooks now enqueue
 * and hand delivery to a detached `agent.js flush`, so server latency can never
 * block a commit, a Claude Code turn, or an exit. A no-op when logged out.
 */
export async function enqueueEvents(
  fresh: IngestEvent[],
  opts: { paths?: MnlDevTelemetryPaths; credentials?: Credentials | null } = {},
): Promise<{ loggedIn: boolean }> {
  const paths = opts.paths ?? mnlDevTelemetryPaths();
  const creds =
    opts.credentials === undefined
      ? readCredentials(paths.credentials)
      : opts.credentials;
  if (!creds) return { loggedIn: false };
  if (fresh.length === 0) return { loggedIn: true };
  try {
    await withSpoolLock(paths.spool, () => {
      writeSpool(paths.spool, mergeEvents(readSpool(paths.spool), fresh).events);
    });
  } catch {
    /* disk trouble must never surface to a hook */
  }
  return { loggedIn: true };
}

/** Delivery budget for a flush. Detached, so it can be generous. */
export const FLUSH_TIMEOUT_MS = 15_000;

/** Send whatever is spooled. Runs in the detached `agent.js flush` process. */
export async function flushPending(
  opts: Omit<EmitOptions, "timeoutMs"> & { timeoutMs?: number } = {},
): Promise<EmitResult> {
  return emitEvents([], { ...opts, timeoutMs: opts.timeoutMs ?? FLUSH_TIMEOUT_MS });
}
