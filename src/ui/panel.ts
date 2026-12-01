// Singleton dashboard WebviewPanel (FR-02). Renders only the ViewModel; every incoming message is validated.
import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import type { HostMessage } from '../shared/types';
import type { MonitorController } from '../monitor/controller';
import { routeWebviewMessage } from '../monitor/routing';
import { webviewHtml } from './webviewHtml';

export class DashboardPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private panelSubs: vscode.Disposable[] = [];
  private readonly subs: (() => void)[] = [];

  constructor(private readonly extensionUri: vscode.Uri, private readonly controller: MonitorController) {
    this.subs.push(controller.onModel((model) => this.post({ type: 'model', model })));
    this.subs.push(controller.onSelect((agentKey) => this.post({ type: 'select', agentKey })));
    this.subs.push(controller.onActivities((d) => this.post({ type: 'activities', ...d })));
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
      w.onDidReceiveMessage((raw: unknown) => this.onMessage(raw)),
      panel.onDidDispose(() => {
        this.panel = undefined;
        for (const d of this.panelSubs) d.dispose();
        this.panelSubs = [];
      }),
    );
  }

  private onMessage(raw: unknown): void {
    const c = this.controller;
    routeWebviewMessage(raw, {
      ready: () => {
        // (Re)loaded webview — e.g. after being hidden with retainContextWhenHidden=false.
        // Activities are never part of the model: full resync = reset + all rows in bounded batches.
        this.post({ type: 'model', model: c.getModel() });
        for (const d of c.activityResync()) this.post({ type: 'activities', ...d });
        this.post({ type: 'select', agentKey: c.selectedAgent });
      },
      selectAgent: (key) => c.select(key),
      commitDetail: (sha) => {
        void c.commitDetail(sha).then((text) => {
          if (text !== undefined) this.post({ type: 'commitDetail', sha, text });
        });
      },
      activityDetail: (id) => {
        void c.activityDetail(id).then((msg) => {
          if (msg) this.post({ type: 'activityDetail', ...msg });
        });
      },
      loadMoreCommits: () => c.loadMoreCommits(),
      refresh: () => c.refresh(),
      replay: (action, value) => c.replayControl(action, value),
    });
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
