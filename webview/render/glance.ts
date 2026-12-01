// "At a glance": one strip under the top bar (state of the whole session), a colour-coded worktree pill used
// everywhere a worktree is named, and the "worktrees affected" strip above the commit graph.
import type { AgentView } from '../../src/shared/types';
import { agentGlance, agentGlanceText, plural, worktreeColor, worktreeGlance, worktreeName, type WorktreeGlance } from '../../src/shared/glance';
import { h, icon, cls, shortSha, fmtTime, midText } from './dom';
import { type Ctx, agentLabel, agentName } from './ctx';

/** Readable, colour-coded worktree name. Falls back to the folder name for paths Git did not report. */
export function wtPill(ctx: Ctx, path: string, opts: { compact?: boolean } = {}): HTMLElement {
  const wts = ctx.model.git.worktrees;
  const w = wts.find((x) => x.path === path);
  const name = w ? worktreeName(w) : path.split(/[\\/]+/).filter(Boolean).pop() ?? path;
  const color = w ? worktreeColor(path, wts) : 0;
  const kind = w ? (w.isMain ? 'main worktree' : 'linked worktree') : 'folder';
  return h('span', {
    class: cls('wt-pill', `wt-c${color}`, w?.isMain && 'wt-pill-main', opts.compact && 'wt-pill-compact'),
    title: `${kind}: ${w?.branch ?? name}\n${path}`,
  }, icon('branch'), h('span', { class: 'wt-pill-text' }, name));
}

function card(label: string, value: Node | string, sub?: Node | string | null, onclick?: () => void, focus?: string): HTMLElement {
  const body = [h('span', { class: 'glance-label' }, label), h('span', { class: 'glance-value' }, value), sub ? h('span', { class: 'glance-sub' }, sub) : null];
  return onclick
    ? h('button', { type: 'button', class: 'glance-card is-action', onclick, 'data-focus': focus ?? null }, body)
    : h('div', { class: 'glance-card' }, body);
}

/** What the unfinished agents are doing right now (latest activity each), newest first. */
function nowItems(ctx: Ctx): { agent: AgentView; text: string; tool?: string }[] {
  const out: { agent: AgentView; text: string; tool?: string; ts: string }[] = [];
  for (const a of ctx.model.agents) {
    if (a.status !== 'unknown') continue;
    const act = ctx.store.latestByAgent.get(a.key);
    const item: { agent: AgentView; text: string; tool?: string; ts: string } = { agent: a, text: act?.summary ?? a.description ?? '', ts: act?.ts ?? a.lastTs ?? '' };
    if (act?.tool) item.tool = act.tool;
    out.push(item);
  }
  return out.sort((x, y) => y.ts.localeCompare(x.ts));
}

