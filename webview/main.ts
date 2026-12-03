// Claude Agent Lens webview entry. Receives ViewModel snapshots from the host and renders them.
// Security: every piece of model data reaches the DOM via textContent/createTextNode (see render/dom.ts).
import { DEFAULT_VIEW_PREFS, MAX_SUBSCRIBED, type AgentView, type BoardModel, type BoardPane, type HostMessage, type ViewModel, type ViewPrefs, type WebviewMessage } from '../src/shared/types';
import { h, icon, cls, fmtTime, fmtDateTime } from './render/dom';
import { type Ctx, type InspectTarget, type SessionLabel, type UiState, DEFAULT_UI, emptyNote } from './render/ctx';
import { ActivityStore, DetailCache } from './render/store';
import { InteractionGuard, graftAround, keepableActive } from './render/preserve';
import { renderBoard, renderSwitcher, runDot, onMiniGraphPick } from './render/board';
import { renderCustomize, renderAddRow, type AddOpts } from './render/customize';
import { lastSeg } from '../src/shared/glance';
import { Dock, NARROW_PX, FOCUS, bindingOf, isPrimary, typeOf, type PanelRef, type PanelSource, type TabBadge } from './layout/dock';
import { tabBadges } from './layout/badges';
import { glyphOf, sessionChip, syncGlyphs } from './layout/sessions';
import { PANELS, PANEL_BY_ID, type SectionKey } from './panels';

