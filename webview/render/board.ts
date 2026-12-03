// Board: every tracked session on one screen, one pane each. Clicking a pane (or Enter on its title) opens
// that session's full detail. The switcher row on the detail screen leads back here.
import type { BoardAgent, BoardModel, BoardPane, InspectTarget, ViewPrefs, WebviewMessage } from '../../src/shared/types';
import { h, icon, cls, fmtTime, midText, shortSha } from './dom';
import { lastSeg, plural } from '../../src/shared/glance';
import { renderMiniGraph } from '../graph/mini';
import { glyph, glyphOf } from '../layout/sessions';

/** Slow breathing dot: the session (or tool) is running. The only ambient motion in the UI. */
export function runDot(): HTMLElement {
  return h('span', { class: 'run-dot', role: 'img', 'aria-label': 'Running', title: 'Running' });
}

const PANE_STATE: Record<Exclude<BoardPane['state'], 'ok'>, string> = {
  loading: 'Loading the session log…',
  empty: 'No agent activity in this session yet.',
  'no-session': 'No session log found.',
  untrusted: 'Live monitoring is off in untrusted workspaces.',
  error: 'Could not read the session log.',
};

/** Set by the shell: show a mini-graph pick in that session's view state before the host echoes it. */
let showPick: ((session: string, target: InspectTarget) => void) | null = null;
export function onMiniGraphPick(fn: (session: string, target: InspectTarget) => void): void { showPick = fn; }

const MAX_AGENTS = 8;
const MAX_COMMITS = 3;

/** Commit times may arrive in seconds (git) or milliseconds. */

/** Short relative time: "now", "4 min", "3 h", "2 d". */
function ago(ms: number): string {
  const min = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (min < 1) return 'now';
  if (min < 60) return `${min} min`;
  const hr = Math.round(min / 60);
  return hr < 48 ? `${hr} h` : `${Math.round(hr / 24)} d`;
}

type Tone = 'signal' | 'attn' | 'idle' | 'quiet' | 'err';

/** The agent whose latest step is the most recent among agents still going: its command is the pane's one bold line. */
function currentAgent(p: BoardPane): string | null {
  if (!p.running) return null;
  let best: BoardAgent | null = null;
  for (const a of p.agents) {
    if (a.status !== 'unknown' || !a.latest) continue;
    if (!best || (a.latest.ts ?? '') > (best.latest?.ts ?? '')) best = a;
  }
  return best?.key ?? null;
}

/** Commands and paths keep their tail visible; prose (an Agent task, a note) is cut at the end. */
const KEEP_TAIL = new Set(['Bash', 'Read', 'Write', 'Edit', 'Grep', 'Glob']);
function summary(l: NonNullable<BoardAgent['latest']>, className: string): HTMLElement {
  return KEEP_TAIL.has(l.tool ?? '')
    ? midText(l.summary, { tail: 16, cls: className })
    : h('span', { class: cls(className, 'bp-prose'), title: l.summary }, l.summary);
}

/** Agent status as a colour: no end recorded is signal while the session runs, muted once it stopped. */
function agentTone(a: BoardAgent, running: boolean): Tone {
  if (a.status === 'failed') return 'err';
  if (a.status === 'unknown') return running ? 'signal' : 'idle';
  return 'quiet';
}

const AGENT_WORD: Record<BoardAgent['status'], string> = { unknown: 'No end recorded', completed: 'Done', failed: 'Failed', cancelled: 'Cancelled' };

/** The pane's state chip: running (breathing signal dot), paused (attention), ended (muted), unreadable (error). */
function stateChip(p: BoardPane): HTMLElement {
  const [tone, word]: [Tone, string] = p.state === 'error' ? ['err', 'Unreadable']
    : p.running ? ['signal', 'Running']
    : p.mode === 'mock' ? ['attn', 'Paused']
    : p.state === 'ok' ? ['quiet', 'Ended'] : ['quiet', 'Waiting'];
  return h('span', { class: `bp-chip tone-${tone}` }, h('span', { class: cls('bp-chip-dot', p.running && 'is-live'), 'aria-hidden': 'true' }), word);
}

