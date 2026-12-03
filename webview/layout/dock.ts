// Dock layout: every section is a dockview panel the user can drag by its tab (split left/right/top/bottom or
// join as a tab), resize with sashes, collapse, maximize, close and add back from Customize view.
// The arrangement is saved as dockview JSON in ViewPrefs.layout; under NARROW_PX it becomes one column of tabs
// (not saved) and the wide arrangement comes back when there is room again.
import {
  createDockview, DefaultTab,
  type DockviewApi, type DockviewGroupPanel, type DockviewTheme, type GroupPanelPartInitParameters, type IContentRenderer,
  type IDockviewPanel, type IHeaderActionsRenderer, type AddPanelPositionOptions, type ITabRenderer, type SerializedDockview,
} from 'dockview-core';
import { MAX_LAYOUT_CHARS } from '../../src/shared/types';
import type { Ctx } from '../render/ctx';
import { h, icon } from '../render/dom';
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

export interface DockOpts {
  ctx: Ctx;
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
  private readonly instances = new Map<string, { inst: PanelInstance; visible: () => boolean; stale: boolean }>();
  private readonly tabs = new Map<string, BadgeTab>();
  private badges = new Map<string, TabBadge>();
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
      createComponent: (opt) => this.content(opt.name),
      createTabComponent: (opt) => this.tab(opt.name),
      createRightHeaderActionComponent: (group) => new GroupActions(group, this),
      createWatermarkComponent: () => ({ element: h('div', { class: 'dock-empty' }, 'Every panel is closed. Open Customize to add one.'), init() {} }),
    });
    this.api.onDidRemovePanel((p) => {
      this.instances.get(p.id)?.inst.dispose();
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

  /** Re-render every mounted panel; hidden tabs catch up when they are shown. */
  updateAll(): void {
    for (const rec of this.instances.values()) {
      if (rec.visible()) { rec.stale = false; rec.inst.update(); } else rec.stale = true;
    }
  }

  setBadges(next: Map<string, TabBadge>): void {
    this.badges = next;
    for (const [id, tab] of this.tabs) tab.setBadge(next.get(id) ?? null);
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
        const keep = p.id === 'board' ? this.o.boardAvailable() : PANEL_BY_ID.has(p.id) && this.o.wanted(p.id);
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
        const ids = [...DEFAULT_ORDER, 'board'].filter((id) => id === 'board' ? this.wide!.panels.board !== undefined : this.o.wanted(id));
        for (const id of ids) this.add(id, true);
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

  private add(id: string, inactive: boolean): void {
    if (this.narrow) {
      // One column: the glance strip on top, every other panel a tab in one group.
      const first = this.firstTabbed();
      if (id === 'glance') this.addAt(id, this.api.panels.length ? { direction: 'above' } : undefined);
      else if (first) this.addAt(id, { referencePanel: first, direction: 'within' }, inactive);
      else this.addAt(id, this.has('glance') ? { referencePanel: 'glance', direction: 'below' } : undefined);
      return;
    }
    const home = this.home.get(id);
    if (home && this.has(home)) { this.addAt(id, { referencePanel: home, direction: 'within' }); return; }
    for (const [ref, direction] of PLACE[id] ?? []) {
      if (this.has(ref)) { this.addAt(id, { referencePanel: ref, direction }, inactive && direction === 'within'); return; }
    }
    this.addAt(id, id === 'glance' && this.api.panels.length ? { direction: 'above' } : undefined);
  }

  private addAt(id: string, position: AddPanelPositionOptions | undefined, inactive = false): IDockviewPanel | undefined {
    const def = PANEL_BY_ID.get(id);
    if (!def || this.has(id)) return undefined;
    return this.api.addPanel({
      id, component: id, tabComponent: id, title: def.title, inactive,
      minimumHeight: this.headerPx, minimumWidth: 160,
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

  private content(id: string): IContentRenderer {
    const element = h('div', { class: `am-pc am-pc-${id}` });
    return {
      element,
      init: (params) => {
        const def = PANEL_BY_ID.get(id);
        if (!def) return; // a saved layout may name a panel this version does not have
        const inst = def.create(element, this.o.ctx);
        const rec = { inst, visible: () => params.api.isVisible, stale: false };
        this.instances.set(id, rec);
        params.api.onDidVisibilityChange((e) => { if (e.isVisible && rec.stale) { rec.stale = false; inst.update(); } });
        inst.update();
      },
    };
  }

  private tab(id: string): ITabRenderer {
    const t = new BadgeTab(id);
    this.tabs.set(id, t);
    t.setBadge(this.badges.get(id) ?? null);
    return t;
  }
}

function isLayout(x: unknown): x is SerializedDockview {
  return !!x && typeof x === 'object' && 'grid' in x && 'panels' in x && typeof (x as { panels: unknown }).panels === 'object';
}

/** Dockview's tab plus a small status mark: a dot or a count pill in signal, attention or error colour. */
class BadgeTab extends DefaultTab {
  private readonly mark = h('span', { class: 'tab-mark', 'aria-hidden': 'true' });
  private readonly srText = h('span', { class: 'sr-only' });

  constructor(private readonly panelId: string) { super(); }

  override init(params: GroupPanelPartInitParameters): void {
    super.init(params);
    this.element.classList.add(`am-tab-${this.panelId}`);
    const content = this.element.querySelector('.dv-default-tab-content');
    (content ?? this.element).after(this.mark, this.srText);
  }

  setBadge(b: TabBadge): void {
    this.mark.className = b ? `tab-mark tm-${b.tone}${b.count === undefined ? ' tm-dot' : ''}` : 'tab-mark';
    this.mark.textContent = b?.count !== undefined ? String(b.count) : '';
    this.mark.title = b?.label ?? '';
    this.srText.textContent = b ? `, ${b.label}` : '';
  }
}

/** Right side of each group's tab strip: fold to the tab strip, and maximize / restore. */
class GroupActions implements IHeaderActionsRenderer {
  readonly element = h('div', { class: 'group-actions' });
  private readonly fold: HTMLButtonElement;
  private readonly max: HTMLButtonElement;
  private subs: { dispose(): void }[] = [];

  constructor(private readonly group: DockviewGroupPanel, private readonly dock: Dock) {
    this.fold = h('button', { type: 'button', class: 'ga-btn ga-fold', onclick: () => this.dock.toggleCollapse(this.group) });
    this.max = h('button', { type: 'button', class: 'ga-btn ga-max', onclick: () => this.dock.toggleMaximize(this.group) });
    this.element.append(this.fold, this.max);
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
    this.dock.track(this, false);
    for (const s of this.subs) s.dispose();
    this.subs = [];
  }
}
