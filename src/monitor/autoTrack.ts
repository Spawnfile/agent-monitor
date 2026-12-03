// Auto-tracking: every Claude Code session running in this workspace gets a pane on the board without a manual pick.
// Mock Mode pauses it. A session the user stopped tracking is not tracked again automatically.
// It has no timer of its own: the extension's session poller feeds it every scan via consider().
import type { SessionInfo } from '../shared/types';

export interface ScannedSession extends SessionInfo { running?: unknown; inWorkspace: boolean }
export interface TrackedRef { id: string; auto: boolean }

/**
 * Pure decision for one scan (sessions preferred first). Tracks every running workspace session that is neither
 * tracked nor dismissed. On the first scan only, with nothing tracked, nothing running and nothing dismissed: the
 * newest workspace session. When that exceeds `cap`, auto-tracked sessions that no longer run (oldest first, never
 * the focused one) make room.
 */
export function planAutoTrack(
  sessions: ScannedSession[], tracked: TrackedRef[], focus: string | null, dismissed: ReadonlySet<string>, cap: number, firstScan: boolean,
): { track: ScannedSession[]; evict: string[] } {
  const ids = new Set(tracked.map((t) => t.id));
  const candidates = sessions.filter((s) => s.inWorkspace && !ids.has(s.sessionId) && !dismissed.has(s.sessionId));
  let track = candidates.filter((s) => s.running);
  if (firstScan && !tracked.length && !track.length && !dismissed.size) track = candidates.slice(0, 1);
  const running = new Set(sessions.filter((s) => s.running).map((s) => s.sessionId));
  const evictable = tracked.filter((t) => t.auto && t.id !== focus && !running.has(t.id)).map((t) => t.id);
  const room = cap - tracked.length;
  const evict = evictable.slice(0, Math.max(0, track.length - room));
  return { track: track.slice(0, Math.max(0, room + evict.length)), evict };
}

export interface AutoTrackDeps {
  tracked(): TrackedRef[];
  focus(): string | null;
  track(s: SessionInfo): void;
  untrack(id: string): void;
}

export class AutoTrack {
  private on = false;
  private scanned = false;
  private readonly dismissed = new Set<string>();

  constructor(private readonly deps: AutoTrackDeps, private readonly cap: number) {}

  get enabled(): boolean { return this.on; }

  start(): void {
    if (this.on) return;
    this.on = true;
    this.scanned = false;
  }

  stop(): void { this.on = false; }

  /** The user stopped tracking this session: never track it again automatically. */
  dismiss(id: string): void { this.dismissed.add(id); }

  /** Workspace and other sessions of the latest scan, preferred first. */
  consider(sessions: ScannedSession[]): void {
    if (!this.on) return;
    const plan = planAutoTrack(sessions, this.deps.tracked(), this.deps.focus(), this.dismissed, this.cap, !this.scanned);
    this.scanned = true;
    for (const id of plan.evict) this.deps.untrack(id);
    for (const s of plan.track) this.deps.track(s);
  }
}

/** Tracked sessions as stored in workspaceState: `{ id, auto }[]`, or the 0.2-preview `string[]` (all auto). */
export function parseStoredTracked(raw: unknown): Map<string, boolean> {
  const out = new Map<string, boolean>();
  if (!Array.isArray(raw)) return out;
  for (const x of raw) {
    if (typeof x === 'string') out.set(x, true);
    else if (x && typeof x === 'object' && typeof (x as TrackedRef).id === 'string') out.set((x as TrackedRef).id, (x as TrackedRef).auto !== false);
  }
  return out;
}
