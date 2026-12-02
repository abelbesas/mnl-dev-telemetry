import { spawn } from "node:child_process";
import fs from "node:fs";
import type { MnlDevTelemetryPaths } from "./paths";

/**
 * Start `node ~/.devpulse/agent.js flush` fully detached and return immediately.
 * The child outlives its parent (the hook, or Claude Code itself on SessionEnd),
 * does the slow network send, and exits. Returns false when the agent isn't
 * installed or the spawn fails — the events are already safe in the spool, so
 * the next hook or commit will flush them instead.
 */
export function spawnBackgroundFlush(paths: MnlDevTelemetryPaths): boolean {
  try {
    if (!fs.existsSync(paths.agentJs)) return false;
    const child = spawn(process.execPath, [paths.agentJs, "flush"], {
      detached: true,
      stdio: "ignore",
      env: process.env,
    });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}
