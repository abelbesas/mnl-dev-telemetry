import { zonedParts } from "./tz";

/**
 * Nightly session → worklog-draft rollup (spec §4.2 step 5, brief §6C).
 *
 * Pure and DB-free, mirroring `lib/stitch.ts`: given a user's sessions it
 * returns exactly the drafts that should exist, deterministically. All the
 * idempotency the brief asks for follows from that — the DB runner just
 * reconciles this output against stored rows.
 */

/** The subset of a `task_sessions` row the rollup reads. */
export interface RollupSession {
  id: string;
  issueKey: string | null;
  startedAt: Date;
  /** Working-hours-clamped seconds — the number that becomes a worklog. */
  reportedSeconds: number;
  aiAssisted: boolean;
  aiTool: string | null;
}

/**
 * A `log_context` summary an agent attached to a ticket (spec §4.4). Free text
 * the dev's own agent chose to submit — capped at 500 chars at the API and
 * screened for code/paths by the MCP tool. Nothing else about the event is read.
 */
export interface RollupNote {
  issueKey: string;
  ts: Date;
  summary: string;
  /** Stable tie-breaker for equal timestamps, so ordering is deterministic. */
  id?: string;
}

/** Most notes shown in one description, and a hard ceiling on the notes text. */
export const MAX_NOTES_PER_DRAFT = 5;
export const MAX_NOTES_CHARS = 600;

/** One draft's worth of rolled-up work: a ticket on a local calendar day. */
export interface DraftCandidate {
  issueKey: string;
  /** Local calendar day, `YYYY-MM-DD` in the user's timezone. */
  date: string;
  seconds: number;
  description: string;
  /** Sorted, so the same input always produces the same stored value. */
  sessionIds: string[];
  aiAssisted: boolean;
  aiTools: string[];
}

/** Local calendar-day key for a session, in the user's timezone. */
export function localDateKey(instant: Date, tz: string): string {
  const p = zonedParts(instant, tz);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/**
 * Human-readable description for a draft. Metadata only — session counts and
 * the AI tool name, never code, file paths, or prompts (spec §2.2 / §6).
 */
export function buildDraftDescription(params: {
  issueKey: string;
  sessionCount: number;
  aiTools: string[];
  /** Agent-written one-liners for this ticket + day, oldest first. */
  notes?: string[];
}): string {
  const sessions = `${params.sessionCount} session${params.sessionCount === 1 ? "" : "s"}`;
  const base = sessions;
  const head =
    params.aiTools.length > 0
      ? `${base}, AI-assisted (${params.aiTools.join(", ")})`
      : base;
  const notes = formatNotes(params.notes ?? []);
  return notes ? `${head}. ${notes}` : head;
}

/**
 * Collapse notes to a bounded, tidy string: trimmed, de-duplicated (agents
 * repeat themselves), at most MAX_NOTES_PER_DRAFT of the MOST RECENT, and never
 * more than MAX_NOTES_CHARS — a timesheet line, not a diary.
 */
export function formatNotes(notes: string[]): string {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const raw of notes) {
    const n = raw.replace(/\s+/g, " ").trim().replace(/[.;]+$/, "");
    if (!n || seen.has(n.toLowerCase())) continue;
    seen.add(n.toLowerCase());
    unique.push(n);
  }
  const recent = unique.slice(-MAX_NOTES_PER_DRAFT);
  let out = recent.join("; ");
  if (out.length > MAX_NOTES_CHARS) out = `${out.slice(0, MAX_NOTES_CHARS - 1).trimEnd()}…`;
  return out ? `Notes: ${out}` : "";
}

/**
 * Key for a ticket on a local day. NUL can't appear in an issue key or a date,
 * so the pair can never collide. (Written as an escape: this file used to carry
 * a literal NUL byte, which made git and grep treat it as binary.)
 */
function groupKey(issueKey: string, date: string): string {
  return `${issueKey}\u0000${date}`;
}

/**
 * Group sessions into draft candidates by issue key + local date.
 *
 * Two deliberate exclusions:
 *  - **No issue key** → skipped. There is nowhere to log it (brief §6C).
 *  - **Zero reported seconds** → skipped. Tempo requires
 *    `timeSpentSeconds >= 1`, so a fully-clamped-out session (all after hours)
 *    would be rejected at push time; dropping it here keeps the Drafts screen
 *    honest instead of showing a row that can never sync.
 *
 * A session is attributed to the day it *started*, matching how the timeline
 * groups sessions — so the two screens always agree.
 */
