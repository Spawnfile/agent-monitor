#!/usr/bin/env bash
# DEV ONLY: real-world smoke data for Claude Agent Lens. COSTS MONEY (two short haiku sessions).
#
#   scripts/smoke-claude.sh [base-dir]
#
# Creates <base-dir>/repo (main checkout, initial commit) with linked worktrees
#   <base-dir>/wt-a      (branch feat-a)    <- session 1: writes a file and commits
#   <base-dir>/wt-b      (branch feat-b)    <- session 2: writes a file, commits, then one subagent writes+commits
#   <base-dir>/wt-unused (branch unused)    <- no session touches it
# and runs both Claude Code sessions in parallel, non-interactively. Transcripts land in
# ~/.claude/projects/<encoded cwd>/<session-id>.jsonl as usual.
# Afterwards: node scripts/vscode-e2e.mjs --mode live --workspace <base-dir>/repo
#
# Env: CLAUDE_BIN (default: claude on PATH, else ~/.local/bin/claude), SMOKE_MODEL (default haiku),
#      SMOKE_BUDGET_USD per session (default 0.50).
set -euo pipefail

BASE="${1:-${TMPDIR:-/tmp}/cal-smoke}"
CLAUDE_BIN="${CLAUDE_BIN:-$(command -v claude || echo "$HOME/.local/bin/claude")}"
MODEL="${SMOKE_MODEL:-haiku}"
BUDGET="${SMOKE_BUDGET_USD:-0.50}"

[ -x "$CLAUDE_BIN" ] || { echo "claude CLI not found ($CLAUDE_BIN)" >&2; exit 1; }
if [ -e "$BASE" ]; then
  echo "$BASE already exists; remove it or pass another dir" >&2
  exit 1
fi

new_uuid() {
  if command -v uuidgen >/dev/null 2>&1; then uuidgen | tr 'A-Z' 'a-z'
  else cat /proc/sys/kernel/random/uuid; fi
}

mkdir -p "$BASE"
BASE="$(cd "$BASE" && pwd -P)"
REPO="$BASE/repo"
LOGS="$BASE/logs"
mkdir -p "$REPO" "$LOGS"

# --- throwaway repo + worktrees ------------------------------------------------------------------
git -C "$REPO" init -q -b main
git -C "$REPO" config user.name "Smoke Test"
git -C "$REPO" config user.email "smoke@example.invalid"
git -C "$REPO" config commit.gpgsign false
printf '# smoke repo\n\nThrowaway repository for Claude Agent Lens smoke tests.\n' > "$REPO/README.md"
git -C "$REPO" add README.md
git -C "$REPO" commit -q -m "chore: initial commit"
git -C "$REPO" worktree add -q -b feat-a "$BASE/wt-a"
git -C "$REPO" worktree add -q -b feat-b "$BASE/wt-b"
git -C "$REPO" worktree add -q -b unused "$BASE/wt-unused"
git -C "$REPO" worktree list

# --- sessions -------------------------------------------------------------------------------------
COMMON=(
  -p
  --model "$MODEL"
  --permission-mode acceptEdits
  --permission-prompts none
  --max-budget-usd "$BUDGET"
  --output-format json
  --allowedTools "Bash(git *)" "Bash(git:*)" Write Edit Read Agent Task
)

SID_A="$(new_uuid)"
SID_B="$(new_uuid)"

PROMPT_A='Create a file hello-a.txt containing one line "hello from session a". Then run: git add hello-a.txt && git commit -m "feat: add hello-a". Be brief; do nothing else.'
PROMPT_B='Step 1: create a file hello-b.txt containing one line "hello from session b", then run: git add hello-b.txt && git commit -m "feat: add hello-b". Step 2: use the Agent tool exactly once (subagent_type general-purpose) and instruct the subagent to create a file sub-b.txt containing one line "written by subagent" and run: git add sub-b.txt && git commit -m "feat: add sub-b". Wait for it, then reply "done". Be brief; do nothing else.'

echo "starting session A ($SID_A) in $BASE/wt-a"
( cd "$BASE/wt-a" && "$CLAUDE_BIN" "${COMMON[@]}" --session-id "$SID_A" -- "$PROMPT_A" ) \
  >"$LOGS/session-a.json" 2>"$LOGS/session-a.err" &
PID_A=$!
echo "starting session B ($SID_B) in $BASE/wt-b"
( cd "$BASE/wt-b" && "$CLAUDE_BIN" "${COMMON[@]}" --session-id "$SID_B" -- "$PROMPT_B" ) \
  >"$LOGS/session-b.json" 2>"$LOGS/session-b.err" &
PID_B=$!

RC_A=0; RC_B=0
wait "$PID_A" || RC_A=$?
wait "$PID_B" || RC_B=$?

# --- report ---------------------------------------------------------------------------------------
echo
echo "session A: id=$SID_A exit=$RC_A cwd=$BASE/wt-a log=$LOGS/session-a.json"
echo "session B: id=$SID_B exit=$RC_B cwd=$BASE/wt-b log=$LOGS/session-b.json"
for d in wt-a wt-b; do
  echo "--- git log $d"
  git -C "$BASE/$d" log --oneline -n 5
done
echo "--- transcripts"
ls -1 "$HOME"/.claude/projects/*/"$SID_A".jsonl "$HOME"/.claude/projects/*/"$SID_B".jsonl 2>/dev/null || echo "(transcripts not found under ~/.claude/projects)"
echo
echo "next: node scripts/vscode-e2e.mjs --mode live --workspace $REPO"
[ "$RC_A" -eq 0 ] && [ "$RC_B" -eq 0 ]
