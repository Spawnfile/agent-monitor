// DEV ONLY: builds a static browser preview of the webview fed with MOCK ViewModels.
//   node scripts/preview.mjs            → preview/index.html?scenario=<id>&theme=dark|light
//   Board of tracked sessions:            index.html?board=3[&focus=mock:ingest]
//   README shots:                         &readme=1 → same data shown as a live session (no mock banner, badge or replay bar)
//   View prefs:                           &hide=agents,commits (sections)  &show=model,paths (details)  &nofield=timestamps
//   node scripts/preview.mjs --no-build → skip scripts/build.mjs (used by screenshots.mjs after one build)
// No server: the page is opened from file://. Uses the same webviewHtml() + webview bundle as the extension.
import * as esbuild from 'esbuild';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync, rmSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'preview');
process.chdir(root);

if (!process.argv.includes('--no-build')) {
  const r = spawnSync(process.execPath, ['scripts/build.mjs'], { stdio: 'inherit' });
  // The preview bundles webview/main.ts itself; a failing extension-host build must not block it.
  if (r.status !== 0) console.warn('[preview] scripts/build.mjs failed (see above); continuing with the webview sources directly.');
}

// Do not wipe preview/: preview/models/*.json is written by the integration pipeline.
mkdirSync(out, { recursive: true });

// Real-pipeline ViewModels (preview/models/<name>.json) become small data scripts loaded on demand by the
// shim (file:// pages cannot fetch). They are not embedded in the bundle, so huge models stay cheap.
const modelsDir = join(out, 'models');
const dataDir = join(out, 'models-data');
mkdirSync(dataDir, { recursive: true });
const pipelineModels = [];
if (existsSync(modelsDir)) {
  for (const f of readdirSync(modelsDir).filter((n) => n.endsWith('.json')).sort()) {
    const name = f.replace(/\.json$/, '');
    const text = readFileSync(join(modelsDir, f), 'utf8');
    try { JSON.parse(text); } catch (e) { console.warn(`[preview] skipping ${f}: ${e.message}`); continue; }
    writeFileSync(join(dataDir, `${name}.js`), `(window.__AM_PIPELINE__ = window.__AM_PIPELINE__ || {})[${JSON.stringify(name)}] = JSON.parse(${JSON.stringify(text)});\n`);
    pipelineModels.push(name);
  }
}

