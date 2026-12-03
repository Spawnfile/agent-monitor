// Singleton dashboard WebviewPanel (FR-02). Renders only the ViewModel; every incoming message is validated.
import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import type { HostMessage, ViewPrefs } from '../shared/types';
import type { Board } from '../monitor/board';
import { routeWebviewMessage } from '../monitor/routing';
import { webviewHtml } from './webviewHtml';

/** What the panel asks of the extension beyond the board. */
export interface PanelHost {
  prefs(): ViewPrefs;
  setPrefs(prefs: ViewPrefs): void;
  trackSession(): void;
  untrackSession(id: string): void;
}

export class DashboardPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private panelSubs: vscode.Disposable[] = [];
  private readonly subs: (() => void)[] = [];

  constructor(private readonly extensionUri: vscode.Uri, private readonly board: Board, private readonly host: PanelHost) {
    this.subs.push(board.onBoard((b) => this.post({ type: 'board', board: b })));
    this.subs.push(board.onModel((model) => this.post({ type: 'model', model })));
    this.subs.push(board.onSelect((agentKey) => this.post({ type: 'select', agentKey })));
    this.subs.push(board.onActivities((d) => this.post({ type: 'activities', ...d })));
    this.subs.push(board.onInspect((target) => this.post({ type: 'inspect', target })));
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
      w.onDidReceiveMessage((raw: unknown) => this.onMessage(raw)),
      panel.onDidDispose(() => {
        this.panel = undefined;
        for (const d of this.panelSubs) d.dispose();
        this.panelSubs = [];
      }),
    );
  }

  private onMessage(raw: unknown): void {
    const b = this.board;
    routeWebviewMessage(raw, {
      ready: () => {
        // (Re)loaded webview — e.g. after being hidden with retainContextWhenHidden=false.
        // Activities are never part of the model: full resync = reset + all rows in bounded batches.
        this.post({ type: 'prefs', prefs: this.host.prefs() });
        this.post({ type: 'board', board: b.getBoard() });
        const r = b.resync();
        if (!r) return;
        this.post({ type: 'model', model: r.model });
        for (const d of r.activities) this.post({ type: 'activities', ...d });
        this.post({ type: 'select', agentKey: r.select });
        this.post({ type: 'inspect', target: b.inspectTarget });
      },
      selectAgent: (key) => b.focused.select(key),
      commitDetail: (sha) => {
        const c = b.focused;
        void c.commitDetail(sha).then((text) => {
          if (text !== undefined && b.focused === c) this.post({ type: 'commitDetail', sha, text });
        });
      },
      activityDetail: (id) => {
        const c = b.focused;
        void c.activityDetail(id).then((msg) => {
          if (msg && b.focused === c) this.post({ type: 'activityDetail', ...msg });
        });
      },
      loadMoreCommits: () => b.focused.loadMoreCommits(),
      refresh: () => b.focused.refresh(),
      replay: (action, value) => b.replay(action, value),
      focusSession: (id) => b.setFocus(id),
      untrackSession: (id) => this.host.untrackSession(id),
      trackSession: () => this.host.trackSession(),
      setPrefs: (prefs) => this.host.setPrefs(prefs),
      inspect: (target) => b.setInspect(target),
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
