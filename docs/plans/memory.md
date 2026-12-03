# Memory and CPU fixes for the VS Code extension

Goal: cut the load-time memory spike and the git polling cost without changing what the extension shows.

Baseline (`npm run bench:memory`, medians): S1 1 session (118 MB) peak heap 269 MB / RSS 357 MB; S4 4 sessions peak heap 567 MB / RSS 699 MB; heap after gc 9–16 MB; S-steady 60 git spawns in 30 s with 2 sessions.

## Global Constraints

- Behaviour must not change: for every benchmark session, the final reducer snapshot (agents, activities, claims) must be identical before and after the fixes. Task 1 adds a digest to the benchmark to prove this.
- `npx tsc --noEmit -p .` and `npx vitest run` stay green; the test count never drops (339 at start).
- Do not change `package.json` `version`, `.vscodeignore`, or `.github/workflows/publish.yml`.
- Transcript content is private: never print or commit any of it; only sizes, counts and digests.
- Windows and Linux must both keep working (no POSIX-only assumptions).
- Benchmark: `cd /home/alper/cc-vis-memory && npm run bench:memory -- --out .bench/<name>.json`; baseline in `.bench/baseline.json`.

## Task 1: Snapshot digest in the benchmark, then stream the backlog in live.ts

1. Extend `scripts/bench/` so each run also writes, per benchmark session, a SHA-256 digest of a canonical JSON of the final `snapshot(state)` (agents, activities, claims; stable key order) to the output JSON. Run it on the current, unchanged `src/` and save `.bench/baseline-digest.json`.
2. In `src/claude/live.ts` (`pollOnce` ~197-235, `readNew` ~241-251): stop collecting the whole unread backlog into `ops[]` / `parts` before calling `onOps`. Deliver ops per read block (at most 1 MB of bytes per `onOps` call) and yield to the event loop between blocks (`setImmediate`-style), so a big backlog never sits in memory whole and other sessions/UI can interleave. Keep offsets, partial-line carry-over, truncation/inode reset and subagent meta handling exactly as they are.
3. Tests: a large multi-block backlog produces several `onOps` calls whose concatenation equals the old single call; partial line across a block edge; reset mid-backlog.
Done: digests equal to baseline-digest; S1 peak heap clearly lower than 269 MB; tsc + vitest green.

## Task 2: Load tracked sessions one at a time

Where sessions are restored / auto-tracked on activation (`src/monitor/board.ts`, `src/monitor/controller.ts`, `src/extension.ts`; find the restore/track loop), make the first catch-up of each session run through a single shared queue so at most one session parses its backlog at a time; later live polling stays concurrent. A newly tracked session joins the queue. Must not delay the UI showing the session list (only the backlog parse is queued). Tests for the queue order and that live polls are not blocked once a session caught up.
Done: digests equal to baseline; S4 peak heap clearly lower than after Task 1; tsc + vitest green.

## Task 3: Cheaper parsing of huge lines

85–90% of transcript bytes are in a few lines over 256 KB (likely base64 images in tool results / user messages). In `src/claude/reducer.ts` / `src/claude/lines.ts`, reduce the garbage these create without losing any field the reducer uses: e.g. before `JSON.parse` of a line above a threshold (e.g. 256 KB), replace long base64 string values (`"data":"<base64 over N chars>"`) with a short placeholder via a linear scan, keeping every other field (ids, tool_use_id, is_error, text the reducer reads). Never drop a line. If an analysis shows the reducer needs nothing from those payloads, say so in the report; if a safe transformation is not possible, stop and report instead of guessing.
Done: digests equal to baseline; peak heap and load time lower than after Task 2; tests for the transformation (keeps ids and text, shrinks base64, handles escaped quotes and non-base64 long strings untouched).

## Task 4: Share git collection and fix the dead refresh trigger

1. `src/git/collector.ts` / `src/monitor/controller.ts` (`requestGit`, `DEFAULT_GIT_INTERVAL_MS` ~70): sessions whose cwd resolves to the same repository share one collection: an in-flight promise plus a short-lived cache keyed by repo root, so N sessions in one repo cause one set of git spawns per interval instead of N.
2. Fix the dead trigger at `controller.ts:475`: it counts git shells over `snap.activities`, but `snap()` is built with `activities: false` (~566), so the "git command finished → refresh git" trigger never fires. Make it work from data the snapshot does carry (e.g. `latestByAgent` / activity delta), with a test.
Done: S-steady git spawns clearly below 60 with the same 2 sessions; digests equal; tsc + vitest green.

## Task 5: Measure again and report

Run the benchmark with the same sessions into `.bench/after.json`, compare with `.bench/baseline.json` and the digests, and write a before/after table.
