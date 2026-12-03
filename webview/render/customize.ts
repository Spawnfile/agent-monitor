// "Customize view": a button in the top bar and the popover it opens. Panels are switched on and off here
// (and closed by their tab); the arrangement itself is changed by dragging tabs. The webview only sends the
// choice (setPrefs); the host saves it in the claudeAgentLens.view setting and applies the worktree scope.
import type { ViewPrefs, WorktreeScope } from '../../src/shared/types';
import type { MoveTo } from '../layout/dock';
import { h, icon } from './dom';

type FieldKey = keyof ViewPrefs['fields'];

const FIELDS: { key: FieldKey; label: string }[] = [
  { key: 'agentIds', label: 'Agent ids' },
  { key: 'model', label: 'Model' },
  { key: 'timestamps', label: 'Timestamps' },
  { key: 'errorCounts', label: 'Error counts' },
  { key: 'paths', label: 'Worktree paths' },
];

const SCOPES: { value: WorktreeScope; label: string }[] = [
  { value: 'committed', label: 'Committed to' },
  { value: 'active', label: 'Committed to or worked in' },
  { value: 'all', label: 'Every one in the repository' },
];

export const CUSTOMIZE_ID = 'customize-view';

const WHERE: { value: MoveTo; label: string }[] = [
  { value: 'center', label: 'as a tab with' },
  { value: 'left', label: 'left of' },
  { value: 'right', label: 'right of' },
  { value: 'top', label: 'above' },
  { value: 'bottom', label: 'below' },
];

/** The Move row's choices survive re-renders while the popover is open. */
const draft: { id: string; to: MoveTo; target: string } = { id: '', to: 'right', target: '' };

function moveRow(o: CustomizeOpts): HTMLElement | null {
  const on = o.panels.filter((x) => x.on);
  if (on.length < 2) return null;
  if (!on.some((x) => x.id === draft.id)) draft.id = on[0]!.id;
  if (!on.some((x) => x.id === draft.target) || draft.target === draft.id) draft.target = on.find((x) => x.id !== draft.id)!.id;
  const pick = (focus: string, label: string, items: { value: string; label: string }[], value: string, set: (v: string) => void): HTMLElement =>
    h('label', { class: 'field' }, h('span', { class: 'sr-only' }, label),
      h('select', { 'data-focus': focus, onchange: (e: Event) => set((e.target as HTMLSelectElement).value) },
        items.map((i) => h('option', { value: i.value, selected: i.value === value }, i.label))));
  const panels = on.map((x) => ({ value: x.id, label: x.session ? `${x.title}, ${x.session}` : x.title }));
  return h('div', { class: 'move-row', role: 'group', 'aria-label': 'Move a panel' },
    h('span', { class: 'move-label' }, 'Move'),
    pick('move-id', 'Panel', panels, draft.id, (v) => { draft.id = v; }),
    pick('move-to', 'Where', WHERE, draft.to, (v) => { draft.to = v as MoveTo; }),
    pick('move-target', 'Next to panel', panels, draft.target, (v) => { draft.target = v; }),
    h('button', { type: 'button', class: 'btn', 'data-focus': 'move-go', onclick: () => o.move(draft.id, draft.to, draft.target) }, 'Move'));
}

/** "Add panel": a panel type and the session it shows (Focused session or one tracked session). */
export interface AddOpts {
  types: { id: string; title: string }[];
  /** value 'focus' or a session id; disabled when pinning it would pass the subscription cap */
  sessions: { value: string; label: string; disabled?: boolean }[];
  /** Shown under the row (e.g. the cap was reached). */
  note?: string;
  add(type: string, binding: string): void;
}

/** The Add row's choices survive re-renders while the popover is open. */
const addDraft = { type: 'graph', session: 'focus' };

