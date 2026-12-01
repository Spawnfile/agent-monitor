// Sidebar agent tree (FR-01). Read-only view of the controller's ViewModel.
import * as vscode from 'vscode';
import type { AgentView, ViewModel } from '../shared/types';
import type { MonitorController } from '../monitor/controller';
import {
  UNRESOLVED_ID, agentCounts, agentDescription, agentKeyFromCommandArg, agentLabel, buildAgentTree, modeDescription, statusIcon,
  statusTooltip, treeItemId, type AgentTree,
} from '../monitor/treeModel';
import type { PickerSession } from '../claude/discovery';
import { groupSessions, sessionDescription, sessionIcon, sessionLabel, type SessionGroupId } from '../monitor/sessionList';

export type TreeNode =
  | { kind: 'agent'; agent: AgentView }
  | { kind: 'unresolved'; count: number }
  | { kind: 'info'; text: string }
  | { kind: 'header' }
  | { kind: 'group'; id: SessionGroupId; label: string; sessions: PickerSession[] }
  | { kind: 'session'; session: PickerSession };

/** Sidebar screen: the session list, or the agent tree of the open session. */
export type TreeScreen = 'sessions' | 'agents';

const md = (): vscode.MarkdownString => {
  const m = new vscode.MarkdownString('', false);
  m.isTrusted = false;
  m.supportHtml = false;
  return m;
};

function tooltip(a: AgentView): vscode.MarkdownString {
  const m = md();
  const line = (label: string, value: string | undefined): void => {
    if (!value) return;
    m.appendMarkdown(`**${label}:** `);
    m.appendText(value);
    m.appendMarkdown('  \n');
  };
  line('Agent', agentLabel(a));
  line('ID', a.agentId ?? '(lead transcript)');
  line('Type', a.agentType);
  line('Task', a.description);
  line('Model', a.model);
  line('Status', statusTooltip(a.status));
  line('Status evidence', a.statusEvidence || 'none');
  if (a.agentId !== null) line('Parent', a.parentResolved ? (a.parentKey ?? undefined) : 'unresolved (no launch record found)');
  line('Working dir', a.cwds.join(', '));
  line('Worktree', a.worktreePaths.join(', '));
  line('Last activity', a.lastTs);
  line('Tools', `${a.toolCount} call(s), ${a.errorCount} error(s)`);
  return m;
}

const SELECT_CMD = 'claudeAgentLens.tree.selectAgent';
const OPEN_SESSION_CMD = 'claudeAgentLens.tree.openSession';
const BACK_CMD = 'claudeAgentLens.back';

