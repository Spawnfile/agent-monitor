// Dock layout: every section is a dockview panel the user can drag by its tab (split left/right/top/bottom or
// join as a tab), resize with sashes, collapse, maximize, close and add back from Customize view.
// The arrangement is saved as dockview JSON in ViewPrefs.layout; under NARROW_PX it becomes one column of tabs
// (not saved) and the wide arrangement comes back when there is room again.
// Every panel instance is bound to a session (params.session): 'focus' follows the switcher, any other value is a
// pinned session id. The first instance of a type has the type as its id (the one Customize switches on and
// off); more instances get `<type>~<n>`.
import {
  createDockview, DefaultTab,
  type DockviewApi, type DockviewGroupPanel, type DockviewTheme, type GroupPanelPartInitParameters, type IContentRenderer,
  type IDockviewPanel, type IHeaderActionsRenderer, type AddPanelPositionOptions, type ITabRenderer, type SerializedDockview,
} from 'dockview-core';
import { MAX_LAYOUT_CHARS } from '../../src/shared/types';
import type { Ctx } from '../render/ctx';
import { h, icon, cls } from '../render/dom';
import { PANEL_BY_ID } from '../panels';
import type { PanelInstance } from '../panels/types';

export const NARROW_PX = 760;
const SAVE_DELAY_MS = 700;
/** Keyboard resize step (Alt+Shift+arrow), px. */
const RESIZE_STEP = 40;

type Dir = 'left' | 'right' | 'above' | 'below' | 'within';

/** Where a panel goes when it is (re)added: the first reference panel that is in the layout wins. */
const PLACE: Record<string, [string, Dir][]> = {
  glance: [],
  graph: [['glance', 'below'], ['activity', 'above'], ['agents', 'within'], ['inspector', 'left']],
  agents: [['graph', 'within'], ['activity', 'above'], ['inspector', 'left']],
  inspector: [['graph', 'right'], ['activity', 'right'], ['agents', 'right'], ['commits', 'above'], ['worktrees', 'above']],
  activity: [['graph', 'below'], ['agents', 'below'], ['inspector', 'left'], ['glance', 'below']],
  commits: [['worktrees', 'within'], ['sessionInfo', 'within'], ['inspector', 'below'], ['activity', 'right'], ['graph', 'right']],
  worktrees: [['commits', 'within'], ['sessionInfo', 'within'], ['inspector', 'below'], ['activity', 'right'], ['graph', 'right']],
  sessionInfo: [['commits', 'within'], ['worktrees', 'within'], ['inspector', 'below'], ['activity', 'right']],
  board: [['graph', 'within'], ['glance', 'below']],
};

/** Default arrangement, in build order: glance strip on top, graph over activity on the left, inspector over git tabs on the right. */
const DEFAULT_ORDER = ['glance', 'graph', 'inspector', 'activity', 'commits', 'worktrees', 'sessionInfo', 'agents'];

/** Where Move puts a panel relative to another one. */
export type MoveTo = 'center' | 'left' | 'right' | 'top' | 'bottom';

export type TabBadge = { tone: 'signal' | 'attn' | 'err' | 'quiet'; count?: number; label: string } | null;

/** 'focus' = follows the focused session; anything else is a pinned session id. */
export type Binding = string;
export const FOCUS: Binding = 'focus';
/** Dockview panel params. `title`: the pinned session's title when the panel was added (for the placeholder). */
export interface PanelParams { session?: Binding; title?: string }

export const typeOf = (id: string): string => id.split('~')[0]!;
export const isPrimary = (id: string): boolean => !id.includes('~');
export const bindingOf = (params: unknown): Binding => {
  const b = (params as PanelParams | undefined)?.session;
  return typeof b === 'string' && b ? b : FOCUS;
};

/** What a panel instance shows: its session's Ctx, or a note in its place. */
export type PanelSource = { ctx: Ctx; sid: string } | { note: HTMLElement };

