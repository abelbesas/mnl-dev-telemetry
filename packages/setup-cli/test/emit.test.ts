import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { IngestEvent } from "@mnl-dev-telemetry/shared";
import { emitEvents, enqueueEvents, flushPending } from "../src/emit";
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

describe("emitEvents under concurrency (the spool race)", () => {
  const mk = () => mnlDevTelemetryPaths(fs.mkdtempSync(path.join(os.tmpdir(), "mnl-race-")));
  const creds = { baseUrl: "http://x", token: "dp_t" };

  it("loses nothing when many processes fail to send at once", async () => {
    const p = mk();
    const offline = async () => { throw new Error("offline"); };
    await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        emitEvents([ev(100 + i)], { paths: p, credentials: creds, send: offline }),
      ),
    );
    const spooled = readSpool(p.spool).map((e) => e.event_uuid).sort();
    expect(spooled).toEqual(Array.from({ length: 25 }, (_, i) => ev(100 + i).event_uuid).sort());
    expect(fs.readdirSync(p.home).filter((f) => f.startsWith("spool-inflight-"))).toEqual([]);
  });

  it("recovers a batch orphaned by a process that died mid-send", async () => {
    const p = mk();
    fs.mkdirSync(p.home, { recursive: true });
    const orphan = path.join(p.home, "spool-inflight-99999-1.json");
    fs.writeFileSync(orphan, JSON.stringify([ev(7)]));
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(orphan, old, old);

    const sent: IngestEvent[][] = [];
    await emitEvents([ev(8)], { paths: p, credentials: creds, send: async (e) => { sent.push(e); } });
    expect(sent[0]!.map((e) => e.event_uuid)).toEqual([ev(7).event_uuid, ev(8).event_uuid]);
    expect(fs.existsSync(orphan)).toBe(false);
  });

  it("leaves a fresh in-flight batch alone (another process is still sending it)", async () => {
    const p = mk();
    fs.mkdirSync(p.home, { recursive: true });
    const live = path.join(p.home, "spool-inflight-99999-2.json");
    fs.writeFileSync(live, JSON.stringify([ev(9)]));
    const sent: IngestEvent[][] = [];
    await emitEvents([ev(10)], { paths: p, credentials: creds, send: async (e) => { sent.push(e); } });
    expect(sent[0]!.map((e) => e.event_uuid)).toEqual([ev(10).event_uuid]);
    expect(fs.existsSync(live)).toBe(true);
  });

  it("doesn't resend or duplicate across a failed-then-successful run", async () => {
    const p = mk();
    await emitEvents([ev(20)], { paths: p, credentials: creds, send: async () => { throw new Error("x"); } });
    const sent: IngestEvent[][] = [];
    await emitEvents([], { paths: p, credentials: creds, send: async (e) => { sent.push(e); } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toHaveLength(1);
    expect(readSpool(p.spool)).toEqual([]);
  });
});

describe("enqueueEvents + flushPending (hooks never wait on the network)", () => {
  const mk = () => mnlDevTelemetryPaths(fs.mkdtempSync(path.join(os.tmpdir(), "mnl-enq-")));
  const creds = { baseUrl: "http://x", token: "dp_t" };

  it("is a no-op when logged out", async () => {
    const p = mk();
    expect(await enqueueEvents([ev(1)], { paths: p, credentials: null })).toEqual({ loggedIn: false });
    expect(readSpool(p.spool)).toEqual([]);
  });

  it("records durably without any network, preserving order and de-duplicating", async () => {
    const p = mk();
    await enqueueEvents([ev(1)], { paths: p, credentials: creds });
    await enqueueEvents([ev(2), ev(1)], { paths: p, credentials: creds });
    expect(readSpool(p.spool).map((e) => e.event_uuid)).toEqual([ev(1).event_uuid, ev(2).event_uuid]);
  });

  it("many concurrent enqueues lose nothing", async () => {
    const p = mk();
    await Promise.all(
      Array.from({ length: 30 }, (_, i) => enqueueEvents([ev(200 + i)], { paths: p, credentials: creds })),
    );
    expect(readSpool(p.spool)).toHaveLength(30);
  });

  it("a flush delivers what was enqueued and empties the spool", async () => {
    const p = mk();
    await enqueueEvents([ev(1), ev(2)], { paths: p, credentials: creds });
    const sent: IngestEvent[][] = [];
    const r = await flushPending({ paths: p, credentials: creds, send: async (e) => { sent.push(e); } });
    expect(r.sent).toBe(true);
    expect(sent[0]).toHaveLength(2);
    expect(readSpool(p.spool)).toEqual([]);
  });

  it("a slow server doesn't lose events: the next flush re-sends and the server dedupes", async () => {
    const p = mk();
    await enqueueEvents([ev(1)], { paths: p, credentials: creds });
    const slow = async () => { throw new Error("timeout (server actually inserted it)"); };
    expect((await flushPending({ paths: p, credentials: creds, send: slow })).sent).toBe(false);
    expect(readSpool(p.spool)).toHaveLength(1); // kept for retry
  });
});
