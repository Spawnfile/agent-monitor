// Tiny DOM helpers. All text goes through createTextNode — never innerHTML with data.

export type Child = Node | string | number | null | undefined | false;
export type Attrs = Record<string, string | number | boolean | null | undefined | EventListener>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs | null, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) applyAttrs(el, attrs);
  append(el, children);
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs?: Record<string, string | number | null | undefined>, ...children: (Node | null | undefined)[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) el.setAttribute(k, String(v));
  for (const c of children) if (c) el.appendChild(c);
  return el;
}

function applyAttrs(el: HTMLElement, attrs: Attrs): void {
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (typeof v === 'function') {
      el.addEventListener(k.replace(/^on/, '').toLowerCase(), v);
    } else if (k === 'class') {
      el.className = String(v);
    } else if (v === true) {
      el.setAttribute(k, '');
    } else {
      el.setAttribute(k, String(v));
    }
  }
}

export function append(el: Node, children: (Child | Child[])[]): void {
  for (const c of children) {
    if (Array.isArray(c)) append(el, c);
    else if (c === null || c === undefined || c === false) continue;
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

export function cls(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

// ---------- icons (decorative; always paired with text) ----------

type IconName = 'check' | 'x' | 'slash' | 'question' | 'pending' | 'pause' | 'chevron-right' | 'chevron-down' | 'refresh' | 'play' | 'step' | 'reset' | 'branch' | 'warning' | 'info' | 'dot' | 'sliders' | 'plus' | 'maximize' | 'restore' | 'layout' | 'open';

const PATHS: Record<IconName, string> = {
  check: 'M3.5 8.5l3 3 6-7',
  x: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
  slash: 'M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11M4.2 11.8l7.6-7.6',
  question: 'M6 6.2a2 2 0 1 1 2.6 1.9c-.4.2-.6.5-.6.9v.8M8 11.6v.3',
  pending: 'M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11',
  pause: 'M6 4v8M10 4v8',
  'chevron-right': 'M6 4l4 4-4 4',
  'chevron-down': 'M4 6l4 4 4-4',
  refresh: 'M13 8a5 5 0 1 1-1.5-3.6M13 2.5v2.5h-2.5',
  play: 'M5 3.5v9l7-4.5z',
  step: 'M4 3.5v9l6-4.5zM12 3.5v9',
  reset: 'M3 8a5 5 0 1 0 1.5-3.6M3 2.5v2.5h2.5',
  branch: 'M5 3v10M11 3v2.5a2.5 2.5 0 0 1-2.5 2.5H5',
  warning: 'M8 2l6.5 11.5h-13zM8 6.5v3.2M8 11.6v.3',
  info: 'M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11M8 7.2v4M8 4.9v.3',
  dot: 'M8 4.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7',
  plus: 'M8 3.5v9M3.5 8h9',
  sliders: 'M2.5 5h11M2.5 11h11M6 3.5v3M10.5 9.5v3',
  maximize: 'M3 3h10v10H3z',
  open: 'M9 3.5h3.5V7M12.5 3.5L7 9M11 9.5v3H3.5V5h3',
  restore: 'M5 5h8v8H5zM3 11V3h8',
  layout: 'M2.5 3h11v10h-11zM8 3v10M8 8h5.5',
};

export function icon(name: IconName, extra?: string): SVGSVGElement {
  const svg = s('svg', { viewBox: '0 0 16 16', width: 14, height: 14, class: cls('icon', `icon-${name}`, extra), 'aria-hidden': 'true', focusable: 'false' });
  const dashed = name === 'pending';
  svg.appendChild(s('path', { d: PATHS[name], 'stroke-dasharray': dashed ? '2.2 1.8' : null }));
  return svg;
}

// ---------- formatting ----------

const pad = (n: number): string => String(n).padStart(2, '0');

export function fmtTime(ts: string | number | undefined): string {
  if (ts === undefined) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function fmtDateTime(ts: string | number | undefined): string {
  if (ts === undefined) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${fmtTime(ts)}`;
}

export const shortSha = (sha: string | undefined): string => (sha ? sha.slice(0, 7) : '');

/** Last path segment(s) for compact display; full path goes in title. */
export function shortPath(p: string, segments = 2): string {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= segments) return p;
  return '…/' + parts.slice(-segments).join('/');
}

/**
 * Middle truncation that keeps the full text in the DOM (copy/select get everything):
 * the head shrinks with an ellipsis, the tail (last `tail` chars) always stays visible.
 */
export function midText(text: string, opts: { tail?: number; cls?: string; title?: boolean } = {}): HTMLElement {
  const tail = opts.tail ?? 16;
  const el = h('span', { class: cls('mid', opts.cls), title: opts.title === false ? null : text });
  if (text.length <= tail + 8) {
    el.appendChild(h('span', { class: 'mid-a' }, text));
    return el;
  }
  // Start the tail at a token boundary (space, slash, dash…) when one is close, so it reads as a word.
  let cut = text.length - tail;
  const near = text.slice(cut, cut + Math.ceil(tail / 2));
  const m = /[\s/\\\-_.:=]/.exec(near);
  if (m && tail > 10) cut += m.index + (m[0] === ' ' ? 1 : 0);
  el.append(h('span', { class: 'mid-a' }, text.slice(0, cut)), h('span', { class: 'mid-b' }, text.slice(cut)));
  return el;
}
