// DEV ONLY: deterministic Playwright screenshots of the MOCK preview → docs/screenshots/*.png
//   node scripts/screenshots.mjs          (builds the preview first)
//   node scripts/screenshots.mjs --only overview      (prefix of the output file name)
import { chromium } from 'playwright';
import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const r = spawnSync(process.execPath, [join(root, 'scripts/preview.mjs')], { stdio: 'inherit', cwd: root });
if (r.status !== 0) process.exit(r.status ?? 1);

const outDir = join(root, 'docs', 'screenshots');
mkdirSync(outDir, { recursive: true });
const page0 = pathToFileURL(join(root, 'preview', 'index.html')).href;

// Prefer real-pipeline models (preview/models/*.json from `npm run mock-models`); fall back to the
// hand-written samples in scripts/sample-model.ts when a model file is missing.
const has = (m) => existsSync(join(root, 'preview', 'models', `${m}.json`));
const pick = (model, query, fallback) => (has(model) ? `model=${model}&${query}` : `scenario=${fallback}`);
// Drag a dock tab (pointer events, as a user would) and drop it on another panel: zone 'center' joins that
// panel's group as a tab, 'left' / 'right' / 'top' / 'bottom' splits it.
async function dragTab(page, title, target, zone = 'center') {
  const t = await page.locator('.dv-tab', { hasText: title }).first().boundingBox();
  const g = await page.locator(target).first().boundingBox();
  const at = {
    center: [g.x + g.width / 2, g.y + g.height / 2],
    left: [g.x + 24, g.y + g.height / 2], right: [g.x + g.width - 24, g.y + g.height / 2],
    top: [g.x + g.width / 2, g.y + 24], bottom: [g.x + g.width / 2, g.y + g.height - 24],
  }[zone];
  await page.mouse.move(t.x + 20, t.y + t.height / 2);
  await page.mouse.down();
  await page.mouse.move(t.x + 60, t.y + t.height / 2, { steps: 5 });
  await page.mouse.move(at[0], at[1], { steps: 15 });
  await page.mouse.up();
  await page.waitForTimeout(150);
}
const groupOf = (page, panel) => page.locator('.dv-groupview', { has: page.locator(`.am-pc-${panel}`) });
async function groupAction(page, panel, action) {
  const g = groupOf(page, panel);
  await g.hover();
  await g.locator(action).click();
}

// Pin panels to another tracked session through Customize view's "Add" row, as a user would.
async function addPanel(page, type, session) {
  await page.click('[data-focus="customize"]');
  await page.selectOption('[data-focus="add-type"]', type);
  await page.selectOption('[data-focus="add-session"]', session);
  await page.click('[data-focus="add-go"]');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
}
// Two sessions side by side: Agent graph of session 1 (focused) and of session 2, Activity of session 2 under them.
async function compare(page) {
  await page.click('[data-focus="customize"]');
  await page.click('[data-focus="pref-p-activity"]');
  await page.keyboard.press('Escape');
  await addPanel(page, 'graph', 'mock:uploader');
  await addPanel(page, 'activity', 'mock:uploader');
}
const nodeText = (page, panel, text) => page.locator(`.am-slot[data-pid="${panel}"] .react-flow__node`, { hasText: text }).first().click();
// Fit, then zoom out one notch so edge nodes keep some margin.
const fit = async (page, panel, notch = 60) => {
  const slot = page.locator(`.am-slot[data-pid="${panel}"]`);
  await slot.locator('button', { hasText: /^Fit$/ }).first().click();
  await page.waitForTimeout(300);
  const b = await slot.locator('.react-flow').first().boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.wheel(0, notch);
  await page.waitForTimeout(300);
};
const node = (page, panel, i) => page.locator(`.am-slot[data-pid="${panel}"] .react-flow__node`).nth(i).click();