interface VsCodeApi {
  postMessage(msg: WebviewMessage): void;
  getState(): unknown;
  setState(s: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();

// ---------------- per-session state ----------------
// The host streams the focused session plus every session pinned by a panel, each message tagged with its
// session id ('' = the idle source with nothing tracked). Each session keeps its own model, activity store,
// detail caches and view state (UiState); panels see one through a Ctx.

/** Pending render work per session: 0 none, 1 activity rows only, 2 everything. */
type Level = 0 | 1 | 2;

interface Sess {
  id: string;
  model: ViewModel | null;
  ui: UiState;
  agents: Map<string, AgentView>;
  agentsOf: ViewModel | null;
  store: ActivityStore;
  details: DetailCache;
  commitDetails: Map<string, string>;
  requested: Set<string>;
  fresh: Set<string>;
  loadingMoreFrom: number | null;
  inspectSent: string;
  inspectTimer: ReturnType<typeof setTimeout> | undefined;
  pending: Level;
  /** The Ctx of panels pinned to this session, made when its first model arrives. */
  ctx: Ctx | null;
}

const sessions = new Map<string, Sess>();

// View state per session id survives reloads (webview state), at most MAX_SAVED_SESSIONS.
const MAX_SAVED_SESSIONS = 12;
let savedUi: Record<string, UiState> = {};
/** View state saved by the single-session webview (v1): given to the first session that shows up. */
let legacyUi: UiState | null = null;
{
  const raw = vscode.getState() as (Omit<Partial<UiState>, 'v'> & { v?: number; by?: Record<string, UiState> }) | undefined;
  const fill = (u: Partial<UiState>): UiState => ({ ...structuredClone(DEFAULT_UI), ...u, v: 1, filters: { ...DEFAULT_UI.filters, ...(u.filters ?? {}) } });
  if (raw?.v === 2 && raw.by && typeof raw.by === 'object') for (const [k, u] of Object.entries(raw.by)) savedUi[k] = fill(u);
  else if (raw?.v === 1) legacyUi = fill(raw as Partial<UiState>);
}

function saveUi(s: Sess): void {
  delete savedUi[s.id];
  savedUi[s.id] = s.ui;
  const keys = Object.keys(savedUi);
  if (keys.length > MAX_SAVED_SESSIONS) savedUi = Object.fromEntries(keys.slice(-MAX_SAVED_SESSIONS).map((k) => [k, savedUi[k]!]));
  vscode.setState({ v: 2, by: savedUi });
}

let board: BoardModel | null = null;
let prefs: ViewPrefs = structuredClone(DEFAULT_VIEW_PREFS);
let customizeOpen = false;
/** The last prefs this webview sent; echoes that differ are stale and ignored until the matching one arrives. */
let prefsPending: ViewPrefs | null = null;
let prefsPendingTimer: ReturnType<typeof setTimeout> | undefined;
/** Scroll positions of focus-bound panels per session, restored when that session is focused again. */
const sessionScrolls = new Map<string, Map<string, number>>();
let pendingScrolls: Map<string, number> | null = null;
let frame = 0;
/** Prefs, board, layout or popover changed: every panel re-renders. */
let globalAll = true;
/** Session of the last model received while no board says which one is focused. */
let lastModelSid = '';
/** Session focused at the last render. */
let lastFocus: string | null = null;
/** Session of the last node clicked in any panel; a focus-bound Inspector shows it. Reset when focus changes. */
let lastInspected: string | null = null;

const post = (msg: WebviewMessage): void => vscode.postMessage(msg);

const TAGGED = new Set<WebviewMessage['type']>(['selectAgent', 'commitDetail', 'activityDetail', 'loadMoreCommits', 'replay', 'inspect']);
/** Messages about one session's data carry its id ('' = the idle source, sent untagged). */
function sendFor(s: Sess, msg: WebviewMessage): void {
  post(s.id && TAGGED.has(msg.type) && !('session' in msg && msg.session) ? { ...msg, session: s.id } as WebviewMessage : msg);
}

function sess(id: string): Sess {
  const have = sessions.get(id);
  if (have) return have;
  let ui = savedUi[id];
  if (!ui && legacyUi) { ui = legacyUi; legacyUi = null; }
  const view = ui ?? structuredClone(DEFAULT_UI);
  const s: Sess = {
    id, model: null, ui: view, agents: new Map(), agentsOf: null,
    store: new ActivityStore(), commitDetails: new Map(), requested: new Set(), fresh: new Set(),
    loadingMoreFrom: null, inspectSent: inspectKey(view.inspect), inspectTimer: undefined, pending: 2,
    details: new DetailCache((m) => sendFor(s, m), () => schedule('activity', s)),
    ctx: null,
  };
  sessions.set(id, s);
  return s;
}

const tracked = (id: string): boolean => !board || board.panes.length === 0 ? id === lastModelSid : board.panes.some((p) => p.id === id);
const paneOf = (id: string): BoardPane | undefined => board?.panes.find((p) => p.id === id);

/** Focused session id: the board's focus, else the only tracked session, else the idle one; null = board overview. */
function focusKey(): string | null {
  if (board && board.panes.length) {
    if (board.focus) return board.focus;
    return board.panes.length === 1 ? board.panes[0]!.id : null;
  }
  return lastModelSid;
}
const focusSess = (): Sess | undefined => { const k = focusKey(); return k === null ? undefined : sessions.get(k); };

/** The session a focus-bound Inspector shows: the last one clicked in, while it is still tracked and loaded. */
function inspectSess(): Sess | undefined {
  const s = lastInspected !== null ? sessions.get(lastInspected) : undefined;
  return s?.model?.state === 'ok' && tracked(s.id) ? s : focusSess();
}

function update(s: Sess, patch: Partial<UiState>): void {
  s.ui = { ...s.ui, ...patch };
  saveUi(s);
  if ('inspect' in patch) postInspect(s);
  schedule('all', s);
}

// The host keeps each session's inspect target, so a reopened dashboard shows the same thing.
const INSPECT_DELAY_MS = 200;
function inspectKey(t: UiState['inspect']): string { return t ? `${t.kind}:${t.id}` : ''; }
function postInspect(s: Sess): void {
  clearTimeout(s.inspectTimer);
  s.inspectTimer = setTimeout(() => {
    if (inspectKey(s.ui.inspect) === s.inspectSent) return;
    s.inspectSent = inspectKey(s.ui.inspect);
    sendFor(s, { type: 'inspect', target: s.ui.inspect });
  }, INSPECT_DELAY_MS);
}

const DEFAULT_SESSION_UI: Partial<UiState> = {
  inspect: null,
  selectedAgent: null,
  selectedCommit: null,
  selectedWorktree: null,
  expanded: [],
  collapsed: [],
  tab: DEFAULT_UI.tab,
  rowLimit: DEFAULT_UI.rowLimit,
  detailsOpen: false,
};

/** Back to defaults when a session's data source changes: selection, open commit, expanded rows, tab. */
function resetView(s: Sess): void {
  s.fresh = new Set();
  s.loadingMoreFrom = null;
  s.commitDetails.clear();
  s.requested.clear();
  update(s, { ...DEFAULT_SESSION_UI });
}

/** Scroll positions of the focus-bound panels, kept for when this session is focused again. */
function captureScrolls(sid: string | null, root: Element | null): void {
  if (sid === null || !root?.querySelector('.dock-host:not([hidden])')) return;
  const map = new Map<string, number>();
  root.querySelectorAll<HTMLElement>('.am-slot[data-binding="focus"] [data-scroll]').forEach((el) => map.set(scrollKey(el), el.scrollTop));
  sessionScrolls.set(sid, map);
}

/** Neutral observation (never a status claim): how long since the newest recorded event, relative to updatedAt. */
function lastEventText(s: Sess, m: ViewModel): string | null {
  const latest = s.store.newestMs;
  if (!Number.isFinite(latest)) return null;
  const sec = Math.max(0, Math.round((m.updatedAt - latest) / 1000));
  if (sec < 10) return 'Last event just now';
  if (sec < 60) return `Last event ${sec} s ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `Last event ${min} min ago`;
  const hr = Math.round(min / 60);
  return hr < 48 ? `Last event ${hr} h ago` : `Last event ${Math.round(hr / 24)} d ago`;
}

function requestDetail(s: Sess, sha: string | null): void {
  if (sha && !s.requested.has(sha)) {
    s.requested.add(sha);
    sendFor(s, { type: 'commitDetail', sha });
  }
}

function setPrefs(next: ViewPrefs): void {
  prefs = next;
  prefsPending = next;
  clearTimeout(prefsPendingTimer);
  prefsPendingTimer = setTimeout(() => { prefsPending = null; }, 3000);
  post({ type: 'setPrefs', prefs: next });
  dock?.reconcile();
  schedule();
}

const prefsKey = (p: ViewPrefs): string => JSON.stringify([
  Object.keys(p.sections).sort().map((k) => [k, p.sections[k as keyof ViewPrefs['sections']]]),
  Object.keys(p.fields).sort().map((k) => [k, p.fields[k as keyof ViewPrefs['fields']]]),
  p.worktreeScope,
]);

/** Running state of a session: the board's word when there is one, else the mock replay's. */
function sessionRunning(s: Sess): boolean | null {
  const pane = paneOf(s.id);
  if (pane) return pane.running;
  return s.model?.replay ? s.model.replay.playing : null;
}

function sessionLabel(s: Sess): SessionLabel {
  const pane = paneOf(s.id);
  const m = s.model;
  const title = pane?.title ?? m?.session?.title ?? (m?.session ? `Session ${m.session.sessionId.slice(0, 8)}` : 'No session');
  return { id: s.id, title, index: (board?.panes.length ?? 0) >= 2 ? glyphOf(s.id) ?? 0 : 0, running: sessionRunning(s) === true };
}

const inspectOf = (s: Sess, kind: InspectTarget['kind'], id: string | null): InspectTarget | null => {
  if (id) return { kind, id };
  return s.ui.inspect?.kind === kind ? null : s.ui.inspect;
};

function selectAgent(s: Sess, key: string | null): void {
  update(s, { selectedAgent: key, rowLimit: DEFAULT_UI.rowLimit, inspect: inspectOf(s, 'agent', key) });
  sendFor(s, { type: 'selectAgent', agentKey: key });
}

function selectCommit(s: Sess, sha: string | null): void {
  update(s, { selectedCommit: sha, inspect: inspectOf(s, 'commit', sha) });
  requestDetail(s, sha);
}

// ---------------- Ctx objects ----------------
// One Ctx per binding: each session's own (pinned panels), the focused session's (focus-bound panels), and the
// focus-bound Inspector's (follows the last pick). A Ctx is made when its session first has a model and is
// filled in place before its panels update. Picking a node in any panel moves lastInspected to that session.

type Loaded = Sess & { model: ViewModel };

/** The data part of a Ctx, from session s. */
function ctxData(s: Loaded, changed: Ctx['changed']): Omit<Ctx, 'setPrefs' | 'loadMoreCommits' | 'update' | 'post' | 'selectAgent' | 'selectCommit' | 'setInspect' | 'activityDetail' | 'commitDetail'> {
  const m = s.model;
  if (s.agentsOf !== m) { s.agents = new Map(m.agents.map((a) => [a.key, a])); s.agentsOf = m; }
  return {
    session: sessionLabel(s), model: m, ui: s.ui, inspect: s.ui.inspect, prefs, running: sessionRunning(s), agents: s.agents,
    commitDetails: s.commitDetails, fresh: s.fresh, store: s.store, details: s.details, loadingMoreFrom: s.loadingMoreFrom,
    changed, board, shown: dock ? dock.types() : new Set(),
  };
}

function makeCtx(resolve: () => Sess | undefined, first: Loaded): Ctx {
  const S = (): Sess | undefined => resolve() ?? focusSess();
  const c: Ctx = {
    ...ctxData(first, 'all'),
    setPrefs,
    loadMoreCommits() {
      const s = S();
      if (!s?.model || s.loadingMoreFrom !== null) return;
      s.loadingMoreFrom = s.model.git.commits.length;
      sendFor(s, { type: 'loadMoreCommits' });
      schedule('all', s);
    },
    update(patch) { const s = S(); if (s) update(s, patch); },
    post(msg) { const s = S(); if (s) sendFor(s, msg); },
    selectAgent(key) {
      const s = S();
      if (!s) return;
      if (key !== null) lastInspected = s.id;
      selectAgent(s, key);
    },
    selectCommit(sha) {
      const s = S();
      if (!s) return;
      if (sha !== null) lastInspected = s.id;
      selectCommit(s, sha);
    },
    setInspect(t) {
      const s = S();
      if (!s) return;
      if (t !== null) lastInspected = s.id;
      if (t?.kind === 'agent') selectAgent(s, t.id);
      else if (t?.kind === 'commit') selectCommit(s, t.id);
      else update(s, { inspect: t });
    },
    activityDetail(id) {
      const s = S();
      if (!s) return undefined;
      if (!s.details.get(id)) s.details.request(id);
      return s.details.get(id);
    },
    commitDetail(sha) {
      const s = S();
      if (!s) return undefined;
      requestDetail(s, sha);
      return s.commitDetails.get(sha);
    },
  };
  filledFrom.set(c, first.id);
  return c;
}

let focusCtx: Ctx | null = null;
let inspectCtx: Ctx | null = null;
/** Session each Ctx was last filled from. */
const filledFrom = new WeakMap<Ctx, string>();
/** Ctx objects with changes their panels have not seen (this render). */
const dirty = new Set<Ctx>();

const loaded = (s: Sess | undefined): s is Loaded => !!s?.model;

/** The Ctx of a binding for session s (made on first use). */
function ctxFor(kind: 'focus' | 'inspect' | 'pinned', s: Loaded): Ctx {
  if (kind === 'focus') return focusCtx ??= makeCtx(focusSess, s);
  if (kind === 'inspect') return inspectCtx ??= makeCtx(inspectSess, s);
  return s.ctx ??= makeCtx(() => s, s);
}

function fill(c: Ctx, s: Loaded, changed: Ctx['changed']): void {
  Object.assign(c, ctxData(s, changed));
  filledFrom.set(c, s.id);
}

/** Fill every Ctx whose session has pending changes (or that now shows another session). */
function refreshCtxs(): void {
  dirty.clear();
  badgeCache.clear();
  const pairs: ['focus' | 'inspect' | 'pinned', Sess | undefined][] = [['focus', focusSess()], ['inspect', inspectSess()], ...[...sessions.values()].map((s): ['pinned', Sess] => ['pinned', s])];
  for (const [kind, s] of pairs) {
    if (!loaded(s)) continue;
    const c = ctxFor(kind, s);
    const level: Level = globalAll || filledFrom.get(c) !== s.id ? 2 : s.pending;
    if (!level) continue;
    fill(c, s, level === 2 ? 'all' : 'activity');
    dirty.add(c);
  }
}

const badgeCache = new Map<Ctx, Map<string, TabBadge>>();
function badgesOf(c: Ctx): Map<string, TabBadge> {
  let b = badgeCache.get(c);
  if (!b) { b = tabBadges(c); badgeCache.set(c, b); }
  return b;
}

/** Which Ctx kind and session a panel instance shows. */
function boundTo(p: PanelRef): { kind: 'focus' | 'inspect' | 'pinned'; s: Sess | undefined } {
  if (p.binding !== FOCUS && p.type !== 'board') return { kind: 'pinned', s: sessions.get(p.binding) };
  if (p.type === 'inspector') return { kind: 'inspect', s: inspectSess() };
  return { kind: 'focus', s: focusSess() };
}

function placeholder(title: string, body: string, actions: HTMLElement[] = []): HTMLElement {
  return h('div', { class: 'state-pad slot-note' }, emptyNote(title, body), actions.length ? h('div', { class: 'slot-actions' }, actions) : null);
}

/** What a panel shows: its session's Ctx, or a note while that session is loading, unreadable or untracked. */
function panelSource(p: PanelRef): PanelSource {
  const { kind, s } = boundTo(p);
  if (kind !== 'pinned') {
    if (!loaded(s)) return { note: placeholder('Loading session…', 'Waiting for the data of this session.') };
    return { ctx: ctxFor(kind, s), sid: s.id };
  }
  if (!tracked(p.binding)) {
    return {
      note: placeholder('Session no longer tracked', p.title ? `${p.title}. Track it again to show its data here.` : 'Track it again to show its data here.', [
        h('button', { type: 'button', class: 'btn', 'data-focus': `track:${p.id}`, onclick: () => post({ type: 'trackSession', id: p.binding }) }, icon('plus'), 'Track again'),
        h('button', { type: 'button', class: 'btn', 'data-focus': `close:${p.id}`, onclick: () => p.close() }, icon('x'), 'Close'),
      ]),
    };
  }
  if (!loaded(s)) return { note: placeholder('Loading session…', 'Waiting for the data of this session.') };
  if (s.model.state !== 'ok') {
    const copy = STATE_COPY[s.model.state];
    return { note: placeholder(copy.title, s.model.message || copy.body) };
  }
  return { ctx: ctxFor('pinned', s), sid: s.id };
}

function chipFor(p: PanelRef): HTMLElement | null {
  if (p.type === 'board' || !board || board.panes.length < 2) return null;
  if (p.binding !== FOCUS) {
    const pane = paneOf(p.binding);
    return sessionChip({ title: pane?.title ?? p.title ?? 'Session', glyph: glyphOf(p.binding), running: !!pane?.running, follows: false, gone: !pane });
  }
  const s = boundTo(p).s;
  if (!s) return null;
  const l = sessionLabel(s);
  return sessionChip({ title: l.title, glyph: glyphOf(s.id), running: l.running, follows: s.id === focusKey() });
}

// ---------------- subscribe ----------------
// The host streams full data for the focused session plus the sessions pinned by panels in the layout.

const SUBSCRIBE_DELAY_MS = 150;
let subscribeTimer: ReturnType<typeof setTimeout> | undefined;
let subscribed: string | null = null;

/** Distinct pinned session ids in the layout (the saved one before the dock exists), in layout order. */
function pinnedSessions(): string[] {
  const refs: { type: string; binding: string }[] = dock
    ? dock.panels()
    : Object.entries((prefs.layout as { panels?: Record<string, { params?: unknown }> } | undefined)?.panels ?? {})
      .map(([id, x]) => ({ type: typeOf(id), binding: bindingOf(x?.params) }));
  const out: string[] = [];
  for (const r of refs) if (r.type !== 'board' && r.binding !== FOCUS && !out.includes(r.binding)) out.push(r.binding);
  return out;
}

function scheduleSubscribe(force = false): void {
  if (force) subscribed = null;
  clearTimeout(subscribeTimer);
  subscribeTimer = setTimeout(() => {
    const list = pinnedSessions().slice(0, MAX_SUBSCRIBED);
    const key = JSON.stringify(list);
    if (key === subscribed) return;
    subscribed = key;
    post({ type: 'subscribe', sessions: list });
  }, SUBSCRIBE_DELAY_MS);
}

// ---------------- top bar / banners ----------------

/** Panel types and sessions offered by "Add panel" (Customize and the `+` of each group). */
function addOptions(add: (type: string, binding: string) => void): AddOpts {
  const pinned = pinnedSessions().filter((id) => tracked(id));
  const full = pinned.length >= MAX_SUBSCRIBED;
  const panes = board && board.panes.length >= 2 ? board.panes : [];
  return {
    types: PANELS.filter((p) => p.id !== 'board').map((p) => ({ id: p.id, title: p.title })),
    sessions: [
      { value: FOCUS, label: 'Focused session' },
      ...panes.map((p) => ({ value: p.id, label: `${glyphOf(p.id) ?? ''} ${p.title}`.trim(), disabled: full && !pinned.includes(p.id) })),
    ],
    ...(full ? { note: `You can pin panels to at most ${MAX_SUBSCRIBED} sessions. Close one session's panels to pin another.` } : {}),
    add,
  };
}

/** Add a panel instance; a focus-bound one of a type not in the layout switches that section on. */
function addPanel(type: string, binding: string, group?: Parameters<Dock['addInstance']>[3]): void {
  if (!dock || !PANEL_BY_ID.has(type)) return;
  const id = dock.addInstance(type, binding, binding === FOCUS ? undefined : paneOf(binding)?.title, group);
  if (isPrimary(id) && id in prefs.sections && !prefs.sections[id as SectionKey]) setPrefs({ ...prefs, sections: { ...prefs.sections, [id]: true } });
  scheduleSubscribe();
  schedule();
}

function customizeButton(): HTMLElement {
  const shown = dock?.ids() ?? new Set<string>();
  const extras = (dock?.panels() ?? []).filter((p) => !isPrimary(p.id));
  return renderCustomize({
    prefs,
    open: customizeOpen,
    panels: [
      ...PANELS
        .filter((p) => p.id !== 'board' || (board?.panes.length ?? 0) >= 2)
        .map((p) => ({ id: p.id, title: p.title, on: p.id === 'board' ? shown.has('board') : prefs.sections[p.id as SectionKey] })),
      ...extras.map((p) => ({ id: p.id, title: PANEL_BY_ID.get(p.type)?.title ?? p.type, on: true, chip: chipFor(p), session: p.binding === FOCUS ? 'Focused session' : paneOf(p.binding)?.title ?? p.title ?? 'Session' })),
    ],
    add: addOptions((type, binding) => addPanel(type, binding)),
    setOpen(open) {
      customizeOpen = open;
      schedule();
      // Opening moves focus into the popover; closing returns it to the button.
      requestAnimationFrame(() => document.querySelector<HTMLElement>(open ? '.pop input' : '[data-focus="customize"]')?.focus());
    },
    move(id, to, target) { dock?.move(id, to, target); },
    togglePanel(id, on) {
      if (!isPrimary(id)) {
        if (!on) dock?.remove(id);
        schedule();
        return;
      }
      if (id === 'board') {
        if (on) dock?.reveal('board'); else dock?.remove('board');
        schedule();
        return;
      }
      setPrefs({ ...prefs, sections: { ...prefs.sections, [id]: on } });
      if (on) dock?.reveal(id);
    },
    resetLayout() {
      if (!dock) return;
      if (dock.isNarrow) { dock.setNarrow(false); dock.reset(); dock.setNarrow(true); } else dock.reset();
      schedule();
    },
    setPrefs,
  });
}

function renderTopBar(s: Sess, m: ViewModel): HTMLElement {
  const mode = m.mode;
  const running = sessionRunning(s);
  const word = mode === 'none' ? 'No source'
    : running === false ? (mode === 'mock' ? 'Paused' : 'Ended')
    : mode === 'mock' ? 'Mock' : 'Live';
  const badge = h('span', { class: cls('mode', `mode-${mode}`, running && 'is-running', running === false && mode === 'mock' && 'is-paused'), title: mode === 'mock' ? 'Synthetic scenario data, not a real Claude Code session' : mode === 'live' ? 'Reading a local Claude Code session log' : 'No data source' },
    running ? runDot() : mode === 'live' && running === null ? h('span', { class: 'live-dot', 'aria-hidden': 'true' }) : null,
    word);
  const title = m.session?.title || (m.session ? `Session ${m.session.sessionId.slice(0, 8)}` : 'No session');

  const d = m.diagnostics;
  const warn = d.malformed > 0
    ? h('span', { class: 'diag', title: `${d.malformed} log lines could not be parsed and were skipped.` }, icon('warning'), `${d.malformed} skipped`)
    : null;

  return h('header', { class: 'topbar' },
    h('div', { class: 'topbar-id' },
      badge,
      h('h1', { class: 'session-title', title: m.session?.file ?? title }, title),
      m.project ? h('span', { class: 'project', title: m.project }, lastSeg(m.project)) : null,
      h('span', { class: 'updated', title: `View updated ${fmtDateTime(m.updatedAt)}` }, fmtTime(m.updatedAt)),
      h('span', { class: 'updated', 'data-last-event': '', title: 'Time since the newest event in the log. This is an observation, not a status.' }, lastEventText(s, m) ?? ''),
      warn),
    h('div', { class: 'topbar-actions' },
      h('button', { type: 'button', class: 'btn btn-icon', 'data-focus': 'refresh', title: 'Refresh', 'aria-label': 'Refresh', onclick: () => post({ type: 'refresh' }) }, icon('refresh')),
      customizeButton()));
}

function renderMockBanner(m: ViewModel): HTMLElement | null {
  if (m.mode !== 'mock') return null;
  return h('div', { class: 'mock-banner', role: 'note' },
    h('strong', null, 'Mock mode.'),
    ' Agent Lens reads no Claude Code log and no Git repository.');
}

function renderReplay(m: ViewModel): HTMLElement | null {
  const r = m.replay;
  if (!r) return null;
  const pct = r.end > 0 ? Math.min(100, Math.round((r.t / r.end) * 100)) : 0;
  const done = r.end > 0 && r.t >= r.end;
  return h('div', { class: 'replay', role: 'toolbar', 'aria-label': 'Replay controls' },
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Scenario'),
      h('select', { 'data-focus': 'r-scn', onchange: (e: Event) => post({ type: 'replay', action: 'scenario', value: (e.target as HTMLSelectElement).value }) },
        r.scenarios.map((s) => h('option', { value: s.id, selected: s.id === r.scenario }, s.label)))),
    h('button', {
      type: 'button', class: 'btn', 'data-focus': 'r-play', 'aria-pressed': r.playing ? 'true' : 'false',
      onclick: () => post({ type: 'replay', action: r.playing ? 'pause' : 'play' }),
    }, icon(r.playing ? 'pause' : 'play'), r.playing ? 'Pause' : 'Play'),
    h('button', { type: 'button', class: 'btn', 'data-focus': 'r-step', disabled: r.playing || done, onclick: () => post({ type: 'replay', action: 'step' }) }, icon('step'), 'Step'),
    h('button', { type: 'button', class: 'btn', 'data-focus': 'r-reset', onclick: () => post({ type: 'replay', action: 'reset' }) }, icon('reset'), 'Reset'),
    h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Playback speed' },
      [1, 2, 4].map((sp) => h('button', {
        type: 'button', role: 'radio', class: cls('seg-btn', r.speed === sp && 'is-on'), 'aria-checked': r.speed === sp ? 'true' : 'false',
        'data-focus': `r-speed-${sp}`, onclick: () => post({ type: 'replay', action: 'speed', value: sp }),
      }, `${sp}x`))),
    h('div', { class: 'replay-progress' },
      h('progress', { max: 100, value: pct, 'aria-label': 'Replay progress' }),
      h('span', { class: 'replay-pos' }, done ? 'Completed' : `${pct}%`)));
}

