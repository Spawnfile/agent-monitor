// Multi-session board: one MonitorController per tracked session (at most MAX_TRACKED), the BoardModel built from
// all of them, and a focus. Model, selection and activity events of the focused session are forwarded, so the panel
// and the sidebar use the board like a single controller. With no focused session an idle controller (mode 'none')
// stands in. No `vscode` import: every side effect goes through the injected ControllerDeps.
import { isWebviewMessage, type AgentView, type BoardAgent, type BoardModel, type BoardPane, type BoardWorktree, type InspectTarget, type SessionInfo, type SourceMode, type ViewModel, type WorktreeScope } from '../shared/types';
import { DEFAULT_DEBOUNCE_MS, MonitorController, type ActivityDelta, type ControllerDeps, type ControllerOptions, type IdleState, type PaneData } from './controller';
import type { ReplayClock } from '../mock/replay';
import { getScenario } from '../mock/scenarios';
import { agentLabel, buildAgentTree } from './treeModel';
import { sessionLabel } from './sessionList';
import { worktreeName } from '../shared/glance';

export const MAX_TRACKED = 6;
export const MAX_INSPECT_TARGETS = 50;
const RECENT_COMMITS = 3;

export type TrackSource =
  | { kind: 'live'; session: SessionInfo; claudeRoot: string; workspaceRoots: string[] }
  | { kind: 'mock'; scenario: string; clock?: ReplayClock };

export interface TrackedSession { id: string; mode: SourceMode; auto: boolean }

type ReplayAction = Parameters<MonitorController['replayControl']>[0];

interface Entry { id: string; mode: SourceMode; auto: boolean; c: MonitorController; vm: ViewModel; unsubs: (() => void)[] }

export interface PaneInput extends PaneData {
  id: string;
  mode: SourceMode;
  vm: ViewModel;
  running: boolean;
}

export function buildPane(p: PaneInput): BoardPane {
  const { vm } = p;
  const tree = buildAgentTree(vm.agents);
  const agents: BoardAgent[] = [];
  const walk = (a: AgentView, depth: number): void => {
    agents.push(boardAgent(a, depth, p));
    for (const c of tree.children.get(a.key) ?? []) walk(c, depth + 1);
  };
  for (const a of tree.roots) walk(a, 0);
  for (const a of tree.unresolved) walk(a, 1);

  const worktrees = vm.git.worktrees.map((w): BoardWorktree => {
    const shas = p.worktreeCommits.get(w.path) ?? [];
    const bw: BoardWorktree = { path: w.path, name: worktreeName(w), isMain: w.isMain, commits: shas.length };
    const last = vm.git.commits.find((c) => shas.includes(c.sha));
    if (last) bw.lastCommit = { sha: last.sha, subject: last.subject };
    return bw;
  });

  const pane: BoardPane = {
    id: p.id,
    title: sessionLabel(vm.session ?? { sessionId: p.id }),
    mode: p.mode,
    state: vm.state,
    running: p.running,
    updatedAt: vm.updatedAt,
    agents,
    worktrees,
    recentCommits: recentCommits(p),
  };
  if (vm.project) pane.project = vm.project;
  if (vm.message) pane.message = vm.message;
  return pane;
}

function recentCommits(p: PaneInput): BoardPane['recentCommits'] {
  const { vm } = p;
  const agents = new Map(vm.agents.map((a) => [a.key, a]));
  const out: BoardPane['recentCommits'] = [];
  const ordered = vm.git.commits.map((c, i) => ({ c, i }))
    .sort((x, y) => (y.c.authorTs ?? -Infinity) - (x.c.authorTs ?? -Infinity) || x.i - y.i);
  for (const { c } of ordered) {
    const at = c.attributions.find((a) => a.confidence === 'verified' && agents.has(a.agentKey)) ?? c.attributions.find((a) => agents.has(a.agentKey));
    if (!at) continue;
    const r: BoardPane['recentCommits'][number] = { sha: c.sha, subject: c.subject, agentKey: at.agentKey, agentName: agentLabel(agents.get(at.agentKey)!) };
    const w = vm.git.worktrees.find((x) => x.head === c.sha || p.worktreeCommits.get(x.path)?.includes(c.sha));
    if (w) r.worktree = worktreeName(w);
    if (c.authorTs !== undefined) r.ts = c.authorTs;
    out.push(r);
    if (out.length === RECENT_COMMITS) break;
  }
  return out;
}

