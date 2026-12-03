// Host-side orchestration: one active source (Live or Mock) → reducer → correlate → ViewModel.
// No `vscode` import and no direct fs / child_process use: every side effect is an injected dependency,
// so this module is unit-testable and Mock Mode provably never touches disk or Git.
import type { CatchUpQueue } from './catchUpQueue';
import { DEFAULT_VIEW_PREFS, type ActivityView, type GitView, type ReplayView, type SessionInfo, type ToolResultView, type ViewModel, type WorktreeScope } from '../shared/types';
import type { FileRef, GitSnapshot, SessionSnapshot, SourceOp } from './contracts';
import { activityDelta, applyOp, createState, finishedShellCount, latestByAgent, resolveDetail, snapshot, type SessionState } from '../claude/reducer';
import { committedWorktrees, correlate, isUnlistedClaudeWorktree } from './correlate';
import { Replay, type ReplayClock, type ReplaySpeed } from '../mock/replay';
import { getScenario, scenarios, type MockScenario } from '../mock/scenarios';
import { MOCK_EPOCH_MS } from '../mock/builders';
import { sanitizeText } from '../shared/sanitize';
import { enclosingRoot, isInside, samePath } from '../shared/paths';

export type Mode = 'none' | 'live' | 'mock';
export type IdleState = 'no-session' | 'untrusted' | 'error';

/** Timer source for debounce / git polling (same shape as the Replay clock). */
export type Timers = ReplayClock;

/** What the controller needs from a live log tailer (src/claude/live.ts LiveSource satisfies it). */
export interface LiveHandle {
  start(): void;
  pollNow(): Promise<void>;
  dispose(): void;
  /** Re-reads one record of a transcript (activity detail on demand). */
  readRange?(file: FileRef, byteOffset: number, byteLength: number): Promise<string>;
}

/** Activity rows travel separately from the model (HostMessage 'activities'). */
export interface ActivityDelta { epoch: number; reset: boolean; rows: ActivityView[]; total: number }
/** Board pane inputs: newest activity per agent key (a tool call wins over messages) and worktrees this session
 *  committed into → its commit shas there (see committedWorktrees). */
export interface PaneData { latest: Map<string, ActivityView>; worktreeCommits: Map<string, string[]> }
/** Reply for HostMessage 'activityDetail'. */
export interface ActivityDetailReply { id: string; command?: string; result: ToolResultView | null; error?: string }

export interface ControllerDeps {
  createLiveSource(
    claudeRoot: string,
    session: SessionInfo,
    onOps: (ops: SourceOp[]) => void,
    pollMs: number,
    onError: (e: unknown) => void,
  ): LiveHandle;
  /** `fresh`: bypass any shared/cached collection (a commit or new worktree was just seen). */
  collectGit(cwd: string, limit: number, fresh?: boolean): Promise<GitSnapshot>;
  commitDetail(repoRoot: string, sha: string): Promise<string>;
  timers: Timers;
  /** Wall clock for ViewModel.updatedAt in Live mode. */
  wallNow(): number;
}

export interface ControllerOptions {
  /** Coalescing window for onModel (ms). 0 = emit synchronously (tests). */
  debounceMs?: number;
  /** Periodic Git refresh in Live mode (ms). */
  gitIntervalMs?: number;
  commitLimit?: number;
  pollMs?: number;
  worktreeScope?: WorktreeScope;
  /** Shared queue serialising the initial backlog parse of live sessions (absent: start immediately). */
  catchUpQueue?: CatchUpQueue;
}

export interface OpenMockOptions {
  /** Replay clock (fake clock in tests / scripts). */
  clock?: ReplayClock;
  /** Start playback right away. */
  autoplay?: boolean;
}

