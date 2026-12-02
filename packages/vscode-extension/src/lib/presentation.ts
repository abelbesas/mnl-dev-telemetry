import { extractIssueKey, HEARTBEAT_INTERVAL_MINUTES } from "@mnl-dev-telemetry/shared";
import type { MnlDevTelemetryStatus, LastSend } from "@mnl-dev-telemetry/setup";
import { partialReason, type SetupState } from "./state";
import { normalizeDashboardUrl, timelineUrl } from "./urls";

/**
 * The status bar item's entire content, as a pure function of (setup state,
 * current branch, last-send breadcrumb). Keeping it out of `status-bar.ts` means
 * every rule below — including the branch-name nudge — is unit-tested without an
 * extension host.
 *
 * PRIVACY (spec §2): the only repo facts that appear here are the repo basename
 * and branch name, and they never leave the machine from this module.
 */

export type PresentationState = SetupState | "checking";

/** What the extension knows about the repo the user is looking at. */
export interface RepoContext {
  /** Repo directory basename — never a full path (spec §2). */
  name: string | null;
  branch: string | null;
}

export interface PresentationInput {
  state: PresentationState;
  /** `getStatus()` result, or null before the first detection finishes. */
  status: MnlDevTelemetryStatus | null;
  dashboardUrl: string;
  repo: RepoContext | null;
  /** Injected so relative times are testable. */
  now: Date;
}

export interface StatusPresentation {
  text: string;
  /** Markdown source for the tooltip. */
  tooltip: string;
  /** Command id fired on click. */
  command: string;
  /** Render with the warning background — something needs the dev's attention. */
  warning: boolean;
  /** Screen-reader / hover-free label (status bar `text` carries icon codicons). */
  ariaLabel: string;
}

const BRANCH_NUDGE =
  "Name branches like `TEX-123-short-description` so time lands on the ticket.";

/** "3 minutes ago" / "just now" / "2 days ago". Coarse on purpose. */
export function formatRelativeTime(iso: string, now: Date): string | null {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return null;
  const seconds = Math.round((now.getTime() - then) / 1000);
  if (seconds < 0) return "just now";
  if (seconds < 45) return "just now";
  const units: Array<[label: string, size: number]> = [
    ["minute", 60],
    ["hour", 3600],
    ["day", 86400],
  ];
  let chosen = units[0]!;
  for (const unit of units) {
    if (seconds >= unit[1]) chosen = unit;
  }
  const value = Math.round(seconds / chosen[1]);
  return `${value} ${chosen[0]}${value === 1 ? "" : "s"} ago`;
}

/**
 * One line describing the agent's most recent send attempt. `markdown` is on
 * for the status bar tooltip and off for the plain-text output channel.
 */
export function formatLastSend(
  last: LastSend | null,
  now: Date,
  opts: { markdown?: boolean } = {},
): string {
  const code = (s: string) => (opts.markdown === false ? s : `\`${s}\``);
  if (!last?.at) return "Last event sent: none yet";
  const when = formatRelativeTime(last.at, now) ?? last.at;
  const outcome = last.ok === false ? "failed, saved for retry" : "sent";
  const count = typeof last.attempted === "number" ? ` (${last.attempted})` : "";
  const hook = last.hook ? ` from ${code(last.hook)}` : "";
  return `Last event ${outcome}${count}${hook}: ${when}`;
}

/**
 * One line for the Claude Code side of the install (Phase 3): are the hooks
 * wired, is the MCP server registered, and did a Claude hook actually fire. This
 * is what turns "silently not tracking my Claude sessions" into something a dev
 * can see. `markdown` follows the same convention as `formatLastSend`.
 */
export function formatClaudeIntegration(
  status: Pick<
    MnlDevTelemetryStatus,
    "claudeHooks" | "mcpInstalled" | "mcpRegisteredClaude" | "lastClaudeHook"
  > | null,
  now: Date,
  opts: { markdown?: boolean } = {},
): string[] {
  if (!status) return [];
  const code = (t: string) => (opts.markdown === false ? t : `\`${t}\``);
  const total = 3;
  const n = status.claudeHooks.length;
  const hooks =
    n === total
      ? "Claude Code hooks: on"
      : n === 0
        ? "Claude Code hooks: off — re-run Enable to add them"
        : `Claude Code hooks: partial (${n}/${total}) — re-run Enable`;

  let mcp: string;
  if (!status.mcpInstalled) mcp = "MCP server: not installed — re-run Enable";
  else if (status.mcpRegisteredClaude === true) mcp = "MCP server: registered with Claude Code";
  else if (status.mcpRegisteredClaude === false) mcp = "MCP server: installed but NOT registered with Claude Code";
  else mcp = "MCP server: installed; registration unknown (`claude` CLI not on PATH)";

  const last = status.lastClaudeHook;
  const lines = [hooks, mcp];
  if (last?.at) {
    const when = formatRelativeTime(last.at, now) ?? last.at;
    const what = last.emitted
      ? `recorded ${code(last.emitted)}${last.queued === "spooled" ? " (sends with the next hook)" : ""}`
      : last.inGitRepo === false
        ? "ignored (not a git repo)"
        : "nothing recorded";
    lines.push(`Last Claude hook: ${code(last.hook ?? "?")} ${when}, ${what}`);
  } else if (n > 0) {
    lines.push("Last Claude hook: none yet. Start a new Claude Code session");
  }
  return lines;
}

