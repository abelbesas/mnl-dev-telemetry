import { revalidatePath } from "next/cache";
import {
  GenerateTokenForm,
  type TokenState,
} from "@/components/GenerateTokenForm";
import {
  JiraConnectionCard,
  type JiraActionState,
} from "@/components/JiraConnectionCard";
import { PageHeader } from "@/components/PageHeader";
import { RevokeTokenButton } from "@/components/RevokeTokenButton";
import { TempoTokenForm } from "@/components/TempoTokenForm";
import {
  WorkingHoursForm,
  type SettingsState,
} from "@/components/WorkingHoursForm";
import { isEncryptionConfigured } from "@/lib/crypto";
import {
  clearTempoToken,
  deleteConnection,
  getConnectionSummary,
  saveTempoToken,
} from "@/lib/jira/connection";
import { getOAuthConfig } from "@/lib/jira/oauth";
import { TempoClient } from "@/lib/jira/tempo";
import { formatDay } from "@/lib/format";
import {
  getUser,
  getUserTokens,
  issueToken,
  recordAudit,
  revokeToken,
  updateWorkingHours,
} from "@/lib/queries";
import { requireUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TIMEZONES = [
  "Asia/Manila",
  "Asia/Singapore",
  "Asia/Kolkata",
  "Europe/London",
  "America/New_York",
  "America/Los_Angeles",
  "UTC",
];

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ jira_ok?: string; jira_error?: string }>;
}) {
  const sessionUser = await requireUser();
  const user = (await getUser(sessionUser.id))!;
  const tokens = await getUserTokens(sessionUser.id);
  const banner = await searchParams;

  const encryptionReady = isEncryptionConfigured();
  const oauthConfigured = getOAuthConfig() !== null;
  // A DB hiccup on the connection read must not blank the whole Settings page.
  const connection = encryptionReady
    ? await getConnectionSummary(sessionUser.id).catch((err) => {
        console.error("settings: jira connection read failed", err);
        return null;
      })
    : null;

  async function generateToken(
    _state: TokenState,
    formData: FormData,
  ): Promise<TokenState> {
    "use server";
    const u = await requireUser();
    const label =
      String(formData.get("label") ?? "").trim() ||
      `dashboard-${new Date().toISOString().slice(0, 10)}`;
    const token = await issueToken(u.id, label);
    revalidatePath("/settings");
    return { token, label };
  }

  async function revoke(
    _state: SettingsState,
    formData: FormData,
  ): Promise<SettingsState> {
    "use server";
    const u = await requireUser();
    const tokenId = String(formData.get("tokenId"));
    await revokeToken(u.id, tokenId);
    revalidatePath("/settings");
    return { ok: true, message: "Token revoked" };
  }

  async function saveSettings(
    _state: SettingsState,
    formData: FormData,
  ): Promise<SettingsState> {
    "use server";
    const u = await requireUser();
    const tz = String(formData.get("tz") ?? "Asia/Manila");
    const start = String(formData.get("workdayStart") ?? "09:00");
    const end = String(formData.get("workdayEnd") ?? "18:00");
    await updateWorkingHours(u.id, tz, start, end);
    revalidatePath("/settings");
    return { ok: true, message: "Working hours updated" };
  }

  async function disconnectJira(
    _state: JiraActionState,
    _formData: FormData,
  ): Promise<JiraActionState> {
    "use server";
    const u = await requireUser();
    // Scoped to the caller: a user can only ever delete their own connection.
    const removed = await deleteConnection(u.id);
    if (removed) await recordAudit(u.id, "jira.disconnect", null, {});
    revalidatePath("/settings");
    return removed
      ? { ok: true, message: "Jira disconnected. Stored tokens deleted." }
      : { ok: false, message: "No Jira connection to disconnect." };
  }

  async function saveTempo(
    _state: JiraActionState,
    formData: FormData,
  ): Promise<JiraActionState> {
    "use server";
    const u = await requireUser();
    const token = String(formData.get("tempoToken") ?? "").trim();
    if (!token) return { ok: false, message: "Paste a Tempo API token first." };

    // Verify before storing, so a typo surfaces here rather than as a failed
    // sync hours later. A Tempo outage is reported, never thrown at the page.
    try {
      await new TempoClient(token).verifyToken();
    } catch (err) {
      return {
        ok: false,
        message:
          err instanceof Error
            ? `Tempo rejected that token: ${err.message}`
            : "Tempo rejected that token.",
      };
    }

    const saved = await saveTempoToken(u.id, token);
    if (!saved) return { ok: false, message: "Connect Jira before adding Tempo." };
    await recordAudit(u.id, "tempo.token.save", null, {});
    revalidatePath("/settings");
    return { ok: true, message: "Tempo token verified and saved" };
  }

  async function removeTempo(
    _state: JiraActionState,
    _formData: FormData,
  ): Promise<JiraActionState> {
    "use server";
    const u = await requireUser();
    await clearTempoToken(u.id);
    await recordAudit(u.id, "tempo.token.clear", null, {});
    revalidatePath("/settings");
    return { ok: true, message: "Tempo token removed" };
  }

  const panel = (title: string, body: React.ReactNode) => (
    <section className="panel">
      <div className="panel-head">
        <h2 className="panel-title">{title}</h2>
      </div>
      <div className="panel-body">{body}</div>
    </section>
  );

  return (
    <>
      <PageHeader title="Settings" description="Integrations, working hours and agent tokens." />
      <div className="page-body stack">
        {banner.jira_ok ? <div className="callout good">{banner.jira_ok}</div> : null}
        {banner.jira_error ? <div className="callout bad">{banner.jira_error}</div> : null}

        <div className="cols-2">
          {panel(
            "Jira connection",
            <JiraConnectionCard
              connection={
                connection
                  ? {
                      siteUrl: connection.siteUrl,
                      label: connection.label,
                      accountId: connection.accountId,
                      status: connection.status,
                      statusReason: connection.statusReason,
                      tempoEnabled: connection.tempoEnabled,
                      connectedAt: formatDay(connection.connectedAt, user.tz),
                    }
                  : null
              }
              configured={oauthConfigured}
              encryptionReady={encryptionReady}
              disconnectAction={disconnectJira}
            />,
          )}
          {panel(
            "Tempo",
            <TempoTokenForm
              saveAction={saveTempo}
              clearAction={removeTempo}
              hasToken={connection?.tempoEnabled ?? false}
              disabled={!connection}
            />,
          )}
        </div>

        <div className="cols-2">
          {panel(
            "Working hours",
            <WorkingHoursForm
              action={saveSettings}
              timezones={TIMEZONES}
              tz={user.tz}
              workdayStart={user.workdayStart}
              workdayEnd={user.workdayEnd}
            />,
          )}
          {panel(
            "Issue an agent token",
            <>
              <p className="panel-note">
                For git hooks and MCP on a dev machine. Only a hash is stored.
              </p>
              <GenerateTokenForm action={generateToken} />
            </>,
          )}
        </div>

        <div className="grid-table cols-tokens">
          <div className="gt-group">
            <span>Agent tokens</span>
          </div>
          {tokens.length === 0 ? (
            <div className="gt-empty">No tokens yet.</div>
          ) : (
            <>
              <div className="gt-head" role="presentation">
                <span>Label</span>
                <span>Created</span>
                <span>Last seen</span>
                <span>Status</span>
                <span />
              </div>
              {tokens.map((t) => (
                <div className="gt-row" key={t.id}>
                  <div className="gt-cell cell-key">{t.label}</div>
                  <div className="gt-cell muted">{formatDay(t.createdAt)}</div>
                  <div className="gt-cell muted">
                    {t.lastSeenAt ? formatDay(t.lastSeenAt) : "never"}
                  </div>
                  <div className="gt-cell">
                    <span className={`badge ${t.revokedAt ? "" : "good"}`}>
                      {t.revokedAt ? "revoked" : "active"}
                    </span>
                  </div>
                  <div className="gt-cell gt-end">
                    {t.revokedAt ? null : (
                      <RevokeTokenButton action={revoke} tokenId={t.id} />
                    )}
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </>
  );
}