export interface PanelRef { id: string; type: string; binding: Binding; title?: string; close(): void }

export interface DockOpts {
  /** The Ctx (or a note: session loading, unreadable, no longer tracked) for one panel instance. */
  source(p: PanelRef): PanelSource;
  /** The Ctx has changes its panels have not seen yet. */
  dirty(ctx: Ctx): boolean;
  /** Status mark and session chip for a tab. */
  tabInfo(p: PanelRef): { badge: TabBadge; chip: HTMLElement | null };
  /** Content of the "Add panel" popover of a group header; onAdd puts the new panel into that group. */
  addPicker(onAdd: (type: string, binding: Binding) => void): HTMLElement;
  /** The user picked a panel in a group's "Add panel" popover. */
  onAdd(type: string, binding: Binding, group: DockviewGroupPanel): void;
  /** The Sessions panel makes sense only with 2+ tracked sessions. */
  boardAvailable(): boolean;
  /** Section on/off as the user last chose it (Board is not a section). */
  wanted(id: string): boolean;
  /** The user closed a panel by its tab. */
  onClosed(id: string): void;
  /** The wide arrangement changed (debounced). */
  onSave(layout: SerializedDockview): void;
  /** A panel was added or removed (panels that depend on others re-render). */
  onShownChange(): void;
}

const theme: DockviewTheme = {
  name: 'agent-lens',
  className: 'dockview-theme-am',
  gap: 0,
  dndOverlayMounting: 'absolute',
  dndPanelOverlay: 'group',
  dndTabIndicator: 'line',
};

export class Dock {
  readonly api: DockviewApi;
  private readonly instances = new Map<string, Slot>();
  private readonly tabs = new Map<string, BadgeTab>();
  /** Programmatic change in progress: closes are not the user's, layout changes are not saved. */
  private quiet = 0;
  private narrow = false;
  /** The wide arrangement while the narrow one is shown. */
  private wide: SerializedDockview | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private lastSaved = '';
  /** Height of each folded group before it was folded, to unfold to. */
  private readonly collapsedFrom = new Map<string, number>();
  /** A closed panel's former group neighbour, so Customize can put it back as a tab there. */
  private readonly home = new Map<string, string>();
  /** Tab strip height (--dv-tabs-and-actions-container-height); a folded group shrinks to it. */
  private readonly headerPx: number;

  constructor(host: HTMLElement, private readonly o: DockOpts) {
    this.api = createDockview(host, {
      theme,
      dndStrategy: 'pointer',
      disableFloatingGroups: true,
      singleTabMode: 'default',
      noPanelsOverlay: 'emptyGroup',
      createComponent: (opt) => this.content(opt.id, opt.name),
      createTabComponent: (opt) => this.tab(opt.id, opt.name),
      createRightHeaderActionComponent: (group) => new GroupActions(group, this),
      createWatermarkComponent: () => ({ element: h('div', { class: 'dock-empty' }, 'Every panel is closed. Open Customize to add one.'), init() {} }),
    });
    this.api.onDidRemovePanel((p) => {
      this.instances.get(p.id)?.inst?.dispose();
      this.instances.delete(p.id);
      this.tabs.delete(p.id);
      const neighbour = p.api.group?.panels.find((x) => x.id !== p.id);
      if (neighbour) this.home.set(p.id, neighbour.id);
      if (!this.quiet) this.o.onClosed(p.id);
      this.o.onShownChange();
    });
    this.api.onDidAddPanel(() => { if (!this.quiet) this.o.onShownChange(); });
    this.api.onDidLayoutChange(() => this.scheduleSave());
    this.api.onDidMaximizedGroupChange(() => this.refreshActions());
    const themed = host.querySelector('.dockview-theme-am') ?? host;
    this.headerPx = parseFloat(getComputedStyle(themed).getPropertyValue('--dv-tabs-and-actions-container-height')) || 30;
    window.addEventListener('pagehide', () => this.flushSave());
  }

  get isNarrow(): boolean { return this.narrow; }

