import fs from "node:fs";
import path from "node:path";
import { MAX_EVENTS_PER_BATCH, type IngestEvent } from "@mnl-dev-telemetry/shared";

/**
 * Offline spool + retry (spec §4.3, item 2). A hook must never block or break a
 * commit "even fully offline": the agent always writes any un-sent events to a
 * local spool file and retries them on the next invocation. Idempotency is free
 * because every event carries a client-generated `event_uuid`, so re-sending a
 * spooled batch that partially landed is safe.
 *
 * The core decision — what to send, and what to keep on failure — is the pure
 * `flushSpool` below, kept free of fs/network so it is unit-testable.
 */

/**
 * Max events retained in the spool. Chosen below MAX_EVENTS_PER_BATCH so that
 * `pending + fresh` for a single invocation never exceeds one batch (the
 * IngestClient rejects over-large batches locally).
 */
export const SPOOL_CAP = 400;

export interface FlushInput {
  /** Events left over from previous (failed/offline) invocations. */
  pending: IngestEvent[];
  /** Events produced by the current hook invocation. */
  fresh: IngestEvent[];
  /** Sends one batch; resolves on success, rejects on any failure. */
  send: (events: IngestEvent[]) => Promise<void>;
  /** Retention cap for the resulting spool. Defaults to SPOOL_CAP. */
  cap?: number;
}

export interface FlushResult {
  attempted: number;
  sent: boolean;
  /** Events to persist back to the spool (empty on success). */
  remaining: IngestEvent[];
  /** Oldest events dropped because the spool was over `cap`. */
  dropped: number;
}

export async function flushSpool(input: FlushInput): Promise<FlushResult> {
  const cap = input.cap ?? SPOOL_CAP;
  const batch = [...input.pending, ...input.fresh];

  if (batch.length === 0) {
    return { attempted: 0, sent: true, remaining: [], dropped: 0 };
  }

  try {
    await input.send(batch);
    return { attempted: batch.length, sent: true, remaining: [], dropped: 0 };
  } catch {
    // Keep the most recent `cap` events; drop the oldest if we're over.
    const remaining = batch.length > cap ? batch.slice(batch.length - cap) : batch;
    return {
      attempted: batch.length,
      sent: false,
      remaining,
      dropped: batch.length - remaining.length,
    };
  }
}

// --- fs helpers (not covered by the pure tests) ---------------------------

/** Read the spool file, tolerating a missing or corrupt file (→ []). */
export function readSpool(file: string): IngestEvent[] {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as IngestEvent[]) : [];
  } catch {
    return [];
  }
}

/** Atomically write the spool (write-temp + rename) so a crash can't corrupt it. */
export function writeSpool(file: string, events: IngestEvent[]): void {
  if (events.length === 0) {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* ignore */
    }
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // pid-unique temp name: two processes writing at once must not share one.
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(events));
  fs.renameSync(tmp, file);
}

// --- concurrency: lock + crash-safe claim ---------------------------------
//
// Several processes can touch the spool at once now (a git hook, a Claude Code
// hook, the MCP server). The old read → send → write sequence could lose
// events: A and B both read `[]`, both fail to send, both write their own event,
// and whoever writes last wins. So:
//
//  1. `claimBatch` — under a very short lock — takes the pending events plus the
//     fresh ones, parks the whole batch in a per-process `spool-inflight-*` file
//     and empties the spool.
//  2. The network send happens OUTSIDE the lock, so no hook ever waits on
//     another's request.
//  3. `settleBatch` — under the lock again — deletes the inflight file on
//     success, or merges the batch back into whatever the spool now contains.
//  4. If a process dies mid-send, its inflight file is recovered by the next
//     claim once it is stale, so nothing is lost.
//
// The lock is a `mkdir` (atomic everywhere) with a bounded wait; if it cannot be
// had in time we proceed without it rather than block a commit.

