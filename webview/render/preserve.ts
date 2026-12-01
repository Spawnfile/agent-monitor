// Keeps the user's in-progress interaction alive across full re-renders (the app is rebuilt from scratch on
// every model update, e.g. each replay tick):
//  - the focused <select> / text <input> (and its ancestors) stay in the document while everything around them is
//    replaced, so an open dropdown stays open and typing / IME composition is not interrupted;
//  - full renders wait while a pointer is pressed (a click must land on the element it started on) and while
//    the user has text selected in the view (so it can be copied).

/** Focused form control worth keeping: select, or a text-like input. */
export function keepableActive(doc: Document = document): HTMLElement | null {
  const el = doc.activeElement;
  if (el instanceof HTMLSelectElement) return el;
  if (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'range'].includes(el.type)) return el;
  if (el instanceof HTMLTextAreaElement) return el;
  return null;
}

const STATE_ATTRS = ['disabled', 'aria-label', 'aria-pressed', 'title', 'placeholder'];

function syncAttributes(from: Element, to: Element): void {
  for (const { name } of [...to.attributes]) if (!from.hasAttribute(name)) to.removeAttribute(name);
  for (const { name, value } of [...from.attributes]) if (to.getAttribute(name) !== value) to.setAttribute(name, value);
}

/**
 * Installs the new render (`next`, a detached container) into `root` WITHOUT detaching `live`: the live control and
 * its ancestors stay in the document (moving a focused element blurs it and closes an open dropdown); every other
 * node is replaced by its freshly rendered counterpart. Returns false when the trees do not line up (caller then
 * swaps everything).
 */
export function graftAround(root: HTMLElement, live: HTMLElement | null, next: HTMLElement): boolean {
  const key = live?.dataset.focus;
  if (!live || !key || !root.contains(live)) return false;
  const twin = next.querySelector<HTMLElement>(`[data-focus="${CSS.escape(key)}"]`);
  if (!twin || twin.tagName !== live.tagName) return false;
  const path = (el: Element, top: Element): Element[] => {
    const out: Element[] = [];
    for (let n: Element | null = el; n && n !== top; n = n.parentElement) out.unshift(n);
    return out;
  };
  const oldPath = path(live, root);
  const newPath = path(twin, next);
  if (oldPath.length !== newPath.length || oldPath.some((e, i) => e.tagName !== newPath[i]!.tagName)) return false;

  for (let i = 0; i < oldPath.length; i++) {
    const oldKeep = oldPath[i]!;
    const newKeep = newPath[i]!;
    const oldParent = i === 0 ? root : oldPath[i - 1]!;
    const newParent = i === 0 ? next : newPath[i - 1]!;
    const kids = [...newParent.childNodes];
    const at = kids.indexOf(newKeep);
    for (const c of [...oldParent.childNodes]) if (c !== oldKeep) c.remove();
    oldKeep.before(...kids.slice(0, at));
    oldKeep.after(...kids.slice(at + 1));
    if (oldKeep !== live) syncAttributes(newKeep, oldKeep);
  }

  live.className = twin.className;
  for (const a of STATE_ATTRS) {
    const v = twin.getAttribute(a);
    if (v === null) live.removeAttribute(a); else live.setAttribute(a, v);
  }
  if (live instanceof HTMLSelectElement && twin instanceof HTMLSelectElement) {
    // Rebuild options only when the list itself changed; an unchanged list keeps the open popup.
    const sig = (x: HTMLSelectElement): string => [...x.options].map((o) => `${o.value}\u0000${o.text}`).join('\u0001');
    if (sig(live) !== sig(twin)) {
      const value = live.value;
      live.replaceChildren(...[...twin.options].map((o) => o.cloneNode(true)));
      live.value = [...live.options].some((o) => o.value === value) ? value : twin.value;
    }
  }
  return true;
}

/** Pointer / text-selection guard. `isBusy()` → postpone full renders; `onIdle` fires when the user lets go. */
export class InteractionGuard {
  private pressed = false;

  constructor(private readonly root: () => HTMLElement | null, private readonly onIdle: () => void, doc: Document = document) {
    doc.addEventListener('pointerdown', (e) => {
      // Form controls are kept alive by graftAround; a native <select> popup may also swallow the pointerup.
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest('select, input, textarea')) return;
      this.pressed = true;
    }, true);
    const up = (): void => {
      if (!this.pressed) return;
      this.pressed = false;
      // After the click handler has run (click fires after pointerup).
      setTimeout(() => this.onIdle(), 0);
    };
    doc.addEventListener('pointerup', up, true);
    doc.addEventListener('pointercancel', up, true);
    window.addEventListener('blur', up);
    doc.addEventListener('selectionchange', () => { if (!this.hasSelection()) this.onIdle(); });
  }

  /** Non-empty text selection inside the app (not inside a form field, which keeps its own selection). */
  hasSelection(): boolean {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false;
    if (keepableActive()) return false;
    const root = this.root();
    const node = sel.getRangeAt(0).commonAncestorContainer;
    return !!root && root.contains(node);
  }

  isBusy(): boolean {
    return this.pressed || this.hasSelection();
  }
}
