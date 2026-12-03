// Claude Agent Lens webview entry. Receives ViewModel snapshots from the host and renders them.
// Security: every piece of model data reaches the DOM via textContent/createTextNode (see render/dom.ts).
import { DEFAULT_VIEW_PREFS, type BoardModel, type HostMessage, type ViewModel, type ViewPrefs, type WebviewMessage } from '../src/shared/types';
import { h, icon, cls, fmtTime, fmtDateTime } from './render/dom';
import { type Ctx, type InspectTarget, type UiState, type SessionUi, DEFAULT_UI, SESSION_KEYS, emptyNote } from './render/ctx';
import { resetRowCaches } from './render/activity';
import { ActivityStore, DetailCache } from './render/store';
import { InteractionGuard, graftAround, keepableActive } from './render/preserve';
import { renderBoard, renderSwitcher, runDot } from './render/board';
import { renderCustomize } from './render/customize';
import { lastSeg } from '../src/shared/glance';
import { Dock, NARROW_PX } from './layout/dock';
import { tabBadges } from './layout/badges';
import { PANELS, type SectionKey } from './panels';

interface VsCodeApi {
  postMessage(msg: WebviewMessage): void;
  getState(): unknown;
  setState(s: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();

function loadUi(): UiState {
  const raw = vscode.getState() as Partial<UiState> | undefined;
  if (!raw || raw.v !== 1) return structuredClone(DEFAULT_UI);
  return { ...structuredClone(DEFAULT_UI), ...raw, filters: { ...DEFAULT_UI.filters, ...(raw.filters ?? {}) } };
}

let ui: UiState = loadUi();
let model: ViewModel | null = null;
/** Tracked sessions. null = the host never sent a board (older host): single-session view as before. */
let board: BoardModel | null = null;
let prefs: ViewPrefs = structuredClone(DEFAULT_VIEW_PREFS);
let customizeOpen = false;
/** The last prefs this webview sent; echoes that differ are stale and ignored until the matching one arrives. */
let prefsPending: ViewPrefs | null = null;
let prefsPendingTimer: ReturnType<typeof setTimeout> | undefined;
/** Scroll positions per session ident, restored when that session's detail is shown again. */
const sessionScrolls = new Map<string, Map<string, number>>();
let pendingScrolls: Map<string, number> | null = null;
const commitDetails = new Map<string, string>();
const requested = new Set<string>();
let fresh = new Set<string>();
let frame = 0;
let pendingScope: 'activity' | 'all' = 'all';
let loadingMoreFrom: number | null = null;

const post = (msg: WebviewMessage): void => vscode.postMessage(msg);
const store = new ActivityStore();
const details = new DetailCache(post, () => schedule('activity'));

function update(patch: Partial<UiState>): void {
  ui = { ...ui, ...patch };
  vscode.setState(ui);
  if ('inspect' in patch) postInspect();
  schedule();
}

// The host keeps each session's inspect target, so a reopened dashboard shows the same thing.
const INSPECT_DELAY_MS = 200;
const inspectKey = (t: UiState['inspect']): string => (t ? `${t.kind}:${t.id}` : '');
let inspectSent = inspectKey(ui.inspect);
let inspectTimer: ReturnType<typeof setTimeout> | undefined;
function postInspect(): void {
  clearTimeout(inspectTimer);
  inspectTimer = setTimeout(() => {
    if (inspectKey(ui.inspect) === inspectSent) return;
    inspectSent = inspectKey(ui.inspect);
    post({ type: 'inspect', target: ui.inspect });
  }, INSPECT_DELAY_MS);
}

const DEFAULT_SESSION_UI: SessionUi = {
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
const MAX_SAVED_SESSIONS = 12;

/** Back to defaults when the data source changes: selection, open commit, expanded rows, tab. */
function resetView(): void {
  fresh = new Set();
  loadingMoreFrom = null;
  commitDetails.clear();
  requested.clear();
  update({ ...DEFAULT_SESSION_UI });
}

function captureScrolls(ident: string | undefined, root: Element | null): void {
  if (!ident || !root?.querySelector('.dock-host:not([hidden])')) return;
  const map = new Map<string, number>();
  root.querySelectorAll<HTMLElement>('[data-scroll]').forEach((el) => map.set(el.dataset.scroll!, el.scrollTop));
  sessionScrolls.set(ident, map);
}

/** Another tracked session was opened: keep this one's view state and bring back the other's. */
function switchSession(from: string, to: string): void {
  captureScrolls(from, document.getElementById('app'));
  const saved = { ...(ui.sessions ?? {}) };
  saved[from] = Object.fromEntries(SESSION_KEYS.map((k) => [k, ui[k]])) as SessionUi;
  const next = saved[to] ?? DEFAULT_SESSION_UI;
  delete saved[to];
  const keep = Object.keys(saved).slice(-MAX_SAVED_SESSIONS);
  fresh = new Set();
  loadingMoreFrom = null;
  requested.clear();
  pendingScrolls = sessionScrolls.get(to) ?? null;
  update({ ...next, sessions: Object.fromEntries(keep.map((k) => [k, saved[k]!])) });
}

/** Neutral observation (never a status claim): how long since the newest recorded event, relative to updatedAt. */
function lastEventText(m: ViewModel): string | null {
  const latest = store.newestMs;
  if (!Number.isFinite(latest)) return null;
  const sec = Math.max(0, Math.round((m.updatedAt - latest) / 1000));
  if (sec < 10) return 'Last event just now';
  if (sec < 60) return `Last event ${sec} s ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `Last event ${min} min ago`;
  const hr = Math.round(min / 60);
  return hr < 48 ? `Last event ${hr} h ago` : `Last event ${Math.round(hr / 24)} d ago`;
}

function requestDetail(sha: string | null): void {
  if (sha && !requested.has(sha)) {
    requested.add(sha);
    post({ type: 'commitDetail', sha });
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

/** Running state of the shown session: the board's word when there is one, else the mock replay's. */
function sessionRunning(m: ViewModel): boolean | null {
  const pane = focusedPane();
  if (pane) return pane.running;
  return m.replay ? m.replay.playing : null;
}

const inspectOf = (kind: InspectTarget['kind'], id: string | null): InspectTarget | null => {
  if (id) return { kind, id };
  return ui.inspect?.kind === kind ? null : ui.inspect;
};

function selectAgent(key: string | null): void {
  update({ selectedAgent: key, rowLimit: DEFAULT_UI.rowLimit, inspect: inspectOf('agent', key) });
  post({ type: 'selectAgent', agentKey: key });
}

function selectCommit(sha: string | null): void {
  update({ selectedCommit: sha, inspect: inspectOf('commit', sha) });
  requestDetail(sha);
}

/** The one Ctx the panels hold. Its fields are refreshed in place before every panel update. */
let ctx: Ctx | null = null;
let ctxModel: ViewModel | null = null;

function liveCtx(m: ViewModel, changed: Ctx['changed']): Ctx {
  if (!ctx) {
    ctx = {
      model: m, ui, prefs, running: null, agents: new Map(), commitDetails, fresh, store, details,
      loadingMoreFrom, changed, board, shown: new Set(), inspect: null,
      setPrefs,
      loadMoreCommits() {
        if (loadingMoreFrom !== null || !model) return;
        loadingMoreFrom = model.git.commits.length;
        post({ type: 'loadMoreCommits' });
        schedule();
      },
      update,
      post,
      selectAgent,
      selectCommit,
      setInspect(t) {
        if (t?.kind === 'agent') selectAgent(t.id);
        else if (t?.kind === 'commit') selectCommit(t.id);
        else update({ inspect: t });
      },
      activityDetail(id) {
        if (!details.get(id)) details.request(id);
        return details.get(id);
      },
      commitDetail(sha) {
        requestDetail(sha);
        return commitDetails.get(sha);
      },
    };
  }
  if (ctxModel !== m) { ctx.agents = new Map(m.agents.map((a) => [a.key, a])); ctxModel = m; }
  ctx.model = m;
  ctx.ui = ui;
  ctx.inspect = ui.inspect;
  ctx.prefs = prefs;
  ctx.running = sessionRunning(m);
  ctx.fresh = fresh;
  ctx.loadingMoreFrom = loadingMoreFrom;
  ctx.changed = changed;
  ctx.board = board;
  ctx.shown = dock ? dock.ids() : new Set();
  return ctx;
}

// ---------------- top bar / banners ----------------

function focusedPane(): BoardModel['panes'][number] | undefined {
  if (!board) return undefined;
  const focus = board.focus;
  return board.panes.find((p) => p.id === focus) ?? (board.panes.length === 1 ? board.panes[0] : undefined);
}

function customizeButton(): HTMLElement {
  const shown = dock?.ids() ?? new Set<string>();
  return renderCustomize({
    prefs,
    open: customizeOpen,
    panels: PANELS
      .filter((p) => p.id !== 'board' || (board?.panes.length ?? 0) >= 2)
      .map((p) => ({ id: p.id, title: p.title, on: p.id === 'board' ? shown.has('board') : prefs.sections[p.id as SectionKey] })),
    setOpen(open) {
      customizeOpen = open;
      schedule();
      // Opening moves focus into the popover; closing returns it to the button.
      requestAnimationFrame(() => document.querySelector<HTMLElement>(open ? '.pop input' : '[data-focus="customize"]')?.focus());
    },
    move(id, to, target) { dock?.move(id, to, target); },
    togglePanel(id, on) {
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

function renderTopBar(m: ViewModel): HTMLElement {
  const mode = m.mode;
  const running = sessionRunning(m);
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
      h('span', { class: 'updated', 'data-last-event': '', title: 'Time since the newest event in the log. This is an observation, not a status.' }, lastEventText(m) ?? ''),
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

function ensureDock(sh: Shell, c: Ctx): Dock {
  if (dock) return dock;
  dock = new Dock(sh.dockHost, {
    ctx: c,
    wanted,
    boardAvailable: () => (board?.panes.length ?? 0) >= 2,
    onClosed(id) {
      if (id in prefs.sections) setPrefs({ ...prefs, sections: { ...prefs.sections, [id]: false } });
    },
    onSave(layout) { setPrefs({ ...prefs, layout }); },
    onShownChange() { schedule(); },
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
}

window.addEventListener('resize', () => dock?.setNarrow(window.innerWidth < NARROW_PX));

/** Board when 2+ sessions are tracked and none is opened; otherwise the detail view. */
const onBoard = (): boolean => !!board && board.panes.length >= 2 && board.focus === null;

// ---------------- render with scroll / focus preservation ----------------

const TEXT_INPUTS = new Set(['text', 'search', 'url', 'tel', 'password']);

function saveView(root: HTMLElement): () => void {
  const scrolls = new Map<string, number>();
  root.querySelectorAll<HTMLElement>('[data-scroll]').forEach((el) => scrolls.set(el.dataset.scroll!, el.scrollTop));
  const active = document.activeElement as HTMLElement | null;
  const focusKey = active?.dataset?.focus;
  const sel = active instanceof HTMLInputElement && TEXT_INPUTS.has(active.type) ? [active.selectionStart, active.selectionEnd] as const : null;
  const saved = pendingScrolls;
  pendingScrolls = null;
  if (saved) for (const [k, v] of saved) scrolls.set(k, v);
  return () => {
    root.querySelectorAll<HTMLElement>('[data-scroll]').forEach((el) => {
      const key = el.dataset.scroll!;
      const isActivity = key === 'timeline' || key === 'terminal';
      if (ui.follow && isActivity) el.scrollTop = el.scrollHeight;
      else if (scrolls.has(key)) el.scrollTop = scrolls.get(key)!;
    });
    if (focusKey && document.activeElement !== root.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`)) {
      const el = root.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focusKey)}"]`);
      if (el) {
        el.focus({ preventScroll: true });
        if (sel && el instanceof HTMLInputElement) el.setSelectionRange(sel[0], sel[1]);
      }
    }
  };
}