export const DEFAULT_DEBOUNCE_MS = 150;
export const DEFAULT_GIT_INTERVAL_MS = 5000;
/** Delay before a Git refresh triggered by a new, not-yet-placed agent cwd (coalesces bursts). */
export const CWD_GIT_DEBOUNCE_MS = 250;
export const CWD_GIT_MAX_TRIES = 3;
export const ACTIVITY_BATCH = 2000;
export const MAX_DETAIL_READS = 4;
const MAX_DETAIL_QUEUE = 100;
export const COMMITS_STEP = 200;
export const COMMITS_MAX = 5000;
const SHA_RE = /^[0-9a-f]{7,40}$/;
/** Shell commands that may change Git state (refresh trigger only; never used for attribution). */
const GIT_CMD_RE = /(^|[\s;&|(])git(\.exe)?\s/i;

const unavailableGit = (state: GitView['state'], limit: number, message?: string): GitSnapshot => {
  const g: GitSnapshot = { state, worktrees: [], commits: [], limit, truncated: false };
  if (message) g.message = message;
  return g;
};

const baseName = (p: string): string => {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
};

/** Safe, content-free description of a source error. */
export function describeError(e: unknown): string {
  if (e instanceof Error && e.name === 'LogAccessError') return sanitizeText(e.message).slice(0, 500);
  const code = e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code).slice(0, 40) : '';
  return `Session log could not be read${code ? ` (${sanitizeText(code)})` : ''}.`;
}

class StaleError extends Error {}

export class MonitorController {
  private mode: Mode = 'none';
  private idle: { state: IdleState; message?: string } = { state: 'no-session' };
  private gen = 0;
  private state: SessionState = createState();
  private snapCache: SessionSnapshot | undefined;
  private git: GitSnapshot | undefined;
  private selected: string | null = null;

  // mock
  private replay: Replay | undefined;
  private scenario: MockScenario | undefined;
  private replayClock: ReplayClock | undefined;

  // live
  private live: LiveHandle | undefined;
  private session: SessionInfo | undefined;
  private liveArgs: { session: SessionInfo; claudeRoot: string; workspaceRoots: string[] } | undefined;
  private loaded = false;
  /** Initial backlog catch-up of the live source: git triggers from historic rows are coalesced into one request at its end. */
  private catchingUp = false;
  private catchUpTrigger = false;
  /** Live source created but still waiting for its turn in the catch-up queue (no file reads yet). */
  private queuedKey: string | undefined;
  private readonly catchUpQueue: CatchUpQueue | undefined;
  private liveError: string | undefined;
  private gitCwd: string | undefined;
  private gitInFlight = false;
  private gitPending = false;
  /** Next collection must bypass the shared cache (set by triggers, consumed by the run). */
  private gitFresh = false;
  private gitTimer: unknown;
  private gitTriggers = { claims: 0, gitShells: 0 };
  private gitVersion = 0;
  /** agent cwd → Git snapshot version at which it last triggered a refresh, and how often it did */
  private cwdChecked = new Map<string, { v: number; tries: number }>();
  private cwdGitTimer: unknown;

  // emission
  private emitTimer: unknown;
  private readonly modelListeners = new Set<(vm: ViewModel) => void>();
  private readonly selectListeners = new Set<(key: string | null) => void>();
  private readonly activityListeners = new Set<(d: ActivityDelta) => void>();
  // activity delta stream
  private actEpoch = 0;
  private actMark = 0;
  private actStateEpoch = 0;
  private actResetPending = true;
  // detail reads
  private detailInFlight = 0;
  private readonly detailQueue: (() => void)[] = [];
  private disposed = false;

  private readonly debounceMs: number;
  private readonly gitIntervalMs: number;
  private commitLimit: number;
  private baseCommitLimit: number;
  private pollMs: number;
  private worktreeScope: WorktreeScope;

  constructor(private readonly deps: ControllerDeps, opts: ControllerOptions = {}) {
    this.catchUpQueue = opts.catchUpQueue;
    this.debounceMs = opts.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.gitIntervalMs = opts.gitIntervalMs ?? DEFAULT_GIT_INTERVAL_MS;
    this.commitLimit = opts.commitLimit ?? 100;
    this.baseCommitLimit = this.commitLimit;
    this.pollMs = opts.pollMs ?? 1500;
    this.worktreeScope = opts.worktreeScope ?? DEFAULT_VIEW_PREFS.worktreeScope;
  }

