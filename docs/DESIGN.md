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
- **0.2 additions** (docs/PLAN-0.2.md): several sessions on one board, a "Customize view" popover, and a monochrome theme taken from the icon (off-white strokes on graphite).

### 0.2 design plan

- **Colour:** ink on the editor background, nothing else. Ink, ink-2 and ink-3 come from the theme's foreground, description foreground and a 35% mix of the foreground into the background. Error is the one status hue.
- **Type:** the user's VS Code UI font and editor font. No web fonts. Weight 600 marks titles and the one command per board pane that is running now.
- **Layout:** the board tiles sessions like terminal multiplexer panes. Panes share 1px rules and have no gaps, shadows or radii. Content is left-aligned on a fixed column grid per pane (agent, tool, command), so the eye can read down a column across rows.
- **Principle:** one bold thing per pane, one motion in the UI (the running dot), and identity carried by names, not hues.

Reviewing that plan against the brief, two parts read as defaults and changed:

- **Board panes as rounded cards with a gap and a shadow.** That is the SaaS-card kit. Panes are now tiles that share rules, which also matches the terminal tools this user already runs.
- **The glance strip as four bordered cards.** It is now one strip of columns divided by hairlines.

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
Board (2+ tracked sessions, none opened)
┌ mock banner (mock only) ─────────────────────────────────────────────────────┐
│ Sessions  3 tracked  1 running            [+ Track session] [Customize view] │
├─────────────────────────────────────┬─────────────────────────────────────┬──┤
│ fix auth middleware  cc-vis       ● │ upload retry  uploader        Ended │  │
│ Lead agent       Agent  plan tests  │ Lead agent       Done               │  │
│   general-purpose Bash  npm test    │   Explore        Done               │  │
│   Explore        Done               │                                     │  │
│ ⑂ agent/feat-a   2 commits  0f2afa4 │ ⑂ main           2 commits  fdf1298 │  │
│ Updated 14:16:58      Stop tracking │ Updated 13:42:11      Stop tracking │  │
└─────────────────────────────────────┴─────────────────────────────────────┴──┘
under 760px: one column of panes

