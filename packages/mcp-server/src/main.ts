import { randomUUID } from "node:crypto";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { IngestClient } from "@mnl-dev-telemetry/shared";
import {
  emitEvents,
  mnlDevTelemetryPaths,
  readCredentials,
  repoContext,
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
  emit: async (events) => {
    const r = await emitEvents(events, { timeoutMs: 2000, paths });
    return { loggedIn: r.loggedIn, sent: r.sent };
  },
  client: () => {
    const creds = readCredentials(paths.credentials);
    return creds
      ? new IngestClient({ baseUrl: creds.baseUrl, token: creds.token, timeoutMs: 5000 })
      : null;
  },
  repoContext: () => repoContext(process.cwd()),
  uuid: () => randomUUID(),
  now: () => new Date(),
};

serveStdio(() => createServer(deps));
