// Activity: filters, Timeline tab, Terminal tab (shell commands only).
// Rows come from the incremental ActivityStore. Filtering is updated from the store's change log, row
// elements are cached and reused across renders, and full output is fetched on demand (DetailCache).
import type { ActivityView, ToolResultSummary, ToolResultView } from '../../src/shared/types';
import { h, cls, fmtTime, fmtDateTime, midText } from './dom';
import { type Ctx, type Tab, agentLabel, agentLabelTail, agentName, shortAgentId, statusTag, toolStateTag, emptyNote } from './ctx';
import { lowerBound, type ActivityStore, type Detail } from './store';

export const CATEGORIES = ['shell', 'read', 'write', 'edit', 'agent', 'search', 'web', 'mcp', 'other'] as const;
/** Commands and paths keep their (most informative) tail visible; prose truncates at the end. */
const MID_CATEGORIES = new Set(['shell', 'read', 'write']);

export const STATES = ['pending', 'ok', 'error', 'interrupted'] as const;

// ---------------- filtering (incremental) ----------------

interface Filter { agent: string | null; category: string; status: string; needle: string }

function pass(a: ActivityView, f: Filter): boolean {
  if (f.agent && a.agentKey !== f.agent) return false;
  if (f.category !== 'all' && a.category !== f.category) return false;
  if (f.status !== 'all' && a.state !== f.status) return false;
  if (!f.needle) return true;
  // Search runs on the light rows only (summary, tool, folder, result preview).
  return (a.summary.toLowerCase().includes(f.needle) ||
    (a.tool?.toLowerCase().includes(f.needle) ?? false) ||
    (a.cwd?.toLowerCase().includes(f.needle) ?? false) ||
    (a.result?.preview.toLowerCase().includes(f.needle) ?? false));
}
const isShell = (a: ActivityView): boolean => a.kind === 'tool' && a.category === 'shell';

interface FilterCache { key: string; v: number; tl: ActivityView[]; sh: ActivityView[] }
let fc: FilterCache | null = null;

function patchList(list: ActivityView[], row: ActivityView, nowIn: boolean): boolean {
  const i = lowerBound(list, row);
  const wasIn = list[i]?.id === row.id;
  if (wasIn && nowIn) { list[i] = row; return true; }
  return wasIn === nowIn;
}

/** Filtered rows for both tabs, updated incrementally from the store's change log when possible. */
export function filtered(ctx: Ctx): { tl: ActivityView[]; sh: ActivityView[] } {
  const st = ctx.store;
  const f: Filter = { agent: ctx.ui.selectedAgent, category: ctx.ui.filters.category, status: ctx.ui.filters.status, needle: ctx.ui.filters.q.trim().toLowerCase() };
  const key = JSON.stringify([st.epoch, f.agent, f.category, f.status, f.needle]);
  if (fc && fc.key === key) {
    const changes = st.changesSince(fc.v);
    let ok = changes !== null;
    if (changes) {
      const appendFrom = Math.min(...changes.filter((c) => c.kind === 'append').map((c) => (c as { from: number }).from), Infinity);
      if (changes.some((c) => c.kind === 'struct')) ok = false;
      if (ok && Number.isFinite(appendFrom)) {
        for (let i = appendFrom; i < st.order.length; i++) {
          const r = st.order[i]!;
          if (pass(r, f)) { fc.tl.push(r); if (isShell(r)) fc.sh.push(r); }
        }
      }
      for (const c of changes) {
        if (!ok) break;
        if (c.kind !== 'patch') continue;
        for (const r of c.rows) {
          const p = pass(r, f);
          if (!patchList(fc.tl, r, p) || !patchList(fc.sh, r, p && isShell(r))) { ok = false; break; }
        }
      }
    }
    if (ok) { fc.v = st.version; return fc; }
  }
  const tl = st.order.filter((a) => pass(a, f));
  fc = { key, v: st.version, tl, sh: tl.filter(isShell) };
  return fc;
}

