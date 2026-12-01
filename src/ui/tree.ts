// Sidebar agent tree (FR-01). Read-only view of the controller's ViewModel.
import * as vscode from 'vscode';
import type { AgentView, ViewModel } from '../shared/types';
import type { MonitorController } from '../monitor/controller';
import {
  UNRESOLVED_ID, agentCounts, agentDescription, agentKeyFromCommandArg, agentLabel, buildAgentTree, modeDescription, statusIcon,
  statusTooltip, treeItemId, type AgentTree,
} from '../monitor/treeModel';

export type TreeNode =
  | { kind: 'agent'; agent: AgentView }
  | { kind: 'unresolved'; count: number }
  | { kind: 'info'; text: string };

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

export class AgentTreeProvider implements vscode.TreeDataProvider<TreeNode>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<TreeNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private vm: ViewModel | undefined;
  private tree: AgentTree = buildAgentTree([]);
  private nodes = new Map<string, TreeNode>();
  private readonly group: TreeNode = { kind: 'unresolved', count: 0 };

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
    if (!vm || vm.mode === 'none') return []; // welcome content (package.json viewsWelcome) is shown instead
    if (!el) {
      if (!vm.agents.length) return [{ kind: 'info', text: vm.state === 'loading' ? 'Loading session…' : vm.message ?? 'No agents yet' }];
      const top: TreeNode[] = this.tree.roots.map((a) => this.nodes.get(a.key)!);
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

  dispose(): void {
    this.changed.dispose();
  }
}

/** Wires the provider + TreeView to the controller: model updates, badge/description, selection sync. */
export function registerAgentTree(controller: MonitorController): vscode.Disposable {
  const provider = new AgentTreeProvider();
  const view = vscode.window.createTreeView('claudeAgentLens.agents', { treeDataProvider: provider, showCollapseAll: true });

  const apply = (vm: ViewModel): void => {
    provider.update(vm);
    view.description = modeDescription(vm);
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
  apply(controller.getModel());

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
  return vscode.Disposable.from(...subs);
}
