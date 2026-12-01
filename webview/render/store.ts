// Client-side activity store fed by `{type:'activities'}` deltas, plus the on-demand detail cache.
// Rows are kept by id (scoped to the host's epoch) and in an array ordered by (ts, seq), maintained
// incrementally. Consumers (filters, timeline) read a small change log to update instead of recomputing.
import type { ActivityView, ToolResultView, WebviewMessage } from '../../src/shared/types';

export type Change =
  | { v: number; kind: 'append'; from: number }                 // rows order[from..] are new, at the end
  | { v: number; kind: 'patch'; rows: ActivityView[] }          // same position, new object
  | { v: number; kind: 'struct' };                              // anything else: consumers recompute

const LOG_MAX = 64;

const tsKey = (a: ActivityView): string => a.ts ?? '';
export function cmp(a: ActivityView, b: ActivityView): number {
  const ta = tsKey(a), tb = tsKey(b);
  return ta < tb ? -1 : ta > tb ? 1 : a.seq - b.seq;
}

export class ActivityStore {
  epoch = -1;
  total = 0;
  version = 0;
  readonly byId = new Map<string, ActivityView>();
  order: ActivityView[] = [];
  /** Latest tool activity per agent (for the tree's "what now" line). */
  readonly latestByAgent = new Map<string, ActivityView>();
  /** Newest result/start time across rows, ms (for "Last event … ago"). */
  newestMs = -Infinity;
  private log: Change[] = [];

  /** Applies one delta. Returns ids that are new (not on reset) for the arrival highlight. */
  apply(epoch: number, reset: boolean, rows: ActivityView[], total: number): { fresh: string[]; cleared: boolean } {
    let cleared = false;
    if (epoch !== this.epoch || reset) {
      cleared = this.epoch !== -1 || this.order.length > 0;
      this.clear();
      this.epoch = epoch;
    }
    this.total = total;
    if (!rows.length) return { fresh: [], cleared };
    const v = ++this.version;
    const fresh: string[] = [];

    // Bulk load (first fill or big batch): one sort instead of many splices.
    if (this.order.length === 0 || rows.length > 256) {
      for (const r of rows) {
        if (!cleared && !this.byId.has(r.id) && this.order.length) fresh.push(r.id);
        this.byId.set(r.id, r);
        this.track(r);
      }
      this.order = [...this.byId.values()].sort(cmp);
      this.push({ v, kind: 'struct' });
      return { fresh, cleared };
    }

    let appendFrom = -1;
    let structural = false;
    const patched: ActivityView[] = [];
    for (const r of rows) {
      const old = this.byId.get(r.id);
      this.byId.set(r.id, r);
      this.track(r);
      if (old) {
        const i = this.indexOf(old);
        if (i >= 0 && cmp(old, r) === 0) {
          this.order[i] = r;
          patched.push(r);
          continue;
        }
        if (i >= 0) this.order.splice(i, 1);
        this.insert(r);
        structural = true;
        continue;
      }
      fresh.push(r.id);
      const last = this.order[this.order.length - 1];
      if (!last || cmp(last, r) <= 0) {
        if (appendFrom < 0) appendFrom = this.order.length;
        this.order.push(r);
      } else {
        this.insert(r);
        structural = true;
      }
    }
    if (structural) this.push({ v, kind: 'struct' });
    else {
      if (patched.length) this.push({ v, kind: 'patch', rows: patched });
      if (appendFrom >= 0) this.push({ v, kind: 'append', from: appendFrom });
    }
    return { fresh, cleared };
  }

  /** Changes after version `since`, or null if the log no longer reaches back that far. */
  changesSince(since: number): Change[] | null {
    if (since === this.version) return [];
    const first = this.log[0];
    if (!first || first.v > since + 1) return null;
    return this.log.filter((c) => c.v > since);
  }

  clear(): void {
    this.byId.clear();
    this.order = [];
    this.latestByAgent.clear();
    this.newestMs = -Infinity;
    this.total = 0;
    this.version++;
    this.log = [{ v: this.version, kind: 'struct' }];
  }