function bound<T>(ctx: Ctx, list: T[]): { shown: T[]; hidden: number; more: HTMLElement | null } {
  const limit = ctx.ui.rowLimit;
  if (list.length <= limit) return { shown: list, hidden: 0, more: null };
  const hidden = list.length - limit;
  return {
    shown: list.slice(-limit),
    hidden,
    more: h('div', { class: 'more-row' },
      h('span', null, `${hidden} earlier event${hidden === 1 ? '' : 's'} not shown.`),
      h('button', { type: 'button', class: 'btn btn-link', 'data-focus': 'more', onclick: () => ctx.update({ rowLimit: limit + 400 }) }, 'Show 400 more')),
  };
}

// ---------------- detail helpers ----------------

export const needsDetail = (a: ActivityView): boolean => !!a.result && (a.result.hasMore || a.result.hasStderr);

function toggleExpanded(ctx: Ctx, a: ActivityView): void {
  const next = new Set(ctx.ui.expanded);
  if (next.has(a.id)) next.delete(a.id);
  else {
    next.add(a.id);
    if (needsDetail(a)) { ctx.details.forget(a.id); ctx.details.request(a.id); }
  }
  ctx.update({ expanded: [...next].slice(-200) });
}

function detailSig(d: Detail | undefined): string {
  return !d ? '-' : d.state === 'loading' ? 'l' : d.error ? 'e' : 'd';
}

function resultFlags(r: ToolResultSummary | ToolResultView | undefined, state: ActivityView['state']): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (!r) {
    if (state === 'pending' || state === undefined) out.push(h('span', { class: 'flag flag-pending' }, 'No result yet'));
    return out;
  }
  if (r.truncated) out.push(h('span', { class: 'flag flag-warn', title: 'Claude Agent Lens shortened this output to keep memory bounded.' }, 'Truncated for display'));
  if (r.sourceTruncated) out.push(h('span', { class: 'flag flag-warn', title: 'The transcript itself records a cut or externally persisted output.' }, 'Truncated at source'));
  if (r.interrupted) out.push(h('span', { class: 'flag flag-interrupted' }, 'Interrupted'));
  if (r.background) out.push(h('span', { class: 'flag flag-bg', title: `Background task ${r.background}` }, 'Background task'));
  return out;
}

function outputBlock(label: string, text: string, kind: 'stdout' | 'stderr' | 'preview'): HTMLElement {
  return h('div', { class: cls('out', `out-${kind}`) },
    h('div', { class: 'out-label' }, label),
    h('pre', { class: 'out-pre sel', tabindex: 0, 'aria-label': label }, text));
}

/** Full output blocks from a fetched ToolResultView. */
function fullBlocks(r: ToolResultView): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (r.stdout !== undefined || r.stderr !== undefined) {
    out.push(outputBlock('stdout', r.stdout === undefined ? 'Not recorded' : r.stdout === '' ? '(empty)' : r.stdout, 'stdout'));
    if (r.stderr !== undefined && r.stderr !== '') out.push(outputBlock('stderr', r.stderr, 'stderr'));
    else out.push(h('p', { class: 'out-none' }, r.stderr === '' ? 'stderr: (empty)' : 'stderr: not recorded'));
  } else {
    out.push(outputBlock(r.isError ? 'Captured tool output (error, stdout/stderr not separated)' : 'Captured tool output (stdout/stderr not separated)', r.preview || '(empty)', r.isError ? 'stderr' : 'preview'));
  }
  return out;
}