  // ───────────────────────── public API ─────────────────────────

  get currentMode(): Mode { return this.mode; }
  get selectedAgent(): string | null { return this.selected; }
  get scenarioId(): string | undefined { return this.scenario?.id; }
  get replayPlaying(): boolean { return !!this.replay && this.replay.playing && !this.replay.done; }

  onModel(fn: (vm: ViewModel) => void): () => void {
    this.modelListeners.add(fn);
    return () => this.modelListeners.delete(fn);
  }

  onSelect(fn: (key: string | null) => void): () => void {
    this.selectListeners.add(fn);
    return () => this.selectListeners.delete(fn);
  }

  /** Activity row deltas (new/changed rows; reset:true → drop all rows of earlier epochs first). */
  onActivities(fn: (d: ActivityDelta) => void): () => void {
    this.activityListeners.add(fn);
    return () => this.activityListeners.delete(fn);
  }

  /** Full activity resync for a (re)loaded webview: reset, then all rows in batches of ≤ ACTIVITY_BATCH. */
  activityResync(): ActivityDelta[] {
    this.syncActivityEpoch();
    const d = activityDelta(this.state, 0);
    return this.batches(d.rows, d.total, true);
  }

  /** Builds the current ViewModel now (e.g. for a webview that just became ready). */
  getModel(): ViewModel {
    return this.build();
  }

  /** Back to "no source" with an explanatory state (no session / untrusted workspace / discovery error). */
  showIdle(state: IdleState, message?: string): void {
    this.teardown();
    this.idle = message ? { state, message: sanitizeText(message).slice(0, 500) } : { state };
    this.scheduleEmit();
  }

  /** Opens a registered scenario by id, or a synthetic scenario object (scripts / stress tests). */
  openMock(scenario: string | MockScenario, opts: OpenMockOptions = {}): boolean {
    const sc = typeof scenario === 'string' ? getScenario(scenario) : scenario;
    if (!sc) return false;
    this.teardown();
    this.mode = 'mock';
    this.scenario = sc;
    this.replayClock = opts.clock;
    this.git = sc.initialGit;
    const gen = this.gen;
    this.replay = new Replay(sc, (ops, git) => this.onMockEmit(gen, ops, git), opts.clock);
    this.replay.reset();
    if (opts.autoplay) this.replay.play();
    this.scheduleEmit();
    return true;
  }

  /** Moves this session's backlog parse to the front of the catch-up queue (no-op once it started). */
  prioritizeCatchUp(): void {
    if (this.queuedKey !== undefined) this.catchUpQueue?.prioritize(this.queuedKey);
  }

  /** Direct access for deterministic scripts/tests (jumpToEnd etc.). Undefined outside Mock Mode. */
  get replayHandle(): Replay | undefined { return this.replay; }

  openLive(session: SessionInfo, claudeRoot: string, workspaceRoots: string[]): void {
    this.teardown();
    this.mode = 'live';
    this.session = session;
    this.liveArgs = { session, claudeRoot, workspaceRoots: workspaceRoots.slice() };
    this.gitCwd = pickGitCwd(session.cwd, workspaceRoots);
    const gen = this.gen;
    this.catchingUp = true;
    this.catchUpTrigger = false;
    const endCatchUp = (): void => {
      if (gen !== this.gen) return;
      this.catchingUp = false;
      if (this.catchUpTrigger) { this.catchUpTrigger = false; void this.requestGit(); }
    };
    try {
      this.live = this.deps.createLiveSource(
        claudeRoot, session,
        (ops) => this.onLiveOps(gen, ops),
        this.pollMs,
        (e) => this.onLiveError(gen, e),
      );
      const live = this.live;
      const catchUp = (): Promise<void> => {
        if (gen !== this.gen) return Promise.resolve();
        this.queuedKey = undefined;
        try { live.start(); } catch (e) { this.catchingUp = false; this.onLiveError(gen, e); return Promise.resolve(); }
        return live.pollNow().then(
          () => { endCatchUp(); if (gen === this.gen) { this.loaded = true; this.scheduleEmit(); } },
          (e: unknown) => { endCatchUp(); this.onLiveError(gen, e); },
        );
      };
      if (this.catchUpQueue) {
        this.queuedKey = session.sessionId;
        this.catchUpQueue.add(session.sessionId, catchUp, endCatchUp);
      } else {
        void catchUp();
      }
    } catch (e) {
      this.catchingUp = false;
      this.onLiveError(gen, e);
    }
    void this.requestGit();
    this.scheduleEmit();
  }

