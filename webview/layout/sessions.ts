// Session identity without hue: every tracked session gets an index glyph 1–6, assigned in tracking order and
// kept while the session stays tracked. The glyph marks the board pane, the switcher entry and every panel tab
// bound to that session, so panels and panes can be matched at a glance. Colour stays reserved for state.
import type { BoardPane } from '../../src/shared/types';
import { h, cls } from '../render/dom';

const glyphs = new Map<string, number>();

/** Keep glyphs of sessions still tracked; give new ones the lowest free number, in pane order. */
export function syncGlyphs(panes: readonly BoardPane[]): void {
  const ids = new Set(panes.map((p) => p.id));
  for (const id of [...glyphs.keys()]) if (!ids.has(id)) glyphs.delete(id);
  const used = new Set(glyphs.values());
  for (const p of panes) {
    if (glyphs.has(p.id)) continue;
    let n = 1;
    while (used.has(n)) n++;
    glyphs.set(p.id, n);
    used.add(n);
  }
}

export function glyphOf(id: string): number | undefined {
  return glyphs.get(id);
}

/** The bare index glyph: a digit in a small square. */
export function glyph(n: number | undefined): HTMLElement {
  return h('span', { class: cls('sg', n === undefined && 'sg-none'), 'aria-hidden': 'true' }, n === undefined ? '' : String(n));
}

/** First words of a session title, cut to `max` characters at a word boundary when possible. */
export function shortTitle(title: string, max = 18): string {
  if (title.length <= max) return title;
  const cut = title.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max / 2 ? cut.slice(0, space) : cut).trimEnd() + '…';
}

export interface ChipInfo {
  title: string;
  glyph: number | undefined;
  running: boolean;
  /** The panel follows the focused session (glyph only, no title). */
  follows: boolean;
  /** The session is no longer tracked. */
  gone?: boolean;
}

/** Session chip for tabs and lists: glyph, short title (pinned panels), running dot; full title on hover. */
export function sessionChip(c: ChipInfo): HTMLElement {
  const tip = c.gone ? `${c.title}: no longer tracked`
    : c.follows ? `Focused session: ${c.title}` : `Session: ${c.title}`;
  return h('span', { class: cls('s-chip', c.follows && 's-chip-follow', c.gone && 's-chip-gone'), title: tip },
    glyph(c.glyph),
    c.follows ? null : h('span', { class: 's-chip-title' }, shortTitle(c.title)),
    c.running && !c.gone && !c.follows ? h('span', { class: 's-chip-run', 'aria-hidden': 'true' }) : null,
    h('span', { class: 'sr-only' }, `, ${tip}`));
}