/** Output area for an open row: preview immediately, then the fetched detail. */
function outputArea(a: ActivityView, d: Detail | undefined): HTMLElement[] {
  const r = a.result;
  if (!r) return [];
  const previewLabel = r.isError ? 'Error output' : 'Output';
  if (!needsDetail(a)) return [outputBlock(previewLabel, r.preview || '(empty)', r.isError ? 'stderr' : 'preview')];
  if (!d || d.state === 'loading') {
    return [outputBlock(`${previewLabel} (preview)`, r.preview || '(empty)', r.isError ? 'stderr' : 'preview'), h('p', { class: 'out-missing', role: 'status' }, 'Loading full output…')];
  }
  if (d.error) return [outputBlock(`${previewLabel} (preview)`, r.preview || '(empty)', r.isError ? 'stderr' : 'preview'), h('p', { class: 'out-error', role: 'alert' }, d.error)];
  if (!d.result) return [outputBlock(`${previewLabel} (preview)`, r.preview || '(empty)', r.isError ? 'stderr' : 'preview'), h('p', { class: 'out-none' }, 'Full output is no longer available; showing the preview.')];
  return fullBlocks(d.result);
}

// ---------------- row element cache ----------------

interface Cached { a: ActivityView; sig: string; el: HTMLElement }
let tlCache = new Map<string, Cached>();
let termCache = new Map<string, Cached>();

/** Row elements and filter results of one activity panel instance. A DOM row can live in one panel only, so
 *  every instance keeps its own; they are dropped when the panel shows another store or a new epoch. */
interface RowCaches { store: ActivityStore; epoch: number; tl: Map<string, Cached>; term: Map<string, Cached>; fc: FilterCache | null }
const owners = new WeakMap<object, RowCaches>();

function cachedEl(cache: Map<string, Cached>, next: Map<string, Cached>, a: ActivityView, sig: string, build: () => HTMLElement): HTMLElement {
  const c = cache.get(a.id);
  const el = c && c.a === a && c.sig === sig ? c.el : build();
  next.set(a.id, { a, sig, el });
  return el;
}

function markNew(el: HTMLElement): void {
  el.classList.add('is-new');
  el.addEventListener('animationend', () => el.classList.remove('is-new'), { once: true });
}

// Cached row elements may currently live in the document. Appending them to a fresh, detached list would
// pull them out of the page and force a full relayout, so in "defer" mode the list stays empty and
// patchActivity() moves only the rows that changed.
let deferRows = false;
const deferred = new WeakMap<Element, Element[]>();
function rowList(ol: HTMLElement, items: HTMLElement[]): HTMLElement {
  if (deferRows) deferred.set(ol, items); else ol.append(...items);
  return ol;
}
/** Fill lists built in defer mode (used when an in-place patch was not possible). */
export function fillDeferred(panel: Element): void {
  panel.querySelectorAll('ol').forEach((ol) => { const items = deferred.get(ol); if (items) { ol.append(...items); deferred.delete(ol); } });
}

// ---------------- Timeline ----------------

