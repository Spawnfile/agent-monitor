import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mergeViewPrefs } from '../../src/monitor/prefs';
import { DEFAULT_VIEW_PREFS, MAX_LAYOUT_CHARS, isViewPrefs } from '../../src/shared/types';

describe('view prefs', () => {
  it('missing or malformed settings give the defaults', () => {
    for (const raw of [undefined, null, 'x', 3, [], {}, { sections: 'all', fields: [1], worktreeScope: 'mine' }]) {
      expect(mergeViewPrefs(raw)).toEqual(DEFAULT_VIEW_PREFS);
    }
  });

  it('valid keys are kept, wrongly typed and unknown keys ignored', () => {
    const p = mergeViewPrefs({
      sections: { commits: false, agents: 'no', extra: false },
      fields: { model: true, paths: 1 },
      worktreeScope: 'active',
      other: true,
    });
    expect(p).toEqual({
      sections: { ...DEFAULT_VIEW_PREFS.sections, commits: false },
      fields: { ...DEFAULT_VIEW_PREFS.fields, model: true },
      worktreeScope: 'active',
    });
    expect(isViewPrefs(p)).toBe(true);
    expect(p.sections).not.toBe(DEFAULT_VIEW_PREFS.sections);
  });

  it('a complete valid value round-trips', () => {
    const full = { sections: { glance: false, agents: false, activity: true, worktrees: false, commits: true, sessionInfo: false, graph: false, inspector: true },
      fields: { agentIds: false, model: true, timestamps: false, errorCounts: false, paths: true }, worktreeScope: 'all' as const };
    expect(mergeViewPrefs(full)).toEqual(full);
    expect(mergeViewPrefs({ ...full, layout: { grid: { root: [] } } })).toEqual({ ...full, layout: { grid: { root: [] } } });
  });

  it('layout is dropped when it is not an object or exceeds MAX_LAYOUT_CHARS', () => {
    for (const layout of ['x', 3, null, { big: 'x'.repeat(MAX_LAYOUT_CHARS) }]) {
      expect(mergeViewPrefs({ layout })).toEqual(DEFAULT_VIEW_PREFS);
    }
  });

  it('package.json contributes claudeAgentLens.view with DEFAULT_VIEW_PREFS as default and a schema for every key', () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8'));
    const view = pkg.contributes.configuration.properties['claudeAgentLens.view'];
    expect(view.type).toBe('object');
    expect(view.default).toEqual(DEFAULT_VIEW_PREFS);
    expect(Object.keys(view.properties.sections.properties)).toEqual(Object.keys(DEFAULT_VIEW_PREFS.sections));
    expect(Object.keys(view.properties.fields.properties)).toEqual(Object.keys(DEFAULT_VIEW_PREFS.fields));
    expect(view.properties.worktreeScope.enum).toEqual(['committed', 'active', 'all']);
    expect(view.properties.layout.type).toBe('object');
  });
});
