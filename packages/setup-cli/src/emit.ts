import { IngestClient, type IngestEvent } from "@mnl-dev-telemetry/shared";
import { readCredentials, type Credentials } from "./credentials";
import { mnlDevTelemetryPaths, type MnlDevTelemetryPaths } from "./paths";
import { flushSpool, readSpool, writeSpool, type FlushResult } from "./spool";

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

  const result = await flushSpool({
    pending: readSpool(paths.spool),
    fresh,
    send,
  });
  try {
    writeSpool(paths.spool, result.remaining);
  } catch {
    /* disk trouble must never surface to the caller */
  }
  return { ...result, loggedIn: true };
}
