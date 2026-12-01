# Claude Agent Lens: webview design

Scope: the dashboard webview (`webview/*`, `src/ui/webviewHtml.ts`) and its dev-only preview and screenshot tooling (`scripts/preview*.{mjs,css}`, `scripts/sample-model.ts`, `scripts/screenshots.mjs`).

## Skills used

- `frontend-design:frontend-design` (Claude Code plugin `frontend-design` 1.1.1, `claude-plugins-official`). I used it for the brief, the token plan, the review of the plan against the brief, and the build-and-critique loop.
- `impeccable` is **not installed** in this environment and was **not** run. Nothing here claims an impeccable audit. In its place I did a manual self-audit (see "Self-audit" below) covering accessibility, contrast, keyboard use, responsive behaviour and anti-patterns.

## Brief

- **User:** a technical AI engineer who works in terminals. They run Claude Code with parallel subagents, often in Git worktrees.
- **Job:** answer three questions in under 10 seconds:
  1. Who is working, and what is each agent's status?
  2. What is each agent doing right now?
  3. Where is each agent working (which worktree or branch), and what did it commit?
- **Governing principle (from the user):** simple, elegant, easy to understand, with strong UX. The first glance shows only who, what now and where. Everything else is progressive disclosure.
- **Tone:** a calm, dense developer tool that lives inside VS Code. It uses only the VS Code theme. There are no KPI cards, gradients, glow, emoji or big rounded cards.

### Reviewing the plan against the brief (what changed)

My first plan was a conventional three-zone dashboard. The top bar showed counts. The tree listed tool counts per agent. A session-details table was always visible, and a commit-details panel was always visible even when empty. Checked against the brief, that was the generic "wall of data" default, so I made these changes:

- **Per-agent tool counts:** dropped. The error count is shown only when it is above 0. Agent totals appear once, in "All agents (N)".
- **Tree line 2:** now shows the agent's **latest activity**, with a state tag when it is not OK, instead of the task description. The task stays in the tooltip, the sticky scope bar and the details.
- **Session info and agent details:** moved into `<details>` disclosures that are collapsed by default. The open state is persisted.
- **Commit panel:** appears only when a commit is selected.
- **Filter labels:** removed, because the option text says it ("All tools", "Any status"). Each filter keeps an sr-only label.
- **Graph legend:** reduced to two plain words, "proven" and "not proven", with a solid or dashed swatch. Tooltips explain the evidence.
- **Timeline agent column:** hidden while the timeline is already filtered to one agent.
- **Mock-mode marking:** the 3px orange shell border was a third mock signal and has been removed. The banner and badge remain.

## Information architecture

```
┌ mock banner (mock only) ───────────────────────────────────────────────────────┐
│ Session title  project  [Mock data|Live]  Updated hh:mm:ss  Refresh │ filters │
├ replay bar (only when model.replay) ───────────────────────────────────────────┤
├──────────── left ─────────────────────────┬──────────── right ─────────────────┤
│ Agents (tree)                             │ Worktrees                          │
│  status · name id · ⑂branch · time        │  kind · ⑂branch · path · HEAD      │
│  latest activity (tool + summary)         │  agents                            │
│  [parent unresolved: dashed + sentence]   │ Commits  legend: proven/not proven │
│ ▸ Session info / More about <agent>       │  SVG lanes │ sha refs subject      │
│ Timeline | Terminal        Follow latest  │            attribution  time       │
│ [sticky scope bar when agent selected]    │  horizon note                      │
│ rows… (Enter expands result)              │ Commit (only when selected)        │
└───────────────────────────────────────────┴────────────────────────────────────┘
narrow (< 760px): top bar wraps; section tabs Agents | Activity | Git; one pane at a time
```

Selection sync works as follows:

- **Tree:** selecting an agent filters the timeline and terminal, shows the sticky scope bar, highlights that agent's worktrees (inset accent bar) and its claimed commits (verified: accent bar; inferred: muted bar), and posts `selectAgent`.
- **Timeline:** clicking an agent name selects that agent.
- **Commit details:** each attribution has a "Select agent" link.
- **Worktree:** selecting one highlights its agents in the tree and its HEAD in the graph (dashed accent ring).
- **Commit:** selecting one posts `commitDetail` and shows the plain text that comes back.
- **Host `select` message:** sets the selected agent (keeps the sidebar in sync).

## Tokens

All colours come from `--vscode-*` variables. Local aliases are declared on `body`, because VS Code puts its variables on `<html>` and the preview puts them on `<body>`; declaring on `:root` would resolve too early in the preview.