function timelineRow(ctx: Ctx, a: ActivityView, open: boolean, d: Detail | undefined): HTMLElement {
  const isMsg = a.kind === 'message';
  const detailId = `tl-d-${a.id}`;
  const agentBtn = h('button', {
    type: 'button',
    class: cls('tl-agent', a.agentKey === ctx.ui.selectedAgent && 'is-on'),
    tabindex: -1,
    title: `Show only ${agentLabel(ctx, a.agentKey)}`,
    onclick: () => ctx.selectAgent(a.agentKey === ctx.ui.selectedAgent ? null : a.agentKey),
  }, midText(agentLabel(ctx, a.agentKey), { tail: agentLabelTail(ctx, a.agentKey) || 8, title: false }));
  const expand = h('button', {
    type: 'button',
    class: 'tl-expand',
    'aria-expanded': open ? 'true' : 'false',
    'aria-controls': detailId,
    'data-focus': `tl:${a.id}`,
    'data-rove-item': '',
    onclick: () => toggleExpanded(ctx, a),
  },
  h('span', { class: 'tl-kind' }, isMsg ? (a.role === 'user' ? 'prompt' : 'note') : a.tool ?? 'tool'),
  h('span', { class: 'tl-summary' }, MID_CATEGORIES.has(a.category ?? '')
    ? midText(a.summary, { tail: 18, cls: 'tl-text' })
    : h('span', { class: 'tl-text tl-end', title: a.summary }, a.summary)),
  h('span', { class: 'tl-state' }, toolStateTag(a.state)));
  const head = h('div', { class: cls('tl-row', open && 'is-open', isMsg && 'tl-msg', a.state && `tl-${a.state}`) },
    h('span', { class: 'tl-time mono', title: a.ts ? fmtDateTime(a.ts) : 'No timestamp in the log' }, a.ts ? fmtTime(a.ts) : '--:--:--'),
    agentBtn,
    expand);
  if (ctx.fresh.has(a.id)) markNew(head);

  const li = h('li', { class: 'tl-item' }, head);
  if (open) {
    const r = a.result;
    const body = h('div', { class: 'tl-detail', id: detailId },
      h('dl', { class: 'kv kv-tight' },
        a.tool ? [h('dt', null, 'Tool'), h('dd', { class: 'mono' }, a.tool)] : null,
        a.cwd ? [h('dt', null, 'cwd'), h('dd', { class: 'mono sel' }, a.cwd)] : null,
        a.ts ? [h('dt', null, 'Started'), h('dd', null, fmtDateTime(a.ts))] : null,
        a.resultTs ? [h('dt', null, 'Result'), h('dd', null, fmtDateTime(a.resultTs))] : null,
        r && typeof r.exitCode === 'number' ? [h('dt', null, 'Exit code'), h('dd', { class: 'mono' }, String(r.exitCode))] : null,
        h('dt', null, 'Summary'), h('dd', { class: 'sel' }, d?.state === 'done' && d.command ? d.command : a.summary)),
      h('div', { class: 'flags' }, resultFlags(r, a.state)),
      r ? outputArea(a, d)
        : a.kind === 'tool'
          ? h('p', { class: 'out-missing' }, a.state === 'interrupted' ? 'Interrupted before a result was recorded.' : 'Waiting for the agent\'s result…')
          : null);
    if (needsDetail(a) && !d) body.dataset.wantDetail = a.id;
    li.appendChild(body);
  }
  return li;
}

export function renderTimeline(ctx: Ctx, list: ActivityView[]): HTMLElement {
  if (!list.length) return emptyState(ctx, 'timeline');
  const { shown, more } = bound(ctx, list);
  const expanded = new Set(ctx.ui.expanded);
  const next = new Map<string, Cached>();
  const items = shown.map((a) => {
    const open = expanded.has(a.id);
    const d = open ? ctx.details.get(a.id) : undefined;
    const sig = `${open ? 1 : 0}|${a.agentKey === ctx.ui.selectedAgent ? 1 : 0}|${open ? detailSig(d) : ''}|${agentLabel(ctx, a.agentKey)}`;
    return cachedEl(tlCache, next, a, sig, () => timelineRow(ctx, a, open, d));
  });
  tlCache = next;
  return h('div', { class: 'tab-body', 'data-scroll': 'timeline', id: 'panel-timeline', role: 'tabpanel', 'aria-labelledby': 'tab-timeline' },
    more,
    rowList(h('ol', { class: cls('timeline', ctx.ui.selectedAgent && 'one-agent'), 'data-rove': 'tl', 'aria-label': 'Activity timeline, oldest first' }), items));
}

// ---------------- Terminal ----------------