Detail (one session, or a pane opened from the board)
┌ mock banner (mock only) ───────────────────────────────────────────────────────┐
│ Session title  project  [Mock data|Live]  Updated  filters  Refresh  Customize │
├ switcher (2+ tracked): All sessions │ session A ● │ session B │ session C ─────┤
├ replay bar (only when model.replay) ───────────────────────────────────────────┤
├ at a glance (section) ─────────────────────────────────────────────────────────┤
├──────────── left ─────────────────────────┬──────────── right ─────────────────┤
│ Agents (section)                          │ Worktrees (section)                │
│  status  name id  ⑂branch  model  time    │  kind  ⑂branch  path  HEAD         │
│  latest activity (tool + summary)         │  agents                            │
│ ▸ Session info (section) / More about…    │ Commits (section)                  │
│ Activity (section): Timeline | Terminal   │  SVG lanes │ sha refs subject      │
│ rows… (Enter expands result)              │ Commit (only when selected)        │
└───────────────────────────────────────────┴────────────────────────────────────┘
0.1 arrangement. 0.2 replaces it with a dock: see "Dock layout and colour".
```

- **Board pane:** title (opens the session), project folder, running dot or "Ended". Then one row per agent: name, optional short id, tool and command, or "Done" / "Failed". The command of the agent whose step is newest among the running ones is the pane's one bold line. Then the worktrees this session committed into, with the commit count and last SHA. Footer: "Updated" time and "Stop tracking". A press anywhere on the pane opens it; the title is the keyboard target.
- **Screens:** with no `board` message (older host) the webview shows the detail screen only, as in 0.1. With 2+ panes and `focus: null` it shows the board. Otherwise it shows the detail screen, with the switcher when 2+ sessions are tracked.
- **Customize view:** a button in the top bar of both screens opens a non-modal popover (`role=dialog`). It holds three fieldsets: Sections (at a glance, agents, activity, worktrees, commits, session info), Details (agent ids, model, timestamps, error counts, worktree paths) and Worktrees shown (committed to, committed to or worked in, every worktree). Opening it moves focus to the first checkbox. Esc, "Done" or a press outside closes it, and Esc returns focus to the button. A change posts `setPrefs` and applies at once; the host's `prefs` message is the source of truth after that. In 0.2 the Sections fieldset became panel switches (see "Dock layout and colour").

Selection sync works as follows:

- **Tree:** selecting an agent filters the timeline and terminal, shows the sticky scope bar, highlights that agent's worktrees (inset accent bar) and its claimed commits (verified: accent bar; inferred: muted bar), and posts `selectAgent`.
- **Timeline:** clicking an agent name selects that agent.
- **Commit details:** each attribution has a "Select agent" link.
- **Worktree:** selecting one highlights its agents in the tree and its HEAD in the graph (dashed accent ring).
- **Commit:** selecting one posts `commitDetail` and shows the plain text that comes back.
- **Host `select` message:** sets the selected agent (keeps the sidebar in sync).

## Dock layout and colour (0.2, phase 2)

The detail screen is a dock built with `dockview-core`. Each section is a panel: At a glance, Agent graph, Agents, Inspector, Activity, Worktrees, Commits, Session info, and Sessions (the board's panes, only with 2+ tracked sessions).

```
┌ top bar: [● Mock] title  project  time  last event              [⟳] [Customize] ┐
├ At a glance ─────────────────────────────────────────────────────────────── ⌄ □ ┤
│ Agents 3 open 1 done 1 failed ▬▬▬▬ ▬ ▬  │ Doing now │ Worktrees │ Latest commit │
├ Agent graph ①│Agents ① ────────── ⌄ □ ┬ Inspector • ──────────────────────── ⌄ □ ┤
│ React Flow tree                       │ the selected agent, commit or run      │
├ Activity ② ──────────────────────── ⌄ □ ┼ Commits 4 │ Worktrees 4 │ Session info ┤
│ Timeline | Terminal  [Search /] [All tools] [Any status]  ☐ Follow latest       │
└───────────────────────────────────────┴────────────────────────────────────────┘
under 760px: the glance strip on top, every other panel as a tab in one group
```

- **Arranging:** drag a tab onto another panel. The centre joins that group as a tab; an edge splits it left, right, above or below. Sashes resize in both directions and turn signal on hover. Each group has two buttons on its tab strip: fold to the tab strip (only when something shares the column) and maximize or restore. The tab's × closes a panel and switches its section off.
- **Customize:** panel switches (signal fill when on), the Details and Worktrees shown options, and "Reset layout". A switched-on panel comes back next to the panel it sat beside in the default layout.
- **Saving:** every layout change is saved to `ViewPrefs.layout` (dockview JSON, 700 ms after the last change, at most 60,000 characters). A layout that fails to load falls back to the default. The narrow arrangement is never saved; the saved one comes back when the panel is wider than 760px.
- **Tab marks:** a count pill or a dot after the tab title says what the panel holds before you open it. Agent graph and Agents: failed agents (error) or agents without an end record (signal). Activity: calls waiting for a result (attention) or failed calls (error). Commits and Worktrees: quiet counts. Inspector: a signal dot while it shows a selection.
- **Inspect target:** `ctx.inspect` (agent, commit or activity) is shared by all panels and follows the selection: selecting an agent in the tree or a commit in the graph shows it in the Inspector. The Ctx API for panel authors is documented at the top of `webview/render/ctx.ts`.
- **CSS:** `webview/styles.css` imports the stylesheets of dockview-core, @xyflow/react and `webview/panels/graph.css`; `scripts/build.mjs` bundles them into `dist/webview.css`. dockview-core ships its CSS only inside its UMD bundle as a string that it injects with a `<style>` element, which the CSP blocks, so the build reads that string and bundles it as a file.

### Panels per session (0.2, phase 3)

Each panel instance shows one session. It either follows the focused session (the switcher) or is pinned to one tracked session, so two sessions' graphs can sit side by side.

```
├ Agent graph [1] ───── ⌄ □ ┬ Agent graph [2] Fix flaky upload… ● ┬ Inspector [2] Fix flaky upload… ┤
│ focused session's tree     │ session 2's tree                     │ last node clicked, in session 2 │
├ Activity [2] Fix flaky upload… ───────────────────────────────── ┴─────────────────────────────────┤
```

- **Session glyph:** every tracked session gets a number from 1 to 6 in tracking order. A session keeps its number while it stays tracked, and a newly tracked one takes the lowest free number. The glyph is on the board pane header, the switcher and the panel tabs. No hue: colour stays reserved for state.
- **Tab chip:** shown with 2+ tracked sessions. A pinned panel shows a filled glyph, the short session title and a running dot. A panel that follows the focused session shows only an outlined glyph. The full title is in the tooltip.
- **Add panel:** Customize has an "Add [panel] for [session]" row; the `+` on each group's tab strip opens the same row and adds the panel to that group. Several instances of a type are allowed. The first instance of a type is the one Customize switches on and off; more instances are listed as switches too and switching one off closes it.
- **Untracked session:** a pinned panel whose session is no longer tracked shows "Session no longer tracked" with "Track again" and "Close". A restored layout that names an unknown session shows the same note.
- **Inspector:** a pinned Inspector shows clicks from its own session. The Inspector that follows the focused session shows the last node clicked in any panel, with that session's chip on its tab; focusing another session resets it to that session.
- **Subscription:** the webview sends `subscribe { sessions }` with the distinct pinned sessions in the layout (at most 6), 150 ms after the layout changes and after every `ready`. Add panel disables further sessions at the cap and says why.
- **Board mini graph:** each board pane draws its agent tree between the agent list and the latest commits (`webview/graph/mini.ts`). Clicking a node opens that session with the node in the Inspector.

Two accents, for meaning only:

| Token | Dark | Light | High contrast | Use |
|---|---|---|---|---|
| `--am-signal` | #7fa7c9 | #3f6e96 | focusBorder | running dot, live badge, selection bars and fills, active tab edge, sash, drop overlay, open-agent counts |
| `--am-signal-weak` | signal 18% into the background | same | transparent | selected row, pressed buttons, switches that are on |
| `--am-attn` | #d9a45b | #94651c | foreground | pending calls, paused replay, "not proven" attribution, open agents of a stopped session |
| `--am-attn-weak` | attention 18% into the background | same | transparent | attention count pills |

## Tokens

All colours come from `--vscode-*` variables. Local aliases are declared on `body`, because VS Code puts its variables on `<html>` and the preview puts them on `<body>`; declaring on `:root` would resolve too early in the preview.

| Token | Source | Use |
|---|---|---|
| `--am-ink` | foreground | body text, selected and related marks, the bold command, hot graph lanes |
| `--am-ink-2` | descriptionForeground | meta text, tool names, muted status icons, graph nodes |
| `--am-ink-3` | foreground mixed 35% into the editor background | graph lanes, chip outlines, ids on panes, link underlines |
| `--am-rule` | panel.border (fallback: foreground at 14%) | every 1px separator and pane edge |
| `--am-accent` | `--am-signal` | "selected / related to the selection": 2px inset bars, active tab underline, selected worktree pill |
| `--am-focus` | focusBorder | keyboard focus rings only |
| `--am-err` | errorForeground | the one status hue: failed agents, tool errors, stderr edge |
| `--am-sel-bg`, `--am-rel-bg` | `--am-signal-weak`, signal mixed 7% into the background | selected row, related or expanded row, pane hover |
| `--am-bg`, `--am-panel` | editor.background, sideBar.background | canvas, top bar |

Pressed and "on" controls (Pause, speed 2x, Customize while open) get a signal-weak fill and a signal edge. Links are ink-2 with an ink-3 underline. The mock banner and badge are neutral: a 6% tint and a dashed outline.

- **Type:** title 14/600 (session title and section titles), body 13, meta 11, monospace 12 (`--vscode-editor-font-family`) for SHAs, paths, commands and output. Fonts follow the user's VS Code settings, with no web fonts.
- **Spacing:** a 4px grid (`--s1`…`--s4` = 4/8/12/16). Rows are 24px (timeline and commits; the graph geometry depends on this). Tree items are 2×20px.
- **Shape:** 2px radius everywhere. No shadows except the 2px inset "related" bar.

### Status semantics

Colour is never the only signal. Every status is an icon with a distinct shape plus a word.

| Status | Icon | Colour (icon only) | Word |
|---|---|---|---|
| agent completed / tool ok | check | ink-2 | Completed / OK |
| agent failed / tool error | × | errorForeground (icon and word) | Failed / Error |
| agent cancelled | circle-slash | ink-2 | Cancelled |
| agent `unknown`: no completion, failure or cancellation record yet; may still run | ? | ink-2 | No end recorded (tooltip explains) |
| tool pending | filled dot, breathing | attention (icon and word) | *Pending* (italic) |
| tool interrupted | pause bars | ink-2 | *Interrupted* (italic) |
| session running (board pane, switcher, mode badge) | filled dot, breathing | signal | aria-label "Running" |
| session ended (board pane, detail badge) | none | ink-2, mock replay attention | Ended (mock replay: Paused) |

The breathing dot (opacity 1 to 0.3 over 2.8s) is the only ambient motion. `prefers-reduced-motion` stops it and leaves a still dot.

Result flags are outlined text labels: "Truncated for display" (we cut it), "Truncated at source" (the transcript says the output was cut or persisted elsewhere), "Interrupted", "Background task", and "No result yet" (dashed). A shell exit code is shown only when the source records it (`exitCode: number`). Otherwise the terminal shows "Exit code: not recorded".

### Graph semantics

- **Lanes:** `layoutGraph()` (src/shared/graphLayout.ts) returns rows, edges (with `viaLane`) and `laneCount`. Edges leave the child, bend into `viaLane` within the first half-row, run down it, and bend into the parent's lane in the last half-row.
- **Lanes:** every lane is drawn in ink-3. When a worktree is selected, its commits (HEAD and everything ahead of main) and the edges between them are drawn in ink. A lane is told apart by its position and the branch chip on its newest commit, not by hue.
- **Branch ref chips:** 1px ink-3 outline, ink when the commit belongs to the selected worktree. Tags are dotted, worktree-HEAD chips dashed.
- **Nodes:** normal commits are filled ink-2 (ink when selected-worktree). Merge commits are hollow with a thick ring. A worktree HEAD gets an outer ink-2 ring. The selected commit gets an ink ring. A selected worktree's HEAD gets a dashed ink ring.
- **Worktree markers:** the coloured per-row worktree bars of 0.1 are gone. The row's accessible label still names its worktrees.
- **History horizon:** offscreen parents (`toRow === rows.length`) get a dashed stub and a chevron, followed by "Showing the latest N commits. Dashed lines continue into older history that is not loaded."
- **Attribution badges** use a neutral colour (ownership is never colour-coded):
  - verified: solid border, ✓
  - inferred: dashed, ≈
  - unknown: dashed and muted, with a muted ?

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
| unresolved parent | Dashed ink-3 guide, plus "This agent's parent couldn't be confirmed from the logs. Placed under X as the likely parent." |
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
- **Persisted state** (`vscode.setState`): selection, tab, narrow pane, collapsed nodes, expanded rows, filters, follow, details open. View prefs are not stored in the webview: the host saves them in the `claudeAgentLens.view` setting and sends them back as `prefs`.
- **Board renders:** activity deltas do not re-render the board (they belong to the focused session). A `board` message re-renders it whole, keeping scroll and focus by `data-focus` key.

## Preview and screenshots

- `node scripts/preview.mjs` writes `preview/index.html`. Query options: `scenario=<id>`, `theme=dark|light`, `board=3` (three mock panes: one running with a lead and subagents in two worktrees, one ended, one that failed to load), `focus=<pane id>`, `hide=<sections>`, `show=<details>`, `nofield=<details>`. The shim answers `focusSession`, `untrackSession` and `setPrefs` the way the host does.
- `node scripts/screenshots.mjs` writes `docs/screenshots/`. 0.2 adds `board-dark.png`, `board-narrow-dark.png`, `board-light.png`, `customize-open-dark.png`, `detail-sections-hidden-dark.png`, `dock-default-dark.png`, `dock-default-light.png`, `dock-rearranged-dark.png` (moved by dragging tabs: Activity joined the graph's group, the git group folded) and `dock-inspector-maximized-dark.png`. The script fails on any page error or CSP violation.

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
| 3 | The mock badge was white text on orange in the light theme (about 2.9:1). | 0.2: the badge is ink-2 text in a dashed ink-3 outline, and the banner a 6% tint. Mock is still signalled by the banner, the badge and the scenario title. |
| 4 | Commit-row time column was misaligned (the attribution column was `auto`). | Attribution column fixed at 184px, right-aligned; the empty cell is kept. |
| 5 | Collapsing a tree node re-rendered its children at the top level (the orphan fallback used the "visited" set). | Reachability is computed independently of collapse state. Verified with Left/Right key tests (5 → 4 → 5 nodes). |
| 6 | Middle truncation on prose ("implem… limiter") read badly. | Middle truncation only for shell/read/write summaries and paths; end ellipsis elsewhere. |
| 7 | Agent details pushed the tree off-screen when an agent was selected. | Details collapsed by default (persisted). Tree keeps a 112px minimum. |
| 8 | Redundant data: per-agent tool counts, an "Agents" header with counts, an empty commit panel, filter labels, and an agent column while filtered to one agent. | Removed or hidden (see "Reviewing the plan against the brief"). |
| 9 | Keyboard | Visible 1px `focusBorder` outline on every control. Roving arrows; `/` and Esc; tabs use `role=tab` with arrow keys. Tree toggles are `tabindex=-1` because Left/Right covers them. |
| 10 | Contrast (Dark Modern values) | Ink-2 #9d9d9d on #1f1f1f is about 6.3:1. Light #6b6b6b on #fff is about 5.3:1. Ink-3 (about 3:1) carries only lines, outlines and secondary ids, never the only copy of a fact. |
| 11 | Motion | The arrival fade and the breathing running dot. `prefers-reduced-motion` disables all animation and transition. Screenshots use `reducedMotion: 'reduce'`. |
| 12 | Anti-patterns | No gradients, glow, emoji, KPI cards or large radii. No hue except error. No uppercase labels (0.2 removed the glance strip's), no " · " meta strings, no arrows in buttons. |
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
| 23 | 0.2 board: agent names cut to "general…" because each row sized its own columns. | Agent rows use a shared subgrid (`fit-content(28ch) fit-content(10ch) 1fr`), so names keep their width and columns line up. |
| 24 | 0.2 board: the lead's task ("general-purpose: i… -bucket limiter") was middle-truncated. | Middle truncation only for Bash, Read, Write, Edit, Grep and Glob; other summaries end with an ellipsis. |
| 25 | 0.2: worktree names used "detached · folder". | Now "folder (detached)". Agent totals read "2 not finished, 3 done". |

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
