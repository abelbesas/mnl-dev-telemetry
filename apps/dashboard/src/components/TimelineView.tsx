"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { InfoTip } from "@/components/InfoTip";
import { NoProgress, TaskProgressBar } from "@/components/TaskProgressBar";
import {
  filterSessions,
  timelineQuery,
  type TimelineFilterState,
} from "@/components/TimelineFilters";
import {
  dayKey,
  formatClock,
  formatDay,
  formatDuration,
  toHours,
} from "@/lib/format";
import type { SessionProgress } from "@/lib/progress";

/** Wire shape: dates travel as ISO strings across the server/client boundary. */
export interface TimelineRow {
  id: string;
  issueKey: string | null;
  repo: string | null;
  startedAt: string;
  endedAt: string;
  reportedSeconds: number;
  aiAssisted: boolean;
  aiTool: string | null;
  /** Absent when the ticket has no estimate (or the session has no ticket). */
  progress?: SessionProgress;
}

/**
 * The timeline body. The server fetches one range of sessions; everything that
 * is a pure function of those rows (ticketed-only, hide-0m, stats, day groups)
 * is derived here so toggling a chip is instant, with no network round trip.
 * Only the date range needs the server, and it keeps the current list on screen
 * (dimmed) while the new one loads instead of blanking the page.
 */