/** One proportional bar of agent states, with the counts as small coloured numbers. */
function agentBar(p: BoardPane): HTMLElement | null {
  if (!p.agents.length) return null;
  const counts = new Map<Tone, number>();
  for (const a of p.agents) { const t = agentTone(a, p.running); counts.set(t, (counts.get(t) ?? 0) + 1); }
  const order: [Tone, string][] = [['signal', 'no end recorded, session running'], ['idle', 'no end recorded'], ['quiet', 'done'], ['err', 'failed']];
  const parts = order.filter(([t]) => counts.get(t));
  const label = parts.map(([t, w]) => `${counts.get(t)} ${w}`).join(', ');
  const bar = h('span', { class: 'meter bp-meter', 'aria-hidden': 'true' }, parts.map(([t]) => {
    const seg = h('span', { class: `meter-seg tone-${t}` });
    seg.style.flexGrow = String(counts.get(t));
    return seg;
  }));
  return h('div', { class: 'bp-status', role: 'img', 'aria-label': `Agents: ${label}`, title: label },
    bar,
    h('span', { class: 'bp-counts', 'aria-hidden': 'true' }, parts.map(([t]) => h('span', { class: `bp-count tone-${t}` }, String(counts.get(t))))));
}

function agentRow(a: BoardAgent, current: boolean, p: BoardPane, prefs: ViewPrefs): HTMLElement {
  const tone = agentTone(a, p.running);
  const l = a.latest;
  const open = a.status === 'unknown';
  const toolTone: Tone = l?.state === 'error' ? 'err' : l?.state === 'pending' && p.running ? 'attn' : 'quiet';
  return h('li', { class: cls('bp-agent', `d${Math.min(a.depth, 3)}`, current && 'is-current'), title: `${a.name}: ${AGENT_WORD[a.status]}` },
    h('span', { class: `bp-dot tone-${tone}`, 'aria-hidden': 'true' }),
    h('span', { class: 'bp-name' },
      h('span', { class: 'bp-name-text' }, a.name),
      a.shortId && prefs.fields.agentIds ? h('span', { class: 'bp-id mono' }, a.shortId) : null),
    open || a.status === 'failed'
      ? [l?.tool ? h('span', { class: `bp-tool tone-${toolTone}` }, l.tool) : h('span'),
          l ? summary(l, cls('bp-cmd', current && 'is-current', l.state === 'error' && 'is-error')) : h('span', { class: 'bp-cmd' }, 'No activity yet')]
      : h('span', { class: 'bp-done' }, AGENT_WORD[a.status]));
}

function pane(p: BoardPane, prefs: ViewPrefs, post: (m: WebviewMessage) => void): HTMLElement {
  const current = currentAgent(p);
  const open = (): void => post({ type: 'focusSession', id: p.id });
  // A node of the mini graph opens the session with that node in the Inspector (the host stores the target
  // per session and sends it back with the focused session's data).
  const pick = (target: InspectTarget): void => {
    showPick?.(p.id, target);
    post({ type: 'inspect', target, session: p.id });
    open();
  };
  const shown = p.agents.slice(0, MAX_AGENTS);
  const body = p.state !== 'ok'
    ? h('p', { class: 'bp-msg' }, p.message || PANE_STATE[p.state])
    : p.agents.length
      ? h('ul', { class: 'bp-agents', 'aria-label': 'Agents' },
          shown.map((a) => agentRow(a, a.key === current, p, prefs)),
          p.agents.length > MAX_AGENTS ? h('li', { class: 'bp-more' }, `+${p.agents.length - MAX_AGENTS}`) : null)
      : h('p', { class: 'bp-msg' }, 'No agents yet.');
  const mini = p.state === 'ok' && p.agents.length ? h('div', { class: 'bp-mini' }, renderMiniGraph(p, pick)) : null;
  const wts = prefs.sections.worktrees ? p.worktrees : [];
  const recent = p.recentCommits.slice(0, MAX_COMMITS);
  const commits = recent.length
    ? h('ul', { class: 'bp-commits', 'aria-label': 'Latest commits by this session' }, recent.map((c) => h('li', { class: 'bp-commit', title: `${shortSha(c.sha)} ${c.subject}\n${c.agentName}` },
        h('span', { class: 'bp-commit-glyph', 'aria-hidden': 'true' }),
        h('span', { class: 'mono bp-sha' }, shortSha(c.sha)),
        h('span', { class: 'bp-subject' }, c.subject),
        h('span', { class: 'bp-ago', title: c.ts ? fmtTime(c.ts * 1000) : '' }, c.ts ? ago(c.ts * 1000) : ''),
        h('span', { class: 'bp-commit-meta' },
          h('span', { class: 'bp-commit-agent' }, c.agentName),
          c.worktree ? h('span', { class: 'bp-commit-wt mono' }, c.worktree) : null))))
    : null;
  const git = wts.length
    ? h('section', { class: 'bp-git', 'aria-label': 'Worktrees this session committed to' },
        h('ul', { class: 'bp-wts' }, wts.map((w) => h('li', { class: cls('bp-wt', w.isMain && 'is-main'), title: w.path },
          icon('branch'), h('span', { class: 'bp-wt-text mono' }, w.name),
          prefs.fields.paths ? midText(w.path, { tail: 18, cls: 'bp-wt-path mono', title: false }) : null,
          h('span', { class: 'bp-wt-count', title: plural(w.commits, 'commit') }, String(w.commits))))))
    : null;
  return h('article', {
    class: cls('bp', p.running && 'is-running', p.state !== 'ok' && 'is-quiet', p.state === 'error' && 'is-error'),
    'aria-label': p.title,
    onclick: (e: Event) => { if (!(e.target as HTMLElement).closest('.bp-foot button, .bp-open')) open(); },
  },
  h('header', { class: 'bp-head' },
    glyph(glyphOf(p.id)),
    h('h2', { class: 'bp-title' },
      h('button', { type: 'button', class: 'bp-open', 'data-focus': `pane:${p.id}`, title: `Open ${p.title}`, onclick: open }, p.title)),
    p.project ? h('span', { class: 'bp-project', title: p.project }, lastSeg(p.project)) : null,
    stateChip(p)),
  agentBar(p),
  body,
  mini,
  commits,
  git,
  h('footer', { class: 'bp-foot' },
    prefs.fields.timestamps ? h('span', { class: 'bp-updated', title: 'Last update' }, fmtTime(p.updatedAt)) : null,
    h('button', { type: 'button', class: 'bp-act', 'data-focus': `open:${p.id}`, title: 'Open', 'aria-label': `Open ${p.title}`, onclick: open }, icon('open')),
    h('button', { type: 'button', class: 'bp-act', 'data-focus': `untrack:${p.id}`, title: 'Stop tracking', 'aria-label': `Stop tracking ${p.title}`, onclick: () => post({ type: 'untrackSession', id: p.id }) }, icon('x'))));
}

