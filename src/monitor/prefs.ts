// Reading the `claudeAgentLens.view` setting: user values are merged key by key onto the defaults.
import { DEFAULT_VIEW_PREFS, isViewPrefs, type ViewPrefs, type WorktreeScope } from '../shared/types';

const SCOPES: readonly WorktreeScope[] = ['committed', 'active', 'all'];

function flags<T extends Record<string, boolean>>(raw: unknown, defaults: T): T {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out = { ...defaults };
  for (const k of Object.keys(defaults) as (keyof T & string)[]) {
    const v = o[k];
    if (typeof v === 'boolean') out[k] = v as T[typeof k];
  }
  return out;
}

/**
 * Valid parts of `raw` over DEFAULT_VIEW_PREFS; unknown keys and wrongly typed values are ignored. `layout` is kept
 * when it is an object within the size cap of isViewPrefs.
 */
export function mergeViewPrefs(raw: unknown): ViewPrefs {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const prefs: ViewPrefs = {
    sections: flags(o.sections, DEFAULT_VIEW_PREFS.sections),
    fields: flags(o.fields, DEFAULT_VIEW_PREFS.fields),
    worktreeScope: SCOPES.includes(o.worktreeScope as WorktreeScope) ? (o.worktreeScope as WorktreeScope) : DEFAULT_VIEW_PREFS.worktreeScope,
  };
  if (o.layout && typeof o.layout === 'object' && isViewPrefs({ ...prefs, layout: o.layout })) prefs.layout = o.layout;
  return prefs;
}