// Shim for acquireVsCodeApi: plays the extension host, speaking the real protocol:
// model (activities: []) → activities reset + row batches → activityDetail / commitDetail / loadMoreCommits on request.
const shim = `
import { scenarios, commitDetailText, lighten, stressScenario, boardPanes as samplePanes, boardScenario, readmePane } from './scripts/sample-model.ts';
import { DEFAULT_VIEW_PREFS } from './src/shared/types.ts';
const params = new URLSearchParams(location.search);
const nonce = document.currentScript && document.currentScript.nonce;
const BATCH = 500;
window.__amPreview = { scenario: null, posted: [], t: {} };

function loadPipeline(name) {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.nonce = nonce;
    el.src = 'models-data/' + encodeURIComponent(name) + '.js';
    el.onload = () => (window.__AM_PIPELINE__ && window.__AM_PIPELINE__[name]) ? resolve(window.__AM_PIPELINE__[name]) : reject(new Error('empty'));
    el.onerror = () => reject(new Error('missing preview/models/' + name + '.json'));
    document.head.appendChild(el);
  });
}

// readme=1: present the sample data as a live session. Ids keep their shape (pane ids, activity ids, shas);
// only visible text and the source mode change, so every round-trip still resolves.
const README = params.get('readme') === '1';
const boardPanes = () => (README ? samplePanes().map((p) => ({ ...p, ...readmePane[p.id] })) : samplePanes());
const REWRITE = [
  [' (mock)', ''], ['Mock Author <mock@example.invalid>', 'Sam Ortiz <sam@example.com>'], ['claude-mock-model', 'claude-opus-4-5'],
  ['mock00000001', '8b2f61d0e4a7'], ['demo-ingest', 'ingest-api'], ['demo-uploader', 'uploader'], ['demo-config', 'config-service'],
  ['/work/', '/home/dev/'], ['-work-', '-home-dev-'], ['@demo/', '@ingest/'], ['DEMO-142', 'ING-142'],
];
function asLive(msg) {
  let json = JSON.stringify(msg);
  for (const [a, b] of REWRITE) json = json.split(a).join(b);
  const m = JSON.parse(json);
  if (m.type === 'model' && m.model) { if (m.model.mode === 'mock') m.model.mode = 'live'; delete m.model.replay; }
  if (m.type === 'board') m.board.panes = m.board.panes.map((p) => ({ ...p, mode: p.mode === 'mock' ? 'live' : p.mode }));
  return m;
}
let scn, model, rows, state, board = null;
let prefs = structuredClone(DEFAULT_VIEW_PREFS);
for (const k of (params.get('hide') ?? '').split(',').filter(Boolean)) if (k in prefs.sections) prefs.sections[k] = false;
for (const k of (params.get('show') ?? '').split(',').filter(Boolean)) if (k in prefs.fields) prefs.fields[k] = true;
for (const k of (params.get('nofield') ?? '').split(',').filter(Boolean)) if (k in prefs.fields) prefs.fields[k] = false;

// Board preview: every pane is its own source (scenario, model, rows, epoch), keyed by pane id, as the host
// keeps one controller per tracked session. Single-scenario preview: one source.
const sources = {};
function paneSource(id) {
  if (!sources[id]) {
    const sc = scenarios.find((s) => s.id === boardScenario[id]) ?? scenarios[0];
    const m = structuredClone({ ...sc.model, activities: [] });
    const pane = board.panes.find((p) => p.id === id);
    if (pane && m.session) m.session = { ...m.session, sessionId: pane.id, title: pane.title };
    if (pane?.project) m.project = pane.project;
    sources[id] = { scn: sc, model: m, rows: sc.model.activities, epoch: 1 };
  }
  return sources[id];
}
let single = null;
/** Source of a message's session; untagged = the focused one. */
const focusId = () => (board ? board.focus : single.id);
const srcOf = (id) => (board ? (id || board.focus ? paneSource(id || board.focus) : null) : single);

export const ready = (async () => {
  const name = params.get('model');
  const t0 = performance.now();
  if (name) {
    try {
      const data = await loadPipeline(name);
      const vm = data.model ?? data;
      const lit = lighten(vm.activities ?? []);
      scn = { id: 'model:' + name, theme: 'dark', model: { ...vm, activities: lit.rows }, ui: data.ui ?? {}, detail: (id) => lit.details.get(id) };
    } catch (e) {
      if (name !== 'stress-20k') throw e;
      scn = stressScenario(Number(params.get('n') ?? 20000)); // fallback when the host-generated file is absent
    }
  } else if (params.get('scenario') === 'stress-20k') {
    scn = stressScenario(Number(params.get('n') ?? 20000));
  } else if (params.get('board')) {
    const panes = boardPanes().slice(0, Math.max(1, Number(params.get('board')) || 3));
    const focus = panes.some((p) => p.id === params.get('focus')) ? params.get('focus') : null;
    board = { panes, focus: panes.length === 1 ? panes[0].id : focus };
    scn = paneSource(board.focus ?? panes[0].id).scn;
  } else {
    scn = scenarios.find((s) => s.id === params.get('scenario')) ?? scenarios[0];
  }
  window.__amPreview.t.load = performance.now() - t0;
  window.__amPreview.scenario = scn.id;
  rows = scn.model.activities;
  model = { ...structuredClone({ ...scn.model, activities: [] }) };
  if (board?.focus) model = paneSource(board.focus).model;
  if (!board) single = { id: model.session?.sessionId ?? '', scn, model, rows, epoch: 1 };
  const theme = params.get('theme') === 'light' || params.get('theme') === 'dark' ? params.get('theme') : scn.theme;
  document.body.classList.add(theme === 'light' ? 'vscode-light' : 'vscode-dark');
  document.title = 'Claude Agent Lens preview: ' + scn.id + ' (mock data)';
  state = { v: 1, ...scn.ui };
  // Optional UI presets via query: agent=<agentId|root> tab= commit=<sha prefix> wt=<path> open=1 follow=1
  const qa = params.get('agent');
  if (qa) {
    const a = model.agents.find((x) => (qa === 'root' ? x.agentId === null : x.agentId === qa || x.key === qa));
    if (a) state.selectedAgent = a.key;
  }
  if (params.get('tab')) state.tab = params.get('tab');
  if (params.get('commit')) state.selectedCommit = model.git.commits.find((c) => c.sha.startsWith(params.get('commit')))?.sha ?? null;
  if (params.get('wt')) state.selectedWorktree = params.get('wt');
  if (params.get('open') === '1') state.detailsOpen = true;
  if (params.get('follow') === '1') state.follow = true;
})();

const dispatch = (msg) => window.dispatchEvent(new MessageEvent('message', { data: README ? asLive(msg) : msg }));
const send = (msg, delay = 0) => setTimeout(() => dispatch(msg), delay);
/** Inspect target per session, as the host stores it; replayed after the session's model. */
const inspectStore = {};
let subscribed = [];

/** One session's full stream, in the host's order: model, activities (reset + batches), select, inspect. */
function stream(id) {
  const src = srcOf(id);
  if (!src) return;
  const session = id;
  dispatch({ type: 'model', session, model: src.model });
  dispatch({ type: 'activities', session, epoch: src.epoch, reset: true, rows: src.rows.slice(0, BATCH), total: src.rows.length });
  for (let i = BATCH; i < src.rows.length; i += BATCH) {
    dispatch({ type: 'activities', session, epoch: src.epoch, reset: false, rows: src.rows.slice(i, i + BATCH), total: src.rows.length });
  }
  dispatch({ type: 'select', session, agentKey: null });
  if (id in inspectStore) dispatch({ type: 'inspect', session, target: inspectStore[id] });
}

function sendAll() {
  window.__amPreview.t.post = performance.now();
  if (board) {
    dispatch({ type: 'prefs', prefs });
    dispatch({ type: 'board', board });
  } else if (params.get('hide') || params.get('show') || params.get('nofield')) dispatch({ type: 'prefs', prefs });
  const focus = focusId();
  if (focus !== null) stream(focus);
  for (const id of subscribed) if (id !== focus) stream(id);
  window.__amPreview.t.posted = performance.now();
}
// Test hook: deliver a delta to the focused session exactly as the host would.
window.__amPreview.delta = (newRows, reset = false) => {
  const src = srcOf('');
  dispatch({ type: 'activities', session: focusId(), epoch: src.epoch, reset, rows: newRows, total: src.rows.length + newRows.length });
};

const tracked = (id) => !board || board.panes.some((p) => p.id === id);

window.acquireVsCodeApi = () => ({
  getState: () => state,
  setState: (s) => { state = s; },
  postMessage: (msg) => {
    window.__amPreview.posted.push(msg);
    const sid = msg.session ?? focusId();
    const src = srcOf(msg.session);
    if (msg.type === 'ready') setTimeout(sendAll, 0);
    else if (msg.type === 'refresh') { const f = srcOf(''); if (f) send({ type: 'model', session: focusId(), model: f.model }); }
    else if (msg.type === 'setPrefs') { prefs = msg.prefs; send({ type: 'prefs', prefs }); }
    else if (msg.type === 'subscribe') {
      const added = msg.sessions.filter((id) => !subscribed.includes(id) && id !== focusId() && tracked(id));
      subscribed = msg.sessions;
      setTimeout(() => added.forEach(stream), 0);
    }
    else if (msg.type === 'inspect') inspectStore[sid] = msg.target;
    else if (msg.type === 'trackSession') {
      // Preview: track that pane again, or the first sample pane that is not tracked, as if the user picked it.
      const all = boardPanes();
      const next = board && all.find((p) => (!msg.id || p.id === msg.id) && !board.panes.some((x) => x.id === p.id));
      if (next) { board = { ...board, panes: [...board.panes, next] }; send({ type: 'board', board }); if (subscribed.includes(next.id)) setTimeout(() => stream(next.id), 0); }
      else console.info('[preview] the host would open its session picker here');
    }
    else if (msg.type === 'focusSession' && board) {
      board = { ...board, focus: msg.id };
      send({ type: 'board', board });
      if (msg.id && !subscribed.includes(msg.id)) setTimeout(() => stream(msg.id), 0);
    } else if (msg.type === 'untrackSession' && board) {
      const panes = board.panes.filter((p) => p.id !== msg.id);
      const focus = panes.length === 1 ? panes[0].id : board.focus === msg.id ? null : board.focus;
      const changed = focus !== board.focus;
      board = { panes, focus };
      send({ type: 'board', board });
      if (changed && focus && !subscribed.includes(focus)) setTimeout(() => stream(focus), 0);
    }
    else if (!src) return;
    else if (msg.type === 'commitDetail') send({ type: 'commitDetail', session: sid, sha: msg.sha, text: commitDetailText(msg.sha, src.model) });
    else if (msg.type === 'activityDetail') {
      const d = src.scn.detail && src.scn.detail(msg.id);
      send({ type: 'activityDetail', session: sid, id: msg.id, command: d && d.command, result: d ? d.result : null, error: d ? d.error : 'Output not found for this activity (preview).' }, 30);
    } else if (msg.type === 'loadMoreCommits') {
      // Preview: append a stub for every parent beyond the horizon, then report the history as complete.
      const m = src.model;
      const have = new Set(m.git.commits.map((c) => c.sha));
      const older = [];
      for (const c of m.git.commits) for (const p of c.parents) if (!have.has(p)) { have.add(p); older.push({ sha: p, parents: [], subject: 'Older commit (loaded on request, preview)', refs: [], worktreeHeads: [], attributions: [] }); }
      src.model = { ...m, git: { ...m.git, commits: [...m.git.commits, ...older], truncated: false, limit: m.git.limit + 100 } };
      send({ type: 'model', session: sid, model: src.model }, 200);
    } else if (msg.type === 'replay' && src.model.replay) {
      const r = src.model.replay;
      if (msg.action === 'play') r.playing = true;
      if (msg.action === 'pause') r.playing = false;
      if (msg.action === 'step') r.t = Math.min(r.end, r.t + 60000);
      if (msg.action === 'reset') { r.t = 0; r.playing = false; }
      if (msg.action === 'speed') r.speed = Number(msg.value);
      if (msg.action === 'scenario') r.scenario = String(msg.value);
      send({ type: 'model', session: sid, model: { ...src.model } });
    }
  },
});
`;

