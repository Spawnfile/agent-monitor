// Multi-session board: one MonitorController per tracked session (at most MAX_TRACKED), the BoardModel built from
// all of them, and a focus. The sidebar follows the focused session (onModel / onSelect); the panel gets
// session-tagged model / activities / select / inspect messages for the focused session plus the subscribed ones
// (onSession). With nothing tracked an idle controller (mode 'none', session IDLE_SESSION) stands in.
// No `vscode` import: every side effect goes through the injected ControllerDeps.
import { MAX_SUBSCRIBED, isWebviewMessage, type AgentView, type BoardAgent, type BoardModel, type BoardPane, type BoardWorktree, type HostMessage, type InspectTarget, type SessionInfo, type SourceMode, type ViewModel, type WorktreeScope } from '../shared/types';
import { CatchUpQueue } from './catchUpQueue';
import { DEFAULT_DEBOUNCE_MS, MonitorController, type ControllerDeps, type ControllerOptions, type IdleState, type PaneData } from './controller';
import type { ReplayClock } from '../mock/replay';
import { getScenario } from '../mock/scenarios';
import { agentLabel, buildAgentTree } from './treeModel';
import { sessionLabel } from './sessionList';
import { worktreeName } from '../shared/glance';

export const MAX_TRACKED = 6;
export const MAX_INSPECT_TARGETS = 50;
/** `session` of the idle controller's messages (nothing tracked); never a BoardPane id. */
export const IDLE_SESSION = '';
const RECENT_COMMITS = 3;

export type TrackSource =
  | { kind: 'live'; session: SessionInfo; claudeRoot: string; workspaceRoots: string[] }
  | { kind: 'mock'; scenario: string; clock?: ReplayClock };

export interface TrackedSession { id: string; mode: SourceMode; auto: boolean }

type ReplayAction = Parameters<MonitorController['replayControl']>[0];

