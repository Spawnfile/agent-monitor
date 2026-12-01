// Auto-follow: attach to the newest Claude Code session of the workspace without a manual pick, and switch when a
// new session (e.g. `claude` started in another terminal) appears. A manual pick or Mock Mode turns it off; it never
// switches between sessions that already existed, so two busy terminals do not flip-flop.
// It has no timer of its own: the extension's session poller feeds it every scan via consider().
import type { SessionInfo } from '../shared/types';

export interface AutoFollowDeps {
  open: (s: SessionInfo) => void;
  /** Id of the session currently shown, if any. */
  currentId: () => string | undefined;
}

/**
 * Pure decision. `known` = session ids seen in the previous scan (undefined on the first scan).
 * No current session → first (preferred) session. Otherwise → the first session that was not there before, if any.
 */
export function pickAutoSession(sessions: SessionInfo[], currentId: string | undefined, known: Set<string> | undefined): SessionInfo | undefined {
  if (!sessions.length) return undefined;
  if (!currentId) return sessions[0];
  if (!known) return undefined;
  const fresh = sessions.find((s) => !known.has(s.sessionId));
  return fresh && fresh.sessionId !== currentId ? fresh : undefined;
}

export class AutoFollow {
  private known: Set<string> | undefined;
  private on = false;

  constructor(private readonly deps: AutoFollowDeps) {}

  get enabled(): boolean { return this.on; }

  start(): void {
    if (this.on) return;
    this.on = true;
    this.known = undefined;
  }

  stop(): void {
    this.on = false;
    this.known = undefined;
  }

  /** Workspace sessions of the latest scan, preferred first. Opens one when the rules say so. */
  consider(sessions: SessionInfo[]): void {
    if (!this.on) return;
    const pick = pickAutoSession(sessions, this.deps.currentId(), this.known);
    this.known = new Set(sessions.map((s) => s.sessionId));
    if (pick) this.deps.open(pick);
  }

  dispose(): void { this.stop(); }
}