export function renderGlance(ctx: Ctx): HTMLElement {
  const m = ctx.model;
  const ag = agentGlance(m.agents);
  const git = m.git;
  const wg = git.state === 'ok' ? worktreeGlance(git) : [];
  const linked = wg.filter((w) => !w.isMain);
  const aheadTotal = linked.reduce((n, w) => n + w.ahead.length, 0);
  const latest = git.state === 'ok' ? git.commits[0] : undefined;
  const now = nowItems(ctx);

  const agentsCard = card('Agents', agentGlanceText(ag),
    `${plural(ag.toolCalls, 'tool call')}${ag.errors ? ` · ${plural(ag.errors, 'error')}` : ''}`);

  const nowCard = h('div', { class: 'glance-card glance-now' },
    h('span', { class: 'glance-label' }, 'Doing now'),
    now.length
      ? h('ul', { class: 'glance-now-list' }, now.slice(0, 3).map((n) => h('li', null,
          h('button', { type: 'button', class: 'btn btn-link glance-agent', 'data-focus': `glance-agent:${n.agent.key}`, onclick: () => ctx.selectAgent(n.agent.key) }, agentName(n.agent)),
          n.agent.worktreePaths[0] ? wtPill(ctx, n.agent.worktreePaths[0], { compact: true }) : null,
          n.tool ? h('span', { class: 'glance-tool' }, n.tool) : null,
          midText(n.text, { tail: 14, cls: 'glance-now-text' }))),
          now.length > 3 ? h('li', { class: 'muted' }, `+${now.length - 3} more`) : null)
      : h('span', { class: 'glance-value muted' }, ag.total ? 'Every agent has an end record' : 'Nothing yet'));

  const wtCard = git.state === 'ok'
    ? card('Worktrees', `${plural(git.worktrees.length, 'worktree')}`,
        linked.length ? `${aheadTotal} commit${aheadTotal === 1 ? '' : 's'} ahead of main in ${plural(linked.filter((w) => w.ahead.length).length, 'worktree')}` : 'only the main worktree')
    : card('Worktrees', h('span', { class: 'muted' }, 'no Git data'));

  const commitCard = latest
    ? card('Latest commit', h('span', { class: 'glance-commit' }, h('span', { class: 'mono' }, shortSha(latest.sha)), ' ', midText(latest.subject, { tail: 10 })),
        h('span', { class: 'glance-commit-sub' },
          latest.authorTs ? `${fmtTime(latest.authorTs * 1000)} · ` : '',
          ...wg.filter((w) => w.head === latest.sha || w.ahead.some((c) => c.sha === latest.sha)).map((w) => wtPill(ctx, w.path, { compact: true }))),
        () => ctx.selectCommit(latest.sha), 'glance-commit')
    : card('Latest commit', h('span', { class: 'muted' }, git.state === 'ok' ? 'none loaded' : 'no Git data'));

  return h('section', { class: 'glance', 'aria-label': 'At a glance' }, agentsCard, nowCard, wtCard, commitCard);
}

/** Strip above the commit graph: per worktree, its commits ahead of main and its HEAD. Click = highlight it. */
export function renderAffectedWorktrees(ctx: Ctx): HTMLElement | null {
  const git = ctx.model.git;
  if (git.state !== 'ok' || !git.worktrees.length) return null;
  const wg = worktreeGlance(git);
  const sorted: WorktreeGlance[] = [...wg].sort((a, b) => Number(b.ahead.length > 0) - Number(a.ahead.length > 0) || Number(a.isMain) - Number(b.isMain));
  return h('div', { class: 'affected', role: 'list', 'aria-label': 'Worktrees affected by commits' },
    sorted.map((w) => {
      const selected = ctx.ui.selectedWorktree === w.path;
      const status = w.isMain
        ? 'base'
        : w.ahead.length ? `${plural(w.ahead.length, 'new commit')}` : 'no new commits';
      const last = w.ahead[0] ?? w.headCommit;
      return h('button', {
        type: 'button', role: 'listitem',
        class: cls('affected-item', `wt-c${w.color}`, selected && 'is-selected', !w.isMain && !w.ahead.length && 'is-quiet'),
        'aria-pressed': selected ? 'true' : 'false',
        'data-focus': `affected:${w.path}`,
        title: `${w.name}${w.ahead.length ? ` — ${plural(w.ahead.length, 'commit')} ahead of main (loaded history)` : ''}\n${w.path}${last ? `\nLatest: ${shortSha(last.sha)} ${last.subject}` : ''}`,
        onclick: () => ctx.update({ selectedWorktree: selected ? null : w.path }),
      },
      h('span', { class: 'affected-line1' }, wtPill(ctx, w.path), h('span', { class: cls('affected-count', w.ahead.length > 0 && 'has-ahead') }, status)),
      last ? h('span', { class: 'affected-last' }, h('span', { class: 'mono' }, shortSha(last.sha)), ' ', midText(last.subject, { tail: 10 })) : null,
      w.agentKeys.length ? h('span', { class: 'affected-agents muted' }, w.agentKeys.map((k) => agentLabel(ctx, k)).join(', ')) : null);
    }));
}