/** Issue key for the current branch, or null. Branch only, per Phase 4. */
export function issueKeyForRepo(repo: RepoContext | null): string | null {
  return extractIssueKey(repo?.branch ?? null, null);
}

function repoLine(repo: RepoContext | null, issueKey: string | null): string[] {
  if (!repo?.branch) return [];
  const where = repo.name ? `\`${repo.name}\` on ` : "";
  const key = issueKey ? ` → **${issueKey}**` : "";
  return [`${where}\`${repo.branch}\`${key}`];
}

function activeFooter(input: PresentationInput): string[] {
  const url = normalizeDashboardUrl(input.dashboardUrl);
  const label = input.status?.credentials?.label;
  const lines = [
    `Dashboard: [${url}](${timelineUrl(url)})`,
    `Token: ${label ? `\`${label}\`` : "(unlabelled)"}`,
    formatLastSend(input.status?.lastSend ?? null, input.now),
    ...formatClaudeIntegration(input.status ?? null, input.now),
    // Disclose the one thing the extension itself sends, and its scope.
    `Heartbeat: every ${HEARTBEAT_INTERVAL_MINUTES} min while you're editing. Repo and branch only`,
  ];
  const spooled = input.status?.spoolCount ?? 0;
  if (spooled > 0) {
    lines.push(`${spooled} event${spooled === 1 ? "" : "s"} spooled offline`);
  }
  return lines;
}

export function statusPresentation(
  input: PresentationInput,
): StatusPresentation {
  const md = (lines: string[]) => lines.filter(Boolean).join("\n\n");

  if (input.state === "checking") {
    return {
      text: "$(pulse) MnlDevTelemetry",
      tooltip: md(["**MnlDevTelemetry**", "Checking this machine…"]),
      command: "mnlDevTelemetry.status",
      warning: false,
      ariaLabel: "MnlDevTelemetry: checking",
    };
  }

  if (input.state === "not-installed") {
    return {
      text: "$(pulse) MnlDevTelemetry: Set up",
      tooltip: md([
        "**MnlDevTelemetry is not set up on this machine**",
        "Click to enable: you approve once in the browser, then commits, branch switches and pushes report metadata only (never code).",
      ]),
      command: "mnlDevTelemetry.enable",
      warning: false,
      ariaLabel: "MnlDevTelemetry: not set up, click to enable",
    };
  }

  if (input.state === "partial") {
    const reason = input.status ? partialReason(input.status) : null;
    return {
      text: "$(pulse) MnlDevTelemetry: Finish setup",
      tooltip: md([
        "**MnlDevTelemetry setup is incomplete**",
        reason ?? "",
        "Click to finish. Running setup again is safe.",
      ]),
      command: "mnlDevTelemetry.enable",
      warning: true,
      ariaLabel: "MnlDevTelemetry: setup incomplete, click to finish",
    };
  }

  // --- active ---------------------------------------------------------------
  const issueKey = issueKeyForRepo(input.repo);

  if (issueKey) {
    return {
      text: `$(pulse) ${issueKey}`,
      tooltip: md([
        `**MnlDevTelemetry: ${issueKey}**`,
        ...repoLine(input.repo, issueKey),
        "Click to open this task in the dashboard.",
        ...activeFooter(input),
      ]),
      command: "mnlDevTelemetry.openCurrentTask",
      warning: false,
      ariaLabel: `MnlDevTelemetry: current task ${issueKey}`,
    };
  }

  // On a branch, but its name carries no issue key — the nudge (brief §3.5).
  if (input.repo?.branch) {
    return {
      text: "$(pulse) MnlDevTelemetry: no ticket",
      tooltip: md([
        "**MnlDevTelemetry is running, but this branch has no issue key**",
        ...repoLine(input.repo, null),
        BRANCH_NUDGE,
        "Time is still recorded. It's grouped by repo and branch instead of a ticket.",
        ...activeFooter(input),
      ]),
      command: "mnlDevTelemetry.openDashboard",
      warning: true,
      ariaLabel: "MnlDevTelemetry: active, current branch has no issue key",
    };
  }

  // Active, but nothing git-shaped is open (no folder, or not a repo).
  return {
    text: "$(pulse) MnlDevTelemetry ✓",
    tooltip: md([
      "**MnlDevTelemetry is active on this machine**",
      "No git repository open in this window. Hooks apply to the whole machine, so commits anywhere still report.",
      ...activeFooter(input),
    ]),
    command: "mnlDevTelemetry.openDashboard",
    warning: false,
    ariaLabel: "MnlDevTelemetry: active",
  };
}