/** Stored inspect targets (workspaceState): `[sessionId, target][]`; invalid entries are skipped. */
export function parseStoredInspects(raw: unknown): [string, InspectTarget][] {
  if (!Array.isArray(raw)) return [];
  const out: [string, InspectTarget][] = [];
  for (const x of raw) {
    if (!Array.isArray(x) || typeof x[0] !== 'string' || !x[0] || x[1] === null) continue;
    if (isWebviewMessage({ type: 'inspect', target: x[1] })) out.push([x[0], x[1] as InspectTarget]);
  }
  return out.slice(-MAX_INSPECT_TARGETS);
}

function boardAgent(a: AgentView, depth: number, p: PaneInput): BoardAgent {
  const b: BoardAgent = { key: a.key, name: agentLabel(a), status: a.status, depth };
  if (a.agentId) b.shortId = a.agentId.slice(0, 7);
  const act = p.latest.get(a.key);
  if (act) {
    const latest: NonNullable<BoardAgent['latest']> = { summary: act.summary };
    if (act.tool) latest.tool = act.tool;
    if (act.state) latest.state = act.state;
    if (act.ts) latest.ts = act.ts;
    b.latest = latest;
  }
  return b;
}

export class Board {
  private entries: Entry[] = [];
  private focusId: string | null = null;
  private readonly idle: MonitorController;
  /** Controller whose events are forwarded: the focused entry's, `idle` with nothing tracked, null on the board overview. */
  private shown: MonitorController | null;
  private running: ReadonlySet<string> = new Set();
  private opts: ControllerOptions;
  private readonly debounceMs: number;
  private boardTimer: unknown;
  private epoch = 0;
  private epochOf: { c: MonitorController; epoch: number } | undefined;
  private readonly modelListeners = new Set<(vm: ViewModel) => void>();
  private readonly selectListeners = new Set<(key: string | null) => void>();
  private readonly activityListeners = new Set<(d: ActivityDelta) => void>();
  private readonly boardListeners = new Set<(b: BoardModel) => void>();
  private readonly inspectListeners = new Set<(t: InspectTarget | null) => void>();
  private readonly inspectStoreListeners = new Set<(entries: [string, InspectTarget][]) => void>();
  /** Last inspect target per session id, oldest first (at most MAX_INSPECT_TARGETS). */
  private readonly inspects = new Map<string, InspectTarget>();
  private disposed = false;

  constructor(private readonly deps: ControllerDeps, opts: ControllerOptions = {}) {
    this.opts = { ...opts };
    this.debounceMs = opts.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.idle = new MonitorController(deps, this.opts);
    this.shown = this.idle;
    this.wire(this.idle);
  }

  /** The focused session's controller (the idle one on the board overview or with nothing tracked). */
  get focused(): MonitorController { return this.shown ?? this.idle; }

  /** Explicit focus, else the only tracked session, else null (board overview). */
  get focus(): string | null {
    if (this.focusId !== null) return this.focusId;
    return this.entries.length === 1 ? this.entries[0]!.id : null;
  }

  get size(): number { return this.entries.length; }

  has(id: string): boolean { return this.entries.some((e) => e.id === id); }

  tracked(): TrackedSession[] {
    return this.entries.map((e) => ({ id: e.id, mode: e.mode, auto: e.auto }));
  }

  onModel(fn: (vm: ViewModel) => void): () => void { return add(this.modelListeners, fn); }
  onSelect(fn: (key: string | null) => void): () => void { return add(this.selectListeners, fn); }
  onActivities(fn: (d: ActivityDelta) => void): () => void { return add(this.activityListeners, fn); }
  onBoard(fn: (b: BoardModel) => void): () => void { return add(this.boardListeners, fn); }
  /** Inspect target of the newly focused session, after its model, activities and selection. */
  onInspect(fn: (t: InspectTarget | null) => void): () => void { return add(this.inspectListeners, fn); }
  /** Persistable live-session inspect targets, after every change. */
  onInspectStore(fn: (entries: [string, InspectTarget][]) => void): () => void { return add(this.inspectStoreListeners, fn); }