// ---------------- degraded app states ----------------

const STATE_COPY: Record<Exclude<ViewModel['state'], 'ok'>, { title: string; body: string; kind: 'info' | 'warning' }> = {
  loading: { title: 'Loading session…', body: 'Reading the session log. Large logs are read incrementally.', kind: 'info' },
  empty: { title: 'This session has no events yet', body: 'The log exists but contains no agent activity. The view updates as Claude Code appends to it.', kind: 'info' },
  'no-session': { title: 'No session selected', body: 'Start `claude` in a terminal in this workspace folder and its session will appear here automatically. You can also run “Claude Agent Lens: Select Live Session” to pick one, or “Claude Agent Lens: Open Mock Scenario” to explore with synthetic data.', kind: 'info' },
  untrusted: { title: 'Live monitoring is off in untrusted workspaces', body: 'Claude Agent Lens reads local Claude Code logs only in trusted workspaces. Trust this workspace to enable it; Mock Mode works without trust.', kind: 'warning' },
  error: { title: 'Could not load the session', body: 'The session log could not be read. Refresh to retry.', kind: 'warning' },
};

function renderStatePanel(m: ViewModel): HTMLElement {
  const copy = STATE_COPY[m.state as Exclude<ViewModel['state'], 'ok'>];
  // For 'empty' the host's message is the explanation (mock mode puts the scenario note there).
  const leadWithMessage = m.state === 'empty' && !!m.message;
  return h('section', { class: 'panel panel-state', 'aria-label': 'Status' },
    h('div', { class: 'state-pad' },
      emptyNote(copy.title, leadWithMessage ? m.message : copy.body, copy.kind),
      m.message && !leadWithMessage ? h('p', { class: 'state-msg' }, h('span', { class: 'muted' }, 'Details: '), h('span', { class: 'sel' }, m.message)) : null,
      h('button', { type: 'button', class: 'btn', 'data-focus': 'state-refresh', onclick: () => post({ type: 'refresh' }) }, icon('refresh'), 'Refresh')));
}