| Token | Source | Use |
|---|---|---|
| `--am-fg` / `--am-muted` | foreground / descriptionForeground | body text / meta text |
| `--am-bg`, `--am-panel` | editor.background, sideBar.background | canvas, top bar |
| `--am-border` | panel.border | every separator (1px) |
| `--am-accent` | focusBorder | **the one accent**: focus, active tab, related-to-selection bars, active filters |
| `--am-sel-bg/fg`, `--am-rel-bg` | list.activeSelection*, list.inactiveSelectionBackground | selected row; related or expanded row |
| `--am-mock` | charts.orange | mock banner and badge only |

- **Type:** title 14/600 (session title and section titles), body 13, meta 11, monospace 12 (`--vscode-editor-font-family`) for SHAs, paths, commands and output. Fonts follow the user's VS Code settings, with no web fonts.
- **Spacing:** a 4px grid (`--s1`…`--s4` = 4/8/12/16). Rows are 24px (timeline and commits; the graph geometry depends on this). Tree items are 2×20px.
- **Shape:** 2px radius everywhere. No shadows except the 2px inset "related" bar.

### Status semantics

Colour is never the only signal. Every status is an icon with a distinct shape plus a word.

| Status | Icon | Colour (icon only) | Word |
|---|---|---|---|
| agent completed / tool ok | check | charts.green | Completed / OK |
| agent failed / tool error | × | errorForeground | Failed / Error |
| agent cancelled | circle-slash | muted | Cancelled |
| agent `unknown` (enum unchanged): no completion, failure or cancellation record yet; may still run | ? | charts.yellow | No end recorded (tooltip explains) |
| tool pending | dashed circle | charts.blue | *Pending* (italic) |
| tool interrupted | pause bars | charts.orange | *Interrupted* (italic) |

Result flags are outlined text labels: "Truncated for display" (we cut it), "Truncated at source" (the transcript says the output was cut or persisted elsewhere), "Interrupted", "Background task", and "No result yet" (dashed). A shell exit code is shown only when the source records it (`exitCode: number`). Otherwise the terminal shows "Exit code: not recorded".

### Graph semantics

- **Lanes:** `layoutGraph()` (src/shared/graphLayout.ts) returns rows, edges (with `viaLane`) and `laneCount`. Edges leave the child, bend into `viaLane` within the first half-row, run down it, and bend into the parent's lane in the last half-row.
- **Lane palette** (index 0–7): blue, purple, cyan, orange, magenta, green, yellow, red. Non-status hues come first, so green and red lanes only appear once there are 6 or more lanes.
- **Branch ref chips:** lane colour appears only on the chip's left edge. Lane colour marks branch identity, never ownership.
- **Nodes:** normal commits are filled. Merge commits are hollow with a thick ring. A worktree HEAD gets an outer foreground ring. The selected commit gets an accent ring. A selected worktree's HEAD gets a dashed accent ring.
- **History horizon:** offscreen parents (`toRow === rows.length`) get a dashed stub and a chevron, followed by "Showing the latest N commits. Dashed lines continue into older history that is not loaded."
- **Attribution badges** use a neutral colour (ownership is never colour-coded):
  - verified: solid border, ✓
  - inferred: dashed, ≈
  - unknown: dashed and muted, with a yellow ?

  The tooltip gives the confidence in plain words ("Proven", "Likely, not proven", "Unclear") plus the evidence string.
- **Worktree chips in the graph** appear only when no branch ref already names the commit (for example, a detached worktree).

## States

| Condition | Copy (left / app) |
|---|---|
| `loading` | Loading session… |
| `empty` | This session has no events yet. The view updates as Claude Code appends to it. |
| `no-session` | No session selected. Points to the "Select Live Session" / "Open Mock Scenario" commands. |
| `untrusted` | Live monitoring is off in untrusted workspaces. Trust the workspace; Mock Mode works without trust. |
| `error` | Could not load the session, plus `message` and a Refresh button. |
| git `no-repo` / `git-missing` / `error` / `disabled` | No Git repository / Git is not available (install or add to PATH) / Git query failed / Git view is off |
| no agents, no activity, filters exclude all | Separate notes; the filter case says how to clear the filters |
| tool without result | "Waiting for the agent's result…"; in the terminal: "Waiting for the result. Output is available after the command finishes." |
| unresolved parent | Dashed yellow guide, plus "This agent's parent couldn't be confirmed from the logs. Placed under X as the likely parent." |
| prunable worktree | Dashed outline, struck-through path, plus "Folder no longer exists (prunable). Showing what Git last recorded." |
| diagnostics | Top bar: "N malformed lines skipped" (only when > 0) |

## Behaviour

