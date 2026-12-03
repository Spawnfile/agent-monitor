// Right column: worktree list, commit graph, commit details. Inspect/highlight only — no Git actions.
import type { Confidence, GitView, WorktreeView } from '../../src/shared/types';
import { h, icon, cls, shortSha, fmtDateTime, shortPath, midText } from './dom';
import { type Ctx, agentLabel, agentLabelTail, sectionHead, panelHead, emptyNote } from './ctx';
import { renderGraph, attributionBadge } from '../graph';
import { renderAffectedWorktrees } from './glance';
import { commitWorktrees, plural, worktreeGlance, worktreeName } from '../../src/shared/glance';

const GIT_STATE_COPY: Record<Exclude<GitView['state'], 'ok'>, { title: string; body: string; kind: 'info' | 'warning' }> = {
  'no-repo': { title: 'No Git repository', body: 'The session working directory is not inside a Git repository, so there are no worktrees or commits to show.', kind: 'info' },
  'git-missing': { title: 'Git is not available', body: 'The git executable was not found on PATH. Install Git or add it to PATH, then refresh.', kind: 'warning' },
  error: { title: 'Git query failed', body: 'Reading the repository failed. Refresh to try again.', kind: 'warning' },
  disabled: { title: 'No Git data', body: 'Git data is not collected for this source.', kind: 'info' },
};

function wtKind(w: WorktreeView): string {
  if (w.isMain) return 'main';
  return 'linked';
}

const segs = (p: string): string[] => p.split(/[\\/]+/).filter(Boolean);

/** Path relative to the main worktree (repo root), e.g. ".claude/worktrees/agent-a4cf…" or "../demo-wt/x". */
export function relativeToRoot(path: string, root: string | undefined): string {
  if (!root) return path;
  const win = /^[a-zA-Z]:[\\/]/.test(root);
  const norm = (x: string): string[] => segs(win ? x.toLowerCase() : x);
  const a = norm(root);
  const b = norm(path);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (i === 0) return path; // different drive / unrelated
  const rest = segs(path).slice(i);
  const up = a.length - i;
  if (up === 0 && rest.length === 0) return '.';
  return [...Array<string>(up).fill('..'), ...rest].join('/');
}

/**
 * Worktree location label. Hidden for the main worktree (the repo root is in the section header) and when the
 * folder name only repeats the branch; otherwise the path relative to the repo root, full path in the title.
 */
function wtPathLabel(w: WorktreeView, root: string | undefined): HTMLElement | null {
  if (w.isMain) return null;
  const rel = relativeToRoot(w.path, root);
  const base = segs(w.path).pop() ?? '';
  const branchTail = (w.branch ?? '').split('/').pop() ?? '';
  const redundant = !!branchTail && (branchTail === base || branchTail.endsWith(base) || base.endsWith(branchTail));
  if (redundant && !w.prunable) {
    const parent = rel.split('/').slice(0, -1).join('/');
    // Still say where it lives when that is not obvious (e.g. ".claude/worktrees/").
    return parent && parent !== '..'
      ? h('span', { class: 'wt-name mono', title: w.path }, `${parent}/`)
      : null;
  }
  const el = midText(rel, { cls: 'wt-name mono', tail: 12, title: false });
  el.title = w.path;
  return el;
}

function selectedAgentWorktrees(ctx: Ctx): Set<string> {
  const a = ctx.ui.selectedAgent ? ctx.agents.get(ctx.ui.selectedAgent) : undefined;
  const set = new Set(a?.worktreePaths ?? []);
  if (ctx.ui.selectedAgent) for (const w of ctx.model.git.worktrees) if (w.agentKeys.includes(ctx.ui.selectedAgent)) set.add(w.path);
  return set;
}