export class AgentTreeProvider implements vscode.TreeDataProvider<TreeNode>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<TreeNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private vm: ViewModel | undefined;
  private tree: AgentTree = buildAgentTree([]);
  private nodes = new Map<string, TreeNode>();
  private readonly group: TreeNode = { kind: 'unresolved', count: 0 };
  private readonly header: TreeNode = { kind: 'header' };
  private sessions: PickerSession[] = [];
  private sessionsLoaded = false;
  screen: TreeScreen = 'sessions';

  setSessions(list: PickerSession[]): void {
    this.sessions = list;
    this.sessionsLoaded = true;
    if (this.screen === 'sessions') this.changed.fire(undefined);
    else this.changed.fire(this.header); // running status in the header
  }

  get sessionList(): PickerSession[] { return this.sessions; }

  setScreen(screen: TreeScreen): void {
    if (this.screen === screen) return;
    this.screen = screen;
    this.changed.fire(undefined);
  }

  private get openId(): string | undefined {
    return this.vm?.mode === 'live' ? this.vm.session?.sessionId : undefined;
  }

  update(vm: ViewModel): void {
    this.vm = vm;
    this.tree = buildAgentTree(vm.agents);
    this.nodes = new Map(vm.agents.map((a) => [a.key, { kind: 'agent', agent: a } as TreeNode]));
    (this.group as { count: number }).count = this.tree.unresolved.length;
    this.changed.fire(undefined);
  }

  get model(): ViewModel | undefined { return this.vm; }

  nodeFor(agentKey: string): TreeNode | undefined {
    return this.nodes.get(agentKey);
  }

  getChildren(el?: TreeNode): TreeNode[] {
    const vm = this.vm;
    if (el?.kind === 'group') return el.sessions.map((s) => ({ kind: 'session', session: s }));
    if (this.screen === 'sessions') {
      if (el) return [];
      if (vm?.state === 'untrusted') return [];
      if (!this.sessions.length) return this.sessionsLoaded ? [] : [{ kind: 'info', text: 'Looking for Claude Code sessions…' }];
      return groupSessions(this.sessions).map((g) => ({ kind: 'group', id: g.id, label: g.label, sessions: g.sessions }));
    }
    if (!vm || vm.mode === 'none') return []; // welcome content (package.json viewsWelcome) is shown instead
    if (!el) {
      if (!vm.agents.length) return [this.header, { kind: 'info', text: vm.state === 'loading' ? 'Loading session…' : vm.message ?? 'No agents yet' }];
      const top: TreeNode[] = [this.header, ...this.tree.roots.map((a) => this.nodes.get(a.key)!)];
      if (this.tree.unresolved.length) top.push(this.group);
      return top;
    }
    if (el.kind === 'unresolved') return this.tree.unresolved.map((a) => this.nodes.get(a.key)!);
    if (el.kind === 'agent') return (this.tree.children.get(el.agent.key) ?? []).map((a) => this.nodes.get(a.key)!);
    return [];
  }

  getParent(el: TreeNode): TreeNode | undefined {
    if (el.kind !== 'agent') return undefined;
    const p = this.tree.parentOf.get(el.agent.key);
    if (!p) return undefined;
    if (p === UNRESOLVED_ID) return this.group;
    return this.nodes.get(p);
  }

  getTreeItem(el: TreeNode): vscode.TreeItem {
    if (el.kind === 'header') return this.headerItem();
    if (el.kind === 'group') {
      const it = new vscode.TreeItem(el.label, vscode.TreeItemCollapsibleState.Expanded);
      it.id = `__group__:${el.id}`;
      it.description = `${el.sessions.length}`;
      return it;
    }
    if (el.kind === 'session') return this.sessionItem(el.session);
    if (el.kind === 'info') {
      const it = new vscode.TreeItem(el.text, vscode.TreeItemCollapsibleState.None);
      it.id = '__info__';
      it.iconPath = new vscode.ThemeIcon('info');
      return it;
    }
    if (el.kind === 'unresolved') {
      const it = new vscode.TreeItem('Unresolved parent', vscode.TreeItemCollapsibleState.Expanded);
      it.id = UNRESOLVED_ID;
      it.description = `${el.count}`;
      it.iconPath = new vscode.ThemeIcon('warning');
      const m = md();
      m.appendText('Agents whose launching Agent call was not found in any loaded transcript. Their parent is unknown, so they are not shown under the lead agent.');
      it.tooltip = m;
      return it;
    }
    const a = el.agent;
    const hasKids = (this.tree.children.get(a.key)?.length ?? 0) > 0;
    const it = new vscode.TreeItem(agentLabel(a), hasKids ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
    it.id = treeItemId(a.key, hasKids);
    // Only an explicit click / Enter selects an agent. TreeView selection changes caused by refreshes are ignored.
    it.command = { command: SELECT_CMD, title: 'Show agent in dashboard', arguments: [a.key] };
    it.description = agentDescription(a);
    it.iconPath = new vscode.ThemeIcon(statusIcon(a));
    it.tooltip = tooltip(a);
    it.accessibilityInformation = { label: `${agentLabel(a)}, ${agentDescription(a)}` };
    it.contextValue = 'agent';
    return it;
  }

  private headerItem(): vscode.TreeItem {
    const vm = this.vm;
    const it = new vscode.TreeItem('', vscode.TreeItemCollapsibleState.None);
    it.id = '__header__';
    it.command = { command: BACK_CMD, title: 'Back to sessions' };
    const m = md();
    if (vm?.mode === 'mock') {
      it.label = modeDescription(vm) ?? 'Mock';
      it.iconPath = new vscode.ThemeIcon('beaker');
      m.appendText('Mock Mode (synthetic data). Click to go back to the session list.');
    } else {
      const s = vm?.session;
      const running = s ? this.sessions.find((x) => x.sessionId === s.sessionId)?.running : undefined;
      it.label = s ? sessionLabel(s) : 'Session';
      it.description = [running?.status ?? (s ? 'not running' : ''), running?.name].filter(Boolean).join(' · ');
      it.iconPath = new vscode.ThemeIcon('arrow-left');
      if (s) {
        m.appendMarkdown('**Open session:** ');
        m.appendText(sessionLabel(s));
        m.appendMarkdown('  \n**Working dir:** ');
        m.appendText(s.cwd ?? '(unknown)');
        m.appendMarkdown('  \n**ID:** ');
        m.appendText(s.sessionId);
        m.appendMarkdown('  \n');
      }
      m.appendText('Click to go back to the session list.');
    }
    it.tooltip = m;
    it.contextValue = 'sessionHeader';
    return it;
  }

  private sessionItem(s: PickerSession): vscode.TreeItem {
    const open = s.sessionId === this.openId;
    const it = new vscode.TreeItem(sessionLabel(s), vscode.TreeItemCollapsibleState.None);
    it.id = `__session__:${s.sessionId}`;
    it.description = sessionDescription(s, Date.now(), open);
    const ic = sessionIcon(s, open);
    it.iconPath = new vscode.ThemeIcon(ic.icon, ic.color ? new vscode.ThemeColor(ic.color) : undefined);
    it.command = { command: OPEN_SESSION_CMD, title: 'Open session', arguments: [s.sessionId] };
    const m = md();
    const line = (label: string, value: string | undefined): void => {
      if (!value) return;
      m.appendMarkdown(`**${label}:** `);
      m.appendText(value);
      m.appendMarkdown('  \n');
    };
    line('Session', sessionLabel(s));
    line('Name', s.running?.name);
    line('Status', s.running ? s.running.status ?? 'running' : 'not running');
    line('Working dir', s.cwd);
    line('ID', s.sessionId);
    it.tooltip = m;
    it.contextValue = s.running ? 'session.running' : 'session';
    it.accessibilityInformation = { label: `${sessionLabel(s)}, ${it.description}` };
    return it;
  }

  dispose(): void {
    this.changed.dispose();
  }
}

