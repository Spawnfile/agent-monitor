// Thin esbuild wrapper: extension host bundle (CJS, Node), webview bundle (IIFE, browser) and webview CSS.
// webview/styles.css @imports the CSS of dockview-core, @xyflow/react and the graph panel; esbuild inlines
// them into dist/webview.css, so the webview loads one stylesheet and the CSP needs no 'unsafe-inline'.
import * as esbuild from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const watch = process.argv.includes('--watch');
const production = process.argv.includes('--production');
const common = { bundle: true, sourcemap: !production, minify: production, logLevel: 'info', target: 'es2022' };

// dockview-core 8 ships its stylesheet only inside the UMD bundle, which injects it as a <style> element at
// runtime (blocked by our CSP). Read that string at build time and hand it to esbuild as a CSS file.
const DOCKVIEW_CSS = 'dockview-core/dist/styles/dockview.css';
const dockviewCss = {
  name: 'dockview-css',
  setup(b) {
    b.onResolve({ filter: /^dockview-core\/dist\/styles\/dockview\.css$/ }, () => ({ path: DOCKVIEW_CSS, namespace: 'dockview-css' }));
    b.onLoad({ filter: /.*/, namespace: 'dockview-css' }, () => {
      const umd = createRequire(import.meta.url).resolve('dockview-core/dist/dockview-core.js');
      const m = readFileSync(umd, 'utf8').match(/\.textContent = ("(?:[^"\\]|\\.)*");/);
      if (!m) throw new Error('dockview-css: stylesheet string not found in dockview-core.js');
      return { contents: JSON.parse(m[1]), loader: 'css' };
    });
  },
};

mkdirSync('dist', { recursive: true });

const ctxs = await Promise.all([
  esbuild.context({ ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', platform: 'node', format: 'cjs', external: ['vscode'] }),
  esbuild.context({
    ...common, entryPoints: ['webview/main.ts'], outfile: 'dist/webview.js', platform: 'browser', format: 'iife',
    jsx: 'automatic', define: { 'process.env.NODE_ENV': production ? '"production"' : '"development"' },
  }),
  esbuild.context({ ...common, sourcemap: false, entryPoints: ['webview/styles.css'], outfile: 'dist/webview.css', plugins: [dockviewCss] }),
]);
if (watch) {
  await Promise.all(ctxs.map((c) => c.watch()));
} else {
  await Promise.all(ctxs.map((c) => c.rebuild()));
  await Promise.all(ctxs.map((c) => c.dispose()));
}
