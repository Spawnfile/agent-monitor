// Claude Agent Lens — extension entry point. Read-only: no network, no child processes except the Git collector.
import * as vscode from 'vscode';
import * as path from 'node:path';
import { MonitorController, type ControllerDeps } from './monitor/controller';
import { registerAgentTree } from './ui/tree';
import { DashboardPanel } from './ui/panel';
import { LiveSource } from './claude/live';
import { LogAccessError, claudeRoot, listPickerSessions, type HeadCache, type PickerSession } from './claude/discovery';
import { groupSessions, sessionDescription, sessionLabel } from './monitor/sessionList';
import { AutoFollow } from './monitor/autoFollow';
import { collectGit, commitDetail } from './git/collector';
import { scenarios } from './mock/scenarios';
import type { SessionInfo } from './shared/types';

const CFG = 'claudeAgentLens';
const SESSION_POLL_MS = 3000;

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

const realDeps: ControllerDeps = {
  createLiveSource: (root, session, onOps, pollMs, onError) => new LiveSource(root, session, onOps, pollMs, onError),
  collectGit: (cwd, limit) => collectGit(cwd, limit),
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
  const controller = new MonitorController(realDeps, { commitLimit: initial.commitLimit, pollMs: initial.pollMs });
  if (!vscode.workspace.isTrusted) controller.showIdle('untrusted');

  const panel = new DashboardPanel(context.extensionUri, controller);
  const rootDir = (): string => claudeRoot(settings().claudeConfigDir);

  // Opens a live session. Its cwd may lie outside the workspace (a running session from another folder);
  // Git then follows the session cwd.
  let liveId: string | undefined;
  const openSession = (s: SessionInfo): void => {
    liveId = s.sessionId;
    controller.openLive(s, rootDir(), workspaceRoots());
  };

  // Auto-follow: attach to the newest workspace session and switch to sessions started later.
  const auto = new AutoFollow({
    open: openSession,
    currentId: () => (controller.currentMode === 'live' ? liveId : undefined),
  });
  const manualOpen = (s: SessionInfo): void => {
    auto.stop(); // a manual pick pins this session
    openSession(s);
  };

  const tree = registerAgentTree(controller, manualOpen);
  context.subscriptions.push(
    { dispose: () => controller.dispose() }, // stops live tailing, git timers and replay
    panel,
    tree,
    auto,
  );

  // One poller feeds the sidebar session list (running + recent) and auto-follow.
  const headCache: HeadCache = new Map();
  let lastSessions: PickerSession[] = [];
  let scanning = false;
  const scan = async (): Promise<PickerSession[]> => {
    if (!vscode.workspace.isTrusted) return [];
    if (scanning) return lastSessions;
    scanning = true;
    try {
      lastSessions = await listPickerSessions(rootDir(), workspaceRoots(), headCache);
      tree.setSessions(lastSessions);
      auto.consider(lastSessions.filter((s) => s.inWorkspace));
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
    controller.showIdle('untrusted');
    const pick = await vscode.window.showWarningMessage(
      'Claude Agent Lens: live monitoring reads local Claude Code logs and is disabled in untrusted workspaces. Mock Mode still works.',
      'Open Mock Scenario', 'Manage Workspace Trust',
    );
    if (pick === 'Open Mock Scenario') await vscode.commands.executeCommand('claudeAgentLens.openMock');
    else if (pick === 'Manage Workspace Trust') await vscode.commands.executeCommand('workbench.trust.manage');
  };

  const selectSession = async (): Promise<void> => {
    if (!vscode.workspace.isTrusted) return showUntrusted();
    const root = rootDir();
    const roots = workspaceRoots();
    let sessions: PickerSession[];
    try {
      sessions = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: 'Claude Agent Lens: looking for sessions' },
        () => listPickerSessions(root, roots, headCache),
      );
    } catch (e) {
      // Never surface log contents: LogAccessError names only the path and error code.
      const msg = e instanceof LogAccessError
        ? e.message
        : `Cannot list Claude Code sessions under ${root} (${e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : 'error'}).`;
      void vscode.window.showErrorMessage(`Claude Agent Lens: ${msg}`);
      if (controller.currentMode === 'none') controller.showIdle('error', msg);
      return;
    }
    tree.setSessions(sessions);
    if (!sessions.length) {
      void vscode.window.showInformationMessage(
        `Claude Agent Lens: no Claude Code sessions found. Looked for running sessions in ${path.join(root, 'sessions')} and in ${path.join(root, 'projects')} ` +
        `for sessions whose working directory is inside: ${roots.join(', ') || '(no folder open)'}. Start Claude Code (or set claudeAgentLens.claudeConfigDir) and try again.`,
      );
      return;
    }
    const now = Date.now();
    const openId = controller.currentMode === 'live' ? liveId : undefined;
    type Item = vscode.QuickPickItem & { session?: PickerSession; follow?: true };
    const items: Item[] = [];
    if (roots.length) {
      items.push({
        label: '$(sync) Follow newest session automatically',
        description: auto.enabled ? 'active' : '',
        detail: 'Shows the most recent session of this workspace and switches when a new Claude Code session starts',
        follow: true,
      });
    }
    for (const g of groupSessions(sessions)) {
      items.push({ label: g.label, kind: vscode.QuickPickItemKind.Separator });
      for (const s of g.sessions) {
        const open = s.sessionId === openId;
        const icon = open ? '$(eye)' : !s.running ? '$(history)' : s.running.status === 'busy' ? '$(circle-filled)' : '$(circle-outline)';
        items.push({
          label: `${icon} ${sessionLabel(s)}`,
          description: sessionDescription(s, now, open),
          detail: `${s.cwd ?? '(unknown cwd)'} · ${s.sessionId.slice(0, 8)}`,
          session: s,
        });
      }
    }
    const pick = await vscode.window.showQuickPick(items, {
      title: 'Claude Agent Lens: Select Live Session',
      placeHolder: 'Running sessions first, then recent sessions of this workspace',
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!pick) return;
    if (pick.follow) {
      auto.stop();
      if (controller.currentMode === 'mock') controller.showIdle('no-session');
      auto.start();
      auto.consider(sessions.filter((s) => s.inWorkspace));
      panel.show();
      return;
    }
    if (!pick.session) return;
    manualOpen(pick.session);
    panel.show();
  };

  const openMock = async (): Promise<void> => {
    type Item = vscode.QuickPickItem & { id: string };
    const items: Item[] = scenarios.map((s) => ({ label: s.label, description: s.id, detail: s.description, id: s.id }));
    const pick = await vscode.window.showQuickPick(items, {
      title: 'Claude Agent Lens: Open Mock Scenario',
      placeHolder: 'Synthetic scenario (no real logs, no Git, no Claude calls)',
      matchOnDescription: true,
    });
    if (!pick) return;
    auto.stop();
    controller.openMock(pick.id, { autoplay: true });
    panel.show();
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('claudeAgentLens.openDashboard', () => panel.show()),
    vscode.commands.registerCommand('claudeAgentLens.selectSession', selectSession),
    vscode.commands.registerCommand('claudeAgentLens.openMock', openMock),
    vscode.commands.registerCommand('claudeAgentLens.refresh', () => { controller.refresh(); void scan(); }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration(CFG)) return;
      const s = settings();
      controller.setOptions({ commitLimit: s.commitLimit, pollMs: s.pollMs });
      if (e.affectsConfiguration(`${CFG}.autoFollow`)) syncPolling();
      if (e.affectsConfiguration(`${CFG}.claudeConfigDir`)) { headCache.clear(); void scan(); }
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      if (controller.currentMode === 'none') controller.showIdle('no-session');
      syncPolling();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      const wasAuto = auto.enabled;
      auto.stop(); // resets known sessions for the new roots
      if (wasAuto || controller.currentMode === 'none') syncPolling(); // a manual pick stays pinned
      void scan();
    }),
  );
  syncPolling();
}

export function deactivate(): void {
  // Everything (controller, live watchers, timers, panel, tree) is registered in context.subscriptions.
}