function renderWorktrees(ctx: Ctx): HTMLElement {
  const g = ctx.model.git;
  const related = selectedAgentWorktrees(ctx);
  const items = g.worktrees.map((w) => {
    const selected = ctx.ui.selectedWorktree === w.path;
    const agents = w.agentKeys.map((k) => h('span', { class: cls('chip', k === ctx.ui.selectedAgent && 'chip-on'), title: agentLabel(ctx, k) }, midText(agentLabel(ctx, k), { tail: agentLabelTail(ctx, k) || 12, title: false })));
    return h('li', null, h('button', {
      type: 'button',
      class: cls('wt', selected && 'is-selected', related.has(w.path) && 'is-related', w.prunable && 'wt-prunable'),
      'aria-pressed': selected ? 'true' : 'false',
      'data-focus': `wt:${w.path}`,
      'data-rove-item': '',
      title: w.path,
      onclick: () => ctx.update({ selectedWorktree: selected ? null : w.path }),
    },
    h('span', { class: 'wt-line1' },
      h('span', { class: cls('wt-kind', `wt-kind-${wtKind(w)}`) }, wtKind(w)),
      w.detached
        ? h('span', { class: 'wt-branch wt-detached' }, 'detached HEAD')
        : w.branch ? h('span', { class: 'wt-branch', title: w.branch }, icon('branch'), h('span', { class: 'wt-branch-text' }, worktreeName(w))) : h('span', { class: 'wt-branch muted' }, 'no branch'),
      ctx.prefs.fields.paths ? wtPathLabel(w, g.repoRoot) : null,
      h('span', { class: 'wt-head mono', title: w.head ? `HEAD ${w.head}` : 'No commit yet' }, w.head ? shortSha(w.head) : 'no commit')),
    w.prunable ? h('span', { class: 'wt-note' }, icon('warning'), 'Folder no longer exists (prunable). Showing what Git last recorded.') : null,
    agents.length ? h('span', { class: 'wt-agents' }, h('span', { class: 'muted' }, 'Agents'), agents) : h('span', { class: 'wt-agents muted' }, 'No agent worked here')));
  });
  return h('section', { class: 'panel panel-worktrees', 'aria-label': 'Worktrees' },
    panelHead('Worktrees', h('span', { class: 'section-meta' },
      g.worktrees.length ? h('span', null, plural(g.worktrees.length, 'worktree')) : null,
      g.worktrees.length ? h('span', null, `${g.worktrees.filter((w) => w.agentKeys.length).length} with agents`) : null,
      g.repoRoot && ctx.prefs.fields.paths ? h('span', { class: 'mono', title: g.repoRoot }, shortPath(g.repoRoot, 2)) : null)),
    items.length
      ? h('ul', { class: 'wt-list', 'data-rove': 'wt', 'data-scroll': 'wt' }, items)
      : g.hiddenWorktrees?.length
        ? h('div', { class: 'state-pad' },
            emptyNote('This session has not committed to any worktree yet.', `${plural(g.hiddenWorktrees.length, 'worktree')} in this repository ${g.hiddenWorktrees.length === 1 ? 'is' : 'are'} hidden by the "Worktrees shown" setting.`),
            h('button', { type: 'button', class: 'btn', 'data-focus': 'wt-show-all', onclick: () => ctx.setPrefs({ ...ctx.prefs, worktreeScope: 'all' }) }, 'Show every worktree'))
        : emptyNote('No worktrees reported', 'git worktree list returned nothing for this repository.'));
}

export function renderCommitDetail(ctx: Ctx): HTMLElement | null {
  const sha = ctx.ui.selectedCommit;
  const c = sha ? ctx.model.git.commits.find((x) => x.sha === sha) : undefined;
  if (!c) return null;
  const detail = ctx.commitDetails.get(c.sha);
  return h('section', { class: 'panel panel-commit', 'aria-label': 'Commit details', 'data-scroll': 'commit' },
    sectionHead('Commit', h('button', { type: 'button', class: 'btn btn-link', 'data-focus': 'commit-close', onclick: () => ctx.selectCommit(null) }, 'Clear')),
    h('p', { class: 'commit-subject sel' }, c.subject),
    h('dl', { class: 'kv kv-tight' },
      h('dt', null, 'SHA'), h('dd', { class: 'mono sel' }, c.sha),
      h('dt', null, c.parents.length > 1 ? 'Parents (merge)' : 'Parent'),
      h('dd', null, c.parents.length
        ? c.parents.map((p) => ctx.model.git.commits.some((x) => x.sha === p)
          ? h('button', { type: 'button', class: 'btn btn-link mono', 'data-focus': `parent:${p}`, onclick: () => ctx.selectCommit(p) }, shortSha(p))
          : h('span', { class: 'mono muted', title: 'Beyond the loaded history horizon' }, `${shortSha(p)} (not loaded)`))
        : h('span', { class: 'muted' }, 'none (root commit)')),
      c.authorTs ? [h('dt', null, 'Authored'), h('dd', null, fmtDateTime(c.authorTs * 1000))] : null,
      c.refs.length ? [h('dt', null, 'Refs'), h('dd', { class: 'mono' }, c.refs.join(', '))] : null,
      h('dt', null, 'Worktrees'), h('dd', null, c.worktreeHeads.length ? c.worktreeHeads.map((p) => h('div', { class: 'mono sel' }, `HEAD of ${p}`)) : h('span', { class: 'muted' }, 'Not a worktree HEAD')),
      h('dt', null, 'Attribution'),
      h('dd', null, c.attributions.length
        ? h('ul', { class: 'kv-list' }, c.attributions.map((a) => h('li', { class: 'attr-line' },
            attributionBadge(a, agentLabel(ctx, a.agentKey), agentLabelTail(ctx, a.agentKey)),
            ctx.agents.has(a.agentKey) ? h('button', { type: 'button', class: 'btn btn-link', 'data-focus': `attr-agent:${a.agentKey}`, onclick: () => ctx.selectAgent(a.agentKey) }, 'Select agent') : null,
            h('span', { class: 'evidence' }, a.evidence))))
        : h('span', { class: 'muted' }, 'No agent evidence for this commit'))),
    h('div', { class: 'out out-preview' },
      h('div', { class: 'out-label' }, 'git show --stat (read-only)'),
      detail === undefined
        ? h('p', { class: 'out-missing' }, 'Loading commit details…')
        : h('pre', { class: 'out-pre sel', tabindex: 0 }, detail || '(no details returned)')));
}

