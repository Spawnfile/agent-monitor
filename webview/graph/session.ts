// Which session a panel's Ctx shows now (a focus-bound Ctx switches sessions in place).
import type { Ctx, SessionLabel } from '../render/ctx';

export type { SessionLabel };

export function sessionOf(ctx: Ctx): SessionLabel | undefined {
  return ctx.session;
}

/** Stable identity of the session a Ctx shows right now. */
export function sessionKey(ctx: Ctx): string {
  return ctx.session?.id ?? ctx.model.agents[0]?.key ?? '';
}
