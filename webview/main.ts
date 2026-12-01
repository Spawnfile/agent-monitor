// Claude Agent Lens webview entry. Receives ViewModel snapshots from the host and renders them.
// Security: every piece of model data reaches the DOM via textContent/createTextNode (see render/dom.ts).
import type { HostMessage, ViewModel, WebviewMessage } from '../src/shared/types';
import { h, icon, cls, fmtTime, fmtDateTime, midText } from './render/dom';
import { type Ctx, type UiState, type Pane, DEFAULT_UI, emptyNote } from './render/ctx';
import { renderAgentTree, renderDetails } from './render/agents';
import { renderActivity, patchActivity, fillDeferred, resetRowCaches, CATEGORIES, STATES } from './render/activity';
import { ActivityStore, DetailCache } from './render/store';
import { renderGlance } from './render/glance';
import { InteractionGuard, graftAround, keepableActive } from './render/preserve';
import { renderGit } from './render/git';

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
  schedule();
}

/** Back to defaults when the data source changes: selection, open commit, expanded rows, tab. */
function resetView(): void {
  fresh = new Set();
  loadingMoreFrom = null;
  commitDetails.clear();
  requested.clear();
  update({
    selectedAgent: null,
    selectedCommit: null,
    selectedWorktree: null,
    expanded: [],
    collapsed: [],
    tab: DEFAULT_UI.tab,
    pane: DEFAULT_UI.pane,
    rowLimit: DEFAULT_UI.rowLimit,
    detailsOpen: false,
  });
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

function makeCtx(m: ViewModel): Ctx {
  return {
    model: m,
    ui,
    agents: new Map(m.agents.map((a) => [a.key, a])),
    commitDetails,
    fresh,
    store,
    details,
    loadingMoreFrom,
    loadMoreCommits() {
      if (loadingMoreFrom !== null) return;
      loadingMoreFrom = m.git.commits.length;
      post({ type: 'loadMoreCommits' });
      schedule();
    },
    update,
    post,
    selectAgent(key) {
      update({ selectedAgent: key, rowLimit: DEFAULT_UI.rowLimit });
      post({ type: 'selectAgent', agentKey: key });
    },
    selectCommit(sha) {
      update({ selectedCommit: sha });
      requestDetail(sha);
    },
  };
}

// ---------------- top bar / banners ----------------

function renderTopBar(ctx: Ctx | null, m: ViewModel): HTMLElement {
  const mode = m.mode;
  const badge = h('span', { class: cls('mode', `mode-${mode}`), title: mode === 'mock' ? 'Synthetic scenario data, not a real Claude Code session' : mode === 'live' ? 'Reading a local Claude Code session log' : 'No data source' },
    mode === 'live' ? h('span', { class: 'live-dot', 'aria-hidden': 'true' }) : null,
    mode === 'mock' ? 'Mock data' : mode === 'live' ? 'Live' : 'No source');
  const title = m.session?.title || (m.session ? `Session ${m.session.sessionId.slice(0, 8)}` : 'No session');

  const f = ui.filters;
  const filtered = f.category !== 'all' || f.status !== 'all' || f.q !== '';
  const filters = h('div', { class: 'filters', role: 'group', 'aria-label': 'Activity filters' },
    h('label', { class: 'field' }, h('span', { class: 'sr-only' }, 'Tool category'),
      h('select', { 'data-focus': 'f-cat', class: cls(f.category !== 'all' && 'is-active'), onchange: (e: Event) => update({ filters: { ...ui.filters, category: (e.target as HTMLSelectElement).value } }) },
        ['all', ...CATEGORIES].map((c) => h('option', { value: c, selected: f.category === c }, c === 'all' ? 'All tools' : c)))),
    h('label', { class: 'field' }, h('span', { class: 'sr-only' }, 'Tool status'),
      h('select', { 'data-focus': 'f-status', class: cls(f.status !== 'all' && 'is-active'), onchange: (e: Event) => update({ filters: { ...ui.filters, status: (e.target as HTMLSelectElement).value } }) },
        ['all', ...STATES].map((c) => h('option', { value: c, selected: f.status === c }, c === 'all' ? 'Any status' : c)))),
    h('label', { class: 'field field-search' }, h('span', { class: 'sr-only' }, 'Search activity'),
      h('input', {
        type: 'search', placeholder: 'Search commands, output, paths  ( / )', value: f.q, 'data-focus': 'f-q', spellcheck: 'false',
        class: cls(f.q !== '' && 'is-active'), 'aria-keyshortcuts': '/',
        oninput: (e: Event) => update({ filters: { ...ui.filters, q: (e.target as HTMLInputElement).value } }),
      })),
    filtered ? h('button', { type: 'button', class: 'btn btn-link', 'data-focus': 'f-reset', onclick: () => update({ filters: { ...DEFAULT_UI.filters } }) }, 'Clear filters') : null);

  const d = m.diagnostics;
  const warn = d.malformed > 0
    ? h('span', { class: 'diag', title: `${d.malformed} log lines could not be parsed and were skipped.` }, icon('warning'), `${d.malformed} malformed line${d.malformed === 1 ? '' : 's'} skipped`)
    : null;

  return h('header', { class: 'topbar' },
    h('div', { class: 'topbar-id' },
      h('h1', { class: 'session-title', title: m.session?.file ?? title }, title),
      m.project ? h('span', { class: 'project mono', title: m.project }, m.project.split(/[\\/]+/).filter(Boolean).pop() ?? m.project) : null,
      badge,
      h('span', { class: 'updated', title: `View updated ${fmtDateTime(m.updatedAt)}` }, `Updated ${fmtTime(m.updatedAt)}`),
      h('span', { class: 'updated', 'data-last-event': '', title: 'Time since the newest event in the log. This is an observation, not a status.' }, lastEventText(m) ?? ''),
      warn,
      h('button', { type: 'button', class: 'btn', 'data-focus': 'refresh', onclick: () => post({ type: 'refresh' }) }, icon('refresh'), 'Refresh')),
    ctx ? filters : null);
}

function renderMockBanner(m: ViewModel): HTMLElement | null {
  if (m.mode !== 'mock') return null;
  return h('div', { class: 'mock-banner', role: 'note' },
    h('strong', null, 'Mock mode.'),
    ' Everything below is synthetic scenario data. No Claude Code log or Git repository is being read.');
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

// ---------------- layout ----------------

function paneTabs(): HTMLElement {
  const panes: { id: Pane; label: string }[] = [{ id: 'agents', label: 'Agents' }, { id: 'activity', label: 'Activity' }, { id: 'git', label: 'Git' }];
  return h('div', { class: 'pane-tabs tabs', role: 'tablist', 'aria-label': 'Sections' },
    panes.map((p) => h('button', {
      type: 'button', role: 'tab', class: cls('tab', ui.pane === p.id && 'is-active'),
      'aria-selected': ui.pane === p.id ? 'true' : 'false', tabindex: ui.pane === p.id ? 0 : -1,
      'data-focus': `pane:${p.id}`, 'data-pane-tab': p.id, onclick: () => update({ pane: p.id }),
    }, p.label)));
}

function renderApp(m: ViewModel): HTMLElement {
  const ok = m.state === 'ok';
  const ctx = makeCtx(m);
  const layout = h('main', { class: cls('layout', `pane-${ui.pane}`) },
    h('div', { class: 'col col-left' },
      ok
        ? [h('div', { class: 'area area-agents', 'data-pane': 'agents' }, renderAgentTree(ctx), renderDetails(ctx)),
           h('div', { class: 'area area-activity', 'data-pane': 'activity' }, renderActivity(ctx))]
        : h('div', { class: 'area area-agents area-state', 'data-pane': 'agents' }, renderStatePanel(m))),
    h('div', { class: 'col col-right area area-git', 'data-pane': 'git' }, renderGit(ctx)));
  return h('div', { class: cls('shell', `mode-is-${m.mode}`, ui.selectedAgent && 'has-agent') },
    renderMockBanner(m),
    renderTopBar(ok ? ctx : null, m),
    renderReplay(m),
    ok ? renderGlance(ctx) : null,
    paneTabs(),
    layout);
}

// ---------------- render with scroll / focus preservation ----------------

function saveView(root: HTMLElement): () => void {
  const scrolls = new Map<string, number>();
  root.querySelectorAll<HTMLElement>('[data-scroll]').forEach((el) => scrolls.set(el.dataset.scroll!, el.scrollTop));
  const active = document.activeElement as HTMLElement | null;
  const focusKey = active?.dataset?.focus;
  const sel = active instanceof HTMLInputElement && active.type !== 'checkbox' ? [active.selectionStart, active.selectionEnd] as const : null;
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

let lastTreeSig = '';
/** Update only the agent rows whose text changed; returns true if the whole tree had to be swapped. */
function patchTree(root: HTMLElement, next: HTMLElement): boolean {
  const old = root.querySelector('.panel-agents');
  if (!old) return false;
  const ob = [...old.querySelectorAll<HTMLElement>('.tree-select')];
  const nb = [...next.querySelectorAll<HTMLElement>('.tree-select')];
  if (ob.length !== nb.length || ob.some((b, i) => b.dataset.agent !== nb[i]!.dataset.agent)) { old.replaceWith(next); return true; }
  ob.forEach((b, i) => { const n = nb[i]!; if (b.textContent !== n.textContent || b.className !== n.className) b.replaceWith(n); });
  return false;
}
function treeSignature(): string {
  let s = '';
  for (const a of store.latestByAgent.values()) s += `${a.id}:${a.state ?? ''};`;
  return s;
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
  if (!root || !model) return;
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
  const area = root.querySelector('.area-activity');
  if (scope === 'activity' && area) {
    // Activity-only update (deltas, fetched details): patch the activity panel and the tree's
    // "latest activity" lines; the git column, top bar and replay bar stay untouched.
    const ctx = makeCtx(model);
    const next = renderActivity(ctx, { defer: true });
    const old = area.firstElementChild;
    const patched = !!old && patchActivity(old, next);
    if (!patched) { fillDeferred(next); area.replaceChildren(next); }
    // The tree only shows each agent's latest activity: rebuild it only when that changed.
    const sig = treeSignature();
    const treeChanged = sig !== lastTreeSig;
    let treeReplaced = false;
    if (treeChanged) { treeReplaced = patchTree(root, renderAgentTree(ctx)); lastTreeSig = sig; }
    const last = root.querySelector('[data-last-event]');
    const lt = lastEventText(model) ?? '';
    if (last && last.textContent !== lt) last.textContent = lt;
    fresh = new Set();
    if (patched && !treeReplaced) {
      // Nodes stayed in place, so scroll is already right; only follow-latest needs a nudge.
      if (ui.follow) root.querySelectorAll<HTMLElement>('[data-scroll="timeline"], [data-scroll="terminal"]').forEach((el) => { el.scrollTop = el.scrollHeight; });
    } else restore();
  } else {
    const holder = document.createElement('div');
    holder.append(renderApp(model));
    // A focused dropdown / search box survives the rebuild (stays open, keeps the caret and IME state).
    if (!graftAround(root, keepableActive(), holder)) root.replaceChildren(...holder.childNodes);
    lastTreeSig = treeSignature();
    fresh = new Set(); // the arrival highlight plays once
    restore();
  }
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
  if (e.key === 'Escape') {
    if (t instanceof HTMLInputElement && t.type === 'search' && t.value) { update({ filters: { ...ui.filters, q: '' } }); e.preventDefault(); return; }
    // Clear the most specific selection first: commit → worktree → agent.
    if (ui.selectedCommit) update({ selectedCommit: null });
    else if (ui.selectedWorktree) update({ selectedWorktree: null });
    else if (ui.selectedAgent) { update({ selectedAgent: null }); post({ type: 'selectAgent', agentKey: null }); }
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
    const scope = t.closest('[data-rove]')?.closest('.panel');
    if (!scope) return;
    const items = [...scope.querySelectorAll<HTMLElement>('[data-rove-item], .commit-row')];
    const i = items.indexOf(t);
    if (i < 0) return;
    const next = items[i + (e.key === 'ArrowDown' ? 1 : -1)];
    if (next) { next.focus(); next.scrollIntoView({ block: 'nearest' }); e.preventDefault(); }
  }
});

// ---------------- host bridge ----------------

window.addEventListener('message', (ev: MessageEvent<HostMessage>) => {
  const msg = ev.data;
  if (!msg || typeof msg !== 'object') return;
  switch (msg.type) {
    case 'model': {
      const ident = `${msg.model.mode}|${msg.model.session?.sessionId ?? ''}|${msg.model.replay?.scenario ?? ''}`;
      const switched = ui.ident !== undefined && ui.ident !== ident;
      if (switched) resetView();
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
      if (Object.keys(patch).length) update(patch); else schedule();
      requestDetail(ui.selectedCommit);
      break;
    }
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
      // The host clearing the selection means "start over" (e.g. a new session was opened).
      if (msg.agentKey === null) resetView();
      else if (msg.agentKey !== ui.selectedAgent) update({ selectedAgent: msg.agentKey });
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
