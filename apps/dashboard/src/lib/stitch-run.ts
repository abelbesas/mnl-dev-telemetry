import { eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  events,
  taskSessions,
  users,
  type NewTaskSessionRow,
} from "@/db/schema";
import { stitchUserEvents, type StitchEvent, type WorkingHours } from "./stitch";

/**
 * Server-side stitching job (spec §4.2). Loads each user's events + working-hours
 * settings, runs the pure stitcher, and replaces that user's `task_sessions` in
 * one transaction. Fully re-runnable from scratch: every run rebuilds sessions
 * from the append-only event log and stamps a fresh `stitch_version`, so a
 * re-run produces identical sessions (deterministic) — corrections happen here,
 * never by mutating events (spec §4.1).
 */

export interface StitchRunResult {
  stitchVersion: number;
  /** Users whose sessions were actually rebuilt this run. */
  users: number;
  sessions: number;
  /** Users skipped because their sessions were already current (`ifStale`). */
  skipped: number;
}

export interface StitchRunOptions {
  userId?: string;
  /**
   * Only rebuild users whose event log or working hours changed since their
   * last stitch. Page loads pass this so a refresh is a single indexed lookup
   * instead of a full delete + reinsert; cron omits it for a forced rebuild.
   */
  ifStale?: boolean;
}

/** Stale = never stitched, or dirtied (new events / settings) after the last stitch. */
export function isStitchStale(user: {
  stitchedAt: Date | null;
  sessionsDirtyAt: Date | null;
}): boolean {
  if (!user.stitchedAt) return true;
  return !!user.sessionsDirtyAt && user.sessionsDirtyAt > user.stitchedAt;
}

/**
 * Flag a user's sessions as needing a rebuild. Best-effort: a failure here must
 * never fail an ingest (events are the source of truth; the nightly cron
 * rebuilds everything regardless).
 */
export async function markSessionsDirty(userId: string): Promise<void> {
  try {
    await getDb()
      .update(users)
      .set({ sessionsDirtyAt: new Date() })
      .where(eq(users.id, userId));
  } catch (err) {
    console.error("stitch: failed to mark sessions dirty", err);
  }
}

function metadataString(
  metadata: unknown,
  key: string,
): string | null {
  if (metadata && typeof metadata === "object" && key in metadata) {
    const value = (metadata as Record<string, unknown>)[key];
    return typeof value === "string" ? value : null;
  }
  return null;
}

export async function runStitch(
  opts: StitchRunOptions = {},
): Promise<StitchRunResult> {
  const db = getDb();

  const allUsers = opts.userId
    ? await db.select().from(users).where(eq(users.id, opts.userId))
    : await db.select().from(users);
  const userRows = opts.ifStale ? allUsers.filter(isStitchStale) : allUsers;
  const skipped = allUsers.length - userRows.length;

  // Nothing to do: the common page-load path costs one users lookup.
  if (userRows.length === 0) {
    return { stitchVersion: 0, users: 0, sessions: 0, skipped };
  }

  // Monotonic version stamp shared by every session this run writes. Scoped to
  // the users being rebuilt so a single-user refresh doesn't scan the table.
  const [versionRow] = await db
    .select({
      max: sql<number>`coalesce(max(${taskSessions.stitchVersion}), 0)`,
    })
    .from(taskSessions)
    .where(
      opts.userId
        ? eq(taskSessions.userId, opts.userId)
        : sql`true`,
    );
  const stitchVersion = (versionRow?.max ?? 0) + 1;

  let sessionCount = 0;

  for (const user of userRows) {
    // Captured BEFORE reading events: anything ingested after this instant
    // leaves `sessions_dirty_at > stitched_at`, so it triggers the next rebuild.
    const stitchStartedAt = new Date();
    const rows = await db
      .select({
        id: events.id,
        type: events.type,
        source: events.source,
        issueKey: events.issueKey,
        repo: events.repo,
        branch: events.branch,
        ts: events.ts,
        metadata: events.metadata,
      })
      .from(events)
      .where(eq(events.userId, user.id))
      .orderBy(events.ts);

    const stitchEvents: StitchEvent[] = rows.map((r) => ({
      id: r.id,
      type: r.type,
      source: r.source,
      issueKey: r.issueKey,
      repo: r.repo,
      branch: r.branch,
      ts: r.ts,
      aiCoAuthor: metadataString(r.metadata, "ai_co_author"),
      toolName: metadataString(r.metadata, "tool"),
    }));

    const settings: WorkingHours = {
      tz: user.tz,
      workdayStart: user.workdayStart,
      workdayEnd: user.workdayEnd,
    };
    const sessions = stitchUserEvents(stitchEvents, settings);

    const newRows: NewTaskSessionRow[] = sessions.map((s) => ({
      userId: user.id,
      issueKey: s.issueKey,
      repo: s.repo,
      startedAt: s.startedAt,
      endedAt: s.endedAt,
      reportedSeconds: s.reportedSeconds,
      aiAssisted: s.aiAssisted,
      aiTool: s.aiTool,
      eventCount: s.eventCount,
      stitchVersion,
    }));

    await db.transaction(async (tx) => {
      await tx.delete(taskSessions).where(eq(taskSessions.userId, user.id));
      if (newRows.length > 0) await tx.insert(taskSessions).values(newRows);
      await tx
        .update(users)
        .set({ stitchedAt: stitchStartedAt })
        .where(eq(users.id, user.id));
    });

    sessionCount += newRows.length;
  }

  return {
    stitchVersion,
    users: userRows.length,
    sessions: sessionCount,
    skipped,
  };
}