  has(id: string): boolean { return !!this.api.getPanel(id); }

  ids(): Set<string> { return new Set(this.api.panels.map((p) => p.id)); }

  /** Panel types in the layout. */
  types(): Set<string> { return new Set(this.api.panels.map((p) => typeOf(p.id))); }

  /** Every panel instance with its binding (in narrow mode: the saved wide arrangement's). */
  panels(): PanelRef[] {
    if (this.narrow && this.wide) {
      return Object.entries(this.wide.panels).map(([id, s]) => this.ref(id, (s as { params?: unknown }).params));
    }
    return this.api.panels.map((p) => this.ref(p.id, p.params));
  }

  private ref(id: string, params: unknown): PanelRef {
    const title = (params as PanelParams | undefined)?.title;
    return {
      id, type: typeOf(id), binding: bindingOf(params), ...(typeof title === 'string' ? { title } : {}),
      close: () => this.api.getPanel(id)?.api.close(),
    };
  }

  /** Re-render the panels whose session changed; hidden tabs catch up when they are shown. Tabs are refreshed. */
  updateAll(): void {
    for (const rec of this.instances.values()) {
      const created = this.mount(rec);
      if (!rec.inst || !rec.ctx) continue;
      if (!created && !this.o.dirty(rec.ctx)) continue;
      if (rec.visible()) { rec.stale = false; rec.inst.update(); } else rec.stale = true;
    }
    for (const [id, tab] of this.tabs) {
      const p = this.api.getPanel(id);
      if (!p) continue;
      const info = this.o.tabInfo(this.ref(id, p.params));
      tab.setBadge(info.badge);
      tab.setChip(info.chip);
    }
  }

  /** Point a slot at its source: create the panel for a new Ctx, or show the note. True when (re)created. */
  private mount(rec: Slot): boolean {
    const src = this.o.source(rec.ref());
    if ('ctx' in src) {
      rec.el.dataset.sid = src.sid;
      rec.note.hidden = true;
      rec.pc.hidden = false;
      if (rec.ctx === src.ctx && rec.inst) return false;
      rec.inst?.dispose();
      const def = PANEL_BY_ID.get(rec.type);
      rec.ctx = src.ctx;
      rec.inst = def ? def.create(rec.pc, src.ctx) : null;
      return true;
    }
    delete rec.el.dataset.sid;
    rec.inst?.dispose();
    rec.inst = null;
    rec.ctx = null;
    rec.pc.hidden = true;
    rec.note.hidden = false;
    rec.note.replaceChildren(src.note);
    return false;
  }

  /**
   * Add an instance of a panel type bound to `binding`: into `group` when given, else right of the last panel of
   * the same type, else where that type usually goes. A focus-bound one takes the type's own id when that is free
   * (the caller switches the section on). Returns the new panel id.
   */
  addInstance(type: string, binding: Binding, title: string | undefined, group?: DockviewGroupPanel): string {
    const params: PanelParams = { session: binding, ...(title && binding !== FOCUS ? { title } : {}) };
    let id = type;
    if (binding !== FOCUS || this.has(type)) for (let n = 2; this.has(id); n++) id = `${type}~${n}`;
    const same = this.api.panels.filter((p) => typeOf(p.id) === type).at(-1);
    this.silently(() => {
      if (group) this.addAt(id, { referenceGroup: group, direction: 'within' }, false, params);
      else if (same && !this.narrow) this.addAt(id, { referencePanel: same.id, direction: 'right' }, false, params);
      else this.add(id, false, params);
    });
    this.api.getPanel(id)?.api.setActive();
    this.o.onShownChange();
    this.scheduleSave();
    return id;
  }

  /** Lay out from saved JSON; false (and the default layout) when it cannot be used. */
  restore(json: unknown): boolean {
    if (!isLayout(json)) { this.reset(); return false; }
    try {
      this.silently(() => this.api.fromJSON(json));
      this.lastSaved = JSON.stringify(json);
    } catch {
      this.reset();
      return false;
    }
    this.reconcile();
    this.o.onShownChange();
    return true;
  }