  replayControl(action: 'play' | 'pause' | 'step' | 'reset' | 'speed' | 'scenario', value?: string | number): void {
    if (this.mode !== 'mock' || !this.replay) return;
    const r = this.replay;
    switch (action) {
      case 'play':
        if (r.done) r.reset();
        r.play();
        break;
      case 'pause': r.pause(); break;
      case 'step': r.step(); break;
      case 'reset': r.reset(); break;
      case 'speed': {
        const n = Number(value);
        if (n === 1 || n === 2 || n === 4) r.setSpeed(n as ReplaySpeed);
        break;
      }
      case 'scenario':
        if (typeof value === 'string' && getScenario(value)) {
          this.openMock(value, { clock: this.replayClock, autoplay: true });
          return;
        }
        break;
    }
    this.scheduleEmit();
  }

  select(agentKey: string | null): void {
    if (agentKey === this.selected) return;
    this.selected = agentKey;
    for (const l of this.selectListeners) l(agentKey);
  }

  refresh(): void {
    if (this.mode === 'live' && this.live) {
      const gen = this.gen;
      if (this.queuedKey === undefined) this.live.pollNow().catch((e: unknown) => this.onLiveError(gen, e));
      void this.requestGit(true);
    }
    this.scheduleEmit();
  }

  /** Commit detail text for the webview. Returns undefined if the source changed meanwhile. */
  async commitDetail(sha: string): Promise<string | undefined> {
    if (!SHA_RE.test(sha)) return undefined;
    const gen = this.gen;
    const commit = this.git?.state === 'ok' ? this.git.commits.find((c) => c.sha.startsWith(sha)) : undefined;
    if (this.mode === 'mock') {
      if (!commit) return `Mock commit ${sha}\n\nNot part of this synthetic scenario's graph.`;
      return [
        `Mock commit ${commit.sha}`,
        `Parents: ${commit.parents.join(' ') || '(none)'}`,
        commit.authorTs !== undefined ? `Date: ${new Date(commit.authorTs * 1000).toISOString()}` : undefined,
        '',
        `    ${commit.subject}`,
        '',
        '(Synthetic scenario data — Mock Mode never runs git; no file list available.)',
      ].filter((l) => l !== undefined).join('\n');
    }
    if (this.mode !== 'live') return undefined;
    if (!commit || !this.git?.repoRoot) return `Commit ${sha} is not in the current commit graph.`;
    let text: string;
    try {
      text = await this.deps.commitDetail(this.git.repoRoot, commit.sha);
    } catch (e) {
      text = `Commit details unavailable: ${e instanceof Error ? e.message : 'git show failed'}`;
    }
    if (gen !== this.gen) return undefined;
    return sanitizeText(text);
  }

  /** What a board pane needs beyond the ViewModel. */
  paneData(): PaneData {
    return {
      latest: latestByAgent(this.state),
      worktreeCommits: this.git ? committedWorktrees(this.snap().claims, this.git) : new Map(),
    };
  }

