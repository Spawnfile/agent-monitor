// DEV ONLY: end-to-end visual check of the extension inside a real VS Code (Playwright _electron).
// Uses a throwaway profile (fresh --user-data-dir and --extensions-dir), never the user's own.
//
//   node scripts/build.mjs
//   xvfb-run -a -s "-screen 0 1920x1200x24" node scripts/vscode-e2e.mjs --mode mock [--scenario "Several sessions"]
//   xvfb-run -a -s "-screen 0 1920x1200x24" node scripts/vscode-e2e.mjs --mode live --workspace /path/to/repo
//
// Flags:
//   --mode mock|live        (default mock)
//   --scenario "<label>"    mock: quick-pick label to choose (default: first item)
//   --workspace <dir>       folder to open (live: required; mock: default an empty temp dir)
//   --click "<selector>"    Playwright selector clicked inside the dashboard webview (repeatable);
//                           a screenshot is taken after each click
//   --wait <ms>             settle time after the dashboard opens (default 4000)
//   --out <dir>             output directory for PNGs
//   --code <path>           electron binary (default: resolved from /usr/bin/code)
//   --keep                  keep the temp profile dir
//   --timeout <ms>          overall timeout (default 120000)
//   --steps <file.json>     run a scripted list of steps instead of the default flow. Each step is one of:
//                           {"cmd":"<command title>"}  {"pick":"<text>"} (filter the open quick pick, click first match)
//                           {"rows":true} (log quick-pick rows)  {"click":"<selector>"} / {"clickText":"<text>"}
//                           {"role":"button|checkbox|radio|tab","name":"<accessible name>"} (inside the webview)
//                           {"winClick":"<selector>"} (workbench)  {"key":"Escape"}  {"wait":ms}  {"shot":"<name>"}
//                           {"text":true} (log webview text)  {"size":[w,h]} (window content size)
//                           {"drag":"<sel>","to":"<sel>","at":"left|right|top|bottom|center"} or {"drag":"<sel>","by":[dx,dy]}
//                           (real mouse press-hold-move-release inside the webview)  {"eval":"<js expression>"} (log result)
import { _electron as electron } from 'playwright';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const o = { mode: 'mock', scenario: null, workspace: null, click: [], wait: 4000, out: null, code: null, keep: false, timeout: 120000, steps: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { const v = argv[++i]; if (v === undefined) throw new Error(`missing value for ${a}`); return v; };
    switch (a) {
      case '--mode': o.mode = next(); break;
      case '--scenario': o.scenario = next(); break;
      case '--workspace': o.workspace = resolve(next()); break;
      case '--click': o.click.push(next()); break;
      case '--wait': o.wait = Number(next()); break;
      case '--out': o.out = resolve(next()); break;
      case '--code': o.code = next(); break;
      case '--keep': o.keep = true; break;
      case '--steps': o.steps = JSON.parse(readFileSync(resolve(next()), 'utf8')); break;
      case '--timeout': o.timeout = Number(next()); break;
      case '-h': case '--help':
        console.log('usage: node scripts/vscode-e2e.mjs --mode mock|live [--scenario L] [--workspace D] [--click SEL]... [--out D]');
        process.exit(0);
      default: throw new Error(`unknown flag ${a}`);
    }
  }
  if (!['mock', 'live'].includes(o.mode)) throw new Error(`--mode must be mock or live`);
  if (o.mode === 'live' && !o.workspace) throw new Error('--mode live needs --workspace <dir>');
  o.out ??= join(tmpdir(), 'cal-e2e-out');
  return o;
}

// /usr/bin/code is a shell launcher; Playwright needs the Electron binary next to it (…/code/code).
function findElectron(explicit) {
  if (explicit) return explicit;
  const candidates = [];
  try {
    const launcher = realpathSync('/usr/bin/code'); // /usr/share/code/bin/code
    candidates.push(join(dirname(dirname(launcher)), 'code'));
  } catch { /* not installed there */ }
  candidates.push('/usr/share/code/code', '/opt/visual-studio-code/code', '/snap/code/current/usr/share/code/code');
  const hit = candidates.find((p) => existsSync(p));
  if (!hit) throw new Error(`VS Code electron binary not found (tried ${candidates.join(', ')}); pass --code`);
  return hit;
}

const opts = parseArgs(process.argv.slice(2));
mkdirSync(opts.out, { recursive: true });
if (!existsSync(join(root, 'dist', 'extension.js'))) throw new Error('dist/extension.js missing: run node scripts/build.mjs');