const LOCK_WAIT_MS = 300;
const LOCK_STALE_MS = 10_000;
const INFLIGHT_STALE_MS = 30_000;
const INFLIGHT_RE = /^spool-inflight-.*\.json$/;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Run `fn` (synchronous, microseconds long) while holding the spool lock. */
export async function withSpoolLock<T>(spoolFile: string, fn: () => T): Promise<T> {
  const lock = `${spoolFile}.lock`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  let held = false;
  try {
    fs.mkdirSync(path.dirname(lock), { recursive: true });
  } catch {
    /* fall through; the unlocked path below still works */
  }
  for (;;) {
    try {
      fs.mkdirSync(lock);
      held = true;
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") break;
      try {
        // A lock older than any plausible critical section is a crashed holder's.
        if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) {
          fs.rmdirSync(lock);
          continue;
        }
      } catch {
        continue; // vanished between EEXIST and stat: just retry
      }
      if (Date.now() >= deadline) break;
      await sleep(10 + Math.random() * 20);
    }
  }
  try {
    return fn();
  } finally {
    if (held) {
      try {
        fs.rmdirSync(lock);
      } catch {
        /* ignore */
      }
    }
  }
}

/** Concatenate in order, drop duplicate `event_uuid`s, keep the newest `cap`. */
export function mergeEvents(
  older: IngestEvent[],
  newer: IngestEvent[],
  cap = SPOOL_CAP,
): { events: IngestEvent[]; dropped: number } {
  const seen = new Set<string>();
  const all: IngestEvent[] = [];
  for (const e of [...older, ...newer]) {
    if (seen.has(e.event_uuid)) continue;
    seen.add(e.event_uuid);
    all.push(e);
  }
  const events = all.length > cap ? all.slice(all.length - cap) : all;
  return { events, dropped: all.length - events.length };
}

export interface ClaimedBatch {
  batch: IngestEvent[];
  /** Parking file for the batch while it is in flight (null when empty). */
  inflight: string | null;
}

export async function claimBatch(
  spoolFile: string,
  fresh: IngestEvent[],
  now: number = Date.now(),
): Promise<ClaimedBatch> {
  return withSpoolLock(spoolFile, () => {
    const dir = path.dirname(spoolFile);
    let pending = readSpool(spoolFile);

    // Recover batches orphaned by a process that died mid-send.
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir).filter((f) => INFLIGHT_RE.test(f));
    } catch {
      /* no dir yet */
    }
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        if (now - fs.statSync(file).mtimeMs > INFLIGHT_STALE_MS) {
          pending = mergeEvents(readSpool(file), pending).events;
          fs.rmSync(file, { force: true });
        }
      } catch {
        /* another process got there first */
      }
    }

    const { events: batch } = mergeEvents(pending, fresh);
    if (batch.length === 0) return { batch, inflight: null };

    const inflight = path.join(dir, `spool-inflight-${process.pid}-${now}.json`);
    writeSpool(inflight, batch);
    writeSpool(spoolFile, []);
    return { batch, inflight };
  });
}

/** Finish a claimed batch: drop it if sent, otherwise merge it back in order. */
export async function settleBatch(
  spoolFile: string,
  claimed: ClaimedBatch,
  sent: boolean,
): Promise<{ remaining: IngestEvent[]; dropped: number }> {
  return withSpoolLock(spoolFile, () => {
    let remaining: IngestEvent[] = [];
    let dropped = 0;
    if (!sent && claimed.batch.length > 0) {
      const merged = mergeEvents(claimed.batch, readSpool(spoolFile));
      remaining = merged.events;
      dropped = merged.dropped;
      writeSpool(spoolFile, remaining);
    } else {
      remaining = readSpool(spoolFile);
    }
    if (claimed.inflight) fs.rmSync(claimed.inflight, { force: true });
    return { remaining, dropped };
  });
}

// Guard the invariant that a full spool plus one fresh event fits in a batch.
if (SPOOL_CAP >= MAX_EVENTS_PER_BATCH) {
  throw new Error("SPOOL_CAP must be < MAX_EVENTS_PER_BATCH");
}
