// Timeline + terminal. Activity deltas patch the row list in place so unchanged rows keep their layout.
import { renderActivity, patchActivity, fillDeferred } from '../render/activity';
import { rerender } from './mount';
import type { PanelDef } from './types';

export const panel: PanelDef = {
  id: 'activity',
  title: 'Activity',
  create(el, ctx) {
    const owner = {};
    return {
      update() {
        const old = el.firstElementChild;
        if (ctx.changed === 'activity' && old) {
          const next = renderActivity(ctx, owner, { defer: true });
          if (patchActivity(old, next)) {
            if (ctx.ui.follow) el.querySelectorAll<HTMLElement>('[data-scroll="timeline"], [data-scroll="terminal"]').forEach((s) => { s.scrollTop = s.scrollHeight; });
            return;
          }
          fillDeferred(next);
          rerender(el, next);
          return;
        }
        rerender(el, renderActivity(ctx, owner));
      },
      dispose() { el.replaceChildren(); },
    };
  },
};