/** Note shown in place of worktrees / commits when there is no Git data; null when Git is fine. */
function gitStateNote(ctx: Ctx, title: string): HTMLElement | null {
  const g = ctx.model.git;
  if (g.state === 'ok') return null;
  const copy = GIT_STATE_COPY[g.state];
  // 'disabled' carries its own explanation (e.g. "Collecting Git data…"); show it instead of the generic text.
  const body = g.state === 'disabled' && g.message ? g.message : g.message ? `${copy.body} Details: ${g.message}` : copy.body;
  return h('section', { class: 'panel panel-graph', 'aria-label': title },
    h('div', { class: 'state-pad' }, emptyNote(copy.title, body, copy.kind)));
}

export function renderWorktreesPanel(ctx: Ctx): HTMLElement {
  return gitStateNote(ctx, 'Worktrees') ?? renderWorktrees(ctx);
}

/** Commit graph, plus the selected commit's details when no Inspector panel is open to show them. */
export function renderCommitsPanel(ctx: Ctx): HTMLElement {
  const note = gitStateNote(ctx, 'Commits');
  if (note) return note;
  const g = ctx.model.git;
  const agentShas = new Map<string, Confidence>();
  if (ctx.ui.selectedAgent) {
    for (const c of g.commits) {
      const a = c.attributions.find((x) => x.agentKey === ctx.ui.selectedAgent && x.confidence !== 'unknown');
      if (a) agentShas.set(c.sha, a.confidence);
    }
  }
  const wtHead = g.worktrees.find((w) => w.path === ctx.ui.selectedWorktree)?.head ?? null;
  const wg = worktreeGlance(g);
  const byCommit = commitWorktrees(wg);
  const wgByPath = new Map(wg.map((w) => [w.path, w]));
  const selWt = ctx.ui.selectedWorktree ? wgByPath.get(ctx.ui.selectedWorktree) : undefined;
  const worktreeShas = new Set(selWt?.ahead.map((c) => c.sha) ?? []);
  const legend = h('div', { class: 'legend', 'aria-label': 'Which agent made a commit' },
    h('span', { class: 'legend-item', title: 'The agent\'s own git output names this exact commit.' }, h('span', { class: 'legend-swatch legend-solid', 'aria-hidden': 'true' }), 'proven'),
    h('span', { class: 'legend-item', title: 'Matched by folder and time, or the evidence conflicts. Treat as a hint.' }, h('span', { class: 'legend-swatch legend-dashed', 'aria-hidden': 'true' }), 'not proven'));
  const graph = g.commits.length
    ? h('div', { class: 'graph-scroll', 'data-scroll': 'graph', 'data-rove': 'graph' }, renderGraph({
        commits: g.commits,
        limit: g.limit,
        truncated: g.truncated,
        selectedSha: ctx.ui.selectedCommit,
        agentShas,
        worktreeHead: wtHead,
        agentLabel: (k) => agentLabel(ctx, k),
        agentTail: (k) => agentLabelTail(ctx, k),
        onSelect: (sha) => ctx.selectCommit(ctx.ui.selectedCommit === sha ? null : sha),
        commitWorktrees: (sha) => (byCommit.get(sha) ?? []).map((p) => wgByPath.get(p)?.name).filter((n): n is string => !!n),
        timestamps: ctx.prefs.fields.timestamps,
        worktreeShas,
        onLoadMore: () => ctx.loadMoreCommits(),
        loadingMore: ctx.loadingMoreFrom !== null,
      }))
    : h('div', { class: 'state-pad' }, emptyNote('No commits yet', 'The repository has no commits on any branch.'));

  const hl = ctx.ui.selectedAgent
    ? h('span', { class: 'section-meta' }, agentShas.size ? `${agentShas.size} commit${agentShas.size === 1 ? '' : 's'} claimed by ${agentLabel(ctx, ctx.ui.selectedAgent)}` : `No commits claimed by ${agentLabel(ctx, ctx.ui.selectedAgent)}`)
    : null;
  return h('div', { class: 'git-col' },
    h('section', { class: 'panel panel-graph', 'aria-label': 'Commit graph' }, h('div', { class: 'section-head' }, hl, legend), renderAffectedWorktrees(ctx), graph),
    ctx.shown.has('inspector') ? null : renderCommitDetail(ctx));
}