const shots = [
  { file: 'overview-live-mock-dark.png', q: pick('parallel-worktrees-mid', 'follow=1', 'overview'), theme: 'dark' },
  // Spec: nested agent with success + error + truncated output. The pipeline's nested agent only runs `ls`,
  // so this shot uses the hand-written sample; the pipeline variant is captured separately below.
  { file: 'agent-detail-terminal-dark.png', q: 'scenario=agent-detail-terminal', theme: 'dark' },
  { file: 'agent-detail-terminal-pipeline-dark.png', q: pick('parallel-worktrees', 'agent=mock-agent-0a&tab=terminal', 'agent-detail-terminal'), theme: 'dark' },
  { file: 'worktree-commit-graph-dark.png', q: pick('merge-detached', 'agent=mock-agent-1x&commit=398dd0a&wt=/mock/repo-wt/inspect', 'worktree-commit-graph'), theme: 'dark' },
  { file: 'replay-completed-light.png', q: pick('parallel-worktrees', '', 'replay-completed'), theme: 'light' },
  { file: 'empty-degraded-dark.png', q: pick('empty', '', 'empty-degraded'), theme: 'dark' },
  { file: 'narrow-panel.png', q: pick('parallel-worktrees-mid', 'agent=mock-agent-0d', 'narrow'), theme: 'dark', width: 640 },
  { file: 'long-names-1100-dark.png', q: 'scenario=long-names', theme: 'dark', width: 1100 },
  { file: 'dock-default-dark.png', q: pick('parallel-worktrees-mid', '', 'overview'), theme: 'dark' },
  { file: 'dock-default-light.png', q: pick('parallel-worktrees-mid', '', 'overview'), theme: 'light' },
  {
    // Rearranged by dragging: Activity joins the graph as a tab, the git tabs fold away, the Inspector takes the right column.
    file: 'dock-rearranged-dark.png', q: pick('parallel-worktrees-mid', '', 'overview'), theme: 'dark',
    act: async (page) => {
      await dragTab(page, 'Activity', '.am-pc-graph', 'center');
      await page.locator('.dv-tab', { hasText: 'Agent graph' }).click();
      await groupAction(page, 'commits', '.ga-fold');
      await page.locator('.react-flow__node').nth(1).click().catch(() => {});
    },
  },
  {
    file: 'dock-inspector-maximized-dark.png', q: pick('parallel-worktrees-mid', '', 'overview'), theme: 'dark',
    act: async (page) => {
      await page.locator('.react-flow__node').nth(1).click().catch(() => {});
      await groupAction(page, 'inspector', '.ga-max');
    },
  },
  { file: 'board-dark.png', q: 'board=3', theme: 'dark' },
  { file: 'board-narrow-dark.png', q: 'board=3', theme: 'dark', width: 640 },
  { file: 'board-light.png', q: 'board=3', theme: 'light' },
  { file: 'customize-open-dark.png', q: 'board=3&focus=mock:ingest', theme: 'dark', act: (page) => page.click('[data-focus="customize"]') },
  { file: 'detail-sections-hidden-dark.png', q: 'board=3&focus=mock:ingest&hide=glance,worktrees&nofield=timestamps', theme: 'dark' },
  // Panels per session (PLAN-0.2 §8): the focus-bound Inspector follows the last node clicked in either graph.
  { file: 'sessions-compare-dark.png', q: 'board=3&focus=mock:ingest', theme: 'dark', act: async (page) => { await compare(page); await node(page, 'graph', 2); } },
  { file: 'sessions-compare-inspect2-dark.png', q: 'board=3&focus=mock:ingest', theme: 'dark', act: async (page) => { await compare(page); await node(page, 'graph', 2); await node(page, 'graph~2', 1); } },
  { file: 'sessions-compare-light.png', q: 'board=3&focus=mock:ingest', theme: 'light', act: async (page) => { await compare(page); await node(page, 'graph~2', 0); } },
  {
    // A pinned panel whose session stopped being tracked.
    file: 'sessions-untracked-dark.png', q: 'board=3&focus=mock:ingest', theme: 'dark',
    act: async (page) => {
      await addPanel(page, 'graph', 'mock:uploader');
      await page.click('[data-focus="switch:*"]');
      await page.click('[data-focus="untrack:mock:uploader"]');
      await page.click('[data-focus="open:mock:ingest"]');
    },
  },
  {
    file: 'add-panel-popover-dark.png', q: 'board=3&focus=mock:ingest', theme: 'dark',
    act: (page) => groupAction(page, 'activity', '.ga-add'),
  },
  // README shots: readme=1 shows the sample sessions as live ones; `clean` fails the run if Mock Mode leaks into the page.
  { file: 'readme-board.png', q: 'board=3&readme=1', theme: 'dark', clean: true },
  {
    // Second session's graph docked under the first, so both graphs get the full column width.
    file: 'readme-compare.png', q: 'board=3&focus=mock:ingest&readme=1&hide=glance', theme: 'dark', clean: true,
    act: async (page) => {
      await page.click('[data-focus="customize"]');
      await page.click('[data-focus="pref-p-activity"]');
      await page.keyboard.press('Escape');
      await addPanel(page, 'graph', 'mock:uploader');
      await dragTab(page, 'Fix flaky upload', '.dv-groupview:has(.am-pc-graph)', 'bottom');
      // Widen the graph column, then give the Inspector most of the right column's height.
      const sash = async (x, y, dx, dy) => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y + dy, { steps: 10 }); await page.mouse.up(); await page.waitForTimeout(300); };
      const ins = await groupOf(page, 'inspector').boundingBox();
      await sash(ins.x - 1, ins.y + 200, 300, 0);
      const com = await groupOf(page, 'commits').boundingBox();
      await sash(com.x + com.width / 2, com.y - 1, 0, 120); // keep the Inspector shorter than its content: .in-session grows to fill spare height
      await nodeText(page, 'graph~2', '5a7c3e1');
      await fit(page, 'graph');
      await fit(page, 'graph~2');
      await page.mouse.move(700, 10);
    },
  },
  {
    file: 'readme-graph.png', q: 'board=3&focus=mock:ingest&readme=1', theme: 'dark', clean: true,
    act: async (page) => {
      await nodeText(page, 'graph', 'test-writer');
      await fit(page, 'graph', 20);
      const com = await groupOf(page, 'commits').boundingBox();
      await page.mouse.move(com.x + com.width / 2, com.y - 1);
      await page.mouse.down();
      await page.mouse.move(com.x + com.width / 2, com.y + 110, { steps: 10 });
      await page.mouse.up();
      await page.mouse.move(700, 10);
    },
  },
  { file: 'robustness-dark.png', q: pick('robustness', 'tab=terminal&agent=root', 'overview'), theme: 'dark', optional: true },
];
const bench = process.argv.includes('--bench');
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;

