# Agent Monitor

**Why use it:** when Claude Code runs several subagents in parallel, the terminal only shows a stream of text. It is hard to tell which agent is doing what, where one got stuck, or which change came from whom. Agent Monitor puts it on one screen inside VS Code: which agents are running, what each one is doing right now, which command failed, and which agent made which commit in which worktree. You keep control after handing work to AI, trust what it did based on evidence rather than guesswork, and find the cause quickly when something goes wrong, all without the monitor touching anything.

A read-only VS Code extension that shows what your **Claude Code CLI** sessions are doing: the lead agent and its
(nested) subagents, their tool calls and shell output, and how their work relates to your Git worktrees and commits.

You keep using Claude Code in the integrated terminal as usual. Agent Monitor only *reads* the session logs Claude Code
already writes on your machine and runs a few read-only `git` queries. It never starts, stops or talks to an agent.

- Desktop VS Code `^1.90.0` on **Linux** and **Windows** (one VSIX for both, no native dependencies).
- Works without the official Claude Code VS Code extension.
- No network access, no telemetry, no accounts, no API keys.

> **Install:** see [INSTALL.md](INSTALL.md) for Linux and Windows commands.

## 5-minute quick start

### 1. Install the VSIX

Either in VS Code: **Extensions** view → `…` menu → **Install from VSIX…** → pick `agent-monitor-0.1.0.vsix`,
or from a terminal:

```sh
code --install-extension agent-monitor-0.1.0.vsix
```

Check the file against the published SHA-256 checksum (`agent-monitor-0.1.0.vsix.sha256`) before installing:
`sha256sum agent-monitor-0.1.0.vsix` (Linux) or `Get-FileHash agent-monitor-0.1.0.vsix -Algorithm SHA256` (PowerShell).

An **Agent Monitor** icon appears in the Activity Bar.

### 2. Try Mock Mode (no Claude Code needed)

1. Click the Agent Monitor icon → **Open Mock Scenario** (or run *Agent Monitor: Open Mock Scenario* from the
   Command Palette).
2. Pick a scenario, e.g. *Parallel agents + worktrees*. The dashboard opens and the synthetic session replays:
   agents appear, tool calls complete, commits land.
3. Use **Play / Pause / Step / Reset** and **1x / 2x / 4x** in the dashboard's replay bar; switch scenarios from its
   drop-down. Click an agent in the sidebar to focus it in the dashboard.

Mock data is entirely synthetic and clearly labelled "Mock". Mock Mode never reads your Claude logs, never runs `git`
and works in untrusted workspaces.

| Scenario | What it shows |
|---|---|
| Parallel agents + worktrees | 3 parallel subagents, a nested subagent, 2 linked worktrees, a failed agent, verified and unattributed commits, a background command with no output |
| Merge, detached HEAD, deleted worktree | divergent branches, a merge commit, a detached worktree, a prunable (deleted) worktree |
| Robustness & hostile output | partial/duplicate/malformed log lines, an agent with an unknown parent, HTML/ANSI/secret-like output rendered safely |
| Windows paths | `C:\…` paths, PowerShell tool calls, CRLF output |
| Empty / no repository | empty and degraded states |

### 3. Live Mode

1. Open the folder (Git repository) you work in. The workspace must be **trusted**.
2. Start Claude Code in the integrated terminal as you normally do (`claude`).
3. In the Agent Monitor view click **Select Live Session**. You get the sessions whose working directory is inside
   one of your workspace folders, newest first (title, last change, cwd, short id). Pick one.
4. The sidebar shows the agent tree; **Open Dashboard** shows details, the activity timeline, terminal output and the
   Git graph. The view refreshes as Claude Code appends to its logs (file watching + polling) and re-reads Git every
   few seconds and after Git commands. **Refresh** forces both.

Settings (`File → Preferences → Settings → Agent Monitor`):

| Setting | Default | Meaning |
|---|---|---|
| `agentMonitor.claudeConfigDir` | empty | Claude Code config dir. Empty = `CLAUDE_CONFIG_DIR`, else `~/.claude`. Applies to the next *Select Live Session*. |
| `agentMonitor.commitLimit` | 100 | Commits shown in the graph (10–2000). |
| `agentMonitor.pollIntervalMs` | 1500 | Fallback polling interval for session logs (≥ 500). Changing it reopens the live session. |

