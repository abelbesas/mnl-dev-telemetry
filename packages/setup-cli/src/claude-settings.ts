import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Non-destructive management of the Claude Code hook entries in the user-level
 * `~/.claude/settings.json` (spec §4.4). User-scope hooks apply to every Claude
 * Code session on the machine and MERGE with project/local hooks rather than
 * replacing them (https://code.claude.com/docs/en/hooks, verified 2026-12-02).
 *
 * Rules that make this safe to run repeatedly and to reverse:
 *  - We only ever add/remove handlers we own, recognised by their command line
 *    (`node "<…>/agent.js" cc <Event>`). Every other key and hook is preserved.
 *  - Install = remove-ours-then-add-ours, so re-running refreshes a stale path
 *    and never duplicates.
 *  - A settings file we cannot parse is never rewritten.
 */

type Json = Record<string, unknown>;

interface Handler {
  type?: string;
  command?: string;
  timeout?: number;
  [k: string]: unknown;
}
interface MatcherGroup {
  matcher?: string;
  hooks?: Handler[];
  [k: string]: unknown;
}

interface OwnedHook {
  event: "SessionStart" | "SessionEnd" | "Stop";
  matcher?: string;
  /** Seconds. SessionEnd's budget is only 1.5s by default; a per-hook timeout raises it. */
  timeout: number;
}

/**
 * SessionStart includes `compact` so the tracking guidance is re-injected after
 * a compaction (the hook still records no event for it — see buildCcEvent).
 * SessionEnd/Stop take no matcher. Stop is per TURN — it is wired only for the
 * throttled heartbeat, never as a session boundary.
 */
export const OWNED_HOOKS: readonly OwnedHook[] = [
  { event: "SessionStart", matcher: "startup|resume|clear|fork|compact", timeout: 10 },
  { event: "SessionEnd", timeout: 5 },
  { event: "Stop", timeout: 5 },
];

const OURS = /agent\.js"? cc (SessionStart|SessionEnd|Stop)\b/;

function isOurs(h: Handler): boolean {
  return typeof h.command === "string" && OURS.test(h.command);
}

export function hookCommand(agentJs: string, event: string): string {
  return `node "${agentJs}" cc ${event}`;
}

function clone(settings: Json): Json {
  return JSON.parse(JSON.stringify(settings)) as Json;
}

/** Returns a copy of `settings` with all of OUR handlers removed. */
export function removeClaudeHooks(settings: Json): { settings: Json; changed: boolean } {
  const out = clone(settings);
  const hooks = out.hooks as Record<string, MatcherGroup[]> | undefined;
  if (!hooks || typeof hooks !== "object") return { settings: out, changed: false };

  let changed = false;
  for (const event of Object.keys(hooks)) {
    const groups = hooks[event];
    if (!Array.isArray(groups)) continue;
    const kept: MatcherGroup[] = [];
    for (const g of groups) {
      const handlers = Array.isArray(g.hooks) ? g.hooks : [];
      const remaining = handlers.filter((h) => !isOurs(h));
      if (remaining.length !== handlers.length) changed = true;
      if (remaining.length > 0) kept.push({ ...g, hooks: remaining });
      else if (handlers.length === 0) kept.push(g); // not ours: leave oddities alone
    }
    if (kept.length > 0) hooks[event] = kept;
    else delete hooks[event];
  }
  if (Object.keys(hooks).length === 0) delete out.hooks;
  return { settings: out, changed };
}

/** Returns a copy of `settings` with our handlers (re)installed. */
export function mergeClaudeHooks(
  settings: Json,
  agentJs: string,
): { settings: Json; changed: boolean } {
  const { settings: base } = removeClaudeHooks(settings);
  const out = clone(base);
  const hooks = ((out.hooks as Record<string, MatcherGroup[]> | undefined) ??=
    {});
  for (const h of OWNED_HOOKS) {
    const group: MatcherGroup = {
      ...(h.matcher ? { matcher: h.matcher } : {}),
      hooks: [
        {
          type: "command",
          command: hookCommand(agentJs, h.event),
          timeout: h.timeout,
        },
      ],
    };
    (hooks[h.event] ??= []).push(group);
  }
  return {
    settings: out,
    changed: JSON.stringify(out) !== JSON.stringify(settings),
  };
}

/** Which of our events are currently wired (for `status`). */
export function installedClaudeHooks(settings: Json): string[] {
  const hooks = settings.hooks as Record<string, MatcherGroup[]> | undefined;
  if (!hooks) return [];
  return OWNED_HOOKS.map((h) => h.event).filter((event) =>
    (hooks[event] ?? []).some((g) => (g.hooks ?? []).some(isOurs)),
  );
}

// --- file IO ---------------------------------------------------------------

export class ClaudeSettingsError extends Error {}

/** `$CLAUDE_CONFIG_DIR/settings.json` if set, else `~/.claude/settings.json`. */
export function claudeSettingsPath(): string {
  const dir = process.env.CLAUDE_CONFIG_DIR?.trim();
  return path.join(dir || path.join(os.homedir(), ".claude"), "settings.json");
}

/** Missing file → `{}`. Unparseable or non-object → throws (never overwritten). */
export function readClaudeSettings(file: string): Json {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return {};
  }
  if (raw.trim() === "") return {};
  try {
    const v = JSON.parse(raw) as unknown;
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Json;
  } catch {
    /* fall through */
  }
  throw new ClaudeSettingsError(
    `${file} is not valid JSON; leaving it untouched. Fix it, then re-run install.`,
  );
}

function writeAtomic(file: string, settings: Json): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.mnl-tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

/** Install/refresh our hooks. Backs the original up once, beside the file. */
export function installClaudeHooks(file: string, agentJs: string): boolean {
  const current = readClaudeSettings(file);
  const { settings, changed } = mergeClaudeHooks(current, agentJs);
  if (!changed) return false;
  const backup = `${file}.mnl-backup`;
  if (fs.existsSync(file) && !fs.existsSync(backup)) fs.copyFileSync(file, backup);
  writeAtomic(file, settings);
  return true;
}

/** Remove only our hooks. A file we cannot parse is left alone. */
export function uninstallClaudeHooks(file: string): boolean {
  if (!fs.existsSync(file)) return false;
  const { settings, changed } = removeClaudeHooks(readClaudeSettings(file));
  if (!changed) return false;
  writeAtomic(file, settings);
  return true;
}