export function rollupSessions(
  sessions: RollupSession[],
  tz: string,
  notes: RollupNote[] = [],
): DraftCandidate[] {
  const groups = new Map<
    string,
    {
      issueKey: string;
      date: string;
      seconds: number;
      sessionIds: string[];
      aiTools: Set<string>;
      aiAssisted: boolean;
    }
  >();

  for (const session of sessions) {
    if (!session.issueKey) continue;
    if (session.reportedSeconds <= 0) continue;

    const date = localDateKey(session.startedAt, tz);
    const key = groupKey(session.issueKey, date);
    let group = groups.get(key);
    if (!group) {
      group = {
        issueKey: session.issueKey,
        date,
        seconds: 0,
        sessionIds: [],
        aiTools: new Set<string>(),
        aiAssisted: false,
      };
      groups.set(key, group);
    }
    group.seconds += session.reportedSeconds;
    group.sessionIds.push(session.id);
    if (session.aiAssisted) {
      group.aiAssisted = true;
      if (session.aiTool) group.aiTools.add(session.aiTool);
    }
  }

  // Notes attach to a group by ticket + local day; a note for a ticket/day with
  // no reportable session is simply dropped (there is no draft to describe).
  const notesByGroup = new Map<string, RollupNote[]>();
  for (const note of notes) {
    const key = groupKey(note.issueKey, localDateKey(note.ts, tz));
    if (!groups.has(key)) continue;
    const list = notesByGroup.get(key) ?? [];
    list.push(note);
    notesByGroup.set(key, list);
  }

  return [...groups.values()]
    .map((g) => {
      const aiTools = [...g.aiTools].sort();
      const groupNotes = (notesByGroup.get(groupKey(g.issueKey, g.date)) ?? [])
        .slice()
        .sort(
          (a, b) =>
            a.ts.getTime() - b.ts.getTime() ||
            (a.id ?? "").localeCompare(b.id ?? ""),
        )
        .map((n) => n.summary);
      return {
        issueKey: g.issueKey,
        date: g.date,
        seconds: g.seconds,
        sessionIds: [...g.sessionIds].sort(),
        aiAssisted: g.aiAssisted,
        aiTools,
        description: buildDraftDescription({
          issueKey: g.issueKey,
          sessionCount: g.sessionIds.length,
          aiTools,
          notes: groupNotes,
        }),
      };
    })
    // Deterministic order (date, then key) so a re-run is byte-identical.
    .sort((a, b) => a.date.localeCompare(b.date) || a.issueKey.localeCompare(b.issueKey));
}

/** Statuses a rollup must never overwrite — the human already decided (brief §6C). */
export const IMMUTABLE_DRAFT_STATUSES = [
  "approved",
  "synced",
  "dismissed",
] as const;

export type DraftStatus = "draft" | "approved" | "synced" | "dismissed";

/**
 * Whether the rollup may rewrite an existing draft row.
 *
 * Only an untouched `draft` is refreshed. Two ways a row becomes untouchable:
 *  - the dev **acted** on it (approved / synced / dismissed), or
 *  - the dev **edited** it — re-deriving the numbers would silently revert
 *    their correction, which defeats having an editable draft at all.
 */
export function canRollupOverwrite(
  status: DraftStatus,
  edited = false,
): boolean {
  return status === "draft" && !edited;
}

/**
 * True when the stored row already says the same thing as the candidate — the
 * rollup then skips the write entirely.
 *
 * Compares the **material** content (seconds + description) and deliberately
 * NOT `session_ids`. Sessions are derived and rebuildable (spec §4.2: the
 * stitcher deletes and re-inserts them under a fresh `stitch_version`), so they
 * get new UUIDs on every stitch run. Treating that churn as a change would make
 * every nightly run rewrite every draft and leave `unchanged` permanently at
 * zero — the opposite of the idempotency the brief asks for.
 *
 * Consequence, accepted deliberately: `session_ids` on an unchanged draft keeps
 * the ids from the stitch run that last wrote it, and those ids no longer
 * resolve after a re-stitch. They are provenance, not a foreign key, and
 * nothing reads them back; the draft's own seconds are the durable record.
 */
export function draftMatches(
  stored: { seconds: number; description?: string | null },
  candidate: DraftCandidate,
): boolean {
  if (stored.seconds !== candidate.seconds) return false;
  // A null description on an existing row predates description generation.
  if (stored.description == null) return false;
  return stored.description === candidate.description;
}