export interface BoardOpts {
  board: BoardModel;
  prefs: ViewPrefs;
  post(m: WebviewMessage): void;
  customize: HTMLElement;
}

export function renderBoard(o: BoardOpts): HTMLElement {
  const { panes } = o.board;
  const running = panes.filter((p) => p.running).length;
  const mock = panes.some((p) => p.mode === 'mock');
  return h('div', { class: 'shell shell-board' },
    mock ? h('div', { class: 'mock-banner', role: 'note' }, h('strong', null, 'Mock mode.'), ' Agent Lens reads no Claude Code log and no Git repository.') : null,
    h('header', { class: 'topbar' },
      h('div', { class: 'topbar-id' },
        h('h1', { class: 'session-title' }, 'Sessions'),
        h('span', { class: 'updated' }, `${panes.length} tracked`),
        running ? h('span', { class: 'updated' }, `${running} running`) : null),
      h('div', { class: 'topbar-actions' },
        h('button', { type: 'button', class: 'btn', 'data-focus': 'track', onclick: () => o.post({ type: 'trackSession' }) }, icon('plus'), 'Track session'),
        o.customize)),
    h('main', { class: 'board', 'aria-label': 'Tracked sessions', 'data-scroll': 'board' }, renderBoardGrid(o.board, o.prefs, o.post)));
}

/** The tiled panes alone (the board screen and the Board dock panel). */
export function renderBoardGrid(board: BoardModel, prefs: ViewPrefs, post: (m: WebviewMessage) => void): HTMLElement {
  return h('div', { class: 'board-grid' }, board.panes.map((p) => pane(p, prefs, post)));
}

/** Row above the detail view: back to the board, or straight to another tracked session. */
export function renderSwitcher(board: BoardModel, post: (m: WebviewMessage) => void): HTMLElement | null {
  if (board.panes.length < 2) return null;
  return h('nav', { class: 'switcher', 'aria-label': 'Tracked sessions' },
    h('button', { type: 'button', class: 'tab switch-all', 'data-focus': 'switch:*', onclick: () => post({ type: 'focusSession', id: null }) }, 'All sessions'),
    h('span', { class: 'switch-rule', 'aria-hidden': 'true' }),
    board.panes.map((p) => {
      const on = p.id === board.focus;
      return h('button', {
        type: 'button', class: cls('tab', on && 'is-active'), 'aria-current': on ? 'page' : null,
        'data-focus': `switch:${p.id}`, title: p.project ? `${p.title}\n${p.project}` : p.title,
        onclick: () => { if (!on) post({ type: 'focusSession', id: p.id }); },
      }, glyph(glyphOf(p.id)), h('span', { class: 'switch-title' }, p.title), p.running ? runDot() : null);
    }));
}
