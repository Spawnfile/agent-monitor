# VALIDATION — Phase 0 evidence

Section and scenario references such as §7.4, FR-01 or M01 point to the internal design spec, which is not published in this repository.

Status values: **VERIFIED** (observed locally at runtime), **DOC** (official docs only, not observed), **UNVERIFIED** (not yet checked), **UNSUPPORTED** (checked, not available).
Evidence was collected read-only by scanning key names / value types of existing local logs. No log content is copied into this repository.

## Environment matrix

| Item | Dev PC (Linux) | Target PC (Windows, managed) |
|---|---|---|
| OS / CPU | Linux 7.0, x86_64 | UNVERIFIED |
| VS Code | 1.148.0 (x64) | UNVERIFIED (manifest minimum `^1.90.0`) |
| Extension runtime | VS Code bundled Node (≥ 20 for 1.90) | UNVERIFIED |
| Git | 2.53.0 | UNVERIFIED (`git.exe` must be on PATH) |
| Shell | bash | UNVERIFIED (Claude may use PowerShell tool) |
| Claude Code CLI | 2.1.322 (scan) / 2.1.333 (evidence run), run from integrated terminal | Run natively from terminal (user statement, 2026-12-01); WSL not in scope |
| VSIX install allowed | yes | **UNKNOWN** — IT policy (`extensions.allowed` / admin policy) must be checked before install |

## Claims

