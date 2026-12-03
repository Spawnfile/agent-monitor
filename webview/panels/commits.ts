import { renderCommitsPanel } from '../render/git';
import { rerender } from './mount';
import type { PanelDef } from './types';

export const panel: PanelDef = {
  id: 'commits',
  title: 'Commits',
  create(el, ctx) {
    let agent: string | null = null;
    return {
      update() {
        if (ctx.changed === 'activity') return;
        rerender(el, renderCommitsPanel(ctx));
        if (ctx.ui.selectedAgent === agent) return;
        agent = ctx.ui.selectedAgent;
        // A newly selected agent: bring its first claimed commit into view (after the shell restores scroll).
        if (agent) requestAnimationFrame(() => el.querySelector('.commit-row.is-claimed')?.scrollIntoView({ block: 'nearest' }));
      },
      dispose() { el.replaceChildren(); },
    };
  },
};