export type SessionMessage = Extract<HostMessage, { type: 'model' | 'activities' | 'select' | 'inspect' }>;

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
  /** Latest `subscribe` list (deduped, capped); ids not tracked are skipped when streaming. */
  private subscribed: string[] = [];
  /** Sessions whose data the panel currently receives: the focused one plus the tracked subscribed ones. */
  private streaming = new Set<string>([IDLE_SESSION]);
  private readonly modelListeners = new Set<(vm: ViewModel) => void>();
  private readonly selectListeners = new Set<(key: string | null) => void>();
  private readonly sessionListeners = new Set<(m: SessionMessage) => void>();
  private readonly boardListeners = new Set<(b: BoardModel) => void>();
  private readonly inspectStoreListeners = new Set<(entries: [string, InspectTarget][]) => void>();
  /** Last inspect target per session id, oldest first (at most MAX_INSPECT_TARGETS). */
  private readonly inspects = new Map<string, InspectTarget>();
  private disposed = false;
  /** One backlog parse at a time across all tracked live sessions. */
  private readonly catchUp = new CatchUpQueue();

  constructor(private readonly deps: ControllerDeps, opts: ControllerOptions = {}) {
    this.opts = { ...opts, catchUpQueue: this.catchUp };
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

  /** Model of the focused session (sidebar). */
  onModel(fn: (vm: ViewModel) => void): () => void { return add(this.modelListeners, fn); }
  /** Selection of the focused session (sidebar). */
  onSelect(fn: (key: string | null) => void): () => void { return add(this.selectListeners, fn); }
  /** Session-tagged messages of every streamed session; a session that starts streaming gets its full data first. */
  onSession(fn: (m: SessionMessage) => void): () => void { return add(this.sessionListeners, fn); }
  onBoard(fn: (b: BoardModel) => void): () => void { return add(this.boardListeners, fn); }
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

  /** Stores the webview's inspect target for `session` (default: the focused one). Untracked sessions are ignored. */
  setInspect(target: InspectTarget | null, session?: string): void {
    const id = session ?? this.focus;
    if (id === null || !this.has(id)) return;
    this.inspects.delete(id);
    if (target) this.inspects.set(id, { kind: target.kind, id: target.id });
    this.trimInspects();
    this.storeInspects();
  }

  /**
   * The session a webview message is for: `session` if tracked, else the focused one when `session` is absent.
   * Undefined for an untracked id. The board overview resolves to the idle controller.
   */
  resolve(session?: string): { id: string; c: MonitorController } | undefined {
    if (session === undefined) return { id: this.focus ?? IDLE_SESSION, c: this.focused };
    const e = this.entries.find((x) => x.id === session);
    return e && { id: e.id, c: e.c };
  }

  /** Replaces the subscribed session list (the panel's pinned sessions). Newly streamed sessions get their full data. */
  subscribe(ids: string[]): void {
    this.subscribed = [...new Set(ids)].slice(0, MAX_SUBSCRIBED);
    this.restream();
  }

  /** Full data of every streamed session, in streaming order (for a webview that just became ready). */
  snapshot(): SessionMessage[] {
    return [...this.streaming].flatMap((id) => this.fullData(id));
  }

  /**
   * Starts tracking. Returns false when the board is full or the mock scenario does not exist. Tracking an already
   * tracked session only clears its `auto` mark when tracked by hand (auto-tracked sessions may be evicted).
   */
  track(src: TrackSource, opts: { auto?: boolean } = {}): boolean {
    const id = src.kind === 'live' ? src.session.sessionId : `mock:${src.scenario}`;
    const existing = this.entries.find((e) => e.id === id);
    if (existing) {
      if (!opts.auto) { existing.auto = false; existing.c.prioritizeCatchUp(); }
      return true;
    }
    if (this.entries.length >= MAX_TRACKED || (src.kind === 'mock' && !getScenario(src.scenario))) return false;
    const c = new MonitorController(this.deps, this.opts);
    if (src.kind === 'live') c.openLive(src.session, src.claudeRoot, src.workspaceRoots);
    else c.openMock(src.scenario, { clock: src.clock, autoplay: true });
    const e: Entry = { id, mode: src.kind, auto: !!opts.auto, c, vm: c.getModel(), unsubs: [] };
    e.unsubs = this.wire(c, e);
    this.entries.push(e);
    if (!opts.auto) c.prioritizeCatchUp();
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
    if (id !== null) this.entries.find((e) => e.id === id)?.c.prioritizeCatchUp();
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

  /**
   * Replay control of `session` (default: the focused one). Switching a scenario re-keys the pane (refused if that
   * scenario is already tracked).
   */
  replay(action: ReplayAction, value?: string | number, session?: string): void {
    const r = this.resolve(session);
    if (!r) return;
    const e = this.entries.find((x) => x.c === r.c);
    if (action === 'scenario' && e?.mode === 'mock') {
      if (typeof value !== 'string' || !getScenario(value)) return;
      const id = `mock:${value}`;
      if (this.entries.some((x) => x !== e && x.id === id)) return;
      // Re-key before switching: the new scenario's first model must not go out under the old id.
      this.inspects.delete(e.id);
      if (this.focusId === e.id) this.focusId = id;
      e.id = id;
      e.c.replayControl(action, value);
      this.scheduleBoard();
      this.restream();
      return;
    }
    r.c.replayControl(action, value);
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

  dispose(): void {
    this.catchUp.clear();
    for (const e of this.entries) this.drop(e);
    this.entries = [];
    this.idle.dispose();
    this.disposed = true;
    if (this.boardTimer !== undefined) this.deps.timers.clearTimeout(this.boardTimer);
    this.boardTimer = undefined;
    this.modelListeners.clear();
    this.selectListeners.clear();
    this.sessionListeners.clear();
    this.boardListeners.clear();
    this.inspectStoreListeners.clear();
  }

  private wire(c: MonitorController, e?: Entry): (() => void)[] {
    const id = (): string => e?.id ?? IDLE_SESSION;
    return [
      c.onModel((vm) => {
        if (e) {
          e.vm = vm;
          this.scheduleBoard();
        }
        if (c === this.shown) for (const l of [...this.modelListeners]) l(vm);
        if (this.streaming.has(id())) this.emit({ type: 'model', session: id(), model: vm });
      }),
      c.onSelect((key) => {
        if (c === this.shown) for (const l of [...this.selectListeners]) l(key);
        if (this.streaming.has(id())) this.emit({ type: 'select', session: id(), agentKey: key });
      }),
      c.onActivities((d) => {
        if (this.streaming.has(id())) this.emit({ type: 'activities', session: id(), ...d });
      }),
    ];
  }

  private emit(m: SessionMessage): void {
    for (const l of [...this.sessionListeners]) l(m);
  }

  /** Model, all activity rows (reset), selection and stored inspect target of a streamed session. */
  private fullData(id: string): SessionMessage[] {
    const c = id === IDLE_SESSION ? this.idle : this.entries.find((e) => e.id === id)?.c;
    if (!c) return [];
    return [
      { type: 'model', session: id, model: c.getModel() },
      ...c.activityResync().map((d): SessionMessage => ({ type: 'activities', session: id, ...d })),
      { type: 'select', session: id, agentKey: c.selectedAgent },
      { type: 'inspect', session: id, target: this.inspects.get(id) ?? null },
    ];
  }

  /** Recomputes the streamed sessions; each newly streamed one gets its full data. Returns those. */
  private restream(): string[] {
    const next = new Set<string>();
    if (this.shown === this.idle) next.add(IDLE_SESSION);
    else if (this.focus !== null) next.add(this.focus);
    for (const id of this.subscribed) if (this.has(id)) next.add(id);
    const added = [...next].filter((id) => !this.streaming.has(id));
    this.streaming = next;
    for (const id of added) for (const m of this.fullData(id)) this.emit(m);
    return added;
  }

  private drop(e: Entry): void {
    for (const u of e.unsubs) u();
    e.c.dispose();
  }

  /**
   * After any track/untrack/focus change. A new focused controller: the board goes out now, then the sidebar gets
   * its model and selection, and the session starts streaming unless it already was. The board overview (2+ panes,
   * no focus) has no focused controller; subscribed sessions keep streaming.
   */
  private refocus(): void {
    const f = this.focus;
    let target: MonitorController | null = this.idle;
    if (f !== null) target = this.entries.find((e) => e.id === f)!.c;
    else if (this.entries.length >= 2) target = null;
    if (target === this.shown) {
      this.scheduleBoard();
      this.restream();
      return;
    }
    this.shown = target;
    this.flushBoard();
    if (target) {
      const model = target.getModel();
      for (const l of [...this.modelListeners]) l(model);
      for (const l of [...this.selectListeners]) l(target.selectedAgent);
    }
    const added = this.restream();
    // An already streamed session got no full data: echo its inspect target (e.g. picked on the board before focusing).
    if (f !== null && !added.includes(f)) this.emit({ type: 'inspect', session: f, target: this.inspects.get(f) ?? null });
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