| # | Claim | Evidence | Version/Platform | Status | Impact | Next step |
|---|---|---|---|---|---|---|
| C1 | Session logs live in `<configDir>/projects/<encoded-cwd>/<sessionId>.jsonl` | 41 session files observed | CLI 2.1.322 / Linux | VERIFIED (Linux) | Discovery | Verify on Windows; do **not** rely on the dir-name encoding — match sessions by the `cwd` field inside records |
| C2 | Config dir = `CLAUDE_CONFIG_DIR` or `~/.claude` | Docs; Linux default observed | — | DOC + VERIFIED default | Log root | Setting `claudeAgentLens.claudeConfigDir` as override |
| C3 | Subagent transcripts: `<sessionId>/subagents/agent-<agentId>.jsonl` + `agent-<agentId>.meta.json` | 63 subagent files, 63 meta files | CLI 2.1.322 | VERIFIED | Agent tree | — |
| C4 | Meta keys: `agentType`, `description`, `toolUseId`, `spawnDepth`, optional `model`, `finished`, `isFork`, `isBuiltIn` | Key inventory of meta files | CLI 2.1.322 | VERIFIED | Agent details | Unknown keys ignored |
| C5 | Parent link: `meta.toolUseId` equals the `id` of an `Agent` `tool_use` block in the parent transcript | 62/63 found in main transcript, 1/63 inside another subagent transcript | CLI 2.1.322 | VERIFIED | Parent–child edges built from evidence only | Missing match → unresolved parent node |
| C6 | Nested subagents (depth > 1) | Evidence run 2026-12-01: a subagent spawned a nested subagent. Nested transcript is flat in the same `<sessionId>/subagents/` dir; its meta has `spawnDepth: 2`, `parentAgentId: "<parent agentId>"`, and `toolUseId` = the `Agent` tool_use id inside the **parent subagent's** transcript | CLI 2.1.333 / Linux | VERIFIED | Recursive tree | Prefer `meta.parentAgentId` (only present at depth ≥ 2), fall back to toolUseId lookup across all transcripts; fixture `fixtures/sessions/real-derived` |
| C7 | Records carry `type`, `uuid`, `parentUuid`, `timestamp`, `sessionId`, `cwd`, `gitBranch`, `version`; subagent records add `agentId`, `isSidechain` | Key inventory | CLI 2.1.322 | VERIFIED | Normalization | ~20 other record types (`attachment`, `api-request`, …) are counted as ignored, never crash |
| C8 | Tool calls = `assistant` content blocks `{type:"tool_use", id, name, input}`; results = `user` content blocks `{type:"tool_result", tool_use_id, content, is_error?}` | 4516 tool_use / 4515 tool_result | CLI 2.1.322 | VERIFIED | Call/result pairing | Unpaired call → "no result yet", never "complete" |
| C9 | Tool names seen: `Bash`, `Read`, `Write`, `Edit`, `Agent`, `Glob`, `WebFetch`, `WebSearch`, `Skill`, `SendMessage`, `Monitor`, `TaskStop`, `mcp__*` … | Name inventory | CLI 2.1.322 | VERIFIED | Categories | `Task` (older name) and `PowerShell` (Windows) handled as aliases — **not observed locally** |
| C10 | Shell result shape varies: lead transcript `toolUseResult` object {`stdout`,`stderr`,`interrupted`,`isImage`,`noOutputExpected`, opt. `backgroundTaskId`}; **subagent** transcript: success → no `toolUseResult` (stdout only in tool_result content), failure → `toolUseResult` string `"Error: Exit code N…"`; background → text `"Command running in background with ID: …"`, completion only via later `queued_command`/`queue-operation` task-notification, output only in .output file | Shape inventory + evidence run | CLI 2.1.322–2.1.333 | VERIFIED | Terminal tab: stdout/stderr split only when the object form exists; exit code only from the error string; background output shown as "in output file (not read)" | — |
| C11 | Exit code of shell commands | No exit-code field observed | CLI 2.1.322 | UNSUPPORTED | Exit code shown as "Not recorded" | Re-check on new CLI versions |
| C12 | Agent tool result has `agentId`, `status` (`async_launched`, `completed` seen), `outputFile`, `isAsync` | Shape inventory (2.1.322). 2026-12-01 foreground runs: `toolUseResult` = `{status:"completed", prompt, agentId, agentType, handback, handbackReport{text,toolUseId}, toolsUsed[], content[], resolvedModel, totalDurationMs, totalTokens, totalToolUseCount, usage, toolStats{…}, canContinueAgent}` + `worktreePath`, `worktreeBranch` when a worktree was kept. Only on the tool_result in the **main** transcript — the same Agent result inside a subagent transcript (nested case) has no `toolUseResult` | CLI 2.1.322, 2.1.333 | VERIFIED | Status evidence, second parent link | Treat `toolUseResult` as optional; `outputFile`/`isAsync` not present for foreground agents |
| C13 | Agent completion: `meta.finished === true` | 43 true / 20 absent (2.1.322); 2026-12-01: 5/5 completed foreground agents (incl. depth 2) had `finished: true` | CLI 2.1.322, 2.1.333 | VERIFIED (partial) | Completed vs Unknown | Absent → Unknown (no guessing from recency) |
| C14 | Failed / Cancelled agent status | 2026-12-01: invalid `subagent_type` → Agent tool_result `is_error: true`, `toolUseResult` is a **string** `"Error: Agent type '…' not found. …"`; no subagent file/meta is created. A subagent that itself hit a failing command still ended `status:"completed"`. Failed/cancelled *running* agent not observed | CLI 2.1.333 | VERIFIED (launch error only) | Status | Show Failed only from `is_error` on the Agent tool_result; mid-run failure / cancel still UNVERIFIED |
| C15 | Worktree isolation for subagents | 2026-12-01: Agent input `isolation:"worktree"` → worktree at `<repo>/.claude/worktrees/agent-<agentId>` on branch `worktree-agent-<agentId>`, `locked claude agent agent-<agentId> (pid …)` in porcelain while running. Subagent record `cwd` = worktree path, but `gitBranch` still `main` (stale). Meta: `spawnedWithWorktree`, `worktreePath`, `worktreeBranch` when kept (had commit); a no-change worktree was auto-removed (dir + branch) and its meta had only `worktreeCleanlyRemoved: true` | CLI 2.1.333 / Linux | VERIFIED | Agent↔worktree via `meta.worktreePath` (or record `cwd`) | Do not trust record `gitBranch` for worktree agents; use `meta.worktreeBranch` / git |
| C16 | Large tool outputs persisted in `<sessionId>/tool-results/` | 29 directories seen | CLI 2.1.322 | VERIFIED (exists) | Optional lazy read | Out of today's scope; preview text in transcript used |
| C17 | Commit made by an agent | 2026-12-01: no structured commit field. Bash tool_result content (string) = `"[<branch> <shortHash>] <subject>\n 1 file changed, …"`; in a **subagent** transcript successful Bash results carry no `toolUseResult` at all, so the text is only in `message.content[].content` | CLI 2.1.333 | VERIFIED (text shape) (VERIFIED shape) | Agent↔commit | Parse `^\[(\S+) ([0-9a-f]{7,})\]` from the tool_result text, confirm hash exists in repo → "inferred" — Manager decision: per spec 7.4 a claim whose hash exists in the repo is shown as **verified**; conflicting/ambiguous → unknown; no branch/time inference. |
| C18 | `git worktree list --porcelain`, `git log --format` with parents are read-only | git-scm docs; temp-repo tests | Git 2.53 | VERIFIED via tests | Graph | `GIT_OPTIONAL_LOCKS=0` set on every call |
| C19 | Raw integrated-terminal stream (FR-04 B) | Not attempted | — | UNVERIFIED → out of MVP | — | Transcript-backed output only |
| C20 | `frontend-design` skill available on dev PC; `impeccable` skill | frontend-design plugin installed; impeccable not installed | — | partial | Design audit | Impeccable audit deferred |