  reset(): void {
    this.silently(() => {
      if (this.api.hasMaximizedGroup()) this.api.exitMaximizedGroup();
      this.api.clear();
      this.home.clear();
      this.collapsedFrom.clear();
      for (const id of DEFAULT_ORDER) if (this.o.wanted(id)) this.add(id, true);
      this.defaultSizes();
    });
    this.o.onShownChange();
    this.scheduleSave();
  }

  /** Add panels whose section is on, remove the ones switched off. The Board panel is left as it is. */
  reconcile(): void {
    this.silently(() => {
      for (const p of [...this.api.panels]) {
        const type = typeOf(p.id);
        const keep = type === 'board' ? this.o.boardAvailable() : !PANEL_BY_ID.has(type) ? false : !isPrimary(p.id) || this.o.wanted(p.id);
        if (!keep) p.api.close();
      }
      for (const id of DEFAULT_ORDER) if (this.o.wanted(id) && !this.has(id)) this.add(id, false);
    });
    this.o.onShownChange();
  }

  /** Show or focus one panel (Customize view, "Open in Inspector" links). */
  reveal(id: string): void {
    const p = this.api.getPanel(id);
    if (p) { p.api.setActive(); return; }
    this.silently(() => this.add(id, false));
    this.o.onShownChange();
  }

  remove(id: string): void {
    const p = this.api.getPanel(id);
    if (p) this.silently(() => p.api.close());
    this.o.onShownChange();
  }

  /** Keyboard move: put a panel beside another panel's group, or into it as a tab. */
  move(id: string, to: MoveTo, target: string): void {
    const p = this.api.getPanel(id);
    const t = this.api.getPanel(target);
    if (!p || !t || p === t) return;
    p.api.moveTo({ group: t.group, position: to });
    p.api.setActive();
  }

  /** Keyboard resize of the active group: arrows grow or shrink it by RESIZE_STEP. */
  resizeActive(key: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'): void {
    const g = this.api.activeGroup;
    if (!g) return;
    if (key === 'ArrowLeft' || key === 'ArrowRight') g.api.setSize({ width: g.api.width + (key === 'ArrowRight' ? RESIZE_STEP : -RESIZE_STEP) });
    else g.api.setSize({ height: g.api.height + (key === 'ArrowDown' ? RESIZE_STEP : -RESIZE_STEP) });
  }

  /** Switch between the saved arrangement and one column of tabs. */
  setNarrow(narrow: boolean, prefer?: string): void {
    if (narrow === this.narrow) return;
    this.flushSave();
    if (narrow) {
      this.wide = this.api.toJSON();
      this.narrow = true;
      this.silently(() => {
        const active = prefer ?? this.api.activePanel?.id;
        this.api.clear();
        const wide = this.wide!.panels as Record<string, { params?: unknown }>;
        const ids = [...DEFAULT_ORDER, 'board'].filter((id) => id === 'board' ? wide.board !== undefined : this.o.wanted(id));
        for (const id of ids) this.add(id, true);
        for (const id of Object.keys(wide)) if (!isPrimary(id) && PANEL_BY_ID.has(typeOf(id))) this.add(id, true, wide[id]!.params as PanelParams);
        (this.api.getPanel(active && active !== 'glance' ? active : '') ?? this.firstTabbed())?.api.setActive();
        this.fitGlance();
      });
    } else {
      this.narrow = false;
      const wide = this.wide;
      this.wide = null;
      if (wide) this.restore(wide);
    }
    this.o.onShownChange();
  }

  isCollapsed(group: DockviewGroupPanel): boolean {
    return group.api.height <= this.headerPx + 2;
  }

  /** A group can fold to its tab strip when something shares its column. */
  canCollapse(group: DockviewGroupPanel): boolean {
    return !group.api.isMaximized() && group.api.height < this.api.height - this.headerPx;
  }

