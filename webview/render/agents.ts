// Agent hierarchy tree + selected agent / session details.
// First glance per agent: status (icon + word), who, where (branch), what now (latest activity).
import type { AgentView } from '../../src/shared/types';
import { h, icon, cls, fmtTime, fmtDateTime, midText } from './dom';
import { type Ctx, agentName, agentLabel, shortAgentId, statusTag, toolStateTag, sectionHead, emptyNote } from './ctx';
import { wtPill } from './glance';
import { agentGlance, agentGlanceText } from '../../src/shared/glance';

function byFirstTs(a: AgentView, b: AgentView): number {
  return (a.firstTs ?? '').localeCompare(b.firstTs ?? '') || a.key.localeCompare(b.key);
}

/** Agents tied to the selected worktree (for highlighting). */
function worktreeAgents(ctx: Ctx): Set<string> {
  const wt = ctx.model.git.worktrees.find((w) => w.path === ctx.ui.selectedWorktree);
  return new Set(wt?.agentKeys ?? []);
}

export function branchOf(ctx: Ctx, path: string): string {
  const wt = ctx.model.git.worktrees.find((w) => w.path === path);
  if (!wt) return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  return wt.detached ? 'detached' : wt.branch ?? 'no branch';
}

export function renderAgentTree(ctx: Ctx): HTMLElement {
  const { agents } = ctx.model;
  const keys = new Set(agents.map((a) => a.key));
  const children = new Map<string | null, AgentView[]>();
  for (const a of agents) {
    const parent = a.parentKey && keys.has(a.parentKey) && a.parentKey !== a.key ? a.parentKey : null;
    const list = children.get(parent) ?? [];
    list.push(a);
    children.set(parent, list);
  }
  for (const l of children.values()) l.sort((x, y) => (x.agentId === null ? -1 : y.agentId === null ? 1 : byFirstTs(x, y)));

  const latest = ctx.store.latestByAgent;
  const collapsed = new Set(ctx.ui.collapsed);
  const related = worktreeAgents(ctx);
  const tree = h('ul', { class: 'tree', role: 'tree', 'aria-label': 'Agent hierarchy', 'data-rove': 'tree' });

  const visited = new Set<string>();
  const renderNode = (a: AgentView, depth: number): HTMLElement => {
    visited.add(a.key);
    const kids = (children.get(a.key) ?? []).filter((k) => !visited.has(k.key));
    const isCollapsed = collapsed.has(a.key);
    const selected = ctx.ui.selectedAgent === a.key;
    const orphan = a.agentId !== null && (!a.parentKey || !keys.has(a.parentKey));
    const unresolved = a.agentId !== null && (!a.parentResolved || orphan);
    const explain = orphan
      ? 'This agent\'s parent couldn\'t be found in the logs, so it is shown at the top level.'
      : !a.parentResolved
        ? `This agent's parent couldn't be confirmed from the logs. Placed under ${agentLabel(ctx, a.parentKey ?? '')} as the likely parent.`
        : null;

    const toggle = kids.length
      ? h('button', {
          type: 'button',
          class: 'tree-toggle',
          tabindex: -1,
          'aria-label': `${isCollapsed ? 'Expand' : 'Collapse'} ${agentName(a)}`,
          'aria-expanded': isCollapsed ? 'false' : 'true',
          'data-focus': `toggle:${a.key}`,
          onclick: () => toggleCollapsed(ctx, a.key),
        }, icon(isCollapsed ? 'chevron-right' : 'chevron-down'))
      : h('span', { class: 'tree-toggle-spacer', 'aria-hidden': 'true' });

    const now = latest.get(a.key);
    const nowLine = now
      ? h('span', { class: 'tree-now' },
          now.state && now.state !== 'ok' ? toolStateTag(now.state) : null,
          h('span', { class: 'tree-now-tool' }, now.tool ?? 'Tool'),
          midText(now.summary, { tail: 14, cls: 'tree-now-text' }))
      : a.description ? h('span', { class: 'tree-now' }, midText(a.description, { tail: 14, cls: 'tree-now-text' })) : null;

    const select = h('button', {
      type: 'button',
      class: cls('tree-select', selected && 'is-selected', related.has(a.key) && 'is-related'),
      'aria-pressed': selected ? 'true' : 'false',
      'data-focus': `agent:${a.key}`,
      'data-agent': a.key,
      'data-rove-item': '',
      title: a.description ? `Task: ${a.description}` : null,
      onclick: () => ctx.selectAgent(selected ? null : a.key),
    },
    h('span', { class: 'tree-line1' },
      statusTag(a.status),
      h('span', { class: 'agent-name' }, agentName(a)),
      a.agentId ? h('span', { class: 'agent-id mono' }, shortAgentId(a.agentId)) : null,
      a.worktreePaths.map((p) => wtPill(ctx, p)),
      h('span', { class: 'tree-meta' },
        a.errorCount ? h('span', { class: 'err-count' }, `${a.errorCount} error${a.errorCount === 1 ? '' : 's'}`) : null,
        a.lastTs ? h('span', { class: 'tree-time', title: `Last activity ${fmtDateTime(a.lastTs)}` }, fmtTime(a.lastTs)) : null)),
    nowLine,
    explain ? h('span', { class: 'tree-unresolved' }, icon('warning'), explain) : null);

    const li = h('li', {
      role: 'treeitem',
      class: cls('tree-item', unresolved && 'is-unresolved'),
      'aria-level': depth + 1,
      'aria-selected': selected ? 'true' : 'false',
      'aria-expanded': kids.length ? (isCollapsed ? 'false' : 'true') : null,
      'data-key': a.key,
    }, h('div', { class: 'tree-row' }, toggle, select));
    if (kids.length && !isCollapsed) {
      li.appendChild(h('ul', { role: 'group', class: 'tree-group' }, kids.map((k) => renderNode(k, depth + 1))));
    }
    return li;
  };

  // Reachability is computed independently of collapse state, so collapsed descendants are not
  // mistaken for orphans; agents caught in parent cycles are still shown at the top level.
  const reachable = new Set<string>();
  const walk = (key: string): void => {
    if (reachable.has(key)) return;
    reachable.add(key);
    for (const c of children.get(key) ?? []) walk(c.key);
  };
  for (const a of children.get(null) ?? []) walk(a.key);
  for (const a of children.get(null) ?? []) tree.appendChild(renderNode(a, 0));
  for (const a of agents) if (!reachable.has(a.key) && !visited.has(a.key)) { walk(a.key); tree.appendChild(renderNode(a, 0)); }

  const all = h('button', {
    type: 'button',
    class: cls('tree-all', ctx.ui.selectedAgent === null && 'is-selected'),
    'aria-pressed': ctx.ui.selectedAgent === null ? 'true' : 'false',
    'data-focus': 'agent:*',
    'data-rove-item': '',
    onclick: () => ctx.selectAgent(null),
  }, `All agents (${agents.length})`);

  return h('section', { class: 'panel panel-agents', 'aria-label': 'Agents' },
    sectionHead('Agents', agents.length ? h('span', { class: 'section-meta' }, agentGlanceText(agentGlance(agents))) : null),
    h('div', { class: 'tree-scroll', 'data-scroll': 'tree', 'data-rove': 'tree' },
      agents.length ? [h('div', { class: 'tree-all-row' }, all), tree] : emptyNote('No agents yet', 'Agents appear here as soon as the session log mentions them.')));
}