await esbuild.build({
  // main.ts runs only after the shim has loaded its data, exactly once.
  stdin: { contents: `import { ready } from './__shim__';\nready.then(() => import('./webview/main.ts'));\n`, resolveDir: root, sourcefile: 'preview-entry.ts', loader: 'ts' },
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  outfile: join(out, 'preview.js'),
  logLevel: 'warning',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"development"' },
  plugins: [{
    name: 'shim',
    setup(b) {
      b.onResolve({ filter: /^\.\/__shim__$/ }, () => ({ path: 'shim', namespace: 'shim' }));
      b.onLoad({ filter: /.*/, namespace: 'shim' }, () => ({ contents: shim, loader: 'js', resolveDir: root }));
    },
  }],
});

cpSync(join(root, 'dist', 'webview.css'), join(out, 'webview.css')); // bundled by build.mjs (styles.css + its @imports)
cpSync(join(root, 'scripts', 'preview-theme.css'), join(out, 'preview-theme.css'));

// Render the HTML with the real webviewHtml().
const tmp = join(out, '.webviewHtml.mjs');
await esbuild.build({ entryPoints: [join(root, 'src/ui/webviewHtml.ts')], bundle: true, format: 'esm', platform: 'node', outfile: tmp, logLevel: 'warning' });
const { webviewHtml } = await import(pathToFileURL(tmp).href);
rmSync(tmp);
const nonce = 'previewNonce0123456789';
writeFileSync(join(out, 'index.html'), webviewHtml({
  scriptUri: 'preview.js',
  styleUri: 'preview-theme.css',
  extraStyleUris: ['webview.css'],
  cspSource: "'self' file:",
  nonce,
}));

