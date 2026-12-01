// Runs every mock scenario through the REAL extension pipeline (Replay → reducer → correlate → MonitorController)
// with a fake clock and writes the resulting ViewModels to preview/models/<scenario>[-mid].json.
// The dev preview / screenshots load these, so they show exactly what the extension would render.
// Mock-only: the controller gets dependencies that throw if Live/Git code is ever reached.
import * as esbuild from 'esbuild';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const outDir = join(root, 'preview', 'models');
const MID = { 'parallel-worktrees': 0.4 };

const entry = `
import { MonitorController } from './src/monitor/controller';
import { FakeClock } from './src/monitor/fakeClock';
import { scenarios } from './src/mock/scenarios';
import { stressScenario } from './scripts/stress-scenario';

const boom = (name) => () => { throw new Error(name + ' must not be used in Mock Mode'); };
const deps = {
  createLiveSource: boom('createLiveSource'), collectGit: boom('collectGit'), commitDetail: boom('commitDetail'),
  timers: { now: boom('timers'), setTimeout: boom('timers'), clearTimeout: boom('timers') }, wallNow: boom('wallNow'),
};

// The model never carries activities (they travel as deltas); the preview needs them, so fill from a full resync.
const withActivities = (c) => ({ ...c.getModel(), activities: c.activityResync().flatMap((d) => d.rows) });

export function buildStress() {
  const c = new MonitorController(deps, { debounceMs: 0 });
  c.openMock(stressScenario(), { clock: new FakeClock() });
  c.replayHandle.jumpToEnd();
  const model = withActivities(c);
  c.dispose();
  return model;
}

export function buildModels(mid) {
  const out = [];
  for (const s of scenarios) {
    const c = new MonitorController(deps, { debounceMs: 0 });
    c.openMock(s.id, { clock: new FakeClock() });
    c.replayHandle.jumpToEnd();
    out.push({ name: s.id, model: withActivities(c) });
    c.dispose();
    const frac = mid[s.id];
    if (frac !== undefined) {
      const clock = new FakeClock();
      const m = new MonitorController(deps, { debounceMs: 0 });
      m.openMock(s.id, { clock, autoplay: true });
      clock.advance(Math.round(m.replayHandle.end * frac));
      out.push({ name: s.id + '-mid', model: withActivities(m) });
      m.dispose();
    }
  }
  return out;
}
`;

const tmp = mkdtempSync(join(tmpdir(), 'claude-agent-lens-models-'));
try {
  const outfile = join(tmp, 'models.mjs');
  await esbuild.build({
    stdin: { contents: entry, resolveDir: root, sourcefile: 'mock-models-entry.ts', loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', target: 'es2022', outfile, logLevel: 'warning',
  });
  const { buildModels, buildStress } = await import(pathToFileURL(outfile).href);
  mkdirSync(outDir, { recursive: true });
  const write = (name, model, pretty) => {
    const file = join(outDir, `${name}.json`);
    const text = JSON.stringify(model, null, pretty ? 2 : undefined) + '\n';
    writeFileSync(file, text);
    const { activities, ...rest } = model;
    console.log(`${file.slice(root.length + 1)}  ${(text.length / 1e6).toFixed(2)} MB (model w/o activities ${(JSON.stringify(rest).length / 1e3).toFixed(1)} KB)  ` +
      `state=${model.state} agents=${model.agents.length} activities=${activities.length} commits=${model.git.commits.length} t=${model.replay?.t}/${model.replay?.end}`);
    return text.length;
  };
  for (const { name, model } of buildModels(MID)) write(name, model, true);
  const t0 = performance.now();
  const stress = buildStress();
  console.log(`stress pipeline: ${(performance.now() - t0).toFixed(0)} ms`);
  const size = write('stress-20k', stress, false); // compact: must stay < 20 MB
  if (size >= 20e6) throw new Error(`stress-20k.json is ${size} bytes (limit 20 MB)`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