function terminalEntry(ctx: Ctx, a: ActivityView, open: boolean, d: Detail | undefined): HTMLElement {
  const r = a.result;
  const body: (HTMLElement | null)[] = [];
  if (!r) {
    body.push(h('p', { class: 'out-missing' }, a.state === 'interrupted' ? 'Not available: the command was interrupted before a result was recorded.' : 'Waiting for the result. Output is available after the command finishes.'));
  } else if (open) {
    body.push(...outputArea(a, d));
  } else {
    body.push(outputBlock(r.isError ? 'Error output' : 'Output', r.preview || '(empty)', r.isError ? 'stderr' : 'preview'));
  }
  if (r?.background) body.push(h('p', { class: 'out-none' }, `Background task ${r.background}: later output is not in the transcript.`));
  const toggle = needsDetail(a)
    ? h('button', {
        type: 'button', class: 'btn btn-link term-toggle', 'aria-expanded': open ? 'true' : 'false',
        'data-focus': `term:${a.id}`, onclick: () => toggleExpanded(ctx, a),
      }, open ? 'Show preview only' : r?.hasStderr ? 'Show full output and stderr' : 'Show full output')
    : null;
  const li = h('li', { class: cls('term', a.state && `term-${a.state}`) },
    h('div', { class: 'term-head' },
      h('span', { class: 'term-prompt', 'aria-hidden': 'true' }, '$'),
      h('code', { class: 'term-cmd sel' }, d?.state === 'done' && d.command ? d.command : a.summary),
      h('span', { class: 'term-state' }, toolStateTag(a.state))),
    h('div', { class: 'term-meta' },
      h('span', { class: 'term-time', title: a.ts ? fmtDateTime(a.ts) : 'No timestamp in source' }, a.ts ? fmtTime(a.ts) : 'time not recorded'),
      h('span', null, agentLabel(ctx, a.agentKey)),
      a.cwd ? midText(a.cwd, { cls: 'mono term-cwd', tail: 22 }) : h('span', { class: 'muted' }, 'folder not recorded'),
      r && typeof r.exitCode === 'number'
        ? h('span', { class: cls('exit', r.exitCode !== 0 && 'exit-nonzero') }, `Exit code: ${r.exitCode}`)
        : h('span', { class: 'muted' }, 'Exit code: not recorded'),
      resultFlags(r, a.state)),
    body,
    toggle);
  // Only expanded commands that scroll into view fetch their detail (see main.ts IntersectionObserver).
  if (open && needsDetail(a) && !d) li.dataset.wantDetail = a.id;
  if (ctx.fresh.has(a.id)) markNew(li);
  return li;
}

export function renderTerminal(ctx: Ctx, list: ActivityView[]): HTMLElement {
  if (!list.length) return emptyState(ctx, 'terminal');
  const { shown, more } = bound(ctx, list);
  const expanded = new Set(ctx.ui.expanded);
  const next = new Map<string, Cached>();
  const items = shown.map((a) => {
    const open = expanded.has(a.id);
    const d = open ? ctx.details.get(a.id) : undefined;
    const sig = `${open ? 1 : 0}|${open ? detailSig(d) : ''}|${agentLabel(ctx, a.agentKey)}`;
    return cachedEl(termCache, next, a, sig, () => terminalEntry(ctx, a, open, d));
  });
  termCache = next;
  return h('div', { class: 'tab-body', 'data-scroll': 'terminal', id: 'panel-terminal', role: 'tabpanel', 'aria-labelledby': 'tab-terminal' },
    h('p', { class: 'hint term-source' }, 'Captured from the session transcript after each command finishes. This is not a live terminal stream. Long output loads when you expand a command.'),
    more,
    rowList(h('ol', { class: 'terms', 'aria-label': 'Shell commands, oldest first' }), items));
}

function emptyState(ctx: Ctx, tab: Tab): HTMLElement {
  const f = ctx.ui.filters;
  const filtered = f.category !== 'all' || f.status !== 'all' || f.q.trim() !== '';
  const who = ctx.ui.selectedAgent ? 'this agent' : 'this session';
  const note = filtered
    ? emptyNote('Nothing matches the filters', 'Clear the filters above to see all activity.')
    : tab === 'terminal'
      ? emptyNote(`No shell commands recorded for ${who}`, 'Shell tool calls appear here with their captured output.')
      : emptyNote(`No activity recorded for ${who}`, 'Tool calls and messages appear here as the log grows.');
  return h('div', { class: 'tab-body', id: `panel-${tab}`, role: 'tabpanel', 'aria-labelledby': `tab-${tab}` }, note);
}

