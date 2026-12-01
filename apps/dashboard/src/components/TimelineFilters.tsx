/**
 * Timeline noise filters. Driven by URL search params so the whole page stays a
 * server component (no client JS, survives refresh, shareable link).
 *
 * "Ticketed only" is the useful one day to day: sessions whose branch had no
 * issue key (`main`, `fix-stuff`, …) can't attach to a ticket, so they're noise
 * on a timeline you're reading per-ticket. Hidden counts are always shown — we
 * never silently drop rows.
 */

export interface TimelineFilterState {
  ticketedOnly: boolean;
  hideEmpty: boolean;
  /** Show every session ever instead of the default recent window. */
  allTime: boolean;
}

export function parseTimelineFilters(params: {
  ticketed?: string;
  nonzero?: string;
  range?: string;
}): TimelineFilterState {
  return {
    ticketedOnly: params.ticketed === "1",
    hideEmpty: params.nonzero === "1",
    allTime: params.range === "all",
  };
}

/** The shape the filter cares about — keeps this testable without a DB row. */
export interface FilterableSession {
  issueKey: string | null;
  reportedSeconds: number;
}

/**
 * Apply the active filters. Pure, so the "what counts as noise" rule is
 * unit-tested rather than buried in JSX.
 */
export function filterSessions<T extends FilterableSession>(
  sessions: T[],
  state: TimelineFilterState,
): T[] {
  return sessions.filter((s) => {
    if (state.ticketedOnly && !s.issueKey) return false;
    if (state.hideEmpty && s.reportedSeconds <= 0) return false;
    return true;
  });
}

/** Query string for a filter state ("" when everything is default). */
export function timelineQuery(state: TimelineFilterState): string {
  const q = new URLSearchParams();
  if (state.ticketedOnly) q.set("ticketed", "1");
  if (state.hideEmpty) q.set("nonzero", "1");
  if (state.allTime) q.set("range", "all");
  return q.toString();
}
