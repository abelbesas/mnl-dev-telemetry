import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { IngestEvent } from "@mnl-dev-telemetry/shared";
import { emitEvents } from "../src/emit";
import { mnlDevTelemetryPaths } from "../src/paths";
import { readSpool } from "../src/spool";

const ev = (n: number): IngestEvent => ({
  event_uuid: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  source: "cc_hook",
  ts: "2026-12-02T03:00:00.000Z",
  type: "heartbeat",
  metadata: {},
});

describe("emitEvents", () => {
  const paths = () =>
    mnlDevTelemetryPaths(fs.mkdtempSync(path.join(os.tmpdir(), "mnl-emit-")));
  const creds = { baseUrl: "http://x", token: "dp_t" };

  it("does nothing and spools nothing when logged out", async () => {
    const p = paths();
    const r = await emitEvents([ev(1)], { paths: p, credentials: null });
    expect(r.loggedIn).toBe(false);
    expect(readSpool(p.spool)).toEqual([]);
  });
  it("spools on failure and flushes the backlog with the next event", async () => {
    const p = paths();
    const fail = await emitEvents([ev(1)], {
      paths: p,
      credentials: creds,
      send: async () => { throw new Error("offline"); },
    });
    expect(fail.sent).toBe(false);
    expect(readSpool(p.spool)).toHaveLength(1);

    const sent: IngestEvent[][] = [];
    const ok = await emitEvents([ev(2)], {
      paths: p,
      credentials: creds,
      send: async (e) => { sent.push(e); },
    });
    expect(ok.sent).toBe(true);
    expect(sent[0]!.map((e) => e.event_uuid)).toEqual([ev(1).event_uuid, ev(2).event_uuid]);
    expect(readSpool(p.spool)).toEqual([]);
  });
});