  setOptions(o: { commitLimit?: number; pollMs?: number; worktreeScope?: WorktreeScope }): void {
    let reopen = false;
    if (o.worktreeScope !== undefined && o.worktreeScope !== this.worktreeScope) {
      this.worktreeScope = o.worktreeScope;
      this.scheduleEmit();
    }
    if (o.commitLimit !== undefined && o.commitLimit !== this.baseCommitLimit) {
      this.baseCommitLimit = o.commitLimit;
      this.commitLimit = o.commitLimit;
      if (this.mode === 'live') void this.requestGit();
    }
    if (o.pollMs !== undefined && o.pollMs !== this.pollMs) {
      this.pollMs = o.pollMs;
      reopen = this.mode === 'live';
    }
    if (reopen && this.liveArgs) {
      const { session, claudeRoot, workspaceRoots } = this.liveArgs;
      const sel = this.selected;
      this.openLive(session, claudeRoot, workspaceRoots);
      this.selected = sel;
    }
  }

  /** "Load more" in the Git graph: +COMMITS_STEP commits (≤ COMMITS_MAX), recollect. Mock: no-op (all commits present). */
  loadMoreCommits(): void {
    if (this.mode !== 'live') return;
    const next = Math.min(COMMITS_MAX, this.commitLimit + COMMITS_STEP);
    if (next === this.commitLimit) return;
    this.commitLimit = next;
    void this.requestGit();
  }

  /** Full detail of one activity (command + complete result), read on demand. undefined = stale (source switched). */
  async activityDetail(id: string): Promise<ActivityDetailReply | undefined> {
    if (typeof id !== 'string' || !id || id.length >= 300) return undefined;
    const gen = this.gen;
    const live = this.mode === 'live' ? this.live : undefined;
    const read = async (file: FileRef, off: number, len: number): Promise<string> => {
      if (!live?.readRange) throw new Error('Full output is not available for this source.');
      await this.acquireDetail();
      try {
        if (gen !== this.gen) throw new StaleError();
        return await live.readRange(file, off, len);
      } finally {
        this.releaseDetail();
      }
    };
    let res: Awaited<ReturnType<typeof resolveDetail>>;
    try {
      res = await resolveDetail(this.state, id, read);
    } catch (e) {
      if (gen !== this.gen || e instanceof StaleError) return undefined;
      // Reducer / LiveSource errors describe the failure (range, file replaced, …), never log content.
      const msg = e instanceof Error && e.message ? sanitizeText(e.message).slice(0, 200) : 'Output no longer available.';
      return { id, result: null, error: msg };
    }
    if (gen !== this.gen) return undefined;
    const reply: ActivityDetailReply = { id, result: res.result };
    if (res.command !== undefined) reply.command = sanitizeText(res.command) + (res.commandTruncated ? '\n… (truncated)' : '');
    return reply;
  }

  private async acquireDetail(): Promise<void> {
    if (this.detailInFlight < MAX_DETAIL_READS) { this.detailInFlight++; return; }
    if (this.detailQueue.length >= MAX_DETAIL_QUEUE) throw new Error('Too many pending detail requests; try again.');
    await new Promise<void>((r) => this.detailQueue.push(r)); // woken with a slot handed over
  }

  /** Frees a read slot, handing it straight to the next queued request (never more than MAX_DETAIL_READS reads). */
  private releaseDetail(): void {
    const next = this.detailQueue.shift();
    if (next) next();
    else this.detailInFlight--;
  }

  dispose(): void {
    this.teardown();
    this.disposed = true;
    if (this.emitTimer !== undefined) this.deps.timers.clearTimeout(this.emitTimer);
    this.emitTimer = undefined;
    this.modelListeners.clear();
    this.selectListeners.clear();
    this.activityListeners.clear();
  }

  // ───────────────────────── internals ─────────────────────────