export function renderAddRow(o: AddOpts, focusPrefix = 'add'): HTMLElement {
  if (!o.types.some((t) => t.id === addDraft.type)) addDraft.type = o.types[0]?.id ?? '';
  if (!o.sessions.some((x) => x.value === addDraft.session && !x.disabled)) addDraft.session = 'focus';
  const pick = (focus: string, label: string, items: { value: string; label: string; disabled?: boolean }[], value: string, set: (v: string) => void): HTMLElement =>
    h('label', { class: 'field' }, h('span', { class: 'sr-only' }, label),
      h('select', { 'data-focus': `${focusPrefix}-${focus}`, onchange: (e: Event) => set((e.target as HTMLSelectElement).value) },
        items.map((i) => h('option', { value: i.value, selected: i.value === value, disabled: !!i.disabled }, i.label))));
  return h('div', { class: 'add-block' },
    h('div', { class: 'move-row add-row', role: 'group', 'aria-label': 'Add a panel' },
      h('span', { class: 'move-label' }, 'Add'),
      pick('type', 'Panel', o.types.map((t) => ({ value: t.id, label: t.title })), addDraft.type, (v) => { addDraft.type = v; }),
      h('span', { class: 'move-label' }, 'for'),
      pick('session', 'Session', o.sessions, addDraft.session, (v) => { addDraft.session = v; }),
      h('button', { type: 'button', class: 'btn', 'data-focus': `${focusPrefix}-go`, onclick: () => o.add(addDraft.type, addDraft.session) }, icon('plus'), 'Add')),
    o.note ? h('p', { class: 'pop-hint' }, o.note) : null);
}

export interface CustomizeOpts {
  prefs: ViewPrefs;
  open: boolean;
  /** Every panel instance and whether it is in the layout. `chip` and `session`: the session a pinned instance shows. */
  panels: { id: string; title: string; on: boolean; chip?: HTMLElement | null; session?: string }[];
  add: AddOpts;
  setOpen(open: boolean): void;
  togglePanel(id: string, on: boolean): void;
  /** Keyboard alternative to dragging a tab. */
  move(id: string, to: MoveTo, target: string): void;
  resetLayout(): void;
  setPrefs(next: ViewPrefs): void;
}

function check(label: string, checked: boolean, focus: string, onChange: (on: boolean) => void): HTMLElement {
  return h('label', { class: 'pop-check' },
    h('input', { type: 'checkbox', checked, 'data-focus': focus, onchange: (e: Event) => onChange((e.target as HTMLInputElement).checked) }),
    h('span', null, label));
}

/** The button and, when open, the popover below it. Wrapped so the popover can be positioned against the button. */
export function renderCustomize(o: CustomizeOpts): HTMLElement {
  const p = o.prefs;
  const button = h('button', {
    type: 'button', class: 'btn', 'data-focus': 'customize',
    'aria-expanded': o.open ? 'true' : 'false', 'aria-controls': CUSTOMIZE_ID, 'aria-haspopup': 'dialog',
    onclick: () => o.setOpen(!o.open),
  }, icon('layout'), 'Customize');
  if (!o.open) return h('div', { class: 'customize' }, button);

  const pop = h('div', { class: 'pop', id: CUSTOMIZE_ID, role: 'dialog', 'aria-label': 'Customize view' },
    h('fieldset', { class: 'pop-group pop-panels' },
      h('legend', null, 'Panels'),
      h('div', { class: 'panel-toggles' }, o.panels.map((x) => h('label', { class: 'pt' },
        h('input', { type: 'checkbox', class: 'pt-input', checked: x.on, 'data-focus': `pref-p-${x.id}`, onchange: (e: Event) => o.togglePanel(x.id, (e.target as HTMLInputElement).checked) }),
        h('span', { class: 'pt-box', 'aria-hidden': 'true' }),
        h('span', { class: 'pt-name' }, x.title),
        x.chip ?? null))),
      renderAddRow(o.add),
      moveRow(o),
      h('p', { class: 'pop-hint' }, 'Or drag a tab. Drag a border, or press Alt+Shift+arrow, to resize.')),
    h('div', { class: 'pop-cols' },
      h('fieldset', { class: 'pop-group' },
        h('legend', null, 'Details'),
        FIELDS.map((f) => check(f.label, p.fields[f.key], `pref-f-${f.key}`, (on) => o.setPrefs({ ...p, fields: { ...p.fields, [f.key]: on } })))),
      h('fieldset', { class: 'pop-group' },
      h('legend', null, 'Worktrees shown'),
      SCOPES.map((s) => h('label', { class: 'pop-check' },
        h('input', {
          type: 'radio', name: 'pref-scope', value: s.value, checked: p.worktreeScope === s.value, 'data-focus': `pref-scope-${s.value}`,
          onchange: () => o.setPrefs({ ...p, worktreeScope: s.value }),
        }),
        h('span', null, s.label))))),
    h('div', { class: 'pop-foot' },
      h('button', { type: 'button', class: 'btn', 'data-focus': 'pref-reset', onclick: () => o.resetLayout() }, icon('reset'), 'Reset layout'),
      h('button', { type: 'button', class: 'btn btn-link', 'data-focus': 'pref-done', onclick: () => o.setOpen(false) }, 'Done')));
  return h('div', { class: 'customize is-open' }, button, pop);
}
