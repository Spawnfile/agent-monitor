// HTML shell for the Claude Agent Lens webview. Shared by the extension panel and the dev preview.
// Strict CSP: no inline styles, only the single nonce'd script, local resources only.

export interface WebviewHtmlOptions {
  scriptUri: string;
  styleUri: string;
  cspSource: string;
  nonce: string;
  extraStyleUris?: string[];
}

function escAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function webviewHtml(opts: WebviewHtmlOptions): string {
  const { scriptUri, styleUri, cspSource, nonce } = opts;
  if (!/^[A-Za-z0-9+/=_-]{8,}$/.test(nonce)) throw new Error('webviewHtml: invalid nonce');
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src ${cspSource}`,
    `img-src ${cspSource} data:`,
    `font-src ${cspSource}`,
  ].join('; ');
  const styles = [styleUri, ...(opts.extraStyleUris ?? [])]
    .map((u) => `<link rel="stylesheet" href="${escAttr(u)}">`)
    .join('\n    ');
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="${escAttr(csp)}">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    ${styles}
    <title>Claude Agent Lens</title>
  </head>
  <body>
    <div id="app" class="app" aria-live="off"><p class="boot">Loading Claude Agent Lens…</p></div>
    <script nonce="${escAttr(nonce)}" src="${escAttr(scriptUri)}"></script>
  </body>
</html>
`;
}