  /** Stops every source/timer and resets all per-source state. Live and Mock data never mix. */
  private teardown(): void {
    this.gen++;
    if (this.session) this.catchUpQueue?.cancel(this.session.sessionId);
    this.queuedKey = undefined;
    this.replay?.dispose();
    this.replay = undefined;
    this.scenario = undefined;
    this.replayClock = undefined;
    try { this.live?.dispose(); } catch { /* ignore */ }
    this.live = undefined;
    this.session = undefined;
    this.liveArgs = undefined;
    this.loaded = false;
    this.liveError = undefined;
    this.gitCwd = undefined;
    this.gitInFlight = false;
    this.gitPending = false;
    this.gitFresh = false;
    if (this.gitTimer !== undefined) this.deps.timers.clearTimeout(this.gitTimer);
    this.gitTimer = undefined;
    this.gitTriggers = { claims: 0, gitShells: 0 };
    this.gitVersion = 0;
    this.cwdChecked.clear();
    if (this.cwdGitTimer !== undefined) this.deps.timers.clearTimeout(this.cwdGitTimer);
    this.cwdGitTimer = undefined;
    this.state = createState();
    this.snapCache = undefined;
    this.commitLimit = this.baseCommitLimit;
    // New activity epoch: the webview drops all rows of the previous source.
    this.actEpoch++;
    this.actMark = 0;
    this.actStateEpoch = this.state.epoch;
    this.actResetPending = true;
    this.git = undefined;
    this.mode = 'none';
    this.idle = { state: 'no-session' };
    // Always announce the cleared selection on a source switch (even if nothing was selected), so the
    // webview drops per-session UI state (selected agent, commit detail) of the previous source.
    this.selected = null;
    for (const l of [...this.selectListeners]) l(null);
  }

  private onMockEmit(gen: number, ops: SourceOp[], git: GitSnapshot | undefined): void {
    if (gen !== this.gen || this.mode !== 'mock') return;
    for (const op of ops) applyOp(this.state, op);
    if (git) this.git = git;
    this.snapCache = undefined;
    this.scheduleEmit();
  }

  private onLiveOps(gen: number, ops: SourceOp[]): void {
    if (gen !== this.gen || this.mode !== 'live') return;
    if (this.catchingUp && this.session) this.catchUpQueue?.touch(this.session.sessionId);
    for (const op of ops) applyOp(this.state, op);
    this.snapCache = undefined;
    this.loaded = true;
    this.liveError = undefined;
    // Git refresh triggers: a new commit claim, or a newly finished shell command that ran git.
    const snap = this.snap();
    const claims = snap.claims.length;
    const gitShells = finishedShellCount(this.state, GIT_CMD_RE); // snap() carries no activity rows
    const trigger = claims > this.gitTriggers.claims || gitShells > this.gitTriggers.gitShells;
    this.gitTriggers = { claims, gitShells };
    if (trigger && this.catchingUp) this.catchUpTrigger = true;
    else if (trigger) void this.requestGit(true);
    else if (this.hasUnplacedCwd(snap)) this.scheduleCwdGit();
    this.scheduleEmit();
  }

  private onLiveError(gen: number, e: unknown): void {
    if (gen !== this.gen || this.mode !== 'live') return;
    this.liveError = describeError(e);
    this.loaded = true;
    this.scheduleEmit();
  }

  /** Collects Git for the live session. Never overlapping: a request during a run queues one re-run. */
  private async requestGit(fresh = false): Promise<void> {
    if (this.mode !== 'live' || this.disposed) return; // Mock Mode never queries Git.
    if (fresh) this.gitFresh = true;
    if (this.gitInFlight) { this.gitPending = true; return; }
    if (this.gitTimer !== undefined) this.deps.timers.clearTimeout(this.gitTimer);
    this.gitTimer = undefined;
    const gen = this.gen;
    const cwd = this.gitCwd;
    const wantFresh = this.gitFresh;
    this.gitFresh = false;
    let g: GitSnapshot;
    if (!cwd) {
      g = unavailableGit('no-repo', this.commitLimit, 'Session has no working directory and no workspace folder is open.');
    } else {
      this.gitInFlight = true;
      try {
        g = await this.deps.collectGit(cwd, this.commitLimit, wantFresh);
      } catch {
        g = unavailableGit('error', this.commitLimit, 'git query failed');
      }
      if (gen !== this.gen) return;
      this.gitInFlight = false;
    }
    this.git = g;
    this.gitVersion++;
    if (this.hasUnplacedCwd(this.snap())) this.scheduleCwdGit(); // cwds seen before Git was available
    this.scheduleEmit();
    if (this.gitPending) {
      this.gitPending = false;
      void this.requestGit();
      return;
    }
    this.gitTimer = this.deps.timers.setTimeout(() => {
      this.gitTimer = undefined;
      if (gen === this.gen) void this.requestGit();
    }, this.gitIntervalMs);
  }

