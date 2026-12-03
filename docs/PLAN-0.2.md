# 0.2 plan: multi-session board, customizable view, scoped worktrees, monochrome theme

Source: feedback from a user of 0.1.2. Four changes, each shippable on its own.

## 1. Several sessions on one screen

- The host tracks N sessions at once (cap 6). One `MonitorController` per tracked session.
- Tracked by default: every Claude Code session running in this workspace (when `autoFollow` is on).
  The user adds more with "Track Session…" (picker, same list as Select Live Session) and removes with the
  pane's "Stop tracking" button. Tracked ids persist in workspaceState.
- Webview has two screens:
  - **Board** (shown when 2+ sessions are tracked and none is focused): a responsive grid of panes, one per
    session. Each pane: title, project, running/ended, agents with what each is doing now, worktrees this
    session committed into, last commit. Click a pane (or Enter) → focus.
  - **Detail**: today's full dashboard for the focused session. A session switcher row at the top lists the
    tracked sessions (and "All sessions" to go back to the board). With exactly one tracked session, the
    detail screen is shown directly and the switcher is hidden.
- Mock Mode: "Open Mock Scenario" gets an extra entry "Several sessions" that tracks three scenarios at once
  (each its own replay), so the board can be tested with no disk or Git access.
- Protocol: see `BoardModel`, `BoardPane`, `ViewPrefs` and the new messages in `src/shared/types.ts`.
  `model`/`activities`/`select` keep meaning "the focused session".

## 2. Customizable view

- A "Customize view" button in the top bar opens a small popover with checkboxes, grouped:
  Sections (at-a-glance, agents, activity, worktrees, commits, session info),
  Details (agent ids, model, timestamps, error counts, worktree paths),
  Worktrees shown (committed by this session / used by this session / all in the repo).
- Hidden sections are removed from layout (the remaining ones take the space), not just collapsed.
- Saved in the `claudeAgentLens.view` setting (object, user scope), so it survives reloads and syncs.
  Host → webview `prefs`; webview → host `setPrefs`. Settings UI edits are picked up live.

## 3. Worktrees: only the ones this session touched

- Today `correlate()` lists every worktree of the repository (`git worktree list`), which on a machine with
  many worktrees floods the view.
- New rule, scope `committed` (default): a worktree is shown only when this session made a commit in it.
  Evidence, in order: a `CommitClaim` whose `cwd` lies inside the worktree; else an attributed commit that is
  the worktree's HEAD or is reachable from its HEAD and not from main's HEAD (main: reachable from main HEAD
  and the claim has no better match).
- Scope `active`: committed ones plus worktrees an agent's cwd lies in. Scope `all`: today's behaviour.
- The commit graph keeps all loaded commits, but branch-overview cards follow the scope.
- Sidebar tree (`src/ui/tree.ts`) and glance strip follow the same scope.

## 4. Theme: monochrome, from the icon