// ---------------- shell ----------------

/** Persistent skeleton: the header strip is rebuilt on full renders, the dock stays mounted. */
interface Shell { el: HTMLElement; chrome: HTMLElement; dockHost: HTMLElement; state: HTMLElement }
let shell: Shell | null = null;
let dock: Dock | null = null;
/** The host has sent prefs at least once (so prefs.layout is the user's, not the default). */
let prefsSeen = false;
let layoutApplied = false;

function ensureShell(root: HTMLElement): Shell {
  if (shell && root.contains(shell.el)) return shell;
  const chrome = h('div', { class: 'chrome' });
  const dockHost = h('div', { class: 'dock-host', hidden: true });
  const state = h('div', { class: 'state-host', hidden: true });
  shell = { el: h('div', { class: 'shell' }, chrome, dockHost, state), chrome, dockHost, state };
  root.replaceChildren(shell.el);
  return shell;
}

const wanted = (id: string): boolean => id in prefs.sections && prefs.sections[id as SectionKey];

function ensureDock(sh: Shell): Dock {
  if (dock) return dock;
  dock = new Dock(sh.dockHost, {
    source: panelSource,
    dirty: (c) => dirty.has(c),
    tabInfo(p) {
      const { kind, s } = boundTo(p);
      const shows = loaded(s) && (kind !== 'pinned' || (tracked(s.id) && s.model.state === 'ok'));
      return { badge: shows ? badgesOf(ctxFor(kind, s)).get(p.type) ?? null : null, chip: chipFor(p) };
    },
    addPicker: (onAdd) => renderAddRow(addOptions(onAdd), 'gadd'),
    onAdd: (type, binding, group) => addPanel(type, binding, group),
    wanted,
    boardAvailable: () => (board?.panes.length ?? 0) >= 2,
    onClosed(id) {
      if (isPrimary(id) && id in prefs.sections) setPrefs({ ...prefs, sections: { ...prefs.sections, [id]: false } });
    },
    onSave(layout) { setPrefs({ ...prefs, layout }); },
    onShownChange() { scheduleSubscribe(); schedule(); },
  });
  applyLayout();
  return dock;
}

