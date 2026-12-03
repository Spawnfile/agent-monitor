// Claude Agent Lens — extension entry point. Read-only: no network, no child processes except the Git collector.
import * as vscode from 'vscode';
import * as path from 'node:path';
import type { ControllerDeps } from './monitor/controller';
import { Board, MAX_TRACKED, parseStoredInspects, type TrackSource } from './monitor/board';
import { registerAgentTree } from './ui/tree';
import { DashboardPanel } from './ui/panel';
import { LiveSource } from './claude/live';
import { LogAccessError, claudeRoot, listPickerSessions, workspaceMatchRoots, type HeadCache, type PickerSession } from './claude/discovery';
import { groupSessions, sessionDescription, sessionLabel } from './monitor/sessionList';
import { AutoTrack, parseStoredTracked } from './monitor/autoTrack';
import { mergeViewPrefs } from './monitor/prefs';
import { collectGitShared, commitDetail, listWorktreePaths } from './git/collector';
import { SEVERAL_SESSIONS, scenarios } from './mock/scenarios';
import type { SessionInfo, ViewPrefs } from './shared/types';

const CFG = 'claudeAgentLens';
const SESSION_POLL_MS = 3000;
const WORKTREE_ROOTS_TTL_MS = 30_000;
const TRACKED_KEY = 'claudeAgentLens.trackedSessions';
const INSPECT_KEY = 'claudeAgentLens.inspectTargets';
const SEVERAL = '__several__';

function settings(): { claudeConfigDir: string; commitLimit: number; pollMs: number; autoFollow: boolean } {
  const c = vscode.workspace.getConfiguration(CFG);
  const num = (v: unknown, def: number, min: number, max: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.floor(v))) : def;
  return {
    claudeConfigDir: String(c.get('claudeConfigDir') ?? ''),
    commitLimit: num(c.get('commitLimit'), 100, 10, 2000),
    pollMs: num(c.get('pollIntervalMs'), 1500, 500, 600_000),
    autoFollow: c.get('autoFollow') !== false,
  };
}

const viewPrefs = (): ViewPrefs => mergeViewPrefs(vscode.workspace.getConfiguration(CFG).get('view'));

const realDeps: ControllerDeps = {
  createLiveSource: (root, session, onOps, pollMs, onError) => new LiveSource(root, session, onOps, pollMs, onError),
  collectGit: (cwd, limit, fresh) => collectGitShared(cwd, limit, {}, fresh),
  commitDetail: (repoRoot, sha) => commitDetail(repoRoot, sha),
  timers: {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  },
  wallNow: () => Date.now(),
};

export { relativeTime } from './monitor/sessionList';

function workspaceRoots(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);
}

