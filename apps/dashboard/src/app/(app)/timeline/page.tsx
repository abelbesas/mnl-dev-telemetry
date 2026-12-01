import {
  TimelineView,
  type TimelineRow,
} from "@/components/TimelineView";
import { parseTimelineFilters } from "@/components/TimelineFilters";
import {
  getEstimatesForIssueKeys,
  getPriorSecondsByIssueKey,
  getUser,
  getUserSessions,
} from "@/lib/queries";
import { computeSessionProgress } from "@/lib/progress";
import { allTimeRange, lastNDays } from "@/lib/range";
import { requireUser } from "@/lib/session";
import { runStitch } from "@/lib/stitch-run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Default window; "All time" is one click away. Keeps the page and query bounded. */
const TIMELINE_WINDOW_DAYS = 30;

/**
 * Server half of the timeline: fetch ONE range of sessions + progress and hand
 * it to the client view. Ticketed-only / hide-0m are applied there, so they
 * never come back here; only a range change refetches.
 */
export default async function TimelinePage({
  searchParams,
}: {
  searchParams: Promise<{ ticketed?: string; nonzero?: string; range?: string }>;
}) {
  const filters = parseTimelineFilters(await searchParams);
  const sessionUser = await requireUser();

  // Rebuild THIS user's sessions only when new events / settings changed since
  // the last stitch (see markSessionsDirty). Runs alongside the user lookup; a
  // stitch failure must never blank the page.
  const [user] = await Promise.all([
    getUser(sessionUser.id).then((u) => u!),
    runStitch({ userId: sessionUser.id, ifStale: true }).catch((err) => {
      console.error("timeline: on-load stitch failed", err);
    }),
  ]);
  const tz = user.tz;
  const now = new Date();
  const range = filters.allTime
    ? allTimeRange(now)
    : lastNDays(now, tz, TIMELINE_WINDOW_DAYS);

  const sessions = await getUserSessions(sessionUser.id, range);

  // Progress is per-ticket cumulative, so it doesn't depend on the display
  // filters and is computed once for every session. In the windowed view, time
  // logged before the window is carried in as a baseline.
  const issueKeys = [
    ...new Set(sessions.map((s) => s.issueKey).filter((k): k is string => !!k)),
  ];
  const [estimates, prior] = await Promise.all([
    getEstimatesForIssueKeys(issueKeys),
    filters.allTime
      ? Promise.resolve(new Map<string, number>())
      : getPriorSecondsByIssueKey(sessionUser.id, issueKeys, range.from),
  ]);
  const progressById = computeSessionProgress(sessions, estimates, prior);

  const rows: TimelineRow[] = sessions.map((s) => ({
    id: s.id,
    issueKey: s.issueKey,
    repo: s.repo,
    startedAt: s.startedAt.toISOString(),
    endedAt: s.endedAt.toISOString(),
    reportedSeconds: s.reportedSeconds,
    aiAssisted: s.aiAssisted,
    aiTool: s.aiTool,
    progress: progressById.get(s.id),
  }));

  return (
    <TimelineView
      rows={rows}
      tz={tz}
      windowDays={TIMELINE_WINDOW_DAYS}
      initial={filters}
    />
  );
}