/** First layout: the saved one when the host has sent prefs, else the default; then fit the window width. */
function applyLayout(): void {
  if (!dock) return;
  const narrow = window.innerWidth < NARROW_PX;
  if (dock.isNarrow) dock.setNarrow(false);
  if (prefsSeen && prefs.layout) dock.restore(prefs.layout); else dock.reset();
  layoutApplied = prefsSeen;
  if (narrow) dock.setNarrow(true, 'graph');
  scheduleSubscribe();
}

window.addEventListener('resize', () => dock?.setNarrow(window.innerWidth < NARROW_PX));

/** Board when 2+ sessions are tracked and none is opened; otherwise the detail view. */
const onBoard = (): boolean => !!board && board.panes.length >= 2 && board.focus === null;

// ---------------- render with scroll / focus preservation ----------------

const TEXT_INPUTS = new Set(['text', 'search', 'url', 'tel', 'password']);

/** Panel instance an element belongs to ('' outside the dock). Scroll and focus keys are scoped by it. */
const slotOf = (el: Element): HTMLElement | null => el.closest<HTMLElement>('.am-slot');
const scrollKey = (el: HTMLElement): string => `${slotOf(el)?.dataset.pid ?? ''}|${el.dataset.scroll}`;
/** The session whose panel holds el, else the focused one. */
const sessOf = (el: Element | null): Sess | undefined => {
  const sid = el ? slotOf(el)?.dataset.sid : undefined;
  return (sid !== undefined ? sessions.get(sid) : undefined) ?? focusSess();
};

