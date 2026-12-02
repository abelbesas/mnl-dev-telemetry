import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Registering the MnlDevTelemetry MCP server with the editors (spec §4.3 item 3).
 *
 * Claude Code: user-scope servers live in `~/.claude.json`, a file Claude Code
 * "writes for itself" — the docs direct you to the CLI, so we shell out to
 * `claude mcp add --scope user` instead of editing it
 * (https://code.claude.com/docs/en/mcp, verified 2026-12-02). If the `claude`
 * binary isn't on PATH (common for the desktop app) we report the exact command
 * for the dev to run rather than guessing at the file format.
 *
 * Cursor: `~/.cursor/mcp.json` is a plain, documented `{ mcpServers }` file we
 * can merge into directly — only when `~/.cursor` already exists.
 */

export const MCP_SERVER_NAME = "mnl-dev-telemetry";

export type McpRegisterResult =
  | { status: "registered" | "already" | "removed" | "absent" }
  | { status: "manual"; command: string; reason: string };

function claude(args: string[]): { ok: boolean; missing: boolean } {
  try {
    execFileSync("claude", args, { stdio: "ignore", timeout: 15_000 });
    return { ok: true, missing: false };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return { ok: false, missing: code === "ENOENT" };
  }
}

/**
 * The server entry, with `alwaysLoad: true`: by default Claude Code defers MCP
 * tools (only names and instructions load, and Claude must search for a tool
 * before it can call it). In practice Claude skipped that step and never called
 * `task_start`; `alwaysLoad` puts the tools in the session from the start
 * (https://code.claude.com/docs/en/mcp#exempt-a-server-from-deferral). `claude
 * mcp add` has no flag for it, so we use `claude mcp add-json`.
 */
export function mcpServerJson(mcpJs: string): string {
  return JSON.stringify({
    type: "stdio",
    command: "node",
    args: [mcpJs],
    alwaysLoad: true,
  });
}

export function claudeAddCommand(mcpJs: string): string {
  const json = mcpServerJson(mcpJs).replace(/'/g, `'\\''`);
  return `claude mcp add-json --scope user ${MCP_SERVER_NAME} '${json}'`;
}

/** Idempotent: refreshes the entry so the path always points at ~/.devpulse/mcp.mjs. */
export function registerWithClaudeCode(mcpJs: string): McpRegisterResult {
  const cmd = claudeAddCommand(mcpJs);
  // Remove first so a stale path/entry is replaced; "not found" here is fine.
  const rm = claude(["mcp", "remove", MCP_SERVER_NAME, "--scope", "user"]);
  if (rm.missing) {
    return { status: "manual", command: cmd, reason: "`claude` is not on PATH" };
  }
  const add = claude([
    "mcp",
    "add-json",
    "--scope",
    "user",
    MCP_SERVER_NAME,
    mcpServerJson(mcpJs),
  ]);
  return add.ok
    ? { status: "registered" }
    : { status: "manual", command: cmd, reason: "`claude mcp add-json` failed" };
}

export function unregisterFromClaudeCode(): McpRegisterResult {
  const rm = claude(["mcp", "remove", MCP_SERVER_NAME, "--scope", "user"]);
  if (rm.missing) {
    return {
      status: "manual",
      command: `claude mcp remove ${MCP_SERVER_NAME} --scope user`,
      reason: "`claude` is not on PATH",
    };
  }
  return { status: rm.ok ? "removed" : "absent" };
}

export function isRegisteredWithClaudeCode(): boolean | null {
  const r = claude(["mcp", "get", MCP_SERVER_NAME]);
  return r.missing ? null : r.ok;
}

// --- Cursor ----------------------------------------------------------------

export function cursorConfigPath(): string {
  return path.join(os.homedir(), ".cursor", "mcp.json");
}

type CursorConfig = { mcpServers?: Record<string, unknown>; [k: string]: unknown };

function readCursor(file: string): CursorConfig | null {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as CursorConfig) : null;
  } catch {
    return fs.existsSync(file) ? null : {};
  }
}

/** Merge our server into Cursor's config. No-op when Cursor isn't installed. */
export function registerWithCursor(mcpJs: string, file = cursorConfigPath()): McpRegisterResult {
  if (!fs.existsSync(path.dirname(file))) return { status: "absent" };
  const cfg = readCursor(file);
  if (!cfg) {
    return { status: "manual", command: "", reason: `${file} is not valid JSON` };
  }
  const entry = { command: "node", args: [mcpJs] };
  const prev = JSON.stringify(cfg.mcpServers?.[MCP_SERVER_NAME]);
  cfg.mcpServers = { ...cfg.mcpServers, [MCP_SERVER_NAME]: entry };
  if (prev === JSON.stringify(entry)) return { status: "already" };
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");
  return { status: "registered" };
}

export function unregisterFromCursor(file = cursorConfigPath()): McpRegisterResult {
  const cfg = fs.existsSync(file) ? readCursor(file) : null;
  if (!cfg?.mcpServers || !(MCP_SERVER_NAME in cfg.mcpServers)) {
    return { status: "absent" };
  }
  delete cfg.mcpServers[MCP_SERVER_NAME];
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");
  return { status: "removed" };
}