export function activate(context: vscode.ExtensionContext): void {
  const initial = settings();
  let prefs = viewPrefs();
  const board = new Board(realDeps, { commitLimit: initial.commitLimit, pollMs: initial.pollMs, worktreeScope: prefs.worktreeScope });
  if (!vscode.workspace.isTrusted) board.showIdle('untrusted');
  board.restoreInspects(parseStoredInspects(context.workspaceState.get(INSPECT_KEY)));
  context.subscriptions.push({ dispose: board.onInspectStore((entries) => void context.workspaceState.update(INSPECT_KEY, entries)) });
  const rootDir = (): string => claudeRoot(settings().claudeConfigDir);

  // A live session's cwd may lie outside the workspace (a running session from another folder); Git then follows it.
  const live = (s: SessionInfo): TrackSource => ({ kind: 'live', session: s, claudeRoot: rootDir(), workspaceRoots: workspaceRoots() });

  // Auto-track: every session running in this workspace gets a pane; ended auto-tracked ones make room at the cap.
  const auto = new AutoTrack({
    tracked: () => board.tracked(),
    focus: () => board.focus,
    track: (s) => board.track(live(s), { auto: true }),
    untrack: (id) => board.untrack(id),
  }, MAX_TRACKED);

  // Live and Mock sessions never share the board, and only a live board is persisted.
  let liveBoard = true;
  const leaveMock = (): void => {
    for (const t of board.tracked()) if (t.mode === 'mock') board.untrack(t.id);
    liveBoard = true;
  };
  // Picking a live session by hand resumes auto-tracking.
  const trackLive = (s: SessionInfo, focus: boolean): void => {
    leaveMock();
    syncPolling();
    if (!board.track(live(s))) {
      void vscode.window.showInformationMessage(`Claude Agent Lens: at most ${MAX_TRACKED} sessions can be tracked. Stop tracking one first.`);
      return;
    }
    if (focus) board.setFocus(s.sessionId);
  };
  const untrack = (id: string): void => {
    auto.dismiss(id);
    board.untrack(id);
  };

  // Prefs live in the `view` setting; onDidChangeConfiguration posts them. A write that changed nothing (e.g. shadowed
  // by a workspace value) is echoed once so the webview settles on the effective value.
  const syncPrefs = (): void => {
    const next = viewPrefs();
    if (next.worktreeScope !== prefs.worktreeScope) board.setOptions({ worktreeScope: next.worktreeScope });
    prefs = next;
    panel.postPrefs(prefs);
  };
  let warnedShadowed = false;
  const writePrefs = (p: ViewPrefs): void => {
    const cfg = vscode.workspace.getConfiguration(CFG);
    const i = cfg.inspect('view');
    const layoutOnly = JSON.stringify({ ...p, layout: undefined }) === JSON.stringify({ ...prefs, layout: undefined });
    if (!warnedShadowed && !layoutOnly && (i?.workspaceValue !== undefined || i?.workspaceFolderValue !== undefined)) {
      warnedShadowed = true;
      void vscode.window.showWarningMessage(
        `Claude Agent Lens: "${CFG}.view" is set in this workspace's settings, so Customize view changes are saved to your user settings but have no effect here. Remove "${CFG}.view" from the workspace settings to use Customize view.`,
      );
    }
    const before = prefs;
    const echo = (): void => { if (prefs === before) panel.postPrefs(prefs); };
    cfg.update('view', p, vscode.ConfigurationTarget.Global).then(echo, echo);
  };

  const panel = new DashboardPanel(context.extensionUri, board, {
    prefs: () => prefs,
    setPrefs: writePrefs,
    trackSession: (id) => void (id === undefined ? trackSession() : trackAgain(id)),
    untrackSession: untrack,
  });

  const tree = registerAgentTree(board, {
    open: (s) => trackLive(s, true),
    track: (s) => trackLive(s, false),
    untrack,
  });
  context.subscriptions.push(
    { dispose: () => board.dispose() }, // stops live tailing, git timers and replays of every tracked session
    panel,
    tree,
  );

  // Tracked live sessions (with their auto mark) survive a reload; they are restored from the first scan that lists them.
  const stored: unknown = context.workspaceState.get(TRACKED_KEY);
  let restore: Map<string, boolean> | undefined = parseStoredTracked(stored);
  let saved = JSON.stringify(stored ?? []);
  context.subscriptions.push({
    dispose: board.onBoard(() => {
      const tracked = board.tracked();
      if (!liveBoard || tracked.some((t) => t.mode === 'mock')) return;
      const value = tracked.map(({ id, auto }) => ({ id, auto }));
      if (JSON.stringify(value) === saved) return;
      saved = JSON.stringify(value);
      void context.workspaceState.update(TRACKED_KEY, value);
    }),
  });

  // Session cwds match the workspace folders and every worktree of their repositories (refreshed every 30 s).
  let matchRoots: { at: number; roots: string[] } | undefined;
  const sessionRoots = async (): Promise<string[]> => {
    const roots = workspaceRoots();
    if (!matchRoots || Date.now() - matchRoots.at > WORKTREE_ROOTS_TTL_MS) {
      matchRoots = { at: Date.now(), roots: workspaceMatchRoots(roots, await Promise.all(roots.map((r) => listWorktreePaths(r)))) };
    }
    return matchRoots.roots;
  };

  // One poller feeds the sidebar session list (running + recent), the running marks on the board and auto-tracking.
  const headCache: HeadCache = new Map();
  let lastSessions: PickerSession[] = [];
  let scanning = false;
  const scan = async (): Promise<PickerSession[]> => {
    if (!vscode.workspace.isTrusted) return [];
    if (scanning) return lastSessions;
    scanning = true;
    try {
      lastSessions = await listPickerSessions(rootDir(), await sessionRoots(), headCache);
      tree.setSessions(lastSessions);
      board.setRunning(new Set(lastSessions.filter((s) => s.running).map((s) => s.sessionId)));
      if (restore) {
        for (const s of lastSessions) {
          const auto = restore.get(s.sessionId);
          if (auto !== undefined) board.track(live(s), { auto });
        }
        restore = undefined;
      }
      auto.consider(lastSessions);
    } catch {
      // Discovery errors are surfaced by "Select Live Session"; the poller retries on the next tick.
    } finally {
      scanning = false;
    }
    return lastSessions;
  };
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  const syncPolling = (): void => {
    const trusted = vscode.workspace.isTrusted;
    if (trusted && settings().autoFollow && workspaceRoots().length) auto.start();
    else if (!settings().autoFollow) auto.stop();
    if (trusted && pollTimer === undefined) {
      pollTimer = setInterval(() => void scan(), SESSION_POLL_MS);
      void scan();
    }
  };
  context.subscriptions.push({ dispose: () => { if (pollTimer !== undefined) clearInterval(pollTimer); } });

  const showUntrusted = async (): Promise<void> => {
    board.showIdle('untrusted');
    const pick = await vscode.window.showWarningMessage(
      'Claude Agent Lens: live monitoring reads local Claude Code logs and is disabled in untrusted workspaces. Mock Mode still works.',
      'Open Mock Scenario', 'Manage Workspace Trust',
    );
    if (pick === 'Open Mock Scenario') await vscode.commands.executeCommand('claudeAgentLens.openMock');
    else if (pick === 'Manage Workspace Trust') await vscode.commands.executeCommand('workbench.trust.manage');
  };

  // Session picker shared by "Select Live Session" (with the follow entry) and "Track Session…".
  const pickSession = async (title: string, withFollow: boolean): Promise<PickerSession | 'follow' | undefined> => {
    if (!vscode.workspace.isTrusted) {
      await showUntrusted();
      return undefined;
    }
    const root = rootDir();
    const roots = workspaceRoots();
    let sessions: PickerSession[];
    try {
      sessions = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: 'Claude Agent Lens: looking for sessions' },
        async () => listPickerSessions(root, await sessionRoots(), headCache),
      );
    } catch (e) {
      // Never surface log contents: LogAccessError names only the path and error code.
      const msg = e instanceof LogAccessError
        ? e.message
        : `Cannot list Claude Code sessions under ${root} (${e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : 'error'}).`;
      void vscode.window.showErrorMessage(`Claude Agent Lens: ${msg}`);
      if (!board.size) board.showIdle('error', msg);
      return undefined;
    }
    tree.setSessions(sessions);
    if (!sessions.length) {
      void vscode.window.showInformationMessage(
        `Claude Agent Lens: no Claude Code sessions found. Looked for running sessions in ${path.join(root, 'sessions')} and in ${path.join(root, 'projects')} ` +
        `for sessions whose working directory is inside: ${roots.join(', ') || '(no folder open)'}. Start Claude Code (or set claudeAgentLens.claudeConfigDir) and try again.`,
      );
      return undefined;
    }
    const now = Date.now();
    type Item = vscode.QuickPickItem & { session?: PickerSession; follow?: true };
    const items: Item[] = [];
    if (withFollow && roots.length) {
      items.push({
        label: '$(sync) Track running sessions automatically',
        description: auto.enabled ? 'active' : '',
        detail: 'Tracks every Claude Code session running in this workspace, including ones started later',
        follow: true,
      });
    }
    for (const g of groupSessions(sessions, new Set(board.tracked().map((t) => t.id)))) {
      items.push({ label: g.label, kind: vscode.QuickPickItemKind.Separator });
      for (const s of g.sessions) {
        const open = s.sessionId === board.focus;
        const icon = open ? '$(eye)' : board.has(s.sessionId) ? '$(pinned)' : !s.running ? '$(history)' : s.running.status === 'busy' ? '$(circle-filled)' : '$(circle-outline)';
        items.push({
          label: `${icon} ${sessionLabel(s)}`,
          description: sessionDescription(s, now, open, board.has(s.sessionId)),
          detail: `${s.cwd ?? '(unknown cwd)'} · ${s.sessionId.slice(0, 8)}`,
          session: s,
        });
      }
    }
    const pick = await vscode.window.showQuickPick(items, {
      title: `Claude Agent Lens: ${title}`,
      placeHolder: 'Running sessions first, then recent sessions of this workspace',
      matchOnDescription: true,
      matchOnDetail: true,
    });
    return pick?.follow ? 'follow' : pick?.session;
  };

  const selectSession = async (): Promise<void> => {
    const pick = await pickSession('Select Live Session', true);
    if (!pick) return;
    if (pick === 'follow') {
      leaveMock();
      auto.start();
      void scan();
    } else {
      trackLive(pick, true);
    }
    panel.show();
  };

  const trackSession = async (): Promise<void> => {
    const pick = await pickSession('Track Session', false);
    if (!pick || pick === 'follow') return;
    trackLive(pick, false);
    panel.show();
  };

  // "Track again" from a pinned panel: a known session is tracked directly, an unknown one opens the picker.
  const trackAgain = async (id: string): Promise<void> => {
    const scenario = id.startsWith('mock:') ? id.slice('mock:'.length) : undefined;
    if (scenario !== undefined) {
      if (!liveBoard && board.track({ kind: 'mock', scenario })) return;
    } else {
      const s = lastSessions.find((x) => x.sessionId === id) ?? (await scan()).find((x) => x.sessionId === id);
      if (s) {
        trackLive(s, false);
        return;
      }
    }
    await trackSession();
  };

  const openMock = async (): Promise<void> => {
    type Item = vscode.QuickPickItem & { id: string };
    const items: Item[] = scenarios.map((s) => ({ label: s.label, description: s.id, detail: s.description, id: s.id }));
    items.push({
      label: 'Several sessions',
      description: SEVERAL_SESSIONS.join(', '),
      detail: 'Tracks three scenarios at once, each with its own replay, to try the board',
      id: SEVERAL,
    });
    const pick = await vscode.window.showQuickPick(items, {
      title: 'Claude Agent Lens: Open Mock Scenario',
      placeHolder: 'Synthetic scenario (no real logs, no Git, no Claude calls)',
      matchOnDescription: true,
    });
    if (!pick) return;
    auto.stop();
    restore = undefined;
    liveBoard = false;
    board.clear();
    for (const id of pick.id === SEVERAL ? SEVERAL_SESSIONS : [pick.id]) board.track({ kind: 'mock', scenario: id });
    panel.show();
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('claudeAgentLens.openDashboard', () => panel.show()),
    vscode.commands.registerCommand('claudeAgentLens.selectSession', selectSession),
    vscode.commands.registerCommand('claudeAgentLens.trackSession', trackSession),
    vscode.commands.registerCommand('claudeAgentLens.openMock', openMock),
    vscode.commands.registerCommand('claudeAgentLens.refresh', () => { board.refreshAll(); void scan(); }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration(CFG)) return;
      const s = settings();
      board.setOptions({ commitLimit: s.commitLimit, pollMs: s.pollMs });
      if (e.affectsConfiguration(`${CFG}.view`)) syncPrefs();
      if (e.affectsConfiguration(`${CFG}.autoFollow`)) syncPolling();
      if (e.affectsConfiguration(`${CFG}.claudeConfigDir`)) { headCache.clear(); void scan(); }
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      board.showIdle('no-session');
      syncPolling();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      const wasAuto = auto.enabled;
      auto.stop();
      matchRoots = undefined;
      if (wasAuto || !board.size) syncPolling();
      void scan();
    }),
  );
  syncPolling();
}

export function deactivate(): void {
  // Everything (board, live watchers, timers, panel, tree) is registered in context.subscriptions.
}