export interface AgentTreeHandle extends vscode.Disposable {
  setSessions(list: PickerSession[]): void;
  setScreen(screen: TreeScreen): void;
  readonly screen: TreeScreen;
}

/** Wires the provider + TreeView to the controller: model updates, badge/description, selection sync. */
export function registerAgentTree(controller: MonitorController, onOpenSession: (s: PickerSession) => void): AgentTreeHandle {
  const provider = new AgentTreeProvider();
  const view = vscode.window.createTreeView('claudeAgentLens.agents', { treeDataProvider: provider, showCollapseAll: true });

  const setScreen = (screen: TreeScreen): void => {
    provider.setScreen(screen);
    view.title = screen === 'sessions' ? 'Sessions' : 'Agents';
    void vscode.commands.executeCommand('setContext', 'claudeAgentLens.screen', screen);
    view.description = screen === 'agents' ? modeDescription(controller.getModel()) : undefined;
  };

  let lastMode = controller.currentMode;
  let lastSession: string | undefined;
  const apply = (vm: ViewModel): void => {
    provider.update(vm);
    // A newly opened source (manual pick, auto-follow, mock) shows its agents; closing it shows the list.
    const sid = vm.mode === 'live' ? vm.session?.sessionId : vm.mode === 'mock' ? `mock:${vm.replay?.scenario ?? ''}` : undefined;
    if (vm.mode !== lastMode || sid !== lastSession) {
      if (vm.mode === 'none') setScreen('sessions');
      else if (provider.screen === 'sessions' && sid !== undefined) setScreen('agents');
      lastMode = vm.mode;
      lastSession = sid;
    }
    view.description = provider.screen === 'agents' ? modeDescription(vm) : undefined;
    const c = agentCounts(vm);
    view.badge = c.open > 0
      ? { value: c.open, tooltip: `${c.open} of ${c.subagents} subagent(s) without completion evidence (running or unknown)` }
      : undefined;
    view.message = vm.state === 'untrusted'
      ? 'Live monitoring is disabled in untrusted workspaces. Mock Mode still works.'
      : vm.mode === 'none' && vm.state === 'error' ? vm.message : undefined;
  };

  const subs: vscode.Disposable[] = [provider, view];
  subs.push({ dispose: controller.onModel(apply) });
  setScreen('sessions');
  apply(controller.getModel());

  subs.push(vscode.commands.registerCommand(BACK_CMD, () => setScreen('sessions')));
  subs.push(vscode.commands.registerCommand('claudeAgentLens.showAgents', () => {
    if (controller.currentMode !== 'none') setScreen('agents');
  }));
  // Internal: click on a session row. The open session just switches the screen; another one is opened.
  subs.push(vscode.commands.registerCommand(OPEN_SESSION_CMD, (arg: unknown) => {
    if (typeof arg !== 'string') return;
    const s = provider.sessionList.find((x) => x.sessionId === arg);
    if (!s) return;
    if (controller.currentMode === 'live' && controller.getModel().session?.sessionId === arg) setScreen('agents');
    else onOpenSession(s);
  }));

  // Internal command (not contributed, so not in the palette). Fired only by user clicks / Enter on a node.
  subs.push(vscode.commands.registerCommand(SELECT_CMD, (arg: unknown) => {
    const key = agentKeyFromCommandArg(arg, provider.model);
    if (key) controller.select(key);
  }));
  subs.push({
    dispose: controller.onSelect((key) => {
      if (!key || !view.visible) return;
      const n = provider.nodeFor(key);
      if (!n) return;
      Promise.resolve(view.reveal(n, { select: true, focus: false, expand: false })).catch(() => undefined);
    }),
  });
  const disposable = vscode.Disposable.from(...subs);
  return {
    dispose: () => disposable.dispose(),
    setSessions: (list) => provider.setSessions(list),
    setScreen,
    get screen() { return provider.screen; },
  };
}
