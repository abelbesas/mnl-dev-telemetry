import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ClaudeSettingsError,
  hookCommand,
  installClaudeHooks,
  installedClaudeHooks,
  mergeClaudeHooks,
  readClaudeSettings,
  removeClaudeHooks,
  uninstallClaudeHooks,
} from "../src/claude-settings";

const AGENT = "/home/dev/.devpulse/agent.js";

const theirs = {
  model: "opus",
  permissions: { allow: ["Bash(git status)"] },
  hooks: {
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "./lint.sh" }] }],
    Stop: [{ hooks: [{ type: "command", command: "notify-send done" }] }],
  },
};

describe("mergeClaudeHooks", () => {
  it("adds our three hooks and preserves everything else", () => {
    const { settings } = mergeClaudeHooks(theirs, AGENT);
    const hooks = settings.hooks as Record<string, Array<{ matcher?: string; hooks: Array<{ command: string; timeout?: number }> }>>;
    expect(settings.model).toBe("opus");
    expect(settings.permissions).toEqual(theirs.permissions);
    expect(hooks.PreToolUse).toEqual(theirs.hooks.PreToolUse);
    // their Stop hook survives next to ours
    expect(hooks.Stop).toHaveLength(2);
    expect(hooks.Stop![0]!.hooks[0]!.command).toBe("notify-send done");
    expect(hooks.Stop![1]!.hooks[0]!.command).toBe(hookCommand(AGENT, "Stop"));
    expect(hooks.SessionStart![0]!.matcher).toBe("startup|resume|clear|fork|compact");
    expect(hooks.SessionEnd![0]!.hooks[0]!.timeout).toBeGreaterThan(1.5);
    expect(installedClaudeHooks(settings)).toEqual(["SessionStart", "SessionEnd", "Stop"]);
  });

  it("is idempotent and refreshes a stale path without duplicating", () => {
    const once = mergeClaudeHooks(theirs, AGENT).settings;
    const twice = mergeClaudeHooks(once, AGENT);
    expect(twice.changed).toBe(false);
    expect(twice.settings).toEqual(once);
    const moved = mergeClaudeHooks(once, "/other/.devpulse/agent.js").settings;
    expect(JSON.stringify(moved)).not.toContain("/home/dev/");
    expect(JSON.stringify(moved).match(/cc SessionStart/g)).toHaveLength(1);
  });

  it("does not mutate its input", () => {
    const snap = JSON.stringify(theirs);
    mergeClaudeHooks(theirs, AGENT);
    expect(JSON.stringify(theirs)).toBe(snap);
  });
});

describe("removeClaudeHooks", () => {
  it("round-trips back to exactly the original", () => {
    const merged = mergeClaudeHooks(theirs, AGENT).settings;
    expect(removeClaudeHooks(merged).settings).toEqual(theirs);
  });
  it("drops the hooks key entirely when we were the only occupant", () => {
    const merged = mergeClaudeHooks({ model: "x" }, AGENT).settings;
    expect(removeClaudeHooks(merged).settings).toEqual({ model: "x" });
  });
  it("reports no change when nothing of ours is present", () => {
    expect(removeClaudeHooks(theirs).changed).toBe(false);
  });
});

describe("file operations", () => {
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "mnl-cs-"));

  it("creates the file, backs up the original once, and uninstalls cleanly", () => {
    const dir = tmp();
    const file = path.join(dir, "settings.json");
    fs.writeFileSync(file, JSON.stringify(theirs));
    expect(installClaudeHooks(file, AGENT)).toBe(true);
    expect(installClaudeHooks(file, AGENT)).toBe(false);
    expect(JSON.parse(fs.readFileSync(`${file}.mnl-backup`, "utf8"))).toEqual(theirs);
    expect(uninstallClaudeHooks(file)).toBe(true);
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual(theirs);
  });

  it("installs into a missing settings file", () => {
    const file = path.join(tmp(), "nested", "settings.json");
    expect(installClaudeHooks(file, AGENT)).toBe(true);
    expect(installedClaudeHooks(readClaudeSettings(file))).toHaveLength(3);
  });

  it("refuses to touch a file it cannot parse", () => {
    const file = path.join(tmp(), "settings.json");
    fs.writeFileSync(file, "{ // jsonc comment\n}");
    expect(() => installClaudeHooks(file, AGENT)).toThrow(ClaudeSettingsError);
    expect(fs.readFileSync(file, "utf8")).toBe("{ // jsonc comment\n}");
  });
});