function saveView(root: HTMLElement): () => void {
  const scrolls = new Map<string, number>();
  root.querySelectorAll<HTMLElement>('[data-scroll]').forEach((el) => scrolls.set(scrollKey(el), el.scrollTop));
  const active = document.activeElement as HTMLElement | null;
  const focusKey = active?.dataset?.focus;
  const focusPid = active ? slotOf(active)?.dataset.pid : undefined;
  const sel = active instanceof HTMLInputElement && TEXT_INPUTS.has(active.type) ? [active.selectionStart, active.selectionEnd] as const : null;
  const saved = pendingScrolls;
  pendingScrolls = null;
  if (saved) for (const [k, v] of saved) scrolls.set(k, v);
  return () => {
    root.querySelectorAll<HTMLElement>('[data-scroll]').forEach((el) => {
      const key = scrollKey(el);
      const isActivity = el.dataset.scroll === 'timeline' || el.dataset.scroll === 'terminal';
      if (isActivity && sessOf(el)?.ui.follow) el.scrollTop = el.scrollHeight;
      else if (scrolls.has(key)) el.scrollTop = scrolls.get(key)!;
    });
    if (!focusKey) return;
    const scope = focusPid !== undefined ? root.querySelector(`.am-slot[data-pid="${CSS.escape(focusPid)}"]`) ?? root : root;
    const el = scope.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focusKey)}"]`);
    if (el && document.activeElement !== el) {
      el.focus({ preventScroll: true });
      if (sel && el instanceof HTMLInputElement) el.setSelectionRange(sel[0], sel[1]);
    }
  };
}

// Full output is fetched only for expanded rows/commands that are actually on screen.
const detailObserver = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    const el = e.target as HTMLElement;
    detailObserver?.unobserve(el);
    if (el.dataset.wantDetail) sessOf(el)?.details.request(el.dataset.wantDetail);
  }
});

function observeDetails(root: HTMLElement): void {
  if (!detailObserver) return;
  detailObserver.disconnect();
  root.querySelectorAll<HTMLElement>('[data-want-detail]').forEach((el) => detailObserver.observe(el));
}

// Full renders wait while the user presses a pointer or has text selected (capped, so a forgotten selection
// does not freeze the view).
const BUSY_CAP_MS = 15_000;
let busySince = 0;
let busyTimer: ReturnType<typeof setTimeout> | undefined;
const guard = new InteractionGuard(() => document.getElementById('app'), () => { if (busySince) schedule(); });