const browser = await chromium.launch();
let failed = false;
if (bench) { await runBench(); await browser.close(); process.exit(0); }
for (const s of shots.filter((x) => !only || x.file.startsWith(only))) {
  const ctx = await browser.newContext({
    viewport: { width: s.width ?? 1440, height: 900 },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    colorScheme: s.theme,
    timezoneId: 'UTC',
    locale: 'en-US',
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  // The webview CSP has no 'unsafe-inline': any blocked style or script is a bug.
  await page.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`)));
  await page.goto(`${page0}?${s.q}&theme=${s.theme}`);
  await page.waitForSelector('.shell');
  await page.waitForTimeout(400); // row batches, commit/activity detail round-trips, rAF renders
  if (s.act) { await s.act(page); await page.waitForTimeout(150); }
  await page.evaluate(() => document.fonts.ready);
  if (s.clean) {
    const leak = await page.evaluate(() => document.body.innerText.match(/.{0,30}(mock|synthetic|scenario).{0,30}/i)?.[0]);
    if (leak) errors.push(`readme shot shows Mock Mode text: "${leak}"`);
  }
  await page.screenshot({ path: join(outDir, s.file) });
  if (errors.length) { failed = true; console.error(`${s.file}: page errors:\n  ${errors.join('\n  ')}`); }
  console.log(`wrote docs/screenshots/${s.file}`);
  await ctx.close();
}
await browser.close();
if (failed) process.exit(1);

// ---------------- performance benchmark (--bench) ----------------
// Long-session check: 20k activities through the real delta protocol. Prefers preview/models/stress-20k.json
// (host-generated); falls back to the synthetic stress scenario in scripts/sample-model.ts.
async function runBench() {
  const q = has('stress-20k') ? 'model=stress-20k' : 'scenario=stress-20k';
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', timezoneId: 'UTC' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${page0}?${q}&theme=dark`);
  await page.waitForFunction(() => window.__amPreview && window.__amPreview.t.posted !== undefined, null, { timeout: 120000 });
  const total = await page.evaluate(() => document.querySelectorAll('x').length + 0);
  await page.waitForFunction(() => {
    const c = document.querySelector('#tab-timeline .tab-count');
    return c && Number(c.textContent) >= 20000 && document.querySelector('.tl-item');
  }, null, { timeout: 120000, polling: 'raf' });
  const first = await page.evaluate(() => ({
    load: window.__amPreview.t.load,
    post: window.__amPreview.t.posted - window.__amPreview.t.post,
    firstRender: performance.now() - window.__amPreview.t.post,
    render: performance.getEntriesByName('am-render').at(-1)?.duration,
    rows: document.querySelectorAll('.tl-item').length,
  }));
  const deltas = await page.evaluate(async () => {
    const out = [];
    const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    const base = Date.parse('2026-12-01T00:00:00Z');
    for (let i = 0; i < 30; i++) {
      const row = { id: 'bench-' + i, seq: 1e6 + i, agentKey: 'x', kind: 'tool', tool: 'Bash', category: 'shell', summary: 'echo bench ' + i, state: 'ok', ts: new Date(base + i * 1000).toISOString(),
        result: { preview: 'bench', hasMore: false, hasStderr: false, truncated: false, sourceTruncated: false, interrupted: false, isError: false, exitCode: 'not-recorded' } };
      window.__amPreview.delta([row]);
      const apply = performance.getEntriesByName('am-apply').at(-1)?.duration ?? 0;
      await frame();
      const render = performance.getEntriesByName('am-render').at(-1)?.duration ?? 0;
      out.push(apply + render);
    }
    out.sort((a, b) => a - b);
    return { median: out[Math.floor(out.length / 2)], p90: out[Math.floor(out.length * 0.9)], max: out[out.length - 1] };
  });
  // Patch delta: an existing row gets its result (same position).
  const patch = await page.evaluate(async () => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    const row = { id: 'bench-29', seq: 1e6 + 29, agentKey: 'x', kind: 'tool', tool: 'Bash', category: 'shell', summary: 'echo bench 29', state: 'error', ts: new Date(Date.parse('2026-12-01T00:00:00Z') + 29000).toISOString(),
      result: { preview: 'failed', hasMore: false, hasStderr: true, truncated: false, sourceTruncated: false, interrupted: false, isError: true, exitCode: 1 } };
    window.__amPreview.delta([row]);
    const apply = performance.getEntriesByName('am-apply').at(-1)?.duration ?? 0;
    await frame();
    return apply + (performance.getEntriesByName('am-render').at(-1)?.duration ?? 0);
  });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('HeapProfiler.collectGarbage');
  const heap = await cdp.send('Runtime.getHeapUsage');
  const fmt = (n) => `${n.toFixed(1)} ms`;
  console.log(`bench source: ${q}`);
  console.log(`data load/parse (shim, not counted): ${fmt(first.load)}`);
  console.log(`post model + 20k rows in ${Math.ceil(20000 / 500)} batches: ${fmt(first.post)}`);
  console.log(`first render complete after post: ${fmt(first.firstRender)} (last render pass ${fmt(first.render ?? 0)}, ${first.rows} rows in DOM)`);
  console.log(`1-row append delta (apply + render): median ${fmt(deltas.median)}, p90 ${fmt(deltas.p90)}, max ${fmt(deltas.max)}`);
  console.log(`1-row patch delta (apply + render): ${fmt(patch)}`);
  console.log(`JS heap after GC: ${(heap.usedSize / 1048576).toFixed(1)} MB`);
  if (errors.length) console.error('page errors:', errors);
  void total;
  await ctx.close();
}