const tmp = mkdtempSync(join(tmpdir(), 'cal-e2e-'));
const userData = join(tmp, 'user-data');
const extDir = join(tmp, 'extensions');
mkdirSync(join(userData, 'User'), { recursive: true });
mkdirSync(extDir, { recursive: true });
writeFileSync(join(userData, 'User', 'settings.json'), JSON.stringify({
  'workbench.colorTheme': 'Default Dark Modern',
  'workbench.startupEditor': 'none',
  'workbench.tips.enabled': false,
  'workbench.enableExperiments': false,
  'workbench.secondarySideBar.defaultVisibility': 'hidden',
  'chat.commandCenter.enabled': false,
  'chat.disableAIFeatures': true,
  'window.titleBarStyle': 'custom',
  'window.dialogStyle': 'custom',
  'window.restoreWindows': 'none',
  'window.newWindowDimensions': 'default',
  'security.workspace.trust.enabled': false,
  'telemetry.telemetryLevel': 'off',
  'update.mode': 'none',
  'extensions.autoUpdate': false,
  'extensions.autoCheckUpdates': false,
  'extensions.ignoreRecommendations': true,
  'git.openRepositoryInParentFolders': 'never',
  'editor.fontSize': 13,
}, null, 2));
const workspace = opts.workspace ?? (() => { const d = join(tmp, 'workspace'); mkdirSync(d); return d; })();

// Strip env that would make Electron run as node or attach to a parent VS Code instance.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  !k.startsWith('VSCODE_') && k !== 'ELECTRON_RUN_AS_NODE' && k !== 'ELECTRON_NO_ATTACH_CONSOLE'));

const log = (...a) => console.log(`[e2e ${new Date().toISOString().slice(11, 19)}]`, ...a);
const webviewErrors = [];
const otherErrors = [];
let app;
let exitCode = 0;
const killer = setTimeout(() => { console.error(`overall timeout ${opts.timeout}ms`); void shutdown(2); }, opts.timeout);

async function shutdown(code) {
  clearTimeout(killer);
  try {
    if (app) {
      const proc = app.process();
      await Promise.race([app.close(), new Promise((r) => setTimeout(r, 8000))]);
      if (proc && proc.exitCode === null) proc.kill('SIGKILL');
    }
  } catch { /* already gone */ }
  if (!opts.keep) rmSync(tmp, { recursive: true, force: true }); else log('kept profile', tmp);
  process.exit(code);
}
process.on('SIGINT', () => void shutdown(130));

async function runCommand(win, title) {
  await win.keyboard.press('F1');
  const input = win.locator('.quick-input-widget input.input');
  await input.waitFor({ state: 'visible', timeout: 10000 });
  await input.fill(`>${title}`);
  const row = win.locator('.quick-input-list .monaco-list-row', { hasText: title }).first();
  await row.waitFor({ state: 'visible', timeout: 10000 });
  await row.click();
}

// Picks the dashboard frame: the inner 'active-frame' of a vscode-webview iframe that hosts #app.
async function findDashboardFrame(win, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const f of win.frames()) {
      if (!f.url().includes('vscode-webview')) continue;
      if (!f.parentFrame() || !f.parentFrame().url().includes('vscode-webview')) continue; // want inner frame
      try {
        if (await f.locator('#app').count()) return f;
      } catch { /* frame detached mid-check */ }
    }
    await win.waitForTimeout(250);
  }
  throw new Error('dashboard webview frame (#app inside vscode-webview) not found');
}

function hookConsole(win) {
  win.on('console', (m) => {
    if (m.type() !== 'error') return;
    const url = m.location()?.url ?? '';
    (url.includes('vscode-webview') ? webviewErrors : otherErrors).push(`${m.text()}${url ? ` (${url.split('?')[0]})` : ''}`);
  });
  win.on('pageerror', (e) => otherErrors.push(`pageerror: ${e.message}`));
}

async function shoot(win, frame, name) {
  const full = join(opts.out, `${name}-window.png`);
  const wv = join(opts.out, `${name}-webview.png`);
  await win.screenshot({ path: full });
  await frame.locator('body').screenshot({ path: wv });
  log('wrote', full);
  log('wrote', wv);
}

async function tryFrame(win, ms) { try { return await findDashboardFrame(win, ms); } catch { return null; } }