- **Rendering:** a full re-render runs on each model, coalesced with `requestAnimationFrame`. The scroll position of every `[data-scroll]` region and the focused element (`data-focus` key, plus the caret position in the search box) are restored, so live data does not make anything jump.
- **Follow latest:** opt-in, persisted. When it is on, the timeline and terminal scroll to the bottom on update.
- **Arrival highlight:** activities that arrive after the first model get a 1.6s accent-tint fade. It plays once and is disabled under `prefers-reduced-motion`.
- **Bounded rendering:** the last 400 filtered rows are shown, with a "Show 400 more" button.
- **Truncation:** long commands and paths are truncated **in the middle** (`midText`). The tail stays visible, and the DOM keeps the full text, so copy and select get everything. The full text is also on hover. Prose truncates at the end.
- **Keyboard:**
  - Up/Down moves within the tree, timeline, worktrees and commits.
  - Left/Right collapses or expands tree nodes; Left on a leaf moves to its parent.
  - Enter or Space expands a timeline row or selects.
  - Left/Right switches tabs.
  - `/` focuses search.
  - Esc clears search text, otherwise the most specific selection (commit, then worktree, then agent).
- **Persisted state** (`vscode.setState`): selection, tab, narrow pane, collapsed nodes, expanded rows, filters, follow, details open.

## Security

- **No data as HTML:** all model text reaches the DOM through `createTextNode` / `textContent` (`webview/render/dom.ts`). There is no `innerHTML` anywhere.
- **CSP:** `default-src 'none'; script-src 'nonce-…'; style-src <cspSource>; img-src <cspSource> data:; font-src <cspSource>`. There are no inline styles: dynamic values use the CSSOM (`style.setProperty`), which the CSP allows.
- **No network:** no CDN, fonts or images.
- **XSS smoke test:** a hostile model was rendered (`<img onerror>`, `<script>`, `<svg onload>`, ANSI escapes in summary, preview and stdout). No elements were created and no handler ran.

## Self-audit (in place of impeccable)

| # | Finding | Fix |
|---|---|---|
| 1 | Tokens declared on `:root` resolved before the preview's `body.vscode-dark` variables existed. The page rendered unthemed, and graph edges were invisible. | Tokens moved to `body`; they work in both VS Code and the preview. |
| 2 | Narrow-mode section tabs leaked into the wide layout (`.tabs` overrode `.pane-tabs`). | Scoped to `.shell > .pane-tabs`. |
| 3 | The mock badge was white text on orange in the light theme (about 2.9:1). | Badge is now a tint, an orange border and foreground text. Mock is still signalled by the banner, the badge and the scenario title. |
| 4 | Commit-row time column was misaligned (the attribution column was `auto`). | Attribution column fixed at 184px, right-aligned; the empty cell is kept. |
| 5 | Collapsing a tree node re-rendered its children at the top level (the orphan fallback used the "visited" set). | Reachability is computed independently of collapse state. Verified with Left/Right key tests (5 → 4 → 5 nodes). |
| 6 | Middle truncation on prose ("implem… limiter") read badly. | Middle truncation only for shell/read/write summaries and paths; end ellipsis elsewhere. |
| 7 | Agent details pushed the tree off-screen when an agent was selected. | Details collapsed by default (persisted). Tree keeps a 112px minimum. |
| 8 | Redundant data: per-agent tool counts, an "Agents" header with counts, an empty commit panel, filter labels, and an agent column while filtered to one agent. | Removed or hidden (see "Reviewing the plan against the brief"). |
| 9 | Keyboard | Visible 1px `focusBorder` outline on every control. Roving arrows; `/` and Esc; tabs use `role=tab` with arrow keys. Tree toggles are `tabindex=-1` because Left/Right covers them. |
| 10 | Contrast (Dark Modern values) | Muted #9d9d9d on #1f1f1f is about 6.3:1. Light #6b6b6b on #fff is about 5.3:1. Status icon colours may fall below 3:1 (light yellow), but the word always carries the meaning. |
| 11 | Motion | Only the arrival fade exists. `prefers-reduced-motion` disables all animation and transition. Screenshots use `reducedMotion: 'reduce'`. |
| 12 | Anti-patterns | No gradients, glow, emoji, KPI cards or large radii. One accent. Uppercase labels are not used. |
| 13 | Highlighted or selected commit rows painted over the SVG, so their nodes disappeared. Found on the pipeline model screenshot. | SVG stacked above the rows (`z-index: 1`, `pointer-events: none`). |
| 14 | Pipeline agent ids (`mock-agent-0a`) all shortened to "mock-a", and truncated labels lost the distinguishing id. | `shortAgentId()`: hex ids show the first 7 characters, short ids are shown whole, long ids show the last 8. Labels middle-truncate so the id stays visible (timeline, worktree chips, attribution badges). |
| 15 | Copy for degraded states with a host message | `git.state === 'disabled'` shows `git.message` (e.g. "Collecting Git data…") as the body. In `state === 'empty'`, `message` is the explanation. |
| 16 | Robustness model (hostile output) | `<script>` and `<img onerror>` render as literal text. The fake key appears only masked ("ANTHROPIC_API_KEY=‹masked›"). ANSI escapes are already stripped by the host. |
| 17 | Real VS Code session: the timeline summary was squeezed to about 40px, which left tail fragments ("mmit -m '"). | Summary is now the flexible column. Agent column is at most 132px and kind at most 88px; state is max-content. Container queries on the activity panel shrink and then hide the agent column. Middle truncation keeps at least 6ch of the head, and the tail starts at a token boundary. |
| 18 | Real session: long branch chips (`worktree-agent-a4cffdc7…`) pushed the commit subject out. | One ref chip (at most 18ch, middle-truncated so the unique end shows) plus "+N" listing the rest in a tooltip, and the same for attributions. The subject keeps at least 10ch. Rows scroll sideways when there are many lanes. Container queries on the graph panel drop the time column and narrow the attribution column. |
| 19 | Worktree list repeated the branch in path tail fragments. | The path is shown relative to the repo root (e.g. `.claude/worktrees/`, `../repo-wt/`). It is hidden for main, reduced to the parent folder when the folder name repeats the branch, and the full path is in the title. |
| 20 | Agent branch chips cut to `worktree-agent-a4`, and ids wrapped. | Branch chips are middle-truncated so the unique end stays visible. Ids never wrap. |
| 21 | Stale selection after a session, mode or scenario switch. | The UI stores `ident = mode\|sessionId\|scenario`. When it changes, or the host sends `select null`, selection, open commit, expanded rows, tab and pane reset to defaults. |
| 22 | The lead never gets an end record. | The header shows a neutral "Last event N min ago" (newest activity ts vs `updatedAt`), never a status. |