  toggleCollapse(group: DockviewGroupPanel): void {
    if (this.isCollapsed(group)) {
      group.api.setSize({ height: Math.max(this.collapsedFrom.get(group.id) ?? 200, 120) });
      this.collapsedFrom.delete(group.id);
    } else {
      this.collapsedFrom.set(group.id, group.api.height);
      group.api.setSize({ height: this.headerPx });
    }
    this.refreshActions();
  }

  toggleMaximize(group: DockviewGroupPanel): void {
    if (group.api.isMaximized()) group.api.exitMaximized(); else group.api.maximize();
  }

  /** Body of a group's "Add panel" popover: new panels join that group as tabs. */
  addPickerFor(group: DockviewGroupPanel, close: () => void): HTMLElement {
    return this.o.addPicker((type, binding) => {
      close();
      this.o.onAdd(type, binding, group);
    });
  }

  private readonly actions = new Set<GroupActions>();
  track(a: GroupActions, on: boolean): void { if (on) this.actions.add(a); else this.actions.delete(a); }
  refreshActions(): void { for (const a of this.actions) a.refresh(); }

  private silently(fn: () => void): void {
    this.quiet++;
    try { fn(); } finally { this.quiet--; }
  }

  /** The first panel of the tabbed column in the narrow arrangement. */
  private firstTabbed(): IDockviewPanel | undefined {
    return this.api.panels.find((p) => p.id !== 'glance');
  }

  private add(id: string, inactive: boolean, params?: PanelParams): void {
    const type = typeOf(id);
    if (this.narrow) {
      // One column: the glance strip on top, every other panel a tab in one group.
      const first = this.firstTabbed();
      if (id === 'glance') this.addAt(id, this.api.panels.length ? { direction: 'above' } : undefined);
      else if (first) this.addAt(id, { referencePanel: first, direction: 'within' }, inactive, params);
      else this.addAt(id, this.has('glance') ? { referencePanel: 'glance', direction: 'below' } : undefined, false, params);
      return;
    }
    const home = this.home.get(id);
    if (home && this.has(home)) { this.addAt(id, { referencePanel: home, direction: 'within' }, false, params); return; }
    for (const [ref, direction] of PLACE[type] ?? []) {
      if (this.has(ref)) { this.addAt(id, { referencePanel: ref, direction }, inactive && direction === 'within', params); return; }
    }
    this.addAt(id, id === 'glance' && this.api.panels.length ? { direction: 'above' } : undefined, false, params);
  }

  private addAt(id: string, position: AddPanelPositionOptions | undefined, inactive = false, params?: PanelParams): IDockviewPanel | undefined {
    const type = typeOf(id);
    const def = PANEL_BY_ID.get(type);
    if (!def || this.has(id)) return undefined;
    return this.api.addPanel({
      id, component: type, tabComponent: type, title: def.title, inactive,
      minimumHeight: this.headerPx, minimumWidth: 160,
      params: params ?? { session: FOCUS },
      ...(position ? { position } : {}),
    });
  }

  private defaultSizes(): void {
    const W = this.api.width, H = this.api.height;
    this.fitGlance();
    // The right column (Inspector over the git tabs) gets 40% of the width; both groups get it, so they line up.
    const right = ['inspector', 'commits', 'worktrees'].map((id) => this.api.getPanel(id)?.group).filter((g) => g !== undefined);
    for (const g of new Set(right)) g.api.setSize({ width: Math.round(W * 0.4) });
    this.api.getPanel('activity')?.group.api.setSize({ height: Math.round(H * 0.38) });
    const inspector = this.api.getPanel('inspector')?.group;
    const git = (this.api.getPanel('commits') ?? this.api.getPanel('worktrees'))?.group;
    if (git && inspector && git !== inspector) git.api.setSize({ height: Math.round(H * 0.5) });
  }