let errMark = 0;
let peMark = 0;
async function runSteps(win, steps) {
  for (const st of steps) {
    log('step', JSON.stringify(st));
    if (st.cmd) await runCommand(win, st.cmd);
    else if (st.pick !== undefined) {
      const input = win.locator('.quick-input-widget input.input');
      await input.waitFor({ state: 'visible', timeout: 15000 });
      const rows = win.locator('.quick-input-list .monaco-list-row');
      await rows.first().waitFor({ state: 'visible', timeout: 15000 });
      await input.fill(st.pick);
      await win.waitForTimeout(400);
      const hit = rows.filter({ hasText: st.pick }).first();
      if (await hit.count()) await hit.click(); else await input.press('Enter');
    } else if (st.rows) {
      const rows = win.locator('.quick-input-list .monaco-list-row');
      await rows.first().waitFor({ state: 'visible', timeout: 15000 });
      const t = await rows.evaluateAll((els) => els.map((el) => el.innerText.replace(/\s+/g, ' ').trim()));
      log('quick-pick rows:\n  ' + t.join('\n  '));
    } else if (st.click || st.clickText || st.role) {
      const f = await findDashboardFrame(win, 10000);
      const loc = st.click ? f.locator(st.click) : st.role ? f.getByRole(st.role, { name: st.name, exact: !!st.exact }) : f.getByText(st.clickText, { exact: !!st.exact });
      await loc.first().click({ timeout: 10000 });
      await win.waitForTimeout(st.after ?? 1200);
    } else if (st.winClick) { await win.locator(st.winClick).first().click({ timeout: 10000 }); await win.waitForTimeout(800); }
    else if (st.key) { await win.keyboard.press(st.key); await win.waitForTimeout(300); }
    else if (st.wait) await win.waitForTimeout(st.wait);
    else if (st.size) {
      await app.evaluate(({ BrowserWindow }, [w, h]) => { for (const b of BrowserWindow.getAllWindows()) b.setContentSize(w, h); }, st.size);
      await win.waitForTimeout(1000);
    } else if (st.drag) {
      // Real pointer drag inside the webview: press on `from`, hold, move in small steps to `to` (at `at`:
      // left|right|top|bottom|center of its box, or by `by`:[dx,dy] from the press point), release.
      const f = await findDashboardFrame(win, 10000);
      const a = await f.locator(st.drag).first().boundingBox({ timeout: 10000 });
      if (!a) throw new Error(`drag: no box for ${st.drag}`);
      const sx = a.x + a.width / 2, sy = a.y + a.height / 2;
      let tx = sx, ty = sy;
      if (st.by) { tx = sx + st.by[0]; ty = sy + st.by[1]; }
      else {
        const b = await f.locator(st.to).first().boundingBox({ timeout: 10000 });
        if (!b) throw new Error(`drag: no box for ${st.to}`);
        const at = st.at ?? 'center';
        tx = b.x + b.width / 2; ty = b.y + b.height / 2;
        if (at === 'left') tx = b.x + Math.min(20, b.width * 0.08);
        if (at === 'right') tx = b.x + b.width - Math.min(20, b.width * 0.08);
        if (at === 'top') ty = b.y + Math.min(20, b.height * 0.08);
        if (at === 'bottom') ty = b.y + b.height - Math.min(20, b.height * 0.08);
      }
      log(`drag ${Math.round(sx)},${Math.round(sy)} -> ${Math.round(tx)},${Math.round(ty)}`);
      await win.mouse.move(sx, sy);
      await win.mouse.down();
      await win.waitForTimeout(st.hold ?? 300);
      const n = st.steps ?? 25;
      for (let i = 1; i <= n; i++) { await win.mouse.move(sx + (tx - sx) * i / n, sy + (ty - sy) * i / n); await win.waitForTimeout(20); }
      await win.waitForTimeout(400);
      if (st.shotBeforeRelease) { const pth = join(opts.out, `${st.shotBeforeRelease}-window.png`); await win.screenshot({ path: pth }); log('wrote', pth); }
      await win.mouse.up();
      await win.waitForTimeout(st.after ?? 1200);
    } else if (st.eval) {
      const f = await findDashboardFrame(win, 10000);
      log('eval:', JSON.stringify(await f.evaluate(st.eval)));
    } else if (st.text) {
      const f = await tryFrame(win, 5000);
      log('webview text:', f ? (await f.locator('#app').innerText()).replace(/\s+/g, ' ').trim().slice(0, 1500) : '(no webview)');
    } else if (st.shot) {
      const f = await tryFrame(win, st.noWebview ? 1 : 8000);
      const full = join(opts.out, `${st.shot}-window.png`);
      await win.screenshot({ path: full }); log('wrote', full);
      if (f) { const wv = join(opts.out, `${st.shot}-webview.png`); await f.locator('body').screenshot({ path: wv }); log('wrote', wv); }
      const fresh = webviewErrors.slice(errMark); errMark = webviewErrors.length;
      log(`webview console errors since last shot: ${fresh.length ? fresh.join(' | ') : 'none'}`);
      const pe = otherErrors.slice(peMark).filter((e) => e.startsWith('pageerror') || /Content Security Policy|Refused to/i.test(e)); peMark = otherErrors.length;
      if (pe.length) log(`page errors / CSP since last shot: ${pe.join(' | ')}`);
    }
  }
}

