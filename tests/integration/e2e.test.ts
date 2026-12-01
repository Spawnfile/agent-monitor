// End-to-end: every mock scenario through the real pipeline (Replay → reducer → correlate → controller → ViewModel).
import { describe, it, expect } from 'vitest';
import { scenarios, FAKE_SECRET } from '../../src/mock/scenarios';
import { FakeClock } from '../../src/monitor/fakeClock';
import type { ViewModel } from '../../src/shared/types';
import { mockController, strings } from './helpers';

/** Fields that carry untrusted plain text (log / terminal / git text). The UI must render them as text nodes. */
const TEXT_FIELDS = new Set(['summary', 'preview', 'stdout', 'stderr', 'description', 'subject', 'statusEvidence', 'message', 'evidence', 'title', 'label']);

function run(id: string, stepwise: boolean) {
  const r = mockController();
  r.c.openMock(id, { clock: new FakeClock() });
  if (stepwise) while (r.c.replayHandle!.step()) { /* every intermediate model is checked too */ }
  else r.c.replayHandle!.jumpToEnd();
  return r;
}
const runToEnd = (id: string, stepwise: boolean): ViewModel[] => run(id, stepwise).models;

function checkStrings(v: unknown): void {
  for (const { path, key, value } of strings(v)) {
    expect(value, path).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f\u009b]/);
    expect(value, path).not.toContain(FAKE_SECRET);
    if (!TEXT_FIELDS.has(key)) expect(value.toLowerCase(), `${path} is structural`).not.toContain('<script');
  }
}

describe('mock scenarios end-to-end', () => {
  for (const s of scenarios) {
    it(`${s.id}: every model, delta and detail is JSON-serializable and sanitized`, async () => {
      const { models, acts, c } = run(s.id, true);
      expect(models.length).toBe(s.events.length + 2); // openMock (reset) emits twice: reset op + explicit emit
      for (const vm of models) {
        expect(vm.activities).toEqual([]);
        expect(JSON.parse(JSON.stringify(vm))).toEqual(vm);
        checkStrings(vm);
      }
      for (const d of acts.deltas) {
        expect(JSON.parse(JSON.stringify(d))).toEqual(d);
        checkStrings(d);
      }
      for (const row of acts.rows()) {
        const det = await c.activityDetail(row.id);
        expect(det && !det.error, row.id).toBe(true);
        checkStrings(det);
      }
      const end = runToEnd(s.id, false).at(-1)!;
      const last = models.at(-1)!;
      expect({ ...end, replay: undefined }).toEqual({ ...last, replay: undefined });
    });
  }

  it('robustness: hostile HTML stays literal text (escaping is the UI\'s job), ANSI and secrets are gone', async () => {
    const { models, acts, c } = run('robustness', false);
    const vm = models.at(-1)!;
    const details = await Promise.all(acts.rows().map((r) => c.activityDetail(r.id)));
    const all = strings([vm, acts.deltas, details]);
    const withScript = all.filter((s) => s.value.includes('<script>alert(1)</script>'));
    expect(withScript.length).toBeGreaterThan(0);
    for (const s of withScript) expect(TEXT_FIELDS.has(s.key), s.path).toBe(true);
    expect(all.some((s) => s.value.includes('&lt;script'))).toBe(false); // host does not pre-escape
    expect(all.some((s) => s.value.includes('‹masked›'))).toBe(true);
    expect(vm.diagnostics.malformed).toBeGreaterThan(0);
    expect(vm.diagnostics.duplicates).toBeGreaterThan(0);
  });
});
