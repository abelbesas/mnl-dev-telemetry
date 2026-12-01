import { revalidatePath } from "next/cache";
import { BarChart } from "@/components/charts";
import { EstimateForm, type EstimateState } from "@/components/EstimateForm";
import { InfoTip } from "@/components/InfoTip";
import { PageHeader } from "@/components/PageHeader";
import {
  formatClock,
  formatDay,
  formatDuration,
  toHours,
} from "@/lib/format";
import {
  canComputeRatio,
  compressionRatio,
  syncEstimateFromJira,
} from "@/lib/estimates";
import { getTaskDetail, upsertEstimate } from "@/lib/queries";
import { requireUser } from "@/lib/session";
import { runStitch } from "@/lib/stitch-run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function TaskDetailPage({
  params,
}: {
  params: Promise<{ issueKey: string }>;
}) {
  const user = await requireUser();
  const { issueKey: rawKey } = await params;
  const issueKey = decodeURIComponent(rawKey);

  // Keep this user's sessions current on load (see timeline note); skipped when
  // nothing changed. The Jira estimate pull-down (brief §6B) is independent, so
  // run both together — neither throws (a Jira outage becomes a line of text).
  const [, estimateSync] = await Promise.all([
    runStitch({ userId: user.id, ifStale: true }).catch((err) => {
      console.error("task detail: on-load stitch failed", err);
    }),
    syncEstimateFromJira(user.id, issueKey),
  ]);

  const detail = await getTaskDetail(user.id, issueKey);

  async function saveEstimate(
    _state: EstimateState,
    formData: FormData,
  ): Promise<EstimateState> {
    "use server";
    const u = await requireUser();
    const key = String(formData.get("issueKey"));
    const hours = Number(formData.get("hours"));
    if (!Number.isFinite(hours) || hours < 0) {
      return { ok: false, message: "Enter a valid number of hours." };
    }
    await upsertEstimate(key, Math.round(hours * 3600), u.id);
    revalidatePath(`/tasks/${encodeURIComponent(key)}`);
    return { ok: true, message: `Estimate saved: ${hours}h on ${key}` };
  }

  if (!detail) {
    return (
      <>
        <PageHeader
          title={issueKey}
          parent={{ href: "/timeline", label: "Timeline" }}
        />
        <div className="page-body">
          <div className="callout">You have no sessions on {issueKey}.</div>
        </div>
      </>
    );
  }

  const {
    actualSeconds,
    rawSeconds,
    estimateSeconds,
    estimateSource,
    aiAssisted,
    aiTools,
  } = detail;
  // A zero/absent estimate yields no ratio at all — dividing by it produced a
  // nonsense "0.01×" before (brief §6B, known gap).
  const ratio = compressionRatio(actualSeconds, estimateSeconds);
  const hasEstimate = canComputeRatio(estimateSeconds);
  const ratioColor =
    ratio == null
      ? "var(--muted)"
      : ratio <= 1
        ? "var(--good)"
        : ratio <= 1.25
          ? "var(--warn)"
          : "var(--bad)";
  const deltaPct = ratio != null ? Math.round((ratio - 1) * 100) : null;

  return (
    <>
      <PageHeader
        title={issueKey}
        parent={{ href: "/timeline", label: "Timeline" }}
        description="Your time on this ticket"
        actions={
          aiAssisted ? (
            <span className="badge ai">✦ {aiTools.join(", ") || "AI"}</span>
          ) : null
        }
      />
      <div className="page-body stack">
        <div className="metrics">
          <div className="metric">
            <div className="metric-label">
              Estimate
              <InfoTip text="The planned time for this ticket, pulled from the ticket's original estimate in Jira. Teams that estimate in story points leave it empty. You can set one by hand instead." />
            </div>
            <div className="metric-value">
              {hasEstimate ? `${toHours(estimateSeconds!)}h` : "—"}
            </div>
            <div className="metric-sub">
              {!hasEstimate
                ? "no estimate in Jira"
                : estimateSource === "jira"
                  ? "from Jira"
                  : "set by hand"}
            </div>
          </div>
          <div className="metric">
            <div className="metric-label">
              Actual (reported)
              <InfoTip text="Your real time on this ticket inside working hours, summed from all your sessions. This is what would be logged to Jira." />
            </div>
            <div className="metric-value">{toHours(actualSeconds)}h</div>
            <div className="metric-sub">
              {detail.sessions.length} sessions
              {toHours(rawSeconds) !== toHours(actualSeconds)
                ? ` · ${toHours(rawSeconds)}h raw`
                : ""}
            </div>
          </div>
          <div className="metric">
            <div className="metric-label">
              Compression
              <InfoTip text="Actual ÷ Estimate. Under 1 means you beat the estimate, over 1 means it took longer. Example: 0.5× = half the estimated time." />
            </div>
            <div className="metric-value" style={{ color: ratioColor }}>
              {ratio != null ? `${ratio.toFixed(2)}×` : "—"}
            </div>
            <div className="metric-sub">
              {deltaPct == null
                ? "needs an estimate"
                : deltaPct === 0
                  ? "on estimate"
                  : deltaPct < 0
                    ? `${-deltaPct}% under`
                    : `${deltaPct}% over`}
            </div>
          </div>
        </div>

        <div className="cols-2">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Estimate vs actual</h2>
            </div>
            <div className="panel-body">
              <BarChart
                unit="h"
                data={[
                  {
                    label: "Estimate",
                    value: hasEstimate ? toHours(estimateSeconds!) : 0,
                    color: "var(--muted)",
                  },
                  {
                    label: "Actual",
                    value: toHours(actualSeconds),
                    color: aiAssisted ? "var(--ai)" : "var(--accent)",
                  },
                ]}
              />
            </div>
          </section>
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Set estimate</h2>
            </div>
            <div className="panel-body">
              <EstimateForm
                action={saveEstimate}
                issueKey={issueKey}
                defaultHours={hasEstimate ? toHours(estimateSeconds!) : ""}
              />
              <p className="muted" style={{ margin: "12px 0 0" }}>
                {estimateSync.message}
                {estimateSync.status === "no-estimate" ? (
                  <>
                    {" "}
                    Story points are stored in a custom field we can&apos;t
                    read, so enter hours here if you want a compression ratio.
                  </>
                ) : null}
              </p>
            </div>
          </section>
        </div>

        <div className="grid-table cols-sessions">
          <div className="gt-head" role="presentation">
            <span>Day</span>
            <span>Time</span>
            <span>AI</span>
            <span className="gt-end">Reported</span>
            <span className="gt-end">Raw</span>
            <span className="gt-end">Events</span>
          </div>
          {detail.sessions.map((s) => {
            const raw = Math.round(
              (s.endedAt.getTime() - s.startedAt.getTime()) / 1000,
            );
            return (
              <div className="gt-row" key={s.id}>
                <div className="gt-cell">{formatDay(s.startedAt)}</div>
                <div className="gt-cell cell-time">
                  {formatClock(s.startedAt)}–{formatClock(s.endedAt)}
                </div>
                <div className="gt-cell">
                  {s.aiAssisted ? (
                    <span className="badge ai">✦ {s.aiTool ?? "AI"}</span>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </div>
                <div className="gt-cell gt-end">{formatDuration(s.reportedSeconds)}</div>
                <div className="gt-cell gt-end muted">{formatDuration(raw)}</div>
                <div className="gt-cell gt-end">{s.eventCount}</div>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