function render(): void {
  frame = 0;
  const root = document.getElementById('app');
  if (!root) return;
  const sh = ensureShell(root);
  if (board && onBoard()) {
    // Session data is not on the board screen; only board, prefs and popover changes matter here.
    if (!globalAll) return;
    globalAll = false;
    captureScrolls(lastFocus, root);
    const restore = saveView(root);
    sh.el.classList.add('on-board');
    sh.dockHost.hidden = true;
    sh.state.hidden = true;
    sh.chrome.replaceChildren(renderBoard({ board, prefs, post, customize: customizeButton() }));
    restore();
    return;
  }
  const f = focusSess();
  const m = f?.model;
  if (!f || !m) return;
  if (lastFocus !== f.id) {
    // Another session is focused: keep the scroll positions of the one that was shown, bring back this one's.
    if (!sh.el.classList.contains('on-board')) captureScrolls(lastFocus, root);
    pendingScrolls = sessionScrolls.get(f.id) ?? null;
    lastFocus = f.id;
    lastInspected = null;
    globalAll = true;
  } else if (sh.el.classList.contains('on-board')) {
    pendingScrolls = sessionScrolls.get(f.id) ?? null;
    globalAll = true;
  }
  if (guard.isBusy()) {
    const now = Date.now();
    if (!busySince) busySince = now;
    if (now - busySince < BUSY_CAP_MS) {
      if (busyTimer === undefined) busyTimer = setTimeout(() => { busyTimer = undefined; schedule(); }, BUSY_CAP_MS - (now - busySince) + 10);
      return; // pending work is kept; the guard re-schedules when the user lets go
    }
  }
  busySince = 0;
  if (busyTimer !== undefined) { clearTimeout(busyTimer); busyTimer = undefined; }
  const t0 = performance.now();
  const restore = saveView(root);
  sh.el.classList.remove('on-board');
  sh.el.className = cls('shell', `mode-is-${m.mode}`, f.ui.selectedAgent && 'has-agent', !prefs.fields.timestamps && 'hide-timestamps');

  if (globalAll || f.pending === 2) {
    const next = h('div', null, renderMockBanner(m), renderTopBar(f, m), board ? renderSwitcher(board, post) : null, renderReplay(m));
    if (!graftAround(sh.chrome, keepableActive(), next)) sh.chrome.replaceChildren(...next.childNodes);
  } else {
    const last = sh.chrome.querySelector('[data-last-event]');
    const lt = lastEventText(f, m) ?? '';
    if (last && last.textContent !== lt) last.textContent = lt;
  }

  if (m.state === 'ok') {
    sh.state.hidden = true;
    const wasHidden = sh.dockHost.hidden;
    sh.dockHost.hidden = false;
    const d = ensureDock(sh);
    if (wasHidden) { d.api.layout(sh.dockHost.clientWidth, sh.dockHost.clientHeight, true); globalAll = true; }
    refreshCtxs();
    d.updateAll();
    globalAll = false;
    for (const s of sessions.values()) { s.pending = 0; if (s.fresh.size) s.fresh = new Set(); } // the arrival highlight plays once
  } else {
    sh.dockHost.hidden = true;
    sh.state.hidden = false;
    if (globalAll || f.pending === 2) sh.state.replaceChildren(renderStatePanel(m));
    f.pending = 0;
    globalAll = false;
  }
  restore();
  observeDetails(root);
  performance.clearMeasures('am-render');
  performance.measure('am-render', { start: t0 });
}

/** Ask for a render. With a session: only that session's panels have new data ('activity': rows only). */
function schedule(scope: 'activity' | 'all' = 'all', s?: Sess): void {
  if (s) s.pending = Math.max(s.pending, scope === 'all' ? 2 : 1) as Level;
  else if (scope === 'all') globalAll = true;
  if (!frame) frame = requestAnimationFrame(render);
}

// ---------------- keyboard ----------------

function toggleCollapsed(s: Sess, key: string, collapse: boolean): void {
  const next = new Set(s.ui.collapsed);
  if (collapse) next.add(key); else next.delete(key);
  update(s, { collapsed: [...next] });
}

const isTyping = (el: Element | null): boolean =>
  !!el && (el instanceof HTMLInputElement && el.type !== 'checkbox' || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement);

