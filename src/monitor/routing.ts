// Pure webview → host message routing. Every message is validated before anything acts on it.
import { isWebviewMessage, type InspectTarget, type ViewPrefs, type WebviewMessage } from '../shared/types';

type ReplayMsg = Extract<WebviewMessage, { type: 'replay' }>;

export interface MessageTarget {
  ready(): void;
  selectAgent(agentKey: string | null): void;
  commitDetail(sha: string): void;
  activityDetail(id: string): void;
  loadMoreCommits(): void;
  refresh(): void;
  replay(action: ReplayMsg['action'], value?: string | number): void;
  focusSession(id: string | null): void;
  untrackSession(id: string): void;
  trackSession(): void;
  setPrefs(prefs: ViewPrefs): void;
  inspect(target: InspectTarget | null): void;
}

/** Returns true when the message was valid and dispatched; invalid input is dropped silently. */
export function routeWebviewMessage(raw: unknown, t: MessageTarget): boolean {
  if (!isWebviewMessage(raw)) return false;
  switch (raw.type) {
    case 'ready': t.ready(); return true;
    case 'selectAgent': t.selectAgent(raw.agentKey); return true;
    case 'commitDetail': t.commitDetail(raw.sha); return true;
    case 'activityDetail': t.activityDetail(raw.id); return true;
    case 'loadMoreCommits': t.loadMoreCommits(); return true;
    case 'refresh': t.refresh(); return true;
    case 'replay': t.replay(raw.action, raw.value); return true;
    case 'focusSession': t.focusSession(raw.id); return true;
    case 'untrackSession': t.untrackSession(raw.id); return true;
    case 'trackSession': t.trackSession(); return true;
    case 'setPrefs': t.setPrefs(raw.prefs); return true;
    case 'inspect': t.inspect(raw.target); return true;
  }
}
