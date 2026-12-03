// Pure helpers for the sidebar session list (no vscode import, unit-testable).
import type { PickerSession } from '../claude/discovery';

export type SessionGroupId = 'tracked' | 'running-here' | 'running-elsewhere' | 'recent';

export interface SessionGroup { id: SessionGroupId; label: string; sessions: PickerSession[] }

const GROUP_LABELS: Record<SessionGroupId, string> = {
  tracked: 'Tracked on the board',
  'running-here': 'Running in this workspace',
  'running-elsewhere': 'Running in other folders',
  recent: 'Recent sessions',
};

/** Splits picker sessions into non-empty groups, in display order. Tracked sessions come first, in their own group. */
export function groupSessions(list: PickerSession[], tracked: ReadonlySet<string> = new Set()): SessionGroup[] {
  const by: Record<SessionGroupId, PickerSession[]> = { tracked: [], 'running-here': [], 'running-elsewhere': [], recent: [] };
  for (const s of list) {
    if (tracked.has(s.sessionId)) by.tracked.push(s);
    else if (s.running) by[s.inWorkspace ? 'running-here' : 'running-elsewhere'].push(s);
    else by.recent.push(s);
  }
  return (Object.keys(by) as SessionGroupId[]).filter((id) => by[id].length).map((id) => ({ id, label: GROUP_LABELS[id], sessions: by[id] }));
}

export function relativeTime(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** Label = the name `claude --resume` shows (/rename, AI title, first prompt), else the short session id. */
export function sessionLabel(s: { sessionId: string; title?: string }): string {
  return s.title || `Session ${s.sessionId.slice(0, 8)}`;
}

/** e.g. "tracking · busy · cc-vis-11 · 2 min ago" (running) or "3 h ago" (recent). */
export function sessionDescription(s: PickerSession, now: number, open: boolean, tracked = false): string {
  const parts: string[] = [];
  if (open) parts.push('open');
  else if (tracked) parts.push('tracking');
  if (s.running?.status) parts.push(s.running.status);
  if (s.running?.name) parts.push(s.running.name);
  parts.push(relativeTime(s.mtimeMs, now));
  return parts.join(' · ');
}

/** ThemeIcon id + color id for a session row. */
export function sessionIcon(s: PickerSession, open: boolean, tracked = false): { icon: string; color?: string } {
  if (open) return { icon: 'eye', color: 'charts.blue' };
  if (tracked) return { icon: 'pinned' };
  if (!s.running) return { icon: 'history' };
  return s.running.status === 'busy' ? { icon: 'circle-filled', color: 'charts.green' } : { icon: 'circle-outline' };
}