## Windows notes

- Run the **native** Claude Code CLI in PowerShell or cmd inside VS Code's integrated terminal. WSL, Remote-SSH and
  Dev Containers are not supported in 0.1.0.
- Logs are read from `%USERPROFILE%\.claude` (or `CLAUDE_CONFIG_DIR`, or the `agentMonitor.claudeConfigDir` setting).
- `git.exe` must be on `PATH` (Git for Windows). Without it the Git panel shows "Git is not available"; the agent
  views still work.
- Company policy may block installing VSIX files (e.g. an `extensions.allowed` policy). Check with your administrator
  before relying on *Install from VSIX…*.
- Path comparisons are case-insensitive and accept both `\` and `/` (Git prints `C:/…`).

## Privacy and safety

- **Local only.** No network requests, telemetry, analytics, CDN assets or LLM/API calls. Nothing leaves your machine.
- **Read-only.** Agent Monitor never writes to Claude Code's files, settings or hooks, never sends input to a terminal,
  and runs only read-only Git commands (`rev-parse`, `worktree list`, `log`, `show --stat`) with `GIT_OPTIONAL_LOCKS=0`,
  no shell, and fixed arguments. No checkout/commit/merge/push/fetch, no worktree changes.
- **Scoped.** Only sessions whose working directory belongs to your open workspace folders are listed, and only the
  session you pick is read. Live Mode is disabled in untrusted workspaces.
- **Untrusted text.** Log and terminal content is treated as untrusted: ANSI/control sequences are stripped, common
  secret formats are masked (best effort, not a secret scanner), text is rendered as plain text in a webview with a
  strict Content-Security-Policy, and every message from the webview is validated.
- Error messages name the source (path and error code), never log contents.
- Uninstalling removes the extension only; Claude Code and Git settings are untouched.

## Limitations (see `docs/VALIDATION.md`)

- Based on Claude Code's **local log format**, observed with CLI 2.1.322–2.1.333 on Linux. The format is not a public
  API and may change; unknown record types are counted and ignored. Windows runtime behaviour is unit-tested but not
  yet verified on a real Windows machine.
- **Status is evidence-based.** An agent is *completed* only when its metadata says so, *failed* only when the Agent
  tool result is an error. Everything else (including agents still running) is **unknown** — there is no guessing from
  recency. Mid-run failure/cancellation of a subagent has not been observed yet.
- **Agent ↔ commit** links come only from a commit hash printed in that agent's own `git commit` output that exists in
  the repository ("verified"). Commits without such evidence stay unattributed; branch names or timing never
  attribute a commit. Quiet commits (`git commit -q`) therefore show as unknown.
- **Agent ↔ worktree** links come from the agent's working directory; the `gitBranch` field in subagent logs is
  stale for worktree agents and is not used.
- **Terminal output** is what Claude Code recorded in the transcript. Exit codes are shown only when the log contains
  them ("Not recorded" otherwise); stdout/stderr are split only when the log does. Output of background commands lives
  in a separate file that is not read. The raw integrated-terminal stream is not captured.
- Agents whose launching call cannot be found are shown under **Unresolved parent**, never guessed.
- The Git graph shows the latest `commitLimit` commits; older history is cut off (marked as truncated).
- Desktop VS Code only; Remote/WSL/Codespaces/virtual workspaces are not supported.

## Development

```sh
npm ci
npm run build        # dist/extension.js + dist/webview.js/.css
npm test             # vitest (unit, mock replay, git temp repos, integration)
npm run typecheck
node scripts/mock-models.mjs   # writes preview/models/*.json from the real pipeline (mock only)
npm run package      # production build + agent-monitor-0.1.0.vsix
```

Press <kbd>F5</kbd> ("Run Agent Monitor") to start an Extension Development Host. Tests and Mock Mode never run
Claude Code and never touch real logs.

## Release / upgrade

1. Bump `version` in `package.json`, add a `CHANGELOG.md` entry, `npm test`, `npm run package`.
2. Create the checksum: `sha256sum agent-monitor-<version>.vsix > agent-monitor-<version>.vsix.sha256`.
3. Install the new VSIX over the old one (*Install from VSIX…* replaces it) and reload the window. Keep the previous
   VSIX and checksum for rollback (install the older VSIX the same way).

## License

[MIT](LICENSE)