  /** The glance strip gets the height of its content (at most 40% of the dock). */
  private fitGlance(): void {
    const p = this.api.getPanel('glance');
    const strip = this.instances.has('glance') ? document.querySelector<HTMLElement>('.am-pc-glance > *') : null;
    if (!p) return;
    const want = (strip ? strip.scrollHeight : 82) + this.headerPx + 2;
    p.group.api.setSize({ height: Math.min(want, Math.round(this.api.height * 0.4)) });
  }

  private scheduleSave(): void {
    if (this.quiet || this.narrow) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flushSave(), SAVE_DELAY_MS);
  }

  /** Save a pending layout change now (before switching to narrow, or when the webview goes away). */
  private flushSave(): void {
    if (this.saveTimer === undefined) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (this.narrow) return;
    const json = this.api.toJSON();
    const text = JSON.stringify(json);
    if (text === this.lastSaved || text.length > MAX_LAYOUT_CHARS) return;
    this.lastSaved = text;
    this.o.onSave(json);
  }

  private content(id: string, type: string): IContentRenderer {
    const pc = h('div', { class: `am-pc am-pc-${type}` });
    const note = h('div', { class: 'am-pc am-pc-note', hidden: true });
    const element = h('div', { class: 'am-slot', 'data-pid': id }, pc, note);
    return {
      element,
      init: (params) => {
        if (!PANEL_BY_ID.has(type)) return; // a saved layout may name a panel this version does not have
        const p = params.params;
        element.dataset.binding = bindingOf(p) === FOCUS ? 'focus' : 'pinned';
        const rec: Slot = {
          id, type, el: element, pc, note, inst: null, ctx: null, stale: false,
          visible: () => params.api.isVisible,
          ref: () => this.ref(id, this.api.getPanel(id)?.params ?? p),
        };
        this.instances.set(id, rec);
        if (this.mount(rec) && rec.inst) rec.inst.update();
        params.api.onDidVisibilityChange((e) => {
          if (!e.isVisible || !rec.stale || !rec.inst || !rec.ctx) return;
          rec.stale = false;
          rec.ctx.changed = 'all';
          rec.inst.update();
        });
      },
    };
  }

  private tab(id: string, type: string): ITabRenderer {
    const t = new BadgeTab(type);
    this.tabs.set(id, t);
    queueMicrotask(() => {
      const p = this.api.getPanel(id);
      if (!p) return;
      const info = this.o.tabInfo(this.ref(id, p.params));
      t.setBadge(info.badge);
      t.setChip(info.chip);
    });
    return t;
  }
}

interface Slot {
  id: string;
  type: string;
  el: HTMLElement;
  /** where the panel renders */
  pc: HTMLElement;
  /** where the note renders instead (session loading, unreadable, no longer tracked) */
  note: HTMLElement;
  inst: PanelInstance | null;
  ctx: Ctx | null;
  stale: boolean;
  visible(): boolean;
  ref(): PanelRef;
}

function isLayout(x: unknown): x is SerializedDockview {
  return !!x && typeof x === 'object' && 'grid' in x && 'panels' in x && typeof (x as { panels: unknown }).panels === 'object';
}

/** Dockview's tab plus the session chip and a small status mark: a dot or a count pill in signal, attention or error colour. */
class BadgeTab extends DefaultTab {
  private readonly chip = h('span', { class: 'tab-chip' });
  private readonly mark = h('span', { class: 'tab-mark', 'aria-hidden': 'true' });
  private readonly srText = h('span', { class: 'sr-only' });
  private chipKey = '';

  constructor(private readonly panelId: string) { super(); }

  override init(params: GroupPanelPartInitParameters): void {
    super.init(params);
    this.element.classList.add(`am-tab-${this.panelId}`);
    const content = this.element.querySelector('.dv-default-tab-content');
    (content ?? this.element).after(this.chip, this.mark, this.srText);
  }

  setChip(c: HTMLElement | null): void {
    const key = c ? c.outerHTML : '';
    if (key === this.chipKey) return;
    this.chipKey = key;
    this.chip.replaceChildren(...(c ? [c] : []));
  }