  restoreInspects(entries: [string, InspectTarget][]): void {
    for (const [id, t] of entries) this.inspects.set(id, t);
    this.trimInspects();
  }

  /** Inspect target of the focused session (null on the board overview or when none was stored). */
  get inspectTarget(): InspectTarget | null {
    const f = this.focus;
    return (f !== null && this.inspects.get(f)) || null;
  }

  /** Stores the webview's inspect target for the focused session. Ignored on the board overview. */
  setInspect(target: InspectTarget | null): void {
    const f = this.focus;
    if (f === null || !this.has(f)) return;
    this.inspects.delete(f);
    if (target) this.inspects.set(f, { kind: target.kind, id: target.id });
    this.trimInspects();
    this.storeInspects();
  }

  /**
   * Starts tracking. Returns false when the board is full or the mock scenario does not exist. Tracking an already
   * tracked session only clears its `auto` mark when tracked by hand (auto-tracked sessions may be evicted).
   */
  track(src: TrackSource, opts: { auto?: boolean } = {}): boolean {
    const id = src.kind === 'live' ? src.session.sessionId : `mock:${src.scenario}`;
    const existing = this.entries.find((e) => e.id === id);
    if (existing) {
      if (!opts.auto) existing.auto = false;
      return true;
    }
    if (this.entries.length >= MAX_TRACKED || (src.kind === 'mock' && !getScenario(src.scenario))) return false;
    const c = new MonitorController(this.deps, this.opts);
    if (src.kind === 'live') c.openLive(src.session, src.claudeRoot, src.workspaceRoots);
    else c.openMock(src.scenario, { clock: src.clock, autoplay: true });
    const e: Entry = { id, mode: src.kind, auto: !!opts.auto, c, vm: c.getModel(), unsubs: [] };
    e.unsubs = this.wire(c, e);
    this.entries.push(e);
    this.refocus();
    return true;
  }

  untrack(id: string): void {
    const e = this.entries.find((x) => x.id === id);
    if (!e) return;
    this.drop(e);
    this.entries = this.entries.filter((x) => x !== e);
    if (this.focusId === id) this.focusId = null;
    if (this.inspects.delete(id)) this.storeInspects();
    this.refocus();
  }

  clear(): void {
    for (const e of this.entries) this.drop(e);
    this.entries = [];
    this.focusId = null;
    this.refocus();
  }

  /** null = board overview. Unknown ids are ignored. */
  setFocus(id: string | null): void {
    if (id !== null && !this.has(id)) return;
    this.focusId = id;
    this.refocus();
  }

  /** Live session ids whose Claude Code process is alive (from the session scan). */
  setRunning(ids: ReadonlySet<string>): void {
    const changed = this.entries.some((e) => e.mode === 'live' && this.running.has(e.id) !== ids.has(e.id));
    this.running = ids;
    if (changed) this.scheduleBoard();
  }

  setOptions(o: { commitLimit?: number; pollMs?: number; worktreeScope?: WorktreeScope }): void {
    this.opts = { ...this.opts, ...o };
    for (const c of [this.idle, ...this.entries.map((e) => e.c)]) c.setOptions(o);
  }

  showIdle(state: IdleState, message?: string): void {
    this.idle.showIdle(state, message);
  }

  refreshAll(): void {
    for (const e of this.entries) e.c.refresh();
  }

  /** Replay control of the focused session. Switching its scenario re-keys the pane (refused if already tracked). */
  replay(action: ReplayAction, value?: string | number): void {
    const e = this.entries.find((x) => x.c === this.shown);
    const c = this.focused;
    if (action === 'scenario' && e?.mode === 'mock') {
      if (this.entries.some((x) => x !== e && x.id === `mock:${String(value)}`)) return;
      e.c.replayControl(action, value);
      const id = `mock:${e.c.scenarioId}`;
      this.inspects.delete(e.id);
      if (this.focusId === e.id) this.focusId = id;
      e.id = id;
      this.scheduleBoard();
      return;
    }
    c.replayControl(action, value);
  }

  getBoard(): BoardModel {
    return {
      panes: this.entries.map((e) => buildPane({
        ...e.c.paneData(),
        id: e.id,
        mode: e.mode,
        vm: e.vm,
        running: e.mode === 'mock' ? e.c.replayPlaying : this.running.has(e.id),
      })),
      focus: this.focus,
    };
  }