  /**
   * An agent cwd Git may not know about yet (e.g. a Claude-created `.claude/worktrees/agent-<id>` — the CLI makes it
   * without any shell command). A cwd inside an unlisted Claude worktree triggers at most one refresh per Git snapshot
   * and at most CWD_GIT_MAX_TRIES overall (a removed worktree must not cause endless refreshes); any other unplaced cwd
   * (e.g. a plain subdirectory of main) triggers once.
   */
  private hasUnplacedCwd(snap: SessionSnapshot): boolean {
    const g = this.git;
    if (!g || g.state !== 'ok') return false; // first collect still pending / no repo: nothing to place against
    const roots = g.worktrees.map((w) => w.path);
    const linked = g.worktrees.filter((w) => !w.isMain).map((w) => w.path);
    let found = false;
    for (const a of snap.agents) {
      if (a.agentId === null) continue;
      for (const cwd of a.cwds) {
        if (roots.some((r) => samePath(r, cwd)) || linked.some((r) => isInside(cwd, r))) continue;
        const root = enclosingRoot(cwd, roots);
        const pending = root !== undefined && isUnlistedClaudeWorktree(cwd, root);
        const last = this.cwdChecked.get(cwd);
        if (!last || (pending && last.v < this.gitVersion && last.tries < CWD_GIT_MAX_TRIES)) {
          this.cwdChecked.set(cwd, { v: this.gitVersion, tries: (last?.tries ?? 0) + 1 });
          found = true;
        }
      }
    }
    return found;
  }

  private scheduleCwdGit(): void {
    if (this.cwdGitTimer !== undefined) return;
    const gen = this.gen;
    this.cwdGitTimer = this.deps.timers.setTimeout(() => {
      this.cwdGitTimer = undefined;
      if (gen === this.gen) void this.requestGit(true);
    }, CWD_GIT_DEBOUNCE_MS);
  }

  private snap(): SessionSnapshot {
    if (!this.snapCache) this.snapCache = snapshot(this.state, { activities: false });
    return this.snapCache;
  }

  private scheduleEmit(): void {
    if (this.disposed || (!this.modelListeners.size && !this.activityListeners.size)) return;
    if (this.debounceMs <= 0) { this.flush(); return; }
    if (this.emitTimer !== undefined) return; // coalesce: one trailing emit per window
    this.emitTimer = this.deps.timers.setTimeout(() => {
      this.emitTimer = undefined;
      this.flush();
    }, this.debounceMs);
  }

  private flush(): void {
    if (this.disposed) return;
    const vm = this.build();
    if (this.selected && !vm.agents.some((a) => a.key === this.selected)) this.select(null);
    for (const l of [...this.modelListeners]) l(vm);
    this.flushActivities();
  }

  /** A 'reset' op inside the state (live file truncated/rotated, replay reset) starts a new epoch too. */
  private syncActivityEpoch(): void {
    if (this.state.epoch !== this.actStateEpoch) {
      this.actStateEpoch = this.state.epoch;
      this.actEpoch++;
      this.actMark = 0;
      this.actResetPending = true;
    }
  }

  private flushActivities(): void {
    this.syncActivityEpoch();
    const d = activityDelta(this.state, this.actMark);
    this.actMark = d.mark;
    if (!d.rows.length && !this.actResetPending) return;
    const msgs = this.batches(d.rows, d.total, this.actResetPending);
    this.actResetPending = false;
    for (const m of msgs) for (const l of [...this.activityListeners]) l(m);
  }

