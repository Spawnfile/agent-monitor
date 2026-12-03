import { MonitorController, type ControllerDeps, type ControllerOptions, type LiveHandle } from '../../src/monitor/controller';
import { FakeClock } from '../../src/monitor/fakeClock';
import type { FileRef, GitSnapshot, SourceOp } from '../../src/monitor/contracts';
import type { ActivityView, SessionInfo, ViewModel } from '../../src/shared/types';
import type { ActivityDelta } from '../../src/monitor/controller';

export function throwingDeps(calls: string[] = []): ControllerDeps {
  const boom = (name: string) => () => { calls.push(name); throw new Error(`${name} must not be called`); };
  return {
    createLiveSource: boom('createLiveSource'),
    collectGit: boom('collectGit'),
    commitDetail: boom('commitDetail'),
    timers: { now: boom('timers.now'), setTimeout: boom('timers.setTimeout'), clearTimeout: boom('timers.clearTimeout') },
    wallNow: boom('wallNow'),
  };
}

/** Applies 'activities' deltas the way the webview must: reset clears, rows upsert by id. */
export class ActivityMirror {
  readonly deltas: ActivityDelta[] = [];
  private map = new Map<string, ActivityView>();
  epoch = -1;
  apply = (d: ActivityDelta): void => {
    this.deltas.push(d);
    if (d.reset || d.epoch !== this.epoch) this.map.clear();
    this.epoch = d.epoch;
    for (const r of d.rows) this.map.set(r.id, r);
  };
  rows(): ActivityView[] { return [...this.map.values()].sort((a, b) => a.seq - b.seq); }
}

export function mockController(opts: ControllerOptions = {}) {
  const calls: string[] = [];
  const c = new MonitorController(throwingDeps(calls), { debounceMs: 0, ...opts });
  const models: ViewModel[] = [];
  c.onModel((vm) => models.push(vm));
  const acts = new ActivityMirror();
  c.onActivities(acts.apply);
  return { c, calls, models, acts, last: () => models[models.length - 1]! };
}

/** In-memory "transcript files": gives chunk ops byte offsets (like LiveSource) and serves readRange. */
export class LiveFiles {
  private content = new Map<string, Buffer[]>();
  private size = new Map<string, number>();
  readonly reads: { file: FileRef; off: number; len: number }[] = [];
  static key = (f: FileRef): string => `${f.sessionId}:${f.agentId ?? 'root'}`;
  withOffsets(ops: SourceOp[]): SourceOp[] {
    return ops.map((op) => {
      if (op.kind !== 'chunk') return op;
      const k = LiveFiles.key(op.file);
      const off = this.size.get(k) ?? 0;
      const buf = Buffer.from(op.chunk, 'utf8');
      this.size.set(k, off + buf.length);
      this.content.set(k, [...(this.content.get(k) ?? []), buf]);
      return { ...op, offset: off };
    });
  }
  /** Simulates the file being rewritten (e.g. compaction): same size, different bytes. */
  scramble(): void { for (const [k, bufs] of this.content) this.content.set(k, bufs.map((b) => Buffer.alloc(b.length, 0x78))); }
  read = async (file: FileRef, off: number, len: number): Promise<string> => {
    this.reads.push({ file, off, len });
    const all = Buffer.concat(this.content.get(LiveFiles.key(file)) ?? []);
    if (off + len > all.length) throw Object.assign(new Error('short read'), { code: 'ESHORT' });
    return all.subarray(off, off + len).toString('utf8');
  };
}

export class FakeLive implements LiveHandle {
  readRangeImpl: ((file: FileRef, off: number, len: number) => Promise<string>) | undefined;
  readRange(file: FileRef, off: number, len: number): Promise<string> {
    if (!this.readRangeImpl) return Promise.reject(new Error('no file'));
    return this.readRangeImpl(file, off, len);
  }
  started = false;
  disposed = false;
  polls = 0;
  constructor(readonly root: string, readonly session: SessionInfo, readonly onOps: (ops: SourceOp[]) => void, readonly pollMs: number, readonly onError: (e: unknown) => void) {}
  start(): void { this.started = true; }
  /** When set, the first poll of every new FakeLive stays pending until it resolves (backlog catch-up). */
  static gate: Promise<void> | undefined;
  private firstPoll = FakeLive.gate;
  pollNow(): Promise<void> { this.polls++; return this.firstPoll ?? Promise.resolve(); }
  dispose(): void { this.disposed = true; }
  push(ops: SourceOp[]): void { this.onOps(ops); }
}

export interface Deferred<T> { promise: Promise<T>; resolve(v: T): void }
export function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

export function liveHarness(gitImpl?: (cwd: string, limit: number) => Promise<GitSnapshot>, opts: ControllerOptions = {}) {
  const clock = new FakeClock(1000);
  const sources: FakeLive[] = [];
  const gitCalls: { cwd: string; limit: number }[] = [];
  const gitFresh: (boolean | undefined)[] = [];
  const detailCalls: { repoRoot: string; sha: string }[] = [];
  const deps: ControllerDeps = {
    createLiveSource: (root, session, onOps, pollMs, onError) => {
      const s = new FakeLive(root, session, onOps, pollMs, onError);
      sources.push(s);
      return s;
    },
    collectGit: (cwd, limit, fresh) => {
      gitCalls.push({ cwd, limit });
      gitFresh.push(fresh);
      return gitImpl ? gitImpl(cwd, limit) : Promise.resolve({ state: 'no-repo', message: 'not a git repository', worktrees: [], commits: [], limit, truncated: false });
    },
    commitDetail: async (repoRoot, sha) => { detailCalls.push({ repoRoot, sha }); return `commit ${sha}\n\n    \u001b[31mred\u001b[0m subject`; },
    timers: clock,
    wallNow: () => 42,
  };
  const c = new MonitorController(deps, { debounceMs: 0, gitIntervalMs: 5000, ...opts });
  const models: ViewModel[] = [];
  c.onModel((vm) => models.push(vm));
  const acts = new ActivityMirror();
  c.onActivities(acts.apply);
  return { c, clock, sources, gitCalls, gitFresh, detailCalls, models, acts, last: () => models[models.length - 1]! };
}

export const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

export const SESSION: SessionInfo = { sessionId: 'live-session-1', title: 'Live \u001b[31mtitle\u001b[0m', cwd: '/work/repo', mtimeMs: 1, file: '/home/u/.claude/projects/x/live-session-1.jsonl' };

/** Every string in a value, with its property path. */
export function strings(v: unknown, path = '$', out: { path: string; key: string; value: string }[] = []): typeof out {
  if (typeof v === 'string') out.push({ path, key: path.split('.').pop()!.replace(/\[\d+\]$/, ''), value: v });
  else if (Array.isArray(v)) v.forEach((x, i) => strings(x, `${path}[${i}]`, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) strings(x, `${path}.${k}`, out);
  return out;
}