try {
  const executablePath = findElectron(opts.code);
  log('electron', executablePath, '| workspace', workspace);
  app = await electron.launch({
    executablePath,
    env,
    timeout: 60000,
    args: [
      `--extensionDevelopmentPath=${root}`,
      `--user-data-dir=${userData}`,
      `--extensions-dir=${extDir}`,
      '--disable-workspace-trust',
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-telemetry',
      '--disable-updates',
      '--disable-gpu',
      '--no-sandbox',
      '--new-window',
      workspace,
    ],
  });
  const win = await app.firstWindow({ timeout: 60000 });
  hookConsole(win);
  await win.locator('.monaco-workbench').waitFor({ state: 'visible', timeout: 60000 });
  await win.locator('.statusbar').waitFor({ state: 'visible', timeout: 30000 });
  // Size the BrowserWindow (settings.json has no width/height option); after the workbench restored its own state.
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) { w.unmaximize(); w.setContentSize(1600, 1000); w.setPosition(0, 0); }
  });
  await win.waitForTimeout(500);
  log('viewport', JSON.stringify(await win.evaluate(() => ({ w: innerWidth, h: innerHeight }))));
  await win.waitForTimeout(2000); // extension host + extension activation
  // Dismiss any notification toasts so they do not cover the panel.
  await win.keyboard.press('Escape');

  if (opts.steps) { await runSteps(win, opts.steps); throw 'STEPS_DONE'; }
  if (opts.mode === 'mock') {
    await runCommand(win, 'Claude Agent Lens: Open Mock Scenario');
    const rows = win.locator('.quick-input-list .monaco-list-row');
    await rows.first().waitFor({ state: 'visible', timeout: 15000 });
    // Each row has label, description (scenario id) and detail; the first .label-name is the label.
    const labels = await rows.evaluateAll((els) => els.map((el) => [...el.querySelectorAll('.label-name')].map((n) => n.textContent.trim()).find(Boolean) ?? ''));
    log('mock scenarios:', labels.map((l) => JSON.stringify(l)).join(', '));
    if (opts.scenario) {
      const input = win.locator('.quick-input-widget input.input');
      await input.fill(opts.scenario);
      const hit = rows.filter({ hasText: opts.scenario }).first();
      await hit.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {
        throw new Error(`scenario "${opts.scenario}" not in quick pick (have: ${labels.join(' | ')})`);
      });
      await hit.click();
    } else {
      await rows.first().click();
    }
  }
  // Mock opens the panel itself; live relies on auto-follow. Either way run Open Dashboard to make sure it is shown.
  await win.waitForTimeout(1000);
  await runCommand(win, 'Claude Agent Lens: Open Dashboard');

  const frame = await findDashboardFrame(win, 30000);
  await frame.locator('#app .boot').waitFor({ state: 'detached', timeout: 20000 }).catch(() => log('warn: boot placeholder still present'));
  await win.waitForTimeout(opts.wait);
  const base = opts.mode === 'mock' ? `mock-${(opts.scenario ?? 'first').toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : 'live';
  await shoot(win, frame, base);

  for (const [i, sel] of opts.click.entries()) {
    log('click', sel);
    const f = await findDashboardFrame(win, 10000);
    await f.locator(sel).first().click({ timeout: 10000 });
    await win.waitForTimeout(1200);
    await shoot(win, f, `${base}-click${i + 1}`);
  }
  const text = (await frame.locator('#app').innerText()).replace(/\s+/g, ' ').trim();
  log('dashboard text (first 300 chars):', text.slice(0, 300));
} catch (e) {
  if (e === 'STEPS_DONE') { /* scripted run finished */ } else {
  exitCode = 1;
  console.error('E2E FAILED:', e?.stack ?? e);
  try {
    const win = app && (await app.firstWindow({ timeout: 1000 }));
    if (win) { const p = join(opts.out, 'failure-window.png'); await win.screenshot({ path: p }); console.error('failure screenshot', p); }
  } catch { /* nothing to capture */ }
  }
} finally {
  if (webviewErrors.length) { console.log(`webview console errors (${webviewErrors.length}):`); for (const e of webviewErrors) console.log('  ' + e); }
  else console.log('webview console errors: none');
  if (otherErrors.length) { console.log(`workbench console errors (${otherErrors.length}, informational):`); for (const e of otherErrors.slice(0, 20)) console.log('  ' + e); }
  await shutdown(exitCode);
}