  setBadge(b: TabBadge): void {
    this.mark.className = b ? `tab-mark tm-${b.tone}${b.count === undefined ? ' tm-dot' : ''}` : 'tab-mark';
    this.mark.textContent = b?.count !== undefined ? String(b.count) : '';
    this.mark.title = b?.label ?? '';
    this.srText.textContent = b ? `, ${b.label}` : '';
  }
}

/** Right side of each group's tab strip: add a panel here, fold to the tab strip, and maximize / restore. */
class GroupActions implements IHeaderActionsRenderer {
  readonly element = h('div', { class: 'group-actions' });
  private readonly add: HTMLButtonElement;
  private readonly fold: HTMLButtonElement;
  private readonly max: HTMLButtonElement;
  private pop: HTMLElement | null = null;
  private subs: { dispose(): void }[] = [];

  constructor(private readonly group: DockviewGroupPanel, private readonly dock: Dock) {
    this.add = h('button', {
      type: 'button', class: 'ga-btn ga-add', title: 'Add panel here', 'aria-label': 'Add panel here', 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
      onclick: () => (this.pop ? this.close(true) : this.open()),
    }, icon('plus'));
    this.fold = h('button', { type: 'button', class: 'ga-btn ga-fold', onclick: () => this.dock.toggleCollapse(this.group) });
    this.max = h('button', { type: 'button', class: 'ga-btn ga-max', onclick: () => this.dock.toggleMaximize(this.group) });
    this.element.append(this.add, this.fold, this.max);
  }

  private readonly outside = (e: Event): void => {
    const t = e.target as Node;
    if (this.pop && !this.pop.contains(t) && !this.add.contains(t)) this.close(false);
  };
  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.pop) { e.preventDefault(); e.stopPropagation(); this.close(true); }
  };

  /** The picker floats over the dock (the tab strip clips its children). */
  private open(): void {
    const body = this.dock.addPickerFor(this.group, () => this.close(true));
    const r = this.add.getBoundingClientRect();
    this.pop = h('div', { class: cls('pop', 'ga-pop'), role: 'dialog', 'aria-label': 'Add panel' }, body);
    this.pop.style.top = `${Math.round(r.bottom + 4)}px`;
    this.pop.style.right = `${Math.max(8, Math.round(window.innerWidth - r.right))}px`;
    document.body.append(this.pop);
    this.add.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', this.outside, true);
    document.addEventListener('keydown', this.onKey, true);
    this.pop.querySelector<HTMLElement>('select, button')?.focus();
  }

  close(refocus: boolean): void {
    if (!this.pop) return;
    this.pop.remove();
    this.pop = null;
    this.add.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', this.outside, true);
    document.removeEventListener('keydown', this.onKey, true);
    if (refocus && this.add.isConnected) this.add.focus();
  }

  init(): void {
    this.dock.track(this, true);
    this.subs.push(this.group.api.onDidDimensionsChange(() => this.refresh()));
    this.refresh();
  }

  refresh(): void {
    const collapsed = this.dock.isCollapsed(this.group);
    const maxed = this.group.api.isMaximized();
    this.fold.hidden = !collapsed && !this.dock.canCollapse(this.group);
    this.fold.replaceChildren(icon(collapsed ? 'chevron-right' : 'chevron-down'));
    this.fold.title = collapsed ? 'Expand' : 'Fold to tabs';
    this.fold.setAttribute('aria-label', this.fold.title);
    this.fold.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    this.max.replaceChildren(icon(maxed ? 'restore' : 'maximize'));
    this.max.title = maxed ? 'Restore layout' : 'Maximize';
    this.max.setAttribute('aria-label', this.max.title);
    this.max.setAttribute('aria-pressed', maxed ? 'true' : 'false');
  }

  dispose(): void {
    this.close(false);
    this.dock.track(this, false);
    for (const s of this.subs) s.dispose();
    this.subs = [];
  }
}
