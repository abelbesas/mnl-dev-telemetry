/**
 * Public surface of `@mnl-dev-telemetry/setup` for in-process embedders.
 *
 * The CLI (`dist/cli.js`) remains the primary consumer, but Phase 6's VS Code
 * extension imports these directly and bundles them — deliberately reusing the
 * *tested* install/uninstall/status/device-auth logic rather than reimplementing
 * it or shelling out to `npx` (see docs/phase-6-extension-brief.md §4).
 *
 * Everything here is Node-only (fs, child_process) and must never import
 * `vscode` or any editor API.
 */

export {
  runInstall,
  runStatus,
  runUninstall,
  getStatus,
  type InstallOptions,
  type UninstallOptions,
  type MnlDevTelemetryStatus,
  type LastSend,
  type ClaudeHookBreadcrumb,
} from "./install";

export { deviceLogin, type DeviceLoginOptions } from "./device-auth";

export {
  readCredentials,
  writeCredentials,
  deleteCredentials,
  type Credentials,
} from "./credentials";

export { mnlDevTelemetryHome, mnlDevTelemetryPaths, type MnlDevTelemetryPaths } from "./paths";

export { getGlobalHooksPath } from "./git-config";

export { HOOK_NAMES } from "./hook-scripts";

export type { HookName } from "./event";

// Phase 3: shared with the MCP server so there is one spool-first send path.
export {
  emitEvents,
  enqueueEvents,
  flushPending,
  FLUSH_TIMEOUT_MS,
  type EmitOptions,
  type EmitResult,
} from "./emit";
export { spawnBackgroundFlush } from "./flush";
export { repoContext } from "./git";