  private batches(rows: ActivityView[], total: number, reset: boolean): ActivityDelta[] {
    const out: ActivityDelta[] = [];
    for (let i = 0; i === 0 || i < rows.length; i += ACTIVITY_BATCH) {
      out.push({ epoch: this.actEpoch, reset: reset && i === 0, rows: rows.slice(i, i + ACTIVITY_BATCH), total });
    }
    return out;
  }

  private build(): ViewModel {
    const limit = this.commitLimit;
    if (this.mode === 'none') {
      const vm: ViewModel = {
        mode: 'none',
        state: this.idle.state,
        agents: [],
        activities: [],
        git: { state: 'disabled', message: 'No source selected.', worktrees: [], commits: [], limit, truncated: false },
        updatedAt: this.deps.wallNow(),
        diagnostics: { records: 0, malformed: 0, ignoredTypes: {}, duplicates: 0 },
      };
      if (this.idle.message) vm.message = this.idle.message;
      return vm;
    }

    const snap = this.snap();
    const gitSnap = this.git ?? unavailableGit('disabled', limit, this.mode === 'live' ? 'Collecting Git data…' : 'No Git data in this scenario.');
    const { agents, git } = correlate(snap, gitSnap, this.worktreeScope);
    if (git.message === undefined) delete git.message;
    if (git.repoRoot === undefined) delete git.repoRoot;

    let state: ViewModel['state'];
    let message: string | undefined;
    let session: SessionInfo;
    let project: string | undefined;
    let replay: ReplayView | undefined;
    let updatedAt: number;

    if (this.mode === 'mock') {
      const sc = this.scenario!;
      const r = this.replay!;
      session = { sessionId: `mock:${sc.id}`, title: `Mock: ${sc.label}`, mtimeMs: 0, file: `mock://${sc.id}` };
      project = gitSnap.repoRoot ? baseName(gitSnap.repoRoot) : 'mock';
      replay = {
        scenario: sc.id,
        scenarios: scenarios.map((s) => ({ id: s.id, label: s.label })),
        playing: r.playing && !r.done,
        speed: r.speed,
        t: r.t,
        end: r.end,
      };
      updatedAt = MOCK_EPOCH_MS + Math.round(r.t);
      if (agents.length) state = 'ok';
      else {
        state = 'empty';
        message = sc.events.length ? 'Replay has not emitted any agent activity yet — press Play or Step.' : `Mock scenario "${sc.label}" contains no events.`;
      }
    } else {
      const s = this.session!;
      session = { ...s };
      if (s.title) session.title = sanitizeText(s.title).slice(0, 200);
      project = gitSnap.state === 'ok' && gitSnap.repoRoot ? baseName(gitSnap.repoRoot) : this.gitCwd ? baseName(this.gitCwd) : undefined;
      updatedAt = this.deps.wallNow();
      if (this.liveError && !agents.length) { state = 'error'; message = this.liveError; }
      else if (!this.loaded) state = 'loading';
      else if (!agents.length) state = 'empty';
      else { state = 'ok'; if (this.liveError) message = this.liveError; }
    }

    const vm: ViewModel = {
      mode: this.mode,
      state,
      session,
      agents,
      activities: [], // rows travel as 'activities' deltas (see onActivities)
      git,
      updatedAt,
      diagnostics: snap.diagnostics,
    };
    if (message) vm.message = message;
    if (project) vm.project = project;
    if (replay) vm.replay = replay;
    return vm;
  }
}

/** Git cwd for a live session: a workspace folder below the session cwd wins, else the session cwd, else the first folder. */
export function pickGitCwd(sessionCwd: string | undefined, workspaceRoots: string[]): string | undefined {
  if (sessionCwd) {
    const below = workspaceRoots.find((w) => isInside(w, sessionCwd) && !samePath(w, sessionCwd));
    return below ?? sessionCwd;
  }
  return workspaceRoots[0];
}

