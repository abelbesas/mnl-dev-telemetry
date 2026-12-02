import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

/**
 * Real-process smoke test of the BUILT bundle over stdio — the closest thing to
 * what Claude Code does. A fake ingestion server stands in for the dashboard, so
 * this proves bundle → IngestClient → HTTP end to end. Skips when `pnpm build`
 * hasn't produced dist/mcp.mjs.
 */

const bundle = path.resolve(__dirname, "../dist/mcp.mjs");
const have = fs.existsSync(bundle);

describe.skipIf(!have)("built mcp.mjs over stdio", () => {
  const received: Array<{ path: string; auth: string | undefined; body: unknown }> = [];
  let srv: http.Server;
  let home: string;
  let port = 0;

  beforeAll(async () => {
    srv = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        received.push({
          path: req.url ?? "",
          auth: req.headers.authorization,
          body: raw ? JSON.parse(raw) : null,
        });
        res.setHeader("content-type", "application/json");
        if (req.url === "/api/ingest/events") {
          const n = (JSON.parse(raw).events as unknown[]).length;
          res.end(JSON.stringify({ inserted: n, skipped: 0, skipped_uuids: [] }));
        } else {
          res.end(JSON.stringify({ date: "2026-12-02", drafts: [], recent_issue_keys: ["ABC-7"] }));
        }
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    port = (srv.address() as { port: number }).port;
    home = fs.mkdtempSync(path.join(os.tmpdir(), "mnl-mcp-"));
    fs.writeFileSync(
      path.join(home, "credentials"),
      JSON.stringify({ baseUrl: `http://127.0.0.1:${port}`, token: "dp_test_token" }),
    );
  });
  afterAll(() => {
    srv.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("lists tools, sends events with the bearer token, reads own tasks", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [bundle],
      env: { ...process.env, DEVPULSE_HOME: home } as Record<string, string>,
      cwd: path.resolve(__dirname, ".."),
    });
    const client = new Client({ name: "smoke", version: "1.0.0" });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(5);

      const r = await client.callTool({ name: "task_start", arguments: { issue_key: "ABC-42" } });
      expect(r.isError).toBeFalsy();
      const post = received.find((x) => x.path === "/api/ingest/events");
      expect(post?.auth).toBe("Bearer dp_test_token");
      expect(post?.body).toMatchObject({
        events: [{ type: "task_start", source: "mcp", issue_key: "ABC-42" }],
      });

      const mine = await client.callTool({ name: "get_my_tasks", arguments: {} });
      const t = (mine.content as Array<{ text: string }>)[0]!.text;
      expect(JSON.parse(t).recent_issue_keys).toEqual(["ABC-7"]);
    } finally {
      await client.close();
    }
  }, 20_000);
});