  private push(c: Change): void {
    this.log.push(c);
    if (this.log.length > LOG_MAX) this.log.splice(0, this.log.length - LOG_MAX);
  }

  private track(r: ActivityView): void {
    if (r.kind === 'tool') {
      const cur = this.latestByAgent.get(r.agentKey);
      if (!cur || cur.id === r.id || cmp(cur, r) <= 0) this.latestByAgent.set(r.agentKey, r);
    }
    const t = Date.parse(r.resultTs ?? r.ts ?? '');
    if (!Number.isNaN(t) && t > this.newestMs) this.newestMs = t;
  }

  /** Binary search for the first index with order[i] >= x, then scan equal keys for the exact object. */
  private indexOf(x: ActivityView): number {
    let lo = lowerBound(this.order, x);
    for (; lo < this.order.length && cmp(this.order[lo]!, x) === 0; lo++) if (this.order[lo]!.id === x.id) return lo;
    return this.order.findIndex((r) => r.id === x.id); // defensive: should not happen
  }

  private insert(r: ActivityView): void {
    let lo = lowerBound(this.order, r);
    while (lo < this.order.length && cmp(this.order[lo]!, r) <= 0) lo++;
    this.order.splice(lo, 0, r);
  }
}

export function lowerBound(arr: ActivityView[], x: ActivityView): number {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cmp(arr[mid]!, x) < 0) lo = mid + 1; else hi = mid;
  }
  return lo;
}

// ---------------- on-demand detail cache ----------------

export type Detail =
  | { state: 'loading' }
  | { state: 'done'; command?: string; result: ToolResultView | null; error?: string };

const DETAIL_LRU = 200;
const MAX_IN_FLIGHT = 10;
const TIMEOUT_MS = 20000;

export class DetailCache {
  private map = new Map<string, Detail>();
  private queue: string[] = [];
  private inFlight = new Map<string, ReturnType<typeof setTimeout>>();
  constructor(private post: (m: WebviewMessage) => void, private onChange: () => void) {}

  get(id: string): Detail | undefined {
    const d = this.map.get(id);
    if (d) { this.map.delete(id); this.map.set(id, d); } // LRU touch
    return d;
  }

  /** Queue a request (deduplicated). At most MAX_IN_FLIGHT are outstanding at once. */
  request(id: string): void {
    if (this.map.has(id) || this.inFlight.has(id) || this.queue.includes(id)) return;
    this.queue.push(id);
    this.set(id, { state: 'loading' });
    this.pump();
  }

  receive(id: string, command: string | undefined, result: ToolResultView | null, error: string | undefined): void {
    const t = this.inFlight.get(id);
    if (t) clearTimeout(t);
    this.inFlight.delete(id);
    this.set(id, { state: 'done', command, result, error });
    this.pump();
    this.onChange();
  }

  clear(): void {
    for (const t of this.inFlight.values()) clearTimeout(t);
    this.inFlight.clear();
    this.queue = [];
    this.map.clear();
  }

  get pending(): number { return this.inFlight.size + this.queue.length; }

  private set(id: string, d: Detail): void {
    this.map.delete(id);
    this.map.set(id, d);
    while (this.map.size > DETAIL_LRU) {
      const oldest = this.map.keys().next().value as string;
      if (this.inFlight.has(oldest)) break;
      this.map.delete(oldest);
    }
  }

  private pump(): void {
    while (this.inFlight.size < MAX_IN_FLIGHT && this.queue.length) {
      const id = this.queue.shift()!;
      this.inFlight.set(id, setTimeout(() => this.receive(id, undefined, null, 'No response from Claude Agent Lens for this output. Collapse and expand to retry.'), TIMEOUT_MS));
      this.post({ type: 'activityDetail', id });
    }
  }

  /** Forget a failed/timed-out entry so a later expand retries. */
  forget(id: string): void {
    const d = this.map.get(id);
    if (d && d.state === 'done' && d.error) this.map.delete(id);
  }
}
