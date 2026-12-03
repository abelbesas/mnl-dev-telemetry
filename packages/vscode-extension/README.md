# TeleMNL for VS Code

Logs which Jira ticket you're working on, so your timesheet can draft itself.
This extension handles setup and shows your current ticket in the status bar.
Works in VS Code and Cursor.

See the [spec](../../docs/devpulse-mvp-brief.md) for how the pieces fit together.

## What it does

- **Enable** — one command sets up the whole machine: global git hooks, Claude
  Code hooks, and the MCP server for Claude Code and Cursor (when they're
  installed). You sign in once in the browser. No repo is ever modified.
- **Status bar** — shows the ticket from your branch name (`TEX-123-add-widget`
  becomes `TEX-123`). Click it to open the ticket on the dashboard. The tooltip
  shows the dashboard URL, token label, last event sent and Claude Code status.
- **Branch hint** — if the branch has no issue key, the status bar says so.
  Time then groups by repo and branch instead of by ticket.
- **Heartbeats** — while you're editing, it pings every 5 minutes, so a session
  starts when you start working, not at your first commit. It stops after 5
  minutes without an edit, so an editor left open overnight logs nothing.
- **Commands** (`TeleMNL:` in the command palette) — Enable, Show status,
  Open dashboard, Open current task, Uninstall.

## What it doesn't do

- It doesn't read your code, diffs, file paths or prompts. Events carry metadata
  only: repo name, branch, issue key, timestamps and diff counts. Edits are used
  to reset an idle timer and nothing else.
- On its own, the extension only sends heartbeats (repo name, branch, timestamp).
  Commits, pushes and branch switches come from the global git hooks, and Claude
  Code activity comes from its hooks and the MCP server. All of those keep
  working if you disable the extension.
- It never holds Jira or Tempo credentials. Only the server does.

Your token is stored in `~/.devpulse/credentials` (mode 0600), written by the
same code as the `telemnl-setup` CLI.

## Settings

| Setting | Default |
|---|---|
| `mnlDevTelemetry.dashboardUrl` | `https://mnl-dev-telemetry-dashboard.vercel.app` |

## Install from a VSIX

```bash
code --install-extension mnl-dev-telemetry-vscode.vsix
```

Or: Extensions panel → `…` → **Install from VSIX…**. Same in Cursor.
Restart open Claude Code sessions after enabling so they pick up the hooks and MCP server.

## Develop

```bash
pnpm --filter mnl-dev-telemetry-vscode build     # dist/extension.js, dist/agent.js, dist/mcp.mjs
pnpm --filter mnl-dev-telemetry-vscode watch     # rebuild on change
pnpm --filter mnl-dev-telemetry-vscode test      # vitest (pure logic)
pnpm --filter mnl-dev-telemetry-vscode package   # → mnl-dev-telemetry-vscode.vsix
```

Open **this folder** (not the monorepo root) and press <kbd>F5</kbd> to launch an
Extension Development Host. `.vscode/launch.json` points `DEVPULSE_HOME` and
`GIT_CONFIG_GLOBAL` at `.devpulse-dev/` inside this package, so enabling in the
dev host never touches your real install or global git config. Set
`mnlDevTelemetry.dashboardUrl` to `http://localhost:3000` to test against a local
dashboard.