  /**
   * Full state of the focused session for a (re)loaded webview: model, all activity rows (new epoch), selection.
   * Undefined on the board overview, which has no session model.
   */
  resync(): { model: ViewModel; activities: ActivityDelta[]; select: string | null } | undefined {
    const c = this.shown;
    if (!c) return undefined;
    this.epochOf = undefined;
    return { model: c.getModel(), activities: c.activityResync().map((d) => this.mapEpoch(c, d)), select: c.selectedAgent };
  }

  dispose(): void {
    for (const e of this.entries) this.drop(e);
    this.entries = [];
    this.idle.dispose();
    this.disposed = true;
    if (this.boardTimer !== undefined) this.deps.timers.clearTimeout(this.boardTimer);
    this.boardTimer = undefined;
    this.modelListeners.clear();
    this.selectListeners.clear();
    this.activityListeners.clear();
    this.boardListeners.clear();
    this.inspectListeners.clear();
    this.inspectStoreListeners.clear();
  }

  private wire(c: MonitorController, e?: Entry): (() => void)[] {
    return [
      c.onModel((vm) => {
        if (e) {
          e.vm = vm;
          this.scheduleBoard();
        }
        if (c === this.shown) for (const l of [...this.modelListeners]) l(vm);
      }),
      c.onSelect((key) => {
        if (c === this.shown) for (const l of [...this.selectListeners]) l(key);
      }),
      c.onActivities((d) => {
        if (c !== this.shown) return;
        const m = this.mapEpoch(c, d);
        for (const l of [...this.activityListeners]) l(m);
      }),
    ];
  }

  private drop(e: Entry): void {
    for (const u of e.unsubs) u();
    e.c.dispose();
  }

  /** Controllers number their activity epochs independently; the webview sees one board-wide sequence. */
  private mapEpoch(c: MonitorController, d: ActivityDelta): ActivityDelta {
    if (this.epochOf?.c !== c || this.epochOf.epoch !== d.epoch) {
      this.epoch++;
      this.epochOf = { c, epoch: d.epoch };
    }
    return { ...d, epoch: this.epoch };
  }

  /**
   * After any track/untrack/focus change: a new focused controller gets the board now, then a full resync.
   * The board overview (2+ panes, no focus) forwards nothing.
   */
  private refocus(): void {
    const f = this.focus;
    let target: MonitorController | null = this.idle;
    if (f !== null) target = this.entries.find((e) => e.id === f)!.c;
    else if (this.entries.length >= 2) target = null;
    if (target === this.shown) {
      this.scheduleBoard();
      return;
    }
    this.shown = target;
    this.flushBoard();
    const r = this.resync();
    if (!r) return;
    for (const l of [...this.modelListeners]) l(r.model);
    for (const d of r.activities) for (const l of [...this.activityListeners]) l(d);
    for (const l of [...this.selectListeners]) l(r.select);
    const t = this.inspectTarget;
    for (const l of [...this.inspectListeners]) l(t);
  }

  private trimInspects(): void {
    for (const id of this.inspects.keys()) {
      if (this.inspects.size <= MAX_INSPECT_TARGETS) break;
      this.inspects.delete(id);
    }
  }

  private storeInspects(): void {
    const entries = [...this.inspects].filter(([id]) => !id.startsWith('mock:'));
    for (const l of [...this.inspectStoreListeners]) l(entries);
  }

  private scheduleBoard(): void {
    if (this.disposed) return;
    if (this.debounceMs <= 0) { this.flushBoard(); return; }
    if (this.boardTimer !== undefined) return;
    this.boardTimer = this.deps.timers.setTimeout(() => {
      this.boardTimer = undefined;
      this.flushBoard();
    }, this.debounceMs);
  }

  private flushBoard(): void {
    if (this.boardTimer !== undefined) this.deps.timers.clearTimeout(this.boardTimer);
    this.boardTimer = undefined;
    const b = this.getBoard();
    for (const l of [...this.boardListeners]) l(b);
  }
}

function add<T>(set: Set<T>, fn: T): () => void {
  set.add(fn);
  return () => set.delete(fn);
}
