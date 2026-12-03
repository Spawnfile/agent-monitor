// Helpers shared by the dock panels.
import type { Ctx } from '../render/ctx';
import { graftAround, keepableActive } from '../render/preserve';
import type { PanelDef } from './types';

/** Swap el's content for `next`, keeping a focused select / text input (and its open popup or caret) alive. */
export function rerender(el: HTMLElement, next: Node | null): void {
  const holder = document.createElement('div');
  if (next) holder.append(next);
  if (!graftAround(el, keepableActive(), holder)) el.replaceChildren(...holder.childNodes);
}

/** A panel that rebuilds from one render function. `activity`: also rebuild on activity-only updates. */
export function simplePanel(id: string, title: string, render: (ctx: Ctx) => Node | null, opts: { activity?: boolean } = {}): PanelDef {
  return {
    id,
    title,
    create(el, ctx) {
      return {
        update() {
          if (ctx.changed === 'activity' && !opts.activity) return;
          rerender(el, render(ctx));
        },
        dispose() { el.replaceChildren(); },
      };
    },
  };
}
