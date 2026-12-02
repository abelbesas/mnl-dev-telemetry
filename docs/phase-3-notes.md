# Phase 3 — MCP server + Claude Code hooks (notes)

Local Claude Code / Cursor sessions now report to the same ingestion API as the
git hooks. Cloud-only Claude Code sessions are **out of scope** (they run on a
remote VM with none of this installed).

## What shipped

- `packages/mcp-server` (`@mnl-dev-telemetry/mcp`) — stdio MCP server, five tools,
  bundled to one self-contained `dist/mcp.mjs`.
- Claude Code hooks (`SessionStart`, `SessionEnd`, `Stop`) written into
  `~/.claude/settings.json` by the setup CLI; handled by `agent.js cc <Event>`.
- Setup CLI: `install` is now idempotent for the new pieces (existing installs
  upgrade by re-running it — no uninstall), `status` reports them, `uninstall`
  removes only our entries.
- Dashboard: `GET /api/agent/my-tasks`, `POST /api/agent/tickets`, new
  `ticket_drafts` table (migration `0006`).
- Shared: `agent-api.ts` schemas, `IngestClient.getMyTasks/createTicketDraft`,
  `summary` on `tool_call` metadata, `trigger` on session metadata.
- `docs/devpulse-mvp-brief.md` §4.3/§4.4 rewritten (see "Docs that were stale").

## Decisions worth knowing

| Decision | Why |
|---|---|
| MCP SDK **v2** (`@modelcontextprotocol/server` 2.4.0, `serveStdio`) | Current stable line; v1 is maintenance-only until ~Jan 2027. |
| Tool-argument schemas in `mcp-server` use **zod 4**; `shared` stays on zod 3 | The SDK needs schemas that convert to JSON Schema (zod 4 / Standard Schema). This bends "schemas live only in shared": only the tool-arg surface is local, it imports shared constants (`ISSUE_KEY_REGEX`, length caps), and every outgoing payload is still parsed by the shared schemas inside `IngestClient`. Moving `shared` to zod 4 would clear this; it touches every package. |
| `log_context` = `tool_call` event with `metadata.summary` | No new event type, so no `event_type` enum migration, and the stitcher already treats `source: mcp` as an AI signal. |
| Hooks are `command` hooks calling the existing `agent.js` | `SessionStart` doesn't allow `http` hooks; reuses the spool-first path. |
| `Stop` → throttled heartbeat, **not** a session end | `Stop` fires every turn. The original brief paired it with `SessionEnd` incorrectly. |
| No `PostToolUse` hook | A process spawn per tool call; the per-turn heartbeat is enough to hold the 45-min gap. |
| MCP registered via `claude mcp add --scope user`, not by editing `~/.claude.json` | The docs say Claude Code owns that file. Fallback: print the command. Cursor's `~/.cursor/mcp.json` is merged directly. |
| One send path (`emit.ts`) for git hooks' siblings, cc hooks and MCP | Spool/timeout/idempotency semantics live in one place. |
| OpenTelemetry export not used | Targets OTLP not our API, carries `user.email` by default, opt-in flags export prompts. Phase 8 candidate behind a filtering collector. |

## Privacy (spec §2) — how it's enforced

- The cc hook reads only `cwd`, `source`, `reason` from stdin; `transcript_path`
  and message fields are never read. Tested.
- `cwd` is reduced to a repo basename; non-git directories emit nothing.
- `log_context` / `create_ticket` text passes a tripwire (rejects code fences and
  file paths). It is a tripwire, not a classifier. The server `instructions` tell
  the agent what a safe summary looks like.
- `get_my_tasks` filters on the token's `user_id` and the user's current local day
  in the query itself.
- `create_ticket` can only insert a `draft`; nothing reaches Jira.

## Verification status — be precise

**Verified**
- `pnpm typecheck` (8 tasks) and `pnpm build` pass.
- Unit/integration: shared 37, setup-cli 52, mcp-server 8, vscode-extension 84, all passing.
- Built `mcp.mjs` over real stdio against a fake API: `tools/list`, `task_start`
  (bearer token + event shape), `get_my_tasks`.
- Sandboxed end to end (throwaway `HOME`): `install` → idempotent re-`install` →
  real `agent.js cc …` hooks → events at a fake server → server-down spool (exit 0) →
  `uninstall` restores the original `settings.json` byte-for-byte. Found and fixed
  a bug there (branch was null in repos with no commits).

**Not verified — do these before relying on it**
1. **A real Claude Code session.** Nothing here has run inside Claude Code itself
   (the `claude` binary was not on PATH where this was built). Checklist M1–M10 in
   `docs/testing.md`. Specifically unconfirmed: that `claude mcp add … -- node <path>`
   works as written, that user-scope `settings.json` hooks fire with these matchers,
   and `CLAUDE_CONFIG_DIR` being honoured for the settings path.
2. **MCP Inspector** — not run (it downloads a package; run it yourself, command in
   `docs/testing.md`).
3. **Migration `0006` is generated but NOT applied**, and the two DB-backed tests in
   `apps/dashboard/test/agent-api.test.ts` skip until it is. The route handlers have
   therefore not been exercised against a database. `apps/dashboard/.env` points at a
   hosted Neon DB, so applying it is your call (`pnpm db:migrate`).
4. **SessionEnd delivery on real exit** — the docs don't say whether work can finish
   after an interactive session exits. The hook has a 5s timeout and a 1.2s network
   budget and spools on failure, so a lost send is recovered by the next hook/commit,
   not lost — but the live behaviour is unobserved.

## Known limitations / follow-ups

- **Spool race (pre-existing, now more reachable):** two processes can read/write
  `spool.json` at once (e.g. a cc hook and a commit). Events are idempotent by
  `event_uuid`, but a concurrent write could drop a spooled event. Add a lock or
  per-event spool files if it shows up.
- `log_context` summaries are stored but **not yet merged into worklog draft
  descriptions** (that's the rollup, Phase 5 territory). `ticket_drafts` has no
  approval UI or Jira push yet either.
- `session_end` also fires on `/clear` and `/resume`; the stitcher closes a session
  on any `session_end`. The paired `session_start` reopens it immediately, so
  reported time is unaffected, but it inflates session counts slightly.
- Very long single turns (>45 min with no `Stop`) could still split a session; this
  is where `PostToolUse` would earn its keep.
- The VS Code extension bundles `mcp.mjs` and passes `mcpSourcePath`, but its setup
  UI/status bar don't surface the MCP/Claude-hook state yet (only `getStatus()`
  carries it).

## Docs that were stale (fixed in `docs/devpulse-mvp-brief.md`)

1. `SessionEnd`/`Stop` pairing — `Stop` is per turn.
2. No mention of the 1.5s SessionEnd budget / non-blocking behaviour.
3. `SessionStart` fires on resume/clear/fork/compact, not just "begin".
4. MCP config location — `~/.claude.json` via the CLI, not hand-edited.
5. MCP SDK is v2 with a package split and zod 4; OTel export now exists as an
   alternative (rejected above).
