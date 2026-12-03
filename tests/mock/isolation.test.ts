import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Board } from '../../src/monitor/board';
import { FakeClock } from '../../src/monitor/fakeClock';
import { SEVERAL_SESSIONS, getScenario } from '../../src/mock/scenarios';
import { throwingDeps } from '../integration/helpers';

const dir = join(__dirname, '../../src/mock');
const FORBIDDEN = ['fs', 'node:fs', 'fs/promises', 'node:fs/promises', 'child_process', 'node:child_process', 'vscode'];

describe('mock mode isolation', () => {
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));

  it('finds the mock modules', () => {
    expect(files).toEqual(expect.arrayContaining(['scenarios.ts', 'replay.ts']));
  });

  for (const f of files) {
    it(`${f} imports nothing that touches disk, processes or vscode`, () => {
      const src = readFileSync(join(dir, f), 'utf8');
      const specs = [...src.matchAll(/(?:import|export)[^'"`]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\s*\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s+['"]([^'"]+)['"]/gm)]
        .map((m) => m[1] ?? m[2] ?? m[3] ?? m[4]!);
      for (const s of specs) {
        expect(FORBIDDEN, `${f} imports ${s}`).not.toContain(s);
        // only relative imports of other pure modules are allowed
        expect(s.startsWith('./') || s.startsWith('../monitor/contracts') || s.startsWith('../shared/types'), `${f} imports ${s}`).toBe(true);
      }
      expect(src).not.toMatch(/\brequire\s*\(/);
      expect(src).not.toMatch(/\bprocess\.env\b/);
      expect(src).not.toMatch(/Date\.now\s*\(/);
    });
  }

  it('"Several sessions" tracks three scenarios on one board without any live source, Git or detail call', async () => {
    const calls: string[] = [];
    const clock = new FakeClock();
    const board = new Board({ ...throwingDeps(calls), timers: clock, wallNow: () => 0 }, { debounceMs: 10 });
    expect(SEVERAL_SESSIONS).toHaveLength(3);
    for (const id of SEVERAL_SESSIONS) {
      expect(getScenario(id)).toBeDefined();
      expect(board.track({ kind: 'mock', scenario: id, clock })).toBe(true);
    }
    for (const id of SEVERAL_SESSIONS) {
      board.setFocus(`mock:${id}`);
      board.focused.loadMoreCommits();
      board.focused.refresh();
      await board.focused.commitDetail('0000000');
    }
    clock.advance(10_000_000);
    expect(board.getBoard().panes.map((p) => [p.id, p.mode])).toEqual(SEVERAL_SESSIONS.map((id) => [`mock:${id}`, 'mock']));
    expect(calls).toEqual([]);
    board.dispose();
  });
});