export function TimelineView({
  rows,
  tz,
  windowDays,
  initial,
}: {
  rows: TimelineRow[];
  tz: string;
  windowDays: number;
  initial: TimelineFilterState;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [filters, setFilters] = useState({
    ticketedOnly: initial.ticketedOnly,
    hideEmpty: initial.hideEmpty,
  });
  // The range is server state: it follows the props, not local state.
  const allTime = initial.allTime;

  const sessions = useMemo(
    () =>
      rows.map((r) => ({
        ...r,
        started: new Date(r.startedAt),
        ended: new Date(r.endedAt),
      })),
    [rows],
  );

  const visible = useMemo(
    () => filterSessions(sessions, { ...filters, allTime }),
    [sessions, filters, allTime],
  );
  const noKeyCount = useMemo(
    () => sessions.filter((s) => !s.issueKey).length,
    [sessions],
  );
  const hiddenCount = sessions.length - visible.length;

  const stats = useMemo(() => {
    const total = visible.reduce((a, s) => a + s.reportedSeconds, 0);
    const ai = visible
      .filter((s) => s.aiAssisted)
      .reduce((a, s) => a + s.reportedSeconds, 0);
    return {
      total,
      ai,
      tasks: new Set(visible.map((s) => s.issueKey ?? s.repo ?? "—")).size,
      aiPct: total > 0 ? Math.round((ai / total) * 100) : 0,
    };
  }, [visible]);

  const groups = useMemo(() => {
    const map = new Map<string, typeof visible>();
    for (const s of visible) {
      const key = dayKey(s.started, tz);
      (map.get(key) ?? map.set(key, []).get(key)!).push(s);
    }
    return [...map.entries()];
  }, [visible, tz]);

  /** Keep the URL shareable / refresh-safe without a navigation. */
  function syncUrl(next: TimelineFilterState) {
    const q = timelineQuery(next);
    window.history.replaceState(null, "", q ? `/timeline?${q}` : "/timeline");
  }
  function toggle(key: "ticketedOnly" | "hideEmpty") {
    const next = { ...filters, [key]: !filters[key] };
    setFilters(next);
    syncUrl({ ...next, allTime });
  }
  function clear() {
    setFilters({ ticketedOnly: false, hideEmpty: false });
    syncUrl({ ticketedOnly: false, hideEmpty: false, allTime });
  }
  function setRange(nextAll: boolean) {
    if (nextAll === allTime) return;
    const q = timelineQuery({ ...filters, allTime: nextAll });
    startTransition(() => {
      router.push(q ? `/timeline?${q}` : "/timeline", { scroll: false });
    });
  }

  const anyActive = filters.ticketedOnly || filters.hideEmpty;

  return (
    <div>
      <div className="page-head">
        <h1>My timeline</h1>
        <p>
          {allTime ? "All sessions" : `Last ${windowDays} days`}, {tz}. Bars
          show each ticket&rsquo;s running total against its estimate — hover
          one for the numbers.
        </p>
      </div>

      <div className="filter-bar">
        <div className="segmented" role="group" aria-label="Date range">
          <button
            type="button"
            className={allTime ? "" : "on"}
            aria-pressed={!allTime}
            onClick={() => setRange(false)}
          >
            {windowDays} days
          </button>
          <button
            type="button"
            className={allTime ? "on" : ""}
            aria-pressed={allTime}
            onClick={() => setRange(true)}
          >
            All time
          </button>
        </div>

        <span className="filter-label">Filter</span>
        <button
          type="button"
          className={`chip ${filters.ticketedOnly ? "on" : ""}`}
          aria-pressed={filters.ticketedOnly}
          onClick={() => toggle("ticketedOnly")}
          title="Hide sessions whose branch had no ticket key (main, fix-stuff, …)"
        >
          {filters.ticketedOnly ? "✓ " : ""}Ticketed only
        </button>
        <button
          type="button"
          className={`chip ${filters.hideEmpty ? "on" : ""}`}
          aria-pressed={filters.hideEmpty}
          onClick={() => toggle("hideEmpty")}
          title="Hide sessions with 0m of reported time"
        >
          {filters.hideEmpty ? "✓ " : ""}Hide 0m
        </button>

        {anyActive ? (
          <>
            <span className="filter-note" aria-live="polite">
              {hiddenCount} {hiddenCount === 1 ? "session" : "sessions"} hidden
            </span>
            <button type="button" className="chip subtle" onClick={clear}>
              Clear
            </button>
          </>
        ) : (
          <span className="filter-note">
            {noKeyCount > 0
              ? `${noKeyCount} without a ticket key`
              : "all sessions have a ticket key"}
          </span>
        )}
      </div>

      <div
        className={`timeline-body ${pending ? "is-pending" : ""}`}
        aria-busy={pending}
      >
        <div className="grid cols-3" style={{ marginBottom: "1.5rem" }}>
          <div className="card stat">
            <div className="label">
              Reported total
              <InfoTip text="Your time across all sessions inside your set working hours. Time outside work hours or on weekends isn't counted." />
            </div>
            <div className="value">{toHours(stats.total)}h</div>
            <div className="sub">{visible.length} sessions</div>
          </div>
          <div className="card stat">
            <div className="label">
              AI-assisted share
              <InfoTip text="How much of your reported time came from sessions where an AI agent helped — detected from AI co-author trailers on commits (or agent events)." />
            </div>
            <div className="value">{stats.aiPct}%</div>
            <div className="sub">{toHours(stats.ai)}h with an AI agent</div>
          </div>
          <div className="card stat">
            <div className="label">
              Tasks touched
              <InfoTip text="How many distinct tickets (or branches, when there's no ticket key) you worked on." />
            </div>
            <div className="value">{stats.tasks}</div>
            <div className="sub">distinct tickets / branches</div>
          </div>
        </div>

        {visible.length === 0 ? (
          <div className="notice empty">
            {sessions.length > 0
              ? "Every session was filtered out. Clear the filters to see them."
              : !allTime
                ? `No sessions in the last ${windowDays} days. Switch to All time to see older work.`
                : "No sessions yet. Commit on an instrumented machine (or run the demo seed) and the stitcher will populate your timeline."}
          </div>
        ) : null}

        {groups.map(([key, daySessions]) => {
          const dayTotal = daySessions.reduce(
            (a, s) => a + s.reportedSeconds,
            0,
          );
          return (
            <div className="day-group" key={key}>
              <div className="day-label">
                {formatDay(daySessions[0]!.started, tz)} ·{" "}
                {formatDuration(dayTotal)}
              </div>
              {daySessions.map((s) => {
                const rawSeconds = Math.round(
                  (s.ended.getTime() - s.started.getTime()) / 1000,
                );
                const label = s.issueKey ?? s.repo ?? "untitled";
                return (
                  <div className="session-row" key={s.id}>
                    <div className="key">
                      {s.issueKey ? (
                        <Link
                          href={`/tasks/${encodeURIComponent(s.issueKey)}`}
                        >
                          {label}
                        </Link>
                      ) : (
                        label
                      )}
                    </div>
                    <div className="time">
                      {formatClock(s.started, tz)}–{formatClock(s.ended, tz)}
                    </div>
                    {s.aiAssisted ? (
                      <span className="badge ai">✦ {s.aiTool ?? "AI"}</span>
                    ) : null}
                    {s.progress ? (
                      <TaskProgressBar
                        progress={s.progress}
                        aiAssisted={s.aiAssisted}
                      />
                    ) : (
                      <NoProgress issueKey={s.issueKey} />
                    )}
                    <div
                      className="time"
                      style={{ minWidth: 130, textAlign: "right" }}
                    >
                      <strong style={{ color: "var(--text)" }}>
                        {formatDuration(s.reportedSeconds)}
                      </strong>
                      {rawSeconds !== s.reportedSeconds ? (
                        <span className="muted">
                          {" "}
                          · {formatDuration(rawSeconds)} raw
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
