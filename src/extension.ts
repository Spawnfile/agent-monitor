// Claude Agent Lens — extension entry point. Read-only: no network, no child processes except the Git collector.
import * as vscode from 'vscode';
import * as path from 'node:path';
import { MonitorController, type ControllerDeps } from './monitor/controller';
import { registerAgentTree } from './ui/tree';
import { DashboardPanel } from './ui/panel';
import { LiveSource } from './claude/live';
import { LogAccessError, claudeRoot, listSessions } from './claude/discovery';
import { collectGit, commitDetail } from './git/collector';
import { scenarios } from './mock/scenarios';
import type { SessionInfo } from './shared/types';

const CFG = 'claudeAgentLens';

function settings(): { claudeConfigDir: string; commitLimit: number; pollMs: number } {
  const c = vscode.workspace.getConfiguration(CFG);
  const num = (v: unknown, def: number, min: number, max: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.floor(v))) : def;
  return {
    claudeConfigDir: String(c.get('claudeConfigDir') ?? ''),
    commitLimit: num(c.get('commitLimit'), 100, 10, 2000),
    pollMs: num(c.get('pollIntervalMs'), 1500, 500, 600_000),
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

export function relativeTime(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

function workspaceRoots(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);
}

export function activate(context: vscode.ExtensionContext): void {
  const initial = settings();
  const controller = new MonitorController(realDeps, { commitLimit: initial.commitLimit, pollMs: initial.pollMs });
  if (!vscode.workspace.isTrusted) controller.showIdle('untrusted');

  const panel = new DashboardPanel(context.extensionUri, controller);
  context.subscriptions.push(
    { dispose: () => controller.dispose() }, // stops live tailing, git timers and replay
    panel,
    registerAgentTree(controller),
  );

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
    const roots = workspaceRoots();
    if (!roots.length) {
      void vscode.window.showInformationMessage('Claude Agent Lens: open the folder (Git repository) you run Claude Code in, then select a session. Mock Mode works without a folder.');
      return;
    }
    const root = claudeRoot(settings().claudeConfigDir);
    let sessions: SessionInfo[];
    try {
      sessions = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: 'Claude Agent Lens: looking for sessions' },
        () => listSessions(root, roots),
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
    if (!sessions.length) {
      void vscode.window.showInformationMessage(
        `Claude Agent Lens: no Claude Code sessions found. Looked in ${path.join(root, 'projects')} ` +
        `for sessions whose working directory is inside: ${roots.join(', ')}. Start Claude Code in this folder (or set claudeAgentLens.claudeConfigDir) and try again.`,
      );
      return;
    }
    const now = Date.now();
    type Item = vscode.QuickPickItem & { session: SessionInfo };
    const items: Item[] = sessions.map((s) => ({
      label: s.title ?? `Session ${s.sessionId.slice(0, 8)}`,
      description: relativeTime(s.mtimeMs, now),
      detail: `${s.cwd ?? '(unknown cwd)'} · ${s.sessionId.slice(0, 8)}`,
      session: s,
    }));
    const pick = await vscode.window.showQuickPick(items, {
      title: 'Claude Agent Lens: Select Live Session',
      placeHolder: 'Claude Code sessions for this workspace (most recent first)',
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!pick) return;
    controller.openLive(pick.session, root, roots);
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
    controller.openMock(pick.id, { autoplay: true });
    panel.show();
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('claudeAgentLens.openDashboard', () => panel.show()),
    vscode.commands.registerCommand('claudeAgentLens.selectSession', selectSession),
    vscode.commands.registerCommand('claudeAgentLens.openMock', openMock),
    vscode.commands.registerCommand('claudeAgentLens.refresh', () => controller.refresh()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration(CFG)) return;
      const s = settings();
      controller.setOptions({ commitLimit: s.commitLimit, pollMs: s.pollMs });
      // claudeConfigDir applies to the next "Select Live Session".
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      if (controller.currentMode === 'none') controller.showIdle('no-session');
    }),
  );
}

export function deactivate(): void {
  // Everything (controller, live watchers, timers, panel, tree) is registered in context.subscriptions.
}