export function toggleCollapsed(ctx: Ctx, key: string, force?: boolean): void {
  const next = new Set(ctx.ui.collapsed);
  const collapse = force ?? !next.has(key);
  if (collapse) next.add(key); else next.delete(key);
  ctx.update({ collapsed: [...next] });
}

function row(label: string, value: Node | string | null | undefined | (Node | string)[]): HTMLElement[] {
  if (value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) return [];
  return [h('dt', null, label), h('dd', null, value)];
}

export function renderDetails(ctx: Ctx): HTMLElement {
  const a = ctx.ui.selectedAgent ? ctx.agents.get(ctx.ui.selectedAgent) : undefined;
  if (!a) {
    // Progressive disclosure: session diagnostics stay folded away until asked for.
    const m = ctx.model;
    const d = m.diagnostics;
    const ignored = Object.entries(d.ignoredTypes).map(([k, v]) => `${k} (${v})`).join(', ');
    const info = h('details', { class: 'disclosure', open: ctx.ui.sessionInfoOpen },
        h('summary', { 'data-focus': 'session-info' }, 'Session info'),
        h('dl', { class: 'kv' },
          row('Session ID', m.session ? h('span', { class: 'mono sel' }, m.session.sessionId) : 'none'),
          row('Folder', m.session?.cwd ? midText(m.session.cwd, { cls: 'mono sel' }) : null),
          row('Log lines', `${d.records} read, ${d.malformed} unreadable, ${d.duplicates} duplicates`),
          row('Skipped types', ignored || null)));
    info.addEventListener('toggle', () => { if (info.open !== ctx.ui.sessionInfoOpen) ctx.update({ sessionInfoOpen: info.open }); });
    return h('section', { class: 'panel panel-details', 'aria-label': 'Session info' }, info);
  }
  const parent = a.parentKey ? ctx.agents.get(a.parentKey) : undefined;
  const details = h('details', { class: 'disclosure', open: ctx.ui.detailsOpen },
    h('summary', { 'data-focus': 'agent-details' }, `More about ${agentLabel(ctx, a.key)}: task, status evidence, parent, folders`),
    h('dl', { class: 'kv' },
      row('Task', a.description ? h('span', { class: 'sel task' }, a.description) : h('span', { class: 'muted' }, 'No task description in the logs')),
      row('Status', h('span', { class: 'status-line' }, statusTag(a.status), h('span', { class: 'evidence' }, a.statusEvidence))),
      row('Agent', h('span', null, a.agentType ?? (a.agentId ? 'type not recorded' : 'Lead (main transcript)'), a.agentId ? h('span', { class: 'mono sel muted' }, `  ${a.agentId}`) : null)),
      row('Parent', a.agentId === null ? null : parent
        ? h('span', null,
            h('button', { type: 'button', class: 'btn btn-link', 'data-focus': `parent-agent:${parent.key}`, onclick: () => ctx.selectAgent(parent.key) }, agentLabel(ctx, parent.key)),
            a.parentResolved ? null : h('span', { class: 'kv-warn' }, ' (likely; not confirmed by a launch record)'))
        : h('span', { class: 'kv-warn' }, 'Not found in this session')),
      row('Where', a.worktreePaths.length
        ? h('ul', { class: 'kv-list' }, a.worktreePaths.map((p) => h('li', { class: 'where' }, wtPill(ctx, p), midText(p, { cls: 'mono sel' }))))
        : a.cwds.length ? h('ul', { class: 'kv-list' }, a.cwds.map((c) => h('li', null, midText(c, { cls: 'mono sel' })))) : null),
      row('Model', a.model)));
  details.addEventListener('toggle', () => { if (details.open !== ctx.ui.detailsOpen) ctx.update({ detailsOpen: details.open }); });
  return h('section', { class: 'panel panel-details', 'aria-label': `Details for ${agentName(a)}` }, details);
}
