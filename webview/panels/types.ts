// Panel contract shared by every dock panel. See the Ctx API comment at the top of render/ctx.ts.
import type { Ctx } from '../render/ctx';

export interface PanelInstance {
  /** Re-render from ctx. Called after every model / activity / prefs / selection change while mounted. */
  update(): void;
  dispose(): void;
}

export interface PanelDef {
  id: string;
  title: string;
  create(el: HTMLElement, ctx: Ctx): PanelInstance;
}