### Evidence run 2026-12-01

Two user-approved runs (`claude -p`, CLI 2.1.333, `claude-haiku-5-5`, narrow `--allowedTools`, no bypass; total cost ≈ $0.026, 7 turns, no permission denials) in a throwaway repo. Sanitized output: `fixtures/sessions/real-derived/` (see its README). Extra findings not covered by a row above:
- In **subagent** transcripts, successful `Bash` results have no `toolUseResult` (stdout only in the tool_result content); failed ones have `toolUseResult` as a string `"Error: Exit code N\n…"` with `is_error: true`. This narrows C10 (its object shape was observed in main transcripts). Exit code appears only inside that text.
- Background Bash (`run_in_background: true`): tool_result text `"Command running in background with ID: <id>. Output is being written to: <tmp>/<encoded-cwd>/<sessionId>/tasks/<id>.output"`; in a subagent there is no `toolUseResult`/`backgroundTaskId`. Completion is recorded later as an `attachment` of type `queued_command` (subagent) / `queue-operation` `enqueue` (main) whose text is a `<task-notification>` with `<task-id>`, `<tool-use-id>`, `<output-file>`, `<status>completed</status>` and a summary with the exit code. The command output itself is only in the `.output` file, not in the transcript.
- Records now include unseen types/keys (`session-owner`, `derived-from`, `cost-state`, `tools-used`, `atis-latch`, `permissionDecision`, `sourceToolAssistantUUID`, …); all safely ignorable.

## Windows-specific requirements (added 2026-12-01)

| Concern | Handling | Status |
|---|---|---|
| Home / config dir | `os.homedir()` + `.claude`, `CLAUDE_CONFIG_DIR`, setting override | Unit-tested with win32 paths; runtime UNVERIFIED |
| Project dir name encoding | Not relied on; sessions matched by `cwd` inside records | — |
| Path compare | `path.win32` semantics on Windows: separator + drive-letter + case-insensitive | Unit-tested |
| CRLF / partial lines | Reader splits on `\n`, strips `\r`, keeps trailing partial line in buffer | Unit-tested |
| Git spawn | `execFile('git', args, {shell:false})`, `windowsHide: true` | runtime UNVERIFIED |
| Shell tool | `PowerShell` treated as shell category | Not observed |
| File watching | `fs.watch` is advisory; bounded polling is the source of truth | — |
| Native deps | None — pure JS bundle, single VSIX for all platforms | VERIFIED (package contents) |

## Blockers / open items

- Target PC: VSIX install policy unknown (managed PC). Check *Extensions: Install from VSIX…* is permitted before relying on it.
- Worktree isolation and nested subagents: verified in the 2026-12-01 evidence run (see C6, C15). Mid-run subagent failure/cancellation is still unobserved (C14).