// Full output is fetched only for expanded rows/commands that are actually on screen.
const detailObserver = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    const el = e.target as HTMLElement;
    detailObserver?.unobserve(el);
    if (el.dataset.wantDetail) details.request(el.dataset.wantDetail);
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
    // Activity deltas belong to the focused session; the board does not show them.
    if (pendingScope === 'activity') return;
    pendingScope = 'activity';
    captureScrolls(ui.ident, root);
    const restore = saveView(root);
    sh.el.classList.add('on-board');
    sh.dockHost.hidden = true;
    sh.state.hidden = true;
    sh.chrome.replaceChildren(renderBoard({ board, prefs, post, customize: customizeButton() }));
    restore();
    return;
  }
  if (!model) return;
  // Back from the board: bring back this session's scroll positions.
  if (sh.el.classList.contains('on-board')) { pendingScrolls = sessionScrolls.get(ui.ident ?? '') ?? null; pendingScope = 'all'; }
  if (guard.isBusy()) {
    const now = Date.now();
    if (!busySince) busySince = now;
    if (now - busySince < BUSY_CAP_MS) {
      if (busyTimer === undefined) busyTimer = setTimeout(() => { busyTimer = undefined; schedule(); }, BUSY_CAP_MS - (now - busySince) + 10);
      return; // pendingScope is kept; the guard re-schedules when the user lets go
    }
  }
  busySince = 0;
  if (busyTimer !== undefined) { clearTimeout(busyTimer); busyTimer = undefined; }
  const scope = pendingScope;
  pendingScope = 'activity';
  const t0 = performance.now();
  const restore = saveView(root);
  const m = model;
  sh.el.classList.remove('on-board');
  sh.el.className = cls('shell', `mode-is-${m.mode}`, ui.selectedAgent && 'has-agent', !prefs.fields.timestamps && 'hide-timestamps');

  if (scope === 'all') {
    const next = h('div', null, renderMockBanner(m), renderTopBar(m), board ? renderSwitcher(board, post) : null, renderReplay(m));
    if (!graftAround(sh.chrome, keepableActive(), next)) sh.chrome.replaceChildren(...next.childNodes);
  } else {
    const last = sh.chrome.querySelector('[data-last-event]');
    const lt = lastEventText(m) ?? '';
    if (last && last.textContent !== lt) last.textContent = lt;
  }

  if (m.state === 'ok') {
    sh.state.hidden = true;
    const wasHidden = sh.dockHost.hidden;
    sh.dockHost.hidden = false;
    const d = ensureDock(sh, liveCtx(m, scope));
    if (wasHidden) d.api.layout(sh.dockHost.clientWidth, sh.dockHost.clientHeight, true);
    const c = liveCtx(m, wasHidden ? 'all' : scope);
    d.setBadges(tabBadges(c));
    d.updateAll();
  } else {
    sh.dockHost.hidden = true;
    sh.state.hidden = false;
    if (scope === 'all') sh.state.replaceChildren(renderStatePanel(m));
  }
  fresh = new Set(); // the arrival highlight plays once
  restore();
  observeDetails(root);
  performance.clearMeasures('am-render');
  performance.measure('am-render', { start: t0 });
}

