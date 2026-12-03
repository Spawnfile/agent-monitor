// Agent tree. Activity deltas only touch the rows whose "doing now" line changed.
import { renderAgentTree, renderDetails } from '../render/agents';
import { h } from '../render/dom';
import type { Ctx } from '../render/ctx';
import { rerender } from './mount';
import type { PanelDef } from './types';

function signature(ctx: Ctx): string {
  let s = '';
  for (const a of ctx.store.latestByAgent.values()) s += `${a.id}:${a.state ?? ''};`;
  return s;
}

/** Replace only the agent rows whose text or state changed; false when the set of rows differs. */
function patchRows(el: HTMLElement, next: HTMLElement): boolean {
  const old = el.querySelector('.panel-agents');
  if (!old) return false;
  const ob = [...old.querySelectorAll<HTMLElement>('.tree-select')];
  const nb = [...next.querySelectorAll<HTMLElement>('.tree-select')];
  if (ob.length !== nb.length || ob.some((b, i) => b.dataset.agent !== nb[i]!.dataset.agent)) return false;
  ob.forEach((b, i) => { const n = nb[i]!; if (b.textContent !== n.textContent || b.className !== n.className) b.replaceWith(n); });
  return true;
}

export const panel: PanelDef = {
  id: 'agents',
  title: 'Agents',
  create(el, ctx) {
    let sig = '';
    const full = (): void => {
      // The Inspector shows the selected agent; without it the details fold out below the tree.
      const details = ctx.shown.has('inspector') ? null : renderDetails(ctx);
      rerender(el, h('div', { class: 'agents-col' }, renderAgentTree(ctx), details));
      sig = signature(ctx);
    };
    return {
      update() {
        if (ctx.changed !== 'activity') return full();
        const now = signature(ctx);
        if (now === sig) return;
        sig = now;
        if (!patchRows(el, renderAgentTree(ctx))) full();
      },
      dispose() { el.replaceChildren(); },
    };
  },
};
