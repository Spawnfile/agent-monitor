// Singleton dashboard WebviewPanel (FR-02). Renders only the ViewModel; every incoming message is validated.
import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import type { HostMessage, ViewPrefs } from '../shared/types';
import type { Board } from '../monitor/board';
import { boardTarget, routeWebviewMessage, type MessageTarget, type PanelHost } from '../monitor/routing';
import { webviewHtml } from './webviewHtml';

export class DashboardPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private panelSubs: vscode.Disposable[] = [];
  private readonly subs: (() => void)[] = [];
  private readonly target: MessageTarget;

  constructor(private readonly extensionUri: vscode.Uri, private readonly board: Board, host: PanelHost) {
    this.subs.push(board.onBoard((b) => this.post({ type: 'board', board: b })));
    this.subs.push(board.onSession((m) => this.post(m)));
    this.target = boardTarget(board, host, (m) => this.post(m));
  }

  postPrefs(prefs: ViewPrefs): void {
    this.post({ type: 'prefs', prefs });
  }

  show(): void {
    if (this.panel) {
      this.panel.reveal(undefined, false);
      return;
    }
    const dist = vscode.Uri.joinPath(this.extensionUri, 'dist');
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    const panel = vscode.window.createWebviewPanel('claudeAgentLens.dashboard', 'Claude Agent Lens', vscode.ViewColumn.Active, {
      enableScripts: true,
      enableCommandUris: false,
      enableForms: false,
      retainContextWhenHidden: false,
      localResourceRoots: [dist, media],
    });
    panel.iconPath = vscode.Uri.joinPath(media, 'icon.svg');
    const w = panel.webview;
    w.html = webviewHtml({
      scriptUri: w.asWebviewUri(vscode.Uri.joinPath(dist, 'webview.js')).toString(),
      styleUri: w.asWebviewUri(vscode.Uri.joinPath(dist, 'webview.css')).toString(),
      cspSource: w.cspSource,
      nonce: randomBytes(18).toString('hex'),
    });
    this.panel = panel;
    this.panelSubs.push(
      w.onDidReceiveMessage((raw: unknown) => routeWebviewMessage(raw, this.target)),
      panel.onDidDispose(() => {
        this.panel = undefined;
        this.board.subscribe([]); // a reopened webview subscribes again after 'ready'
        for (const d of this.panelSubs) d.dispose();
        this.panelSubs = [];
      }),
    );
  }

  private post(msg: HostMessage): void {
    if (!this.panel) return;
    this.panel.webview.postMessage(msg).then(undefined, () => undefined);
  }

  dispose(): void {
    for (const u of this.subs) u();
    this.subs.length = 0;
    this.panel?.dispose();
    this.panel = undefined;
  }
}