document.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  if (e.key === '/' && !isTyping(t) && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const q = document.querySelector<HTMLInputElement>('[data-focus="f-q"]');
    if (q) { q.focus(); q.select(); e.preventDefault(); }
    return;
  }
  // Keyboard resize: Alt+Shift+arrow grows or shrinks the focused panel's group.
  if (e.altKey && e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') && dock) {
    dock.resizeActive(e.key);
    e.preventDefault();
    return;
  }
  if (e.key === 'Escape' && customizeOpen) {
    customizeOpen = false;
    schedule();
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-focus="customize"]')?.focus());
    e.preventDefault();
    return;
  }
  if (e.key === 'Escape') {
    // The session of the panel with focus, else the focused session.
    const s = sessOf(t);
    if (!s) return;
    const ui = s.ui;
    if (t instanceof HTMLInputElement && t.type === 'search' && t.value) { update(s, { filters: { ...ui.filters, q: '' } }); e.preventDefault(); return; }
    // Clear the most specific selection first: commit, then worktree, then agent.
    if (ui.selectedCommit) selectCommit(s, null);
    else if (ui.selectedWorktree) update(s, { selectedWorktree: null });
    else if (ui.selectedAgent) selectAgent(s, null);
    else if (ui.inspect) update(s, { inspect: null });
    else return;
    e.preventDefault();
    return;
  }
  // Tree: Right expands, Left collapses (or moves to the parent).
  if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && t.classList.contains('tree-select')) {
    const li = t.closest<HTMLElement>('.tree-item');
    const key = li?.dataset.key;
    const s = sessOf(t);
    if (!li || !key || !s?.model) return;
    const expandable = li.getAttribute('aria-expanded');
    if (e.key === 'ArrowRight' && expandable === 'false') toggleCollapsed(s, key, false);
    else if (e.key === 'ArrowLeft' && expandable === 'true') toggleCollapsed(s, key, true);
    else if (e.key === 'ArrowLeft') li.parentElement?.closest('.tree-item')?.querySelector<HTMLElement>(':scope > .tree-row .tree-select')?.focus();
    e.preventDefault();
    return;
  }
  // Tabs: arrow keys move between tabs in the same tablist.
  if (t.getAttribute('role') === 'tab' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    const tabs = [...(t.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
    const i = tabs.indexOf(t);
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    next?.click();
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-focus="${next?.dataset.focus ?? ''}"]`)?.focus());
    e.preventDefault();
    return;
  }
  // Lists: ArrowUp/Down move focus between rows (tree, timeline, worktrees, commits).
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const scope = t.closest('[data-rove]')?.closest('.am-pc');
    if (!scope) return;
    const items = [...scope.querySelectorAll<HTMLElement>('[data-rove-item], .commit-row')];
    const i = items.indexOf(t);
    if (i < 0) return;
    const next = items[i + (e.key === 'ArrowDown' ? 1 : -1)];
    if (next) { next.focus(); next.scrollIntoView({ block: 'nearest' }); e.preventDefault(); }
  }
});

// Focus moving outside the Customize view popover (Tab past "Done", a click elsewhere) closes it.
document.addEventListener('focusin', (e) => {
  if (customizeOpen && !(e.target as HTMLElement).closest('.customize')) {
    customizeOpen = false;
    schedule();
  }
});

document.addEventListener('pointerdown', (e) => {
  if (customizeOpen && !(e.target as HTMLElement).closest('.customize')) {
    customizeOpen = false;
    schedule();
  }
});

// A node picked in a board pane's mini graph shows in that session's Inspector right away.
onMiniGraphPick((id, target) => {
  const s = sess(id);
  s.inspectSent = inspectKey(target);
  const sel: Partial<UiState> = target.kind === 'agent' ? { selectedAgent: target.id } : target.kind === 'commit' ? { selectedCommit: target.id } : {};
  update(s, { ...sel, inspect: target });
});

// ---------------- host bridge ----------------

/** Session a host message is about; untagged messages (older host, idle source) belong to ''. */
const sidOf = (msg: { session?: string }): string => (typeof msg.session === 'string' ? msg.session : '');

window.addEventListener('message', (ev: MessageEvent<HostMessage>) => {
  const msg = ev.data;
  if (!msg || typeof msg !== 'object') return;
  switch (msg.type) {
    case 'model': {
      // With 2+ tracked sessions an idle "no source" model carries nothing to show.
      if (msg.model.mode === 'none' && board && board.panes.length >= 2) break;
      const sid = sidOf(msg);
      if (!board || board.panes.length <= 1 || sid === board.focus) lastModelSid = sid;
      const s = sess(sid);
      const m = msg.model;
      const ident = `${m.mode}|${m.session?.sessionId ?? ''}|${m.replay?.scenario ?? ''}`;
      const switched = s.ui.ident !== undefined && s.ui.ident !== ident;
      if (switched) resetView(s);
      s.model = m;
      // Compatibility: an older host may still inline activities in the model.
      if (m.activities.length) applyRows(s, s.store.epoch < 0 ? 0 : s.store.epoch, true, m.activities.map((a, i) => ({ ...a, seq: a.seq ?? i })), m.activities.length);
      if (s.loadingMoreFrom !== null && (m.git.commits.length > s.loadingMoreFrom || !m.git.truncated || switched)) s.loadingMoreFrom = null;
      // Drop selections that no longer exist without touching scroll state.
      const ui = s.ui;
      const patch: Partial<UiState> = {};
      if (ui.ident !== ident) patch.ident = ident;
      if (ui.selectedAgent && !m.agents.some((a) => a.key === ui.selectedAgent)) patch.selectedAgent = null;
      if (ui.selectedCommit && !m.git.commits.some((c) => c.sha === ui.selectedCommit)) patch.selectedCommit = null;
      if (ui.selectedWorktree && !m.git.worktrees.some((w) => w.path === ui.selectedWorktree)) patch.selectedWorktree = null;
      const it = ui.inspect;
      if (it && (it.kind === 'agent' ? !m.agents.some((a) => a.key === it.id) : it.kind === 'commit' ? !m.git.commits.some((c) => c.sha === it.id) : false)) patch.inspect = null;
      if (Object.keys(patch).length) update(s, patch); else schedule('all', s);
      requestDetail(s, s.ui.selectedCommit);
      break;
    }
    case 'board':
      if (msg.board && Array.isArray(msg.board.panes)) {
        board = msg.board;
        syncGlyphs(board.panes);
        // Forget the data of sessions no longer tracked (their view state stays saved).
        const keep = focusKey();
        for (const [id, s] of sessions) {
          if (id !== keep && !board.panes.some((p) => p.id === id)) { s.details.clear(); sessions.delete(id); }
        }
        for (const id of sessionScrolls.keys()) if (!board.panes.some((p) => p.id === id)) sessionScrolls.delete(id);
        dock?.reconcile();
        schedule();
      }
      break;
    case 'prefs': {
      if (prefsPending) {
        if (prefsKey(msg.prefs) !== prefsKey(prefsPending)) break;
        prefsPending = null;
        clearTimeout(prefsPendingTimer);
      }
      const first = !prefsSeen;
      prefs = msg.prefs;
      prefsSeen = true;
      // The saved layout arrives after the dock was built with the default one: use it, once.
      if (dock && !layoutApplied) applyLayout();
      else dock?.reconcile();
      // The host forgets the subscription when the webview reloads: send it again after every ready.
      if (first) scheduleSubscribe(true);
      schedule();
      break;
    }
    case 'activities': {
      if (!Array.isArray(msg.rows) || typeof msg.epoch !== 'number') break;
      const s = sess(sidOf(msg));
      const t0 = performance.now();
      applyRows(s, msg.epoch, !!msg.reset, msg.rows, msg.total);
      performance.clearMeasures('am-apply');
      performance.measure('am-apply', { start: t0 });
      schedule('activity', s);
      break;
    }
    case 'activityDetail':
      if (typeof msg.id === 'string') sessions.get(sidOf(msg))?.details.receive(msg.id, msg.command, msg.result ?? null, msg.error);
      break;
    case 'select': {
      // The Inspector follows the host's selection only when it shows an agent (or nothing); a commit or tool call
      // the user opened stays. A cleared selection is ignored: each session keeps its own.
      const s = sess(sidOf(msg));
      if (msg.agentKey !== null && msg.agentKey !== s.ui.selectedAgent) {
        update(s, { selectedAgent: msg.agentKey, inspect: s.ui.inspect && s.ui.inspect.kind !== 'agent' ? s.ui.inspect : { kind: 'agent', id: msg.agentKey } });
      }
      break;
    }
    case 'inspect': {
      // The host's stored target for that session: show it without sending it back.
      const s = sess(sidOf(msg));
      s.inspectSent = inspectKey(msg.target);
      if (inspectKey(s.ui.inspect) !== s.inspectSent) update(s, { inspect: msg.target });
      break;
    }
    case 'commitDetail': {
      const s = sessions.get(sidOf(msg));
      if (s && typeof msg.sha === 'string' && typeof msg.text === 'string') {
        s.commitDetails.set(msg.sha, msg.text);
        schedule('all', s);
      }
      break;
    }
  }
});

function applyRows(s: Sess, epoch: number, reset: boolean, rows: Parameters<ActivityStore['apply']>[2], total: number): void {
  const before = s.store.epoch;
  const r = s.store.apply(epoch, reset, rows, total);
  if (r.cleared || before !== s.store.epoch) {
    // New epoch: row ids may be reused with different content.
    s.details.clear();
    s.fresh = new Set();
  }
  for (const id of r.fresh) s.fresh.add(id);
}

post({ type: 'ready' });