## Long sessions: delta protocol and performance

Activity rows no longer travel inside the model. They arrive as `{type:'activities', epoch, reset, rows, total}` deltas carrying light rows, each with a `ToolResultSummary` whose preview is at most 400 characters. Full output is fetched on demand with `activityDetail`.

The webview side (`webview/render/store.ts`, `webview/render/activity.ts`, `webview/main.ts`):

- **ActivityStore**
  - Rows are kept in a `Map` by id, scoped to the epoch. A new epoch or `reset` clears the rows, the row-element caches and the detail cache.
  - The row array stays ordered by `(ts, seq)` without a full re-sort per delta:
    - new rows normally append at the end;
    - an out-of-order row is placed by binary-search insertion;
    - a row that keeps its position is replaced in place;
    - only first loads and big batches (more than 256 rows) are sorted in one pass.
  - It also tracks the latest activity per agent (for the tree) and the newest event time (for "Last event").
  - It keeps a short change log (`append` / `patch` / `struct`).
- **Filters** (agent, tool, status, search over summary, tool, folder and preview) are updated from the change log: appends are filtered and pushed, patches replace in place, and anything else recomputes.
- **Rendering**
  - Deltas trigger an activity-only render, batched per animation frame.
  - Row elements are cached by `(row object, open, selected, detail state)`, and the existing list is reconciled in place, so only changed rows move. The scroll position stays where it is, and "Follow latest" still applies.
  - The agent tree updates only the agent rows whose text changed.
  - The "Show 400 more" row limit is unchanged.
- **Details**
  - Expanding a row shows the preview immediately, then "Loading full output…", then the stdout and stderr blocks. If the host returns an error, its text is shown.
  - Details are cached in an LRU of 200 per epoch, with at most 10 requests in flight.
  - In the Terminal tab only expanded commands that scroll into view (IntersectionObserver) fetch their detail. Nothing is fetched automatically for collapsed rows.
- **Git:** when `git.truncated` is set, the history horizon offers "Load older commits" (`loadMoreCommits`). The button shows "Loading older commits…" until a model with more commits, or a non-truncated history, arrives.

### Measurements

Measured with `node scripts/screenshots.mjs --bench`: headless Chromium, 1440×900, `preview/models/stress-20k.json` (20,101 activities, 51 agents, 102 commits), sent through the real protocol (model, then a reset delta, then 40 batches of 500 rows).

| Metric | Result | Target |
|---|---|---|
| First render complete after the messages are posted | ~180 ms | < 1.5 s |
| 1-row append delta (apply + render, including forced layout) | median 7.8 ms, p90 9.4 ms, max 16.7 ms | < 16 ms |
| 1-row patch delta (a result arrives for an existing row) | 2.9 ms | < 16 ms |
| JS heap after GC | ~28.7 MB | — |

The preview's JSON parse of the 18 MB model (~410 ms) is excluded, because it is preview-only. Before the in-place reconcile and tree patching, an append delta cost ~48 ms: moving cached rows into a detached list forced a full relayout.
