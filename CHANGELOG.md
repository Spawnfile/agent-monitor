# Changelog

## 0.2.0

- **Several sessions on one screen**: Claude Code sessions running in the workspace are tracked on a board,
  including sessions in linked worktrees of the same repository. Each pane shows the agents, what each one runs
  now, a small agent tree and the session's latest commits. Add other sessions with **Track Session…**.
- **Arrange your own dashboard**: every section is a panel. Drag a tab to place it left, right, above or below
  another; resize, fold, maximize, close and add panels back; **Reset layout** restores the default. The layout
  is saved.
- **Panels per session**: add any panel for any tracked session, as many as you like, for example two agent
  graphs side by side. Each tab shows the session's number and title.
- **Agent graph and inspector**: the lead agent, its subagents, their terminal runs and the commits they made,
  updated live. Select a node to see the task its parent gave it, the run that made a commit, output and exit
  code.
- **Customize view**: show or hide panels and details (agent ids, model, timestamps, error counts, worktree
  paths) and choose which worktrees are listed. Stored in the `claudeAgentLens.view` setting.
- **Worktrees this session committed to**: by default only worktrees with a commit from the session are listed,
  instead of every worktree of the repository.
- **Quiet commits**: `git commit -q` is attributed when the same `&&` chain prints the new hash with
  `git rev-parse HEAD` or `git log -1`.
- **New look**: graphite base from the icon with two accents, blue for running and selected, amber for
  waiting; red stays for errors. Worktrees no longer get one colour each.
- `claudeAgentLens.autoFollow` now tracks sessions instead of switching between them.

## 0.1.2

- **Sessions in the sidebar**: running Claude Code sessions (from `~/.claude/sessions`, live processes only) are
  listed with their `claude --resume` name (`/rename` name, AI title or first prompt), busy/idle status and short name,
  grouped as running here / running in other folders / recent. Click to open; the open session is shown at the top of
  the agent tree, and the back button returns to the list. "Select Live Session" uses the same grouped list.
- **Auto-follow** (`claudeAgentLens.autoFollow`, on by default): shows the newest session of the workspace without a
  manual pick and switches to sessions started later, e.g. `claude` in another terminal. A manual pick pins a session.
- **At a glance** strip on the dashboard: agent status counts, what unfinished agents are doing now, worktrees with
  commits ahead of main, latest commit.
- **Readable worktrees**: colour-coded worktree pills everywhere (agent rows, worktree list, commits); generated names
  like `worktree-agent-a4cffdc7…` are shortened to `agent-a4cffdc`.
- **Worktrees affected** strip above the commit graph, plus per-commit worktree markers.
- Fix: an open dropdown (scenario, filters) no longer closes when the view updates; the search box, "Session info",
  pressed buttons and text selections also survive live updates.

## 0.1.1

- Shorter Marketplace README with badges, quick links and a note on Git worktree workflows.
- Repository renamed to `Spawnfile/claude-agent-lens`; links updated.

## 0.1.0 — 2026-12-01

First Marketplace release (MVP) as **Claude Agent Lens** (developed under the working name "Agent Monitor";
command, view and setting ids use the `claudeAgentLens.*` prefix).

- **Agent tree** in the Activity Bar: lead agent, subagents and nested subagents built only from launch evidence;
  agents without a provable parent are grouped under "Unresolved parent". Evidence-based status
  (completed / failed / unknown), worktree badge, mode badge (Live / Mock) and an open-agent count.
- **Dashboard** webview: session overview, agent details, activity timeline with paired tool calls/results,
  transcript-backed terminal output (truncation, background and "not recorded" markers), Git worktrees and commit graph
  with verified agent → commit attribution.
- **Live Mode**: discovers Claude Code CLI sessions for the open workspace folders (matched by the `cwd` recorded in the
  log), tails session and subagent logs incrementally (file watching + polling), refreshes Git periodically and after
  Git commands. Disabled in untrusted workspaces.
- **Mock Mode**: five synthetic, deterministic scenarios with Play / Pause / Step / Reset and 1x/2x/4x replay through
  the same parser, state and correlation code as Live Mode. No disk, Git or network access.
- Linux and Windows path handling (drive letters, case, `\` vs `/`, CRLF).
- Privacy: local-only, read-only, no telemetry; strict webview CSP, message validation, ANSI stripping and best-effort
  secret masking.