// Plain index of scenarios (no script).
const scnTmp = join(out, '.scn.mjs');
await esbuild.build({ entryPoints: [join(root, 'scripts/sample-model.ts')], bundle: true, format: 'esm', platform: 'neutral', outfile: scnTmp, logLevel: 'warning' });
const { scenarios } = await import(pathToFileURL(scnTmp).href);
rmSync(scnTmp);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
writeFileSync(join(out, 'scenarios.html'), `<!DOCTYPE html><meta charset="utf-8"><title>Claude Agent Lens preview scenarios (mock data)</title>
<h1>Claude Agent Lens preview: mock scenarios</h1><p>All data is synthetic.</p><ul>
${pipelineModels.map((n) => `<li><a href="index.html?model=${esc(n)}&amp;theme=dark">Pipeline model: ${esc(n)}</a> (<a href="index.html?model=${esc(n)}&amp;theme=light">light</a>)</li>`).join('\n')}
${scenarios.map((s) => `<li><a href="index.html?scenario=${esc(s.id)}&amp;theme=dark">${esc(s.label)}</a> (<a href="index.html?scenario=${esc(s.id)}&amp;theme=light">light</a>)</li>`).join('\n')}
</ul>`);

console.log(`Preview written: ${pathToFileURL(join(out, 'scenarios.html')).href}`);
