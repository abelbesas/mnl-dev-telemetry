import { randomUUID } from "node:crypto";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { IngestClient } from "@mnl-dev-telemetry/shared";
import {
  enqueueEvents,
  flushPending,
  mnlDevTelemetryPaths,
  readCredentials,
  repoContext,
  spawnBackgroundFlush,
} from "@mnl-dev-telemetry/setup";
import { createServer, type McpDeps } from "./server";

/**
 * stdio entry point (`node ~/.devpulse/mcp.mjs`). stdout is the JSON-RPC
 * channel: NOTHING here may write to it — diagnostics go to stderr only.
 * Credentials are re-read on every call, so logging in while an editor is open
 * takes effect without a restart.
 */

const paths = mnlDevTelemetryPaths();

const deps: McpDeps = {
  // Spool-first, like the hooks: the dashboard can take 2-3s to answer, and a
  // tool call that waits on it makes Claude stall. The event is durable the
  // moment it's spooled; a detached `agent.js flush` delivers it.
  emit: async (events) => {
    const { loggedIn } = await enqueueEvents(events, { paths });
    if (loggedIn && !spawnBackgroundFlush(paths)) {
      await flushPending({ paths }); // agent not installed: deliver in-process
    }
    return { loggedIn, sent: false };
  },
  client: () => {
    const creds = readCredentials(paths.credentials);
    return creds
      ? new IngestClient({ baseUrl: creds.baseUrl, token: creds.token, timeoutMs: 15_000 })
      : null;
  },
  repoContext: () => repoContext(process.cwd()),
  uuid: () => randomUUID(),
  now: () => new Date(),
};

serveStdio(() => createServer(deps));
