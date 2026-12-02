import os from "node:os";
import path from "node:path";

/**
 * All MnlDevTelemetry client state lives under a single home directory
 * (`~/.devpulse` by default; override with `$DEVPULSE_HOME` for tests). Hooks
 * are installed here — NEVER into a repo's `.git/hooks` (spec §2, constraint 1).
 */

export function mnlDevTelemetryHome(): string {
  const override = process.env.DEVPULSE_HOME;
  if (override && override.trim() !== "") return override;
  return path.join(os.homedir(), ".devpulse");
}

export interface MnlDevTelemetryPaths {
  home: string;
  credentials: string;
  agentJs: string;
  /** Bundled MCP server (ESM; the SDK is ESM-only), registered with Claude Code / Cursor. */
  mcpJs: string;
  hooksDir: string;
  previousHooksPath: string;
  spool: string;
  lastSend: string;
  /** Throttle marker for Claude Code `Stop` heartbeats. */
  ccLastHeartbeat: string;
  /** What the last Claude Code hook received (keys only — never values). */
  ccLastHook: string;
}

export function mnlDevTelemetryPaths(home = mnlDevTelemetryHome()): MnlDevTelemetryPaths {
  return {
    home,
    credentials: path.join(home, "credentials"),
    agentJs: path.join(home, "agent.js"),
    mcpJs: path.join(home, "mcp.mjs"),
    hooksDir: path.join(home, "hooks"),
    previousHooksPath: path.join(home, "previous-hooks-path"),
    spool: path.join(home, "spool.json"),
    lastSend: path.join(home, "last-send.json"),
    ccLastHeartbeat: path.join(home, "cc-last-heartbeat"),
    ccLastHook: path.join(home, "cc-last-hook.json"),
  };
}
