# Backlog

Picked up after 0.2 (multi-session board, customizable view, scoped worktrees, monochrome theme) ships.

## 1. CPU and RAM usage per machine, session and agent

Goal: see how much of the machine each tracked session uses, as a bar per session, with a breakdown below
it (lead agent, subagents, the shells and MCP servers they started).

- Machine level: total CPU % and RAM used / total, shown above the board.
- Session level: CPU % and RAM of each running Claude Code process tree, as a share of the machine
  ("session A 12% CPU, 1.4 GB").
- Agent level: share of a session taken by the lead and by each subagent.

Research first:
- Permissions. Does reading process CPU/RAM need user consent or an OS permission on Linux, Windows and
  macOS when the processes belong to the same user? Is a consent prompt or a setting (off by default?) still
  the right call for a "read-only, local" extension? Marketplace policy?
- Data sources without native deps (Windows target): /proc on Linux, `ps` on macOS, PowerShell
  `Get-CimInstance Win32_Process` / `Get-Counter` on Windows; or a pure-JS package. Sampling cost and interval.
- Mapping a process to a session: the Claude Code PID per session (`~/.claude` running-session records,
  already used for "running" detection) and its child tree.
- Granularity limit: subagents run inside the lead's Node process, so the OS cannot split their CPU/RAM.
  Only child processes (Bash tool shells, background tasks, MCP servers) can be attributed to the agent that
  started them. Decide how to show the in-process part honestly ("shared by lead and subagents").

## 2. Context usage per lead agent and subagent

Goal: show how full each agent's context window is (tokens used / window size), for the lead and every
subagent, on the board pane and in the agent tree.

- Source: `usage` on assistant records in each transcript (input, cache read, cache creation, output tokens).
- Window size per model; compaction events reset the count.
- Display: a thin bar per agent plus the number on hover; follows the 0.2 colour rules (graphite base, signal and attention accents).

## 3. Commits made with `git commit -q`

A quiet commit prints no `[branch sha]` line, so no claim exists and the commit stays unattributed
(seen in the mock run of `git add docs && git commit -q …`). Find evidence that still holds: e.g. the
HEAD of the run's cwd worktree before/after the run (`git rev-parse HEAD` is not in the transcript), or a
later `git log`/`git rev-parse` output by the same agent. Never attribute by commit subject alone.