/** `owner`: the panel instance the rows belong to. */
export function renderActivity(ctx: Ctx, owner: object, opts: { defer?: boolean } = {}): HTMLElement {
  let c = owners.get(owner);
  if (!c || c.store !== ctx.store || c.epoch !== ctx.store.epoch) {
    c = { store: ctx.store, epoch: ctx.store.epoch, tl: new Map(), term: new Map(), fc: null };
    owners.set(owner, c);
  }
  tlCache = c.tl; termCache = c.term; fc = c.fc;
  deferRows = !!opts.defer;
  try { return buildActivity(ctx); } finally {
    deferRows = false;
    c.tl = tlCache; c.term = termCache; c.fc = fc;
  }
}

function renderFilters(ctx: Ctx): HTMLElement {
  const f = ctx.ui.filters;
  const set = (patch: Partial<typeof f>): void => ctx.update({ filters: { ...ctx.ui.filters, ...patch } });
  const filtered = f.category !== 'all' || f.status !== 'all' || f.q !== '';
  return h('div', { class: 'filters', role: 'group', 'aria-label': 'Activity filters' },
    h('label', { class: 'field field-search' }, h('span', { class: 'sr-only' }, 'Search activity'),
      h('input', {
        type: 'search', placeholder: 'Search  /', value: f.q, 'data-focus': 'f-q', spellcheck: 'false',
        class: cls(f.q !== '' && 'is-active'), 'aria-keyshortcuts': '/', title: 'Search commands, output and paths (/)',
        oninput: (e: Event) => set({ q: (e.target as HTMLInputElement).value }),
      })),
    h('label', { class: 'field' }, h('span', { class: 'sr-only' }, 'Tool category'),
      h('select', { 'data-focus': 'f-cat', class: cls(f.category !== 'all' && 'is-active'), onchange: (e: Event) => set({ category: (e.target as HTMLSelectElement).value }) },
        ['all', ...CATEGORIES].map((c) => h('option', { value: c, selected: f.category === c }, c === 'all' ? 'All tools' : c)))),
    h('label', { class: 'field' }, h('span', { class: 'sr-only' }, 'Tool status'),
      h('select', { 'data-focus': 'f-status', class: cls(f.status !== 'all' && 'is-active'), onchange: (e: Event) => set({ status: (e.target as HTMLSelectElement).value }) },
        ['all', ...STATES].map((c) => h('option', { value: c, selected: f.status === c }, c === 'all' ? 'Any status' : c)))),
    filtered ? h('button', { type: 'button', class: 'btn btn-link', 'data-focus': 'f-reset', onclick: () => ctx.update({ filters: { category: 'all', status: 'all', q: '' } }) }, 'Clear') : null);
}

