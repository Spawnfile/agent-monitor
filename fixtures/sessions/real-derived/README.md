# real-derived fixture (evidence run 2026-12-01)

Sanitized transcripts from two real, user-approved Claude Code runs in a throwaway git repo.
They back claims C6, C12–C15 and C17 in `docs/VALIDATION.md`.

## What was run

- CLI: Claude Code **2.1.333** (`version` field in every record; `entrypoint: "sdk-cli"`), Linux.
- Model: `claude-haiku-5-5`, `-p` (print mode), `--output-format json`, `--max-turns 30`, `--max-budget-usd`.
- No bypass mode. Allow-list only:
  - run 1: `Agent`, `Bash(git add:*)`, `Bash(git commit:*)`, `Bash(git status:*)`, `Bash(ls:*)`, `Bash(echo:*)`, `Bash(sleep:*)`, `Write`, `Read`
  - run 2: `Agent`, `Bash(git status:*)`, `Bash(sleep:*)`, `Bash(echo:*)`
- Repo: `git init`, one commit `init` with a README, author `Mock Dev <mock@example.invalid>`.
- Permission denials: none in either run.

| Session | Prompt (summary) | Turns | Cost (USD) |
|---|---|---|---|
| `be631131-…` | Lead launches 3 parallel foreground `general-purpose` agents: **A** with `isolation: "worktree"` writes `feature-a.txt`, `git add`, `git commit -m "mock: feature a"`, `git status`. **B** runs `ls /nonexistent`, `sleep 3 && echo done` with `run_in_background: true`, then `sleep 5`. **C** spawns a nested agent that runs `echo nested`. | 4 | 0.0193 |
| `fe42a2a6-…` | Lead makes 2 parallel Agent calls: one with an invalid `subagent_type` (`does-not-exist-xyz`), and one `isolation: "worktree"` agent that only runs `sleep 4` and `git status` (no changes). `git worktree list --porcelain` was polled every 0.5 s during the run. | 3 | 0.0066 |

## Layout

```
<sessionId>.jsonl                               main transcript
<sessionId>/subagents/agent-<agentId>.jsonl     every subagent, nested ones included (flat, no nesting dirs)
<sessionId>/subagents/agent-<agentId>.meta.json
runtime-tmp/-mock-repo/<sessionId>/tasks/bta4i4uo7.output   background Bash output file (at runtime it is
                                                            under the temp dir, not the config dir)
git.json                                        worktree list (during and after run 2), branches, `git log --all`
```

At runtime the `tasks/` dir also held `<agentId>.output` **symlinks** to each subagent `.jsonl`; those are not copied.

## Sanitization

- Paths: scratch repo → `/mock/repo` (worktree subpaths kept, e.g. `/mock/repo/.claude/worktrees/agent-<id>`);
  project dir → `/mock/home/.claude/projects/-mock-repo`; temp task dir → `/mock/tmp/claude/-mock-repo`; home → `/mock/home`.
- Removed keys everywhere: `accountUuid`, `organizationUuid`, `ownerAccountUuid`, `ownerOrganizationUuid`, `requestId`,
  `bridgeSessionId`, `serverClassifierRequest`, `serverClassifierContext`, `userEmail`, `email`. All e-mail addresses → `mock@example.invalid`.
- Dropped record types: `api-request`, `api-request-blob`, `api-request-shape`, `data-flow-records`.
- Kept `attachment` records only of types `date`, `queued_command`, `total_tokens_reminder`, `budget_usd`, `model`.
  Dropped: `environment`, `credential_org`, `skill_listing`, `deferred_tools_delta`, `agent_listing_delta`,
  `mcp_instructions_delta`, `session_context`, `prompt_snapshot`, `remote_session_change`, `hook_success`, `hook_additional_context`.
  `parentUuid` of kept records was re-linked past dropped records (no dangling parents).
- `thinking` block text → `"[redacted]"`, `signature` removed.
- The id of the calling session in `derived-from` → `00000000-0000-4000-8000-000000000000`.

Record order, uuids, session/agent ids, tool_use ids, commit hashes and timestamps are unchanged.