The icon is off-white strokes on graphite (#1e1f24). The current UI gives each worktree its own hue
(blue, purple, cyan…) on lanes, chips and card top borders. With several worktrees this reads as decoration.

Token plan:
- Colours still come from the VS Code theme (light themes must work). No hue for identity.
- `--am-ink`: foreground. `--am-ink-2`: descriptionForeground. `--am-ink-3`: foreground at ~35% (lanes, rules).
- `--am-accent`: foreground at full strength, used for "selected / related to selection". `focusBorder` only
  for keyboard focus rings.
- Status hue is allowed in exactly two places: error (errorForeground) and running (a small filled dot in
  `--am-ink`, breathing slowly, the one motion in the UI; respects prefers-reduced-motion).
  Completed = muted check. No end recorded = muted "?". Green and yellow are gone.
- Worktrees and graph lanes: all lanes drawn in `--am-ink-3`; the lanes/chips of the hovered or selected
  worktree are drawn in `--am-ink`. Identity comes from the name, lane position and node shape, not hue.
- Branch chips: 1px `--am-ink-3` outline, no coloured left edge, no coloured card top borders.
- Mock banner: neutral panel background with a text label, no orange.

Type and copy:
- Sentence-case section titles. No ALL-CAPS labels (glance strip has them today). No " · " meta strings; use
  separate, spaced elements. No "→" in buttons. Copy follows `unslop-writing` rules.
- One bold element per pane: the running agent's current command (mono, full ink). The rest is quiet.

Board pane wireframe:

```
┌───────────────────────────────────────┐
│ fix auth middleware        cc-vis   ● │  ● = running dot, absent when ended
│                                       │
│ Lead agent        Bash  npm test      │  current command = the one bold thing
│   general-purpose Edit  src/auth.ts   │
│   Explore         Done                │
│                                       │
│ agent/feat-a      2 commits  0f2afa4  │  only worktrees it committed into
│                         Stop tracking │
└───────────────────────────────────────┘
```

## Ownership while building (two agents in parallel)

- **Host agent**: `src/**` except `src/shared/glance.ts` and `src/ui/webviewHtml.ts`; `package.json`;
  `tests/**`; `src/mock/**`. Must not edit `webview/**`, `scripts/preview*`, `scripts/sample-model.ts`.
- **Webview agent**: `webview/**`, `src/shared/glance.ts`, `src/ui/webviewHtml.ts`, `scripts/preview*.{mjs,css}`,
  `scripts/sample-model.ts`, `scripts/screenshots.mjs`, `docs/DESIGN.md`. Must not edit other `src/**`.
- Contract (`src/shared/types.ts` board/prefs section) is owned by the manager. Ask, don't change.

---

# Phase 2 (user feedback during build): workspace layout, colour, agent graph

## 5. Arrange-your-own dashboard

- Every section is a panel in a docking layout (library: `dockview-core`, vanilla TS, zero deps; the same
  model as VS Code's own editor groups). Panels: Board, At a glance, Agent graph, Agents (tree), Inspector,
  Activity (timeline + terminal), Worktrees, Commits, Session info.
- The user drags a panel by its tab to the left/right/top/bottom of another, or into it as a tab; resizes
  with sashes (horizontal and vertical); collapses/maximizes a panel; closes it; adds it back from
  "Customize view" (which lists panels with on/off and keeps the Details + Worktrees-shown options).
- "Reset layout" restores the default. Layout is saved in `ViewPrefs.layout` (dockview JSON, opaque to the
  host, size-capped) so it survives reloads.
- Responsive: under ~760px wide the layout collapses to one column of stacked tabs; it is restored when wider.
- Panel API (shared by all panel authors): `webview/panels/<id>.ts` exports
  `{ id, title, create(el: HTMLElement, ctx: Ctx): { update(): void; dispose(): void } }`; the layout shell
  owns `ctx` and calls `update()` on every model/delta/prefs change.

## 6. Colour: two accents from our palette

Base stays graphite + off-white (icon). Two accents, used for meaning only, never decoration:
- **Signal (steel blue)**: live / running / selected / "this is where to look". Dark `#7fa7c9`, light `#3f6e96`.
- **Attention (amber)**: pending, waiting for a result, not proven, paused. Dark `#d9a45b`, light `#94651c`.
- Error keeps `errorForeground`. Success stays quiet (muted check).
Tokens: `--am-signal`, `--am-signal-weak` (≈18% mix into bg), `--am-attn`, `--am-attn-weak`; picked by
`body.vscode-light` / `vscode-dark` / `vscode-high-contrast` (HC: fall back to foreground + focusBorder).
Use colour + small components (dots, bars, count pills, node borders) to cut text.

## 7. Agent graph (React Flow) + inspector

- New panel "Agent graph": `@xyflow/react` (React 19) mounted only inside this panel; tree layout with
  `@dagrejs/dagre`, top → bottom. Nodes:
  - Lead agent (top), subagents as children (nested subagents under their parent).
  - Under each agent: its terminal runs (Bash/PowerShell) and commits it made. Reads/edits/searches are
    folded into a count chip on the agent node ("14 reads · 6 edits" as chips, not text), expandable.
  - Edges: parent → child labelled by the task (Agent tool `description`); agent → commit.
- Live: running node has signal border + breathing dot; pending tool = amber; error = red border.
  New nodes appear without re-layout jumps (stable positions for existing nodes). Pan/zoom, fit view,
  minimap off by default.
- Click a node → Inspector panel (and selection sync with tree/timeline/commits):
  - Agent: the instruction its parent gave (full Agent tool prompt, loaded on demand), status, model,
    worktree, its timeline, its terminal runs, its commits.
  - Commit: sha, subject, files (commitDetail), which agent made it, the tool call that ran `git commit`,
    and the instruction the parent agent gave that agent ("why").
  - Terminal run: command, output (activityDetail), exit code.

Contract additions (manager): `AgentView.launchActivityId?` (id of the parent's Agent tool activity),
`CommitView.attributions[].activityId?` (tool activity whose output proves the commit). The host returns the
full prompt of an Agent launch as `command` in `activityDetail`.

---

# Phase 3 (user feedback after live smoke): panels per session

User: "Can't I see two sessions' graphs at the same time? Not only the graph: every window of a session
should be addable to the workspace, and each must show which session its data belongs to. Also a mini graph
on the board."

## 8. Session-bound panels

- Every panel instance is bound to either **Focused session** (follows the switcher, today's behaviour) or a
  **specific session id** (pinned). Binding lives in the dockview panel params and persists with the layout.
- "Add panel" (Customize and a `+` in each group header): pick the panel type, then the session (Focused,
  or any tracked session). Several instances of the same type are allowed (e.g. two Agent graphs side by side).
- Every panel shows its session: the tab title is `<Panel>` plus a session label chip (short session title,
  running dot); the panel header repeats it with the full title on hover. Pinned panels for a session that
  is no longer tracked show "Session no longer tracked" with "Track again" / "Close".
- Session identity without hue: a small index glyph per tracked session (1–6, assigned in tracking order,
  stable while tracked), used on the tab chip, board pane header and switcher, so panels and panes can be
  matched at a glance. Colour stays reserved for state.
- Inspector: bound like any panel; a Focused-bound inspector follows the last node clicked in ANY panel and
  shows that node's session label. A pinned inspector only takes clicks from panels of its session.
- The webview tells the host which sessions it needs: `subscribe { sessions }` = the set of pinned sessions
  in the current layout (focused is implicit). The host streams model/activities/select/inspect for those,
  tagged with `session`. Webview keeps one store + one Ctx per session.

## 9. Board mini graph

- Each board pane draws a small, read-only SVG tree from BoardPane.agents (depth) and recentCommits:
  lead → subagents, a commit dot under the agent that made it, running = signal, failed = red.
  ~120px tall, scales with the pane; clicking a node opens that session focused with that node inspected.

## 10. Check from the live smoke

In the live run, the wt-a session's lead commit `8cc182a docs: add plan` did not appear on its board pane
(the subagent commits did). Find out why (claim not detected? attribution? recentCommits filter?) and fix
if it is ours.