function buildActivity(ctx: Ctx): HTMLElement {
  const { tl, sh } = filtered(ctx);
  const tabs: { id: Tab; label: string; count: number }[] = [
    { id: 'timeline', label: 'Timeline', count: tl.length },
    { id: 'terminal', label: 'Terminal', count: sh.length },
  ];
  const tablist = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Activity views' },
    tabs.map((t) => h('button', {
      type: 'button',
      role: 'tab',
      id: `tab-${t.id}`,
      class: cls('tab', ctx.ui.tab === t.id && 'is-active'),
      'aria-selected': ctx.ui.tab === t.id ? 'true' : 'false',
      'aria-controls': `panel-${t.id}`,
      tabindex: ctx.ui.tab === t.id ? 0 : -1,
      'data-focus': `tab:${t.id}`,
      'data-tab': t.id,
      onclick: () => ctx.update({ tab: t.id }),
    }, t.label, h('span', { class: 'tab-count' }, String(t.count)))));

  const follow = h('label', { class: 'check', title: 'Keep the newest activity in view as events arrive' },
    h('input', {
      type: 'checkbox',
      'data-focus': 'follow',
      checked: ctx.ui.follow,
      onchange: (e: Event) => ctx.update({ follow: (e.target as HTMLInputElement).checked }),
    }),
    'Follow latest');

  const sel = ctx.ui.selectedAgent ? ctx.agents.get(ctx.ui.selectedAgent) : undefined;
  const sticky = sel
    ? h('div', { class: 'scope-bar', role: 'status' },
        statusTag(sel.status),
        h('span', { class: 'scope-name' }, agentName(sel), sel.agentId ? h('span', { class: 'agent-id mono' }, ` ${shortAgentId(sel.agentId)}`) : null),
        sel.description ? midText(sel.description, { cls: 'scope-task', tail: 12 }) : null,
        h('button', { type: 'button', class: 'btn btn-link', 'data-focus': 'scope-clear', onclick: () => ctx.selectAgent(null), title: 'Show activity from every agent (Esc)' }, 'Show all agents'))
    : null;

  return h('section', { class: 'panel panel-activity', 'aria-label': 'Activity' },
    h('div', { class: 'activity-head' }, tablist, renderFilters(ctx), follow),
    sticky,
    ctx.ui.tab === 'terminal' ? renderTerminal(ctx, sh) : renderTimeline(ctx, tl));
}

// ---------------- in-place patching (deltas) ----------------

/** Make `parent`'s children exactly `want`, moving only what changed (keyed by node identity). */
function reconcile(parent: Element, want: Element[]): void {
  let cur = parent.firstElementChild;
  for (const el of want) {
    if (cur === el) { cur = cur.nextElementSibling; continue; }
    parent.insertBefore(el, cur);
  }
  while (cur) { const next = cur.nextElementSibling; cur.remove(); cur = next; }
}

/**
 * Update an existing activity panel in place from a freshly built one, so unchanged rows keep their layout
 * (and the scroll position stays put). Returns false when the structure differs and a full swap is needed.
 */
export function patchActivity(oldPanel: Element, newPanel: Element): boolean {
  const oldBody = oldPanel.querySelector(':scope > .tab-body');
  const newBody = newPanel.querySelector(':scope > .tab-body');
  if (!oldBody || !newBody || oldBody.id !== newBody.id) return false;
  const oldList = oldBody.querySelector(':scope > ol');
  const newList = newBody.querySelector(':scope > ol');
  if (!oldList || !newList) return false;
  // Header: counts and active state only.
  const oc = oldPanel.querySelectorAll('.activity-head .tab-count');
  const nc = newPanel.querySelectorAll('.activity-head .tab-count');
  if (oc.length !== nc.length) return false;
  nc.forEach((n, i) => { if (oc[i]!.textContent !== n.textContent) oc[i]!.textContent = n.textContent; });
  // Scope bar and "show more" row are small: swap them.
  const swap = (sel: string, anchor: Element | null, parent: Element): void => {
    const o = parent === oldPanel ? oldPanel.querySelector(`:scope > ${sel}`) : oldBody.querySelector(`:scope > ${sel}`);
    const n = parent === oldPanel ? newPanel.querySelector(`:scope > ${sel}`) : newBody.querySelector(`:scope > ${sel}`);
    if (o && n) { if (o.textContent !== n.textContent) o.replaceWith(n); }
    else if (o) o.remove();
    else if (n) parent.insertBefore(n, anchor);
  };
  swap('.scope-bar', oldBody, oldPanel);
  swap('.more-row', oldList, oldBody);
  if (oldList.className !== newList.className) oldList.className = newList.className;
  reconcile(oldList, deferred.get(newList) ?? [...newList.children]);
  deferred.delete(newList);
  return true;
}
