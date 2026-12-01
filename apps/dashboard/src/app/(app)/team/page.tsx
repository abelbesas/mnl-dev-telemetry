import { DEFAULT_TZ } from "@mnl-dev-telemetry/shared";
import { BarChart, LineChart } from "@/components/charts";
import { InfoTip } from "@/components/InfoTip";
import { PageHeader } from "@/components/PageHeader";
import {
  cohortComparison,
  compressionByWeek,
  throughputByWeek,
  type AggSession,
} from "@/lib/aggregate";
import { formatShortDay, toHours } from "@/lib/format";
import { getAllEstimates, getAllSessions, getTeamHeadcount } from "@/lib/queries";
import { lastNDays } from "@/lib/range";
import { requireLead } from "@/lib/session";
import { runStitch } from "@/lib/stitch-run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function TeamPage() {
  await requireLead();

  // Rebuild stale users' sessions so the aggregates are current without depending
  // on the daily cron (Vercel Hobby). Lead-only + infrequently viewed, so the
  // full rebuild is acceptable; never let a stitch error blank the page.
  try {
    await runStitch({ ifStale: true });
  } catch (err) {
    console.error("team: on-load stitch failed", err);
  }

  const now = new Date();
  const range = lastNDays(now, DEFAULT_TZ, 28);
  const [rows, estimates, headcount] = await Promise.all([
    getAllSessions(range),
    getAllEstimates(),
    getTeamHeadcount(),
  ]);

  const sessions: AggSession[] = rows.map((s) => ({
    issueKey: s.issueKey,
    startedAt: s.startedAt,
    reportedSeconds: s.reportedSeconds,
    aiAssisted: s.aiAssisted,
  }));

  const weekly = compressionByWeek(sessions, estimates);
  const cohort = cohortComparison(sessions, estimates);
  const throughput = throughputByWeek(sessions);

  const totalHours = toHours(
    sessions.reduce((a, s) => a + s.reportedSeconds, 0),
  );
  const aiTickets = cohort.ai.tickets;
  const totalTickets = cohort.ai.tickets + cohort.nonAi.tickets;
  const aiTicketPct =
    totalTickets > 0 ? Math.round((aiTickets / totalTickets) * 100) : 0;

  return (
    <>
      <PageHeader
        title="Team"
        description={`${headcount.devs} devs · last 4 weeks · ${DEFAULT_TZ} · team totals only`}
      />
      <div className="page-body stack">
        <div className="metrics" style={{ "--cols": 4 } as React.CSSProperties}>
          <div className="metric">
            <div className="metric-label">
              Reported time
              <InfoTip text="Total working-hours time across the whole team in this window (last 4 weeks)." />
            </div>
            <div className="metric-value">{totalHours}h</div>
            <div className="metric-sub">{sessions.length} sessions</div>
          </div>
          <div className="metric">
            <div className="metric-label">
              Tickets worked
              <InfoTip text="Number of distinct tickets that had any recorded activity in this window." />
            </div>
            <div className="metric-value">{totalTickets}</div>
            <div className="metric-sub">with recorded activity</div>
          </div>
          <div className="metric">
            <div className="metric-label">
              AI-assisted tickets
              <InfoTip text="Share of worked tickets where at least one session used an AI agent." />
            </div>
            <div className="metric-value">{aiTicketPct}%</div>
            <div className="metric-sub">
              {aiTickets} of {totalTickets}
            </div>
          </div>
          <div className="metric">
            <div className="metric-label">
              Team
              <InfoTip text="People set up in MnlDevTelemetry (developers plus leads)." />
            </div>
            <div className="metric-value">{headcount.devs + headcount.leads}</div>
            <div className="metric-sub">
              {headcount.devs} devs · {headcount.leads} leads
            </div>
          </div>
        </div>

        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Estimate-compression ratio over time</h2>
          </div>
          <div className="panel-body">
            {weekly.length > 0 ? (
              <>
                <LineChart
                  points={weekly.map((w) => ({
                    label: formatShortDay(w.weekStart),
                    value: w.ratio,
                  }))}
                  refLine={1}
                  format={(v) => `${v.toFixed(2)}×`}
                />
                <div className="legend">
                  <span>
                    <span className="dot" style={{ background: "var(--accent)" }} />
                    actual ÷ estimate (lower means faster than estimated)
                  </span>
                  <span>
                    <span className="dot" style={{ background: "var(--warn)" }} />
                    1.0× = on estimate
                  </span>
                </div>
              </>
            ) : (
              <p className="muted" style={{ margin: 0 }}>
                No completed tickets with estimates in this window yet.
              </p>
            )}
          </div>
        </section>

        <div className="cols-2">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Compression: AI-assisted vs not</h2>
            </div>
            <div className="panel-body">
              <BarChart
                unit="×"
                data={[
                  {
                    label: "AI-assisted",
                    value: cohort.ai.avgRatio,
                    color: "var(--ai)",
                    sub: `${cohort.ai.tickets} tickets · ${cohort.ai.avgActualHours}h avg`,
                  },
                  {
                    label: "No AI",
                    value: cohort.nonAi.avgRatio,
                    color: "var(--accent)",
                    sub: `${cohort.nonAi.tickets} tickets · ${cohort.nonAi.avgActualHours}h avg`,
                  },
                ]}
              />
              <p className="muted" style={{ margin: "8px 0 0" }}>
                Average actual ÷ estimate per ticket. Lower means the group came
                in under estimate.
              </p>
            </div>
          </section>
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Throughput per week</h2>
            </div>
            <div className="panel-body">
              <BarChart
                data={throughput.map((w) => ({
                  label: formatShortDay(w.weekStart),
                  value: w.tickets,
                  sub: `${w.hours}h`,
                }))}
              />
              <p className="muted" style={{ margin: "8px 0 0" }}>
                Distinct tickets touched each week (hours below).
              </p>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
