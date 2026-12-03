// Status marks on dock tabs: what each panel would tell you, before you open it.
import { type Ctx, agentName } from '../render/ctx';
import type { TabBadge } from './dock';

export function tabBadges(ctx: Ctx): Map<string, TabBadge> {
  const out = new Map<string, TabBadge>();
  const agents = ctx.model.agents;
  const failed = agents.filter((a) => a.status === 'failed').length;
  const open = ctx.running === false ? 0 : agents.filter((a) => a.status === 'unknown').length;
  const agentMark: TabBadge = failed
    ? { tone: 'err', count: failed, label: `${failed} failed` }
    : open ? { tone: 'signal', count: open, label: `${open} no end recorded` } : null;
  out.set('graph', agentMark);
  out.set('agents', agentMark);

  let pending = 0, errors = 0;
  for (const r of ctx.store.order) {
    if (r.state === 'pending') pending++;
    else if (r.state === 'error') errors++;
  }
  out.set('activity', pending && ctx.running !== false
    ? { tone: 'attn', count: pending, label: `${pending} waiting for a result` }
    : errors ? { tone: 'err', count: errors, label: `${errors} errors` } : null);

  const g = ctx.model.git;
  if (g.state === 'ok') {
    const own = g.commits.filter((c) => c.attributions.some((a) => a.confidence !== 'unknown' && ctx.agents.has(a.agentKey))).length;
    out.set('commits', own ? { tone: 'quiet', count: own, label: `${own} by this session` } : null);
    out.set('worktrees', g.worktrees.length ? { tone: 'quiet', count: g.worktrees.length, label: `${g.worktrees.length} worktrees` } : null);
  }
  const live = ctx.board?.panes.filter((p) => p.running).length ?? 0;
  out.set('board', live ? { tone: 'signal', count: live, label: `${live} running` } : null);
  const it = ctx.inspect;
  if (it) {
    const what = it.kind === 'agent' ? agentName(ctx.agents.get(it.id))
      : it.kind === 'commit' ? `commit ${it.id.slice(0, 7)}`
      : `${ctx.store.byId.get(it.id)?.tool ?? 'activity'} call`;
    out.set('inspector', { tone: 'signal', label: `Showing ${what}` });
  }
  return out;
}