function schedule(scope: 'activity' | 'all' = 'all'): void {
  if (scope === 'all') pendingScope = 'all';
  if (!frame) frame = requestAnimationFrame(render);
}

// ---------------- keyboard ----------------

function makeCtxToggle(key: string, collapse: boolean): void {
  const next = new Set(ui.collapsed);
  if (collapse) next.add(key); else next.delete(key);
  update({ collapsed: [...next] });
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
    if (t instanceof HTMLInputElement && t.type === 'search' && t.value) { update({ filters: { ...ui.filters, q: '' } }); e.preventDefault(); return; }
    // Clear the most specific selection first: commit → worktree → agent.
    if (ui.selectedCommit) selectCommit(null);
    else if (ui.selectedWorktree) update({ selectedWorktree: null });
    else if (ui.selectedAgent) selectAgent(null);
    else if (ui.inspect) update({ inspect: null });
    else return;
    e.preventDefault();
    return;
  }
  // Tree: Right expands, Left collapses (or moves to the parent).
  if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && t.classList.contains('tree-select')) {
    const li = t.closest<HTMLElement>('.tree-item');
    const key = li?.dataset.key;
    if (!li || !key || !model) return;
    const expandable = li.getAttribute('aria-expanded');
    if (e.key === 'ArrowRight' && expandable === 'false') makeCtxToggle(key, false);
    else if (e.key === 'ArrowLeft' && expandable === 'true') makeCtxToggle(key, true);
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

// ---------------- host bridge ----------------

window.addEventListener('message', (ev: MessageEvent<HostMessage>) => {
  const msg = ev.data;
  if (!msg || typeof msg !== 'object') return;
  switch (msg.type) {
    case 'model': {
      // With 2+ tracked sessions an idle "no source" model carries nothing to show.
      if (msg.model.mode === 'none' && board && board.panes.length >= 2) break;
      const ident = `${msg.model.mode}|${msg.model.session?.sessionId ?? ''}|${msg.model.replay?.scenario ?? ''}`;
      const switched = ui.ident !== undefined && ui.ident !== ident;
      if (switched && board && board.panes.length >= 2) switchSession(ui.ident!, ident);
      else if (switched) resetView();
      model = msg.model;
      // Compatibility: an older host may still inline activities in the model.
      if (model.activities.length) applyRows(store.epoch < 0 ? 0 : store.epoch, true, model.activities.map((a, i) => ({ ...a, seq: a.seq ?? i })), model.activities.length);
      if (loadingMoreFrom !== null && (model.git.commits.length > loadingMoreFrom || !model.git.truncated || switched)) loadingMoreFrom = null;
      // Drop selections that no longer exist without touching scroll state.
      const patch: Partial<UiState> = {};
      if (ui.ident !== ident) patch.ident = ident;
      if (ui.selectedAgent && !model.agents.some((a) => a.key === ui.selectedAgent)) patch.selectedAgent = null;
      if (ui.selectedCommit && !model.git.commits.some((c) => c.sha === ui.selectedCommit)) patch.selectedCommit = null;
      if (ui.selectedWorktree && !model.git.worktrees.some((w) => w.path === ui.selectedWorktree)) patch.selectedWorktree = null;
      const it = ui.inspect;
      if (it && (it.kind === 'agent' ? !model.agents.some((a) => a.key === it.id) : it.kind === 'commit' ? !model.git.commits.some((c) => c.sha === it.id) : false)) patch.inspect = null;
      if (Object.keys(patch).length) update(patch); else schedule();
      requestDetail(ui.selectedCommit);
      break;
    }
    case 'board':
      if (msg.board && Array.isArray(msg.board.panes)) {
        board = msg.board;
        dock?.reconcile();
        schedule();
      }
      break;
    case 'prefs':
      if (prefsPending) {
        if (prefsKey(msg.prefs) !== prefsKey(prefsPending)) break;
        prefsPending = null;
        clearTimeout(prefsPendingTimer);
      }
      prefs = msg.prefs;
      prefsSeen = true;
      // The saved layout arrives after the dock was built with the default one: use it, once.
      if (dock && !layoutApplied) applyLayout();
      else dock?.reconcile();
      schedule();
      break;
    case 'activities': {
      if (!Array.isArray(msg.rows) || typeof msg.epoch !== 'number') break;
      const t0 = performance.now();
      applyRows(msg.epoch, !!msg.reset, msg.rows, msg.total);
      performance.clearMeasures('am-apply');
      performance.measure('am-apply', { start: t0 });
      schedule('activity');
      break;
    }
    case 'activityDetail':
      if (typeof msg.id === 'string') details.receive(msg.id, msg.command, msg.result ?? null, msg.error);
      break;
    case 'select':
      // The host clearing the selection means "start over" (e.g. a new session was opened). With several tracked
      // sessions it may arrive before the next session's model; switching is handled per session in 'model'.
      if (msg.agentKey === null) { if (!board || board.panes.length < 2) resetView(); }
      // The Inspector follows the host's selection only when it shows an agent (or nothing); a commit or tool call
      // the user opened stays.
      else if (msg.agentKey !== ui.selectedAgent) update({ selectedAgent: msg.agentKey, inspect: ui.inspect && ui.inspect.kind !== 'agent' ? ui.inspect : { kind: 'agent', id: msg.agentKey } });
      break;
    case 'inspect':
      // The host's stored target for the focused session: show it without sending it back.
      inspectSent = inspectKey(msg.target);
      if (inspectKey(ui.inspect) !== inspectSent) update({ inspect: msg.target });
      break;
    case 'commitDetail':
      if (typeof msg.sha === 'string' && typeof msg.text === 'string') {
        commitDetails.set(msg.sha, msg.text);
        schedule();
      }
      break;
  }
});

function applyRows(epoch: number, reset: boolean, rows: Parameters<ActivityStore['apply']>[2], total: number): void {
  const before = store.epoch;
  const r = store.apply(epoch, reset, rows, total);
  if (r.cleared || before !== store.epoch) {
    // New epoch: row ids may be reused with different content.
    resetRowCaches();
    details.clear();
    fresh = new Set();
  }
  for (const id of r.fresh) fresh.add(id);
}

post({ type: 'ready' });
