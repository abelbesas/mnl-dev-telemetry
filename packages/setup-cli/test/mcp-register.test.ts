import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MCP_SERVER_NAME,
  claudeAddCommand,
  mcpServerJson,
  registerWithCursor,
  unregisterFromCursor,
} from "../src/mcp-register";

describe("cursor registration", () => {
  const MCP = "/home/dev/.devpulse/mcp.mjs";
  const setup = (existing?: object) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mnl-cursor-"));
    const file = path.join(dir, "mcp.json");
    if (existing) fs.writeFileSync(file, JSON.stringify(existing));
    return { dir, file };
  };

  it("is a no-op when Cursor isn't installed", () => {
    expect(registerWithCursor(MCP, "/nonexistent-dir-xyz/mcp.json").status).toBe("absent");
  });
  it("merges alongside other servers, idempotently, and removes only ours", () => {
    const { file } = setup({ mcpServers: { other: { command: "x" } } });
    expect(registerWithCursor(MCP, file).status).toBe("registered");
    expect(registerWithCursor(MCP, file).status).toBe("already");
    const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(cfg.mcpServers.other).toEqual({ command: "x" });
    expect(cfg.mcpServers[MCP_SERVER_NAME]).toEqual({ command: "node", args: [MCP] });
    expect(unregisterFromCursor(file).status).toBe("removed");
    expect(JSON.parse(fs.readFileSync(file, "utf8")).mcpServers).toEqual({ other: { command: "x" } });
  });
  it("won't overwrite an unparseable config", () => {
    const { file } = setup();
    fs.writeFileSync(file, "{ nope");
    expect(registerWithCursor(MCP, file).status).toBe("manual");
    expect(fs.readFileSync(file, "utf8")).toBe("{ nope");
  });
});

describe("claude registration", () => {
  it("always loads the tools (otherwise Claude must search for them and in practice skips it)", () => {
    expect(JSON.parse(mcpServerJson("/p/mcp.mjs"))).toEqual({
      type: "stdio",
      command: "node",
      args: ["/p/mcp.mjs"],
      alwaysLoad: true,
    });
  });
  it("prints a copy-pasteable add-json command for the manual fallback", () => {
    expect(claudeAddCommand("/p/mcp.mjs")).toBe(
      `claude mcp add-json --scope user ${MCP_SERVER_NAME} '{"type":"stdio","command":"node","args":["/p/mcp.mjs"],"alwaysLoad":true}'`,
    );
  });
  it("survives a single quote in the path when quoted for the shell", () => {
    expect(claudeAddCommand("/Users/o'neil/mcp.mjs")).toContain("o'\\''neil");
  });
});
