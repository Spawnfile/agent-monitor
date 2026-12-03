// Pure webview → host message routing. Every message is validated before anything acts on it.
import { isWebviewMessage, type HostMessage, type InspectTarget, type ViewPrefs, type WebviewMessage } from '../shared/types';
import type { Board } from './board';

type ReplayMsg = Extract<WebviewMessage, { type: 'replay' }>;

/** `session` (a BoardPane id) is undefined when the webview did not name one: the focused session. */
export interface MessageTarget {
  ready(): void;
  subscribe(sessions: string[]): void;
  selectAgent(agentKey: string | null, session?: string): void;
  commitDetail(sha: string, session?: string): void;
  activityDetail(id: string, session?: string): void;
  loadMoreCommits(session?: string): void;
  refresh(): void;
  replay(action: ReplayMsg['action'], value?: string | number, session?: string): void;
  focusSession(id: string | null): void;
  untrackSession(id: string): void;
  trackSession(id?: string): void;
  setPrefs(prefs: ViewPrefs): void;
  inspect(target: InspectTarget | null, session?: string): void;
}

/** Returns true when the message was valid and dispatched; invalid input is dropped silently. */
export function routeWebviewMessage(raw: unknown, t: MessageTarget): boolean {
  if (!isWebviewMessage(raw)) return false;
  switch (raw.type) {
    case 'ready': t.ready(); return true;
    case 'subscribe': t.subscribe(raw.sessions); return true;
    case 'selectAgent': t.selectAgent(raw.agentKey, raw.session); return true;
    case 'commitDetail': t.commitDetail(raw.sha, raw.session); return true;
    case 'activityDetail': t.activityDetail(raw.id, raw.session); return true;
    case 'loadMoreCommits': t.loadMoreCommits(raw.session); return true;
    case 'refresh': t.refresh(); return true;
    case 'replay': t.replay(raw.action, raw.value, raw.session); return true;
    case 'focusSession': t.focusSession(raw.id); return true;
    case 'untrackSession': t.untrackSession(raw.id); return true;
    case 'trackSession': t.trackSession(raw.id); return true;
    case 'setPrefs': t.setPrefs(raw.prefs); return true;
    case 'inspect': t.inspect(raw.target, raw.session); return true;
  }
}

/** What the panel asks of the extension beyond the board. */
export interface PanelHost {
  prefs(): ViewPrefs;
  setPrefs(prefs: ViewPrefs): void;
  /** id: track that session again (picker if it is not found); absent: open the session picker. */
  trackSession(id?: string): void;
  untrackSession(id: string): void;
}

/**
 * Message handling of the dashboard panel. Per-session messages go to the named session's controller (absent = the
 * focused one; untracked ids are dropped); detail replies carry that session and are dropped once it is gone.
 */
export function boardTarget(board: Board, host: PanelHost, post: (m: HostMessage) => void): MessageTarget {
  const reply = <T>(session: string | undefined, ask: (c: Board['focused']) => Promise<T | undefined>, send: (id: string, v: T) => void): void => {
    const r = board.resolve(session);
    if (!r) return;
    void ask(r.c).then((v) => {
      if (v !== undefined && board.resolve(session)?.c === r.c) send(r.id, v);
    });
  };
  return {
    ready: () => {
      // (Re)loaded webview — e.g. after being hidden with retainContextWhenHidden=false.
      post({ type: 'prefs', prefs: host.prefs() });
      post({ type: 'board', board: board.getBoard() });
      for (const m of board.snapshot()) post(m);
    },
    subscribe: (ids) => board.subscribe(ids),
    selectAgent: (key, session) => board.resolve(session)?.c.select(key),
    commitDetail: (sha, session) => reply(session, (c) => c.commitDetail(sha), (id, text) => post({ type: 'commitDetail', session: id, sha, text })),
    activityDetail: (aid, session) => reply(session, (c) => c.activityDetail(aid), (id, msg) => post({ type: 'activityDetail', session: id, ...msg })),
    loadMoreCommits: (session) => board.resolve(session)?.c.loadMoreCommits(),
    refresh: () => board.focused.refresh(),
    replay: (action, value, session) => board.replay(action, value, session),
    focusSession: (id) => board.setFocus(id),
    untrackSession: (id) => host.untrackSession(id),
    trackSession: (id) => host.trackSession(id),
    setPrefs: (prefs) => host.setPrefs(prefs),
    inspect: (target, session) => board.setInspect(target, session),
  };
}
