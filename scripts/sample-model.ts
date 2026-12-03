// DEV PREVIEW ONLY — hand-written, synthetic ViewModels for the webview preview and screenshots.
// All IDs, paths, commands and outputs are invented MOCK DATA. Nothing here comes from a real
// Claude Code session or repository.
import { PREVIEW_CHARS, type ActivityView, type AgentView, type BoardPane, type CommitView, type GitView, type ToolResultSummary, type ToolResultView, type ViewModel, type WorktreeView } from '../src/shared/types';

/** Activity as the host knows it (full result). The webview only ever receives the light form. */
export type FullActivity = Omit<ActivityView, 'result' | 'seq'> & { seq?: number; result?: ToolResultView | ToolResultSummary };
export interface DetailReply { command?: string; result: ToolResultView | null; error?: string }

const isSummary = (r: ToolResultView | ToolResultSummary): r is ToolResultSummary => 'hasMore' in r;

/** Full rows → light rows (preview ≤ PREVIEW_CHARS) + detail lookup, mirroring the host contract. */
export function lighten(rows: FullActivity[]): { rows: ActivityView[]; details: Map<string, DetailReply> } {
  const details = new Map<string, DetailReply>();
  const out = rows.map((a, i): ActivityView => {
    const seq = a.seq ?? i;
    const r = a.result;
    if (!r) return { ...a, seq, result: undefined };
    if (isSummary(r)) return { ...a, seq, result: r };
    const full = r.stdout ?? r.preview;
    const summary: ToolResultSummary = {
      preview: full.slice(0, PREVIEW_CHARS),
      hasMore: full.length > PREVIEW_CHARS || (r.stdout !== undefined && r.preview !== r.stdout && r.preview.length > PREVIEW_CHARS),
      hasStderr: !!r.stderr,
      truncated: r.truncated, sourceTruncated: r.sourceTruncated, interrupted: r.interrupted, isError: r.isError,
      exitCode: r.exitCode, background: r.background,
    };
    details.set(a.id, { command: a.category === 'shell' ? a.summary : undefined, result: r });
    return { ...a, seq, result: summary };
  });
  return { rows: out, details };
}

export interface PreviewUi {
  selectedAgent?: string | null;
  tab?: 'timeline' | 'terminal';
  pane?: 'agents' | 'activity' | 'git';
  selectedCommit?: string | null;
  selectedWorktree?: string | null;
  expanded?: string[];
  follow?: boolean;
  detailsOpen?: boolean;
  filters?: { category: string; status: string; q: string };
}

export interface PreviewScenario {
  id: string;
  label: string;
  theme: 'dark' | 'light';
  /** model.activities holds the light rows; the preview shim sends them as deltas and empties the model. */
  model: ViewModel;
  ui: PreviewUi;
  detail?: (id: string) => DetailReply | undefined;
}

// ---------- deterministic fake SHAs ----------
function fakeSha(seed: string): string {
  let out = '';
  let h = 2166136261;
  for (let round = 0; out.length < 40; round++) {
    for (const ch of seed + round) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
    out += h.toString(16).padStart(8, '0');
  }
  return out.slice(0, 40);
}

const SID = '7f3c9a12-5be4-4d1e-9c0a-mock00000001';
const k = (id: string | null): string => `${SID}:${id ?? 'root'}`;
const ROOT = '/work/demo-ingest';
const WT_RL = '/work/demo-ingest-wt/rate-limit';
const WT_DOCS = '/work/demo-ingest-wt/docs-429';
const WT_OLD = '/work/demo-ingest-wt/spike-cache';

const ts = (hms: string): string => `2026-11-30T${hms}Z`;
const BASE_TS = Date.UTC(2026, 10, 30, 14, 0, 0) / 1000;

// ---------- agents ----------
const ID_EXPLORE = 'a1f04c7d2e9b';
const ID_IMPL = 'b72e19c4d0aa';
const ID_TEST = 'c5d83e0f91b2';
const ID_DOCS = 'd90a6b3c7e15';

function agents(done: boolean): AgentView[] {
  return [
    {
      key: k(null), agentId: null, parentKey: null, parentResolved: true,
      description: 'Add per-client rate limiting to the ingest API and document 429 responses',
      model: 'claude-mock-model', status: done ? 'completed' : 'unknown',
      statusEvidence: done ? 'Final assistant turn ended with stop_reason end_turn' : 'Transcript still growing; no terminal record yet',
      launched: true, firstTs: ts('14:00:02'), lastTs: done ? ts('14:21:40') : ts('14:16:55'),
      cwds: [ROOT], worktreePaths: [ROOT], toolCount: 14, errorCount: 0,
    },
    {
      key: k(ID_EXPLORE), agentId: ID_EXPLORE, parentKey: k(null), parentResolved: true, agentType: 'Explore',
      description: 'Map the ingest request handlers and existing middleware chain',
      status: 'completed', statusEvidence: 'Task tool result returned to lead at 14:03:51',
      launched: true, firstTs: ts('14:00:40'), lastTs: ts('14:03:51'),
      cwds: [ROOT], worktreePaths: [ROOT], toolCount: 9, errorCount: 0,
    },
    {
      key: k(ID_IMPL), agentId: ID_IMPL, parentKey: k(null), parentResolved: true, agentType: 'general-purpose',
      description: 'Implement a token-bucket limiter in the rate-limit worktree and wire it into the router',
      status: done ? 'completed' : 'unknown',
      statusEvidence: done ? 'Task tool result returned to lead at 14:19:02' : 'Launched; no result record yet',
      launched: true, firstTs: ts('14:04:10'), lastTs: done ? ts('14:19:02') : ts('14:16:55'),
      cwds: [WT_RL], worktreePaths: [WT_RL], toolCount: 21, errorCount: 1,
    },
    {
      key: k(ID_TEST), agentId: ID_TEST, parentKey: k(ID_IMPL), parentResolved: true, agentType: 'test-writer',
      description: 'Write unit tests for the limiter refill and burst behaviour',
      status: 'completed', statusEvidence: 'Task tool result returned to parent b72e19c at 14:14:30',
      launched: true, firstTs: ts('14:09:12'), lastTs: ts('14:14:30'),
      cwds: [WT_RL, `${WT_RL}/packages/limiter`], worktreePaths: [WT_RL], toolCount: 8, errorCount: 1,
    },
    {
      key: k(ID_DOCS), agentId: ID_DOCS, parentKey: k(null), parentResolved: false, agentType: 'docs-writer',
      description: 'Update API reference for 429 Too Many Requests and Retry-After header',
      status: done ? 'completed' : 'failed',
      statusEvidence: done ? 'Task tool result returned to lead at 14:20:11' : 'Tool result is_error: "Error: Exit code 1" on final step',
      launched: false, firstTs: ts('14:05:30'), lastTs: done ? ts('14:20:11') : ts('14:12:48'),
      cwds: [WT_DOCS], worktreePaths: [WT_DOCS], toolCount: 6, errorCount: done ? 0 : 2,
    },
  ];
}

// ---------- activities ----------
function res(p: Partial<ToolResultView> & { preview: string }): ToolResultView {
  return { truncated: false, sourceTruncated: false, interrupted: false, isError: false, exitCode: 'not-recorded', ...p };
}

const LONG_TEST_OUT = Array.from({ length: 38 }, (_, i) =>
  `  ✓ limiter/bucket.test.ts > refill > tick ${String(i + 1).padStart(2, '0')} restores ${(i % 5) + 1} tokens (${(i * 7) % 13 + 1} ms)`).join('\n');

function activities(done: boolean): FullActivity[] {
  const A: FullActivity[] = [
    { id: 'm1', agentKey: k(null), kind: 'message', role: 'user', ts: ts('14:00:02'), summary: 'Add per-client rate limiting to ingest; use worktrees for the implementation and docs.' },
    { id: 't1', agentKey: k(null), kind: 'tool', tool: 'Agent', category: 'agent', ts: ts('14:00:40'), summary: 'Explore: map ingest handlers and middleware', state: 'ok', result: res({ preview: 'Handlers live in src/ingest/routes.ts; middleware chain built in src/server.ts (auth → logging → router).' }), resultTs: ts('14:03:51') },
    { id: 't2', agentKey: k(ID_EXPLORE), kind: 'tool', tool: 'Grep', category: 'search', ts: ts('14:01:02'), summary: 'pattern "app.use\\(" in src/', state: 'ok', cwd: ROOT, result: res({ preview: 'src/server.ts:18\nsrc/server.ts:22\nsrc/server.ts:31' }), resultTs: ts('14:01:03') },
    { id: 't3', agentKey: k(ID_EXPLORE), kind: 'tool', tool: 'Read', category: 'read', ts: ts('14:01:20'), summary: 'src/ingest/routes.ts', state: 'ok', cwd: ROOT, result: res({ preview: '142 lines read' }), resultTs: ts('14:01:20') },
    { id: 't4', agentKey: k(null), kind: 'tool', tool: 'Bash', category: 'shell', ts: ts('14:03:58'), summary: 'git worktree add ../demo-ingest-wt/rate-limit -b feat/rate-limit', state: 'ok', cwd: ROOT,
      result: res({ preview: "Preparing worktree (new branch 'feat/rate-limit')\nHEAD is now at 4e1d0c2 Merge branch 'fix/upstream-timeout'", stdout: "Preparing worktree (new branch 'feat/rate-limit')\nHEAD is now at 4e1d0c2 Merge branch 'fix/upstream-timeout'", stderr: '' }), resultTs: ts('14:03:59') },
    { id: 't5', agentKey: k(null), kind: 'tool', tool: 'Agent', category: 'agent', ts: ts('14:04:10'), summary: 'general-purpose: implement token-bucket limiter', state: done ? 'ok' : 'pending', ...(done ? { result: res({ preview: 'Limiter implemented and wired; 3 commits on feat/rate-limit.' }), resultTs: ts('14:19:02') } : {}) },
    { id: 't6', agentKey: k(ID_IMPL), kind: 'tool', tool: 'Write', category: 'write', ts: ts('14:05:02'), summary: 'packages/limiter/src/bucket.ts', state: 'ok', cwd: WT_RL, result: res({ preview: 'File created (84 lines)' }), resultTs: ts('14:05:02') },
    { id: 't7', agentKey: k(ID_IMPL), kind: 'tool', tool: 'Bash', category: 'shell', ts: ts('14:06:40'), summary: 'npm run build --workspace packages/limiter', state: 'error', cwd: WT_RL,
      result: res({ preview: "src/bucket.ts(41,7): error TS2322: Type 'string' is not assignable to type 'number'.", stdout: '> @demo/limiter@0.1.0 build\n> tsc -p tsconfig.json\n', stderr: "src/bucket.ts(41,7): error TS2322: Type 'string' is not assignable to type 'number'.\n\n41       this.capacity = opts.capacity ?? '100';\n         ~~~~~~~~~~~~~\nFound 1 error in src/bucket.ts:41", isError: true, exitCode: 2 }), resultTs: ts('14:06:46') },
    { id: 't8', agentKey: k(ID_IMPL), kind: 'tool', tool: 'Edit', category: 'edit', ts: ts('14:07:05'), summary: 'packages/limiter/src/bucket.ts (1 replacement)', state: 'ok', cwd: WT_RL, result: res({ preview: 'Applied 1 edit' }), resultTs: ts('14:07:05') },
    { id: 't9', agentKey: k(ID_IMPL), kind: 'tool', tool: 'Bash', category: 'shell', ts: ts('14:07:30'), summary: 'git commit -am "Add token bucket limiter"', state: 'ok', cwd: WT_RL,
      result: res({ preview: '[feat/rate-limit 9c41b7e] Add token bucket limiter\n 2 files changed, 96 insertions(+)', stdout: '[feat/rate-limit 9c41b7e] Add token bucket limiter\n 2 files changed, 96 insertions(+)\n create mode 100644 packages/limiter/src/bucket.ts', stderr: '' }), resultTs: ts('14:07:31') },
    { id: 't10', agentKey: k(ID_IMPL), kind: 'tool', tool: 'Agent', category: 'agent', ts: ts('14:09:12'), summary: 'test-writer: unit tests for refill and burst', state: 'ok', result: res({ preview: 'Added 12 tests; all passing.' }), resultTs: ts('14:14:30') },
    { id: 't11', agentKey: k(ID_TEST), kind: 'tool', tool: 'Write', category: 'write', ts: ts('14:09:50'), summary: 'packages/limiter/test/bucket.test.ts', state: 'ok', cwd: `${WT_RL}/packages/limiter`, result: res({ preview: 'File created (131 lines)' }), resultTs: ts('14:09:50') },
    { id: 't12', agentKey: k(ID_TEST), kind: 'tool', tool: 'Bash', category: 'shell', ts: ts('14:10:31'), summary: 'npx vitest run test/bucket.test.ts', state: 'error', cwd: `${WT_RL}/packages/limiter`,
      result: res({ preview: 'FAIL test/bucket.test.ts > burst > rejects the 101st request', stdout: ' RUN  v5.1.2 /work/demo-ingest-wt/rate-limit/packages/limiter\n\n × test/bucket.test.ts > burst > rejects the 101st request\n ✓ test/bucket.test.ts > refill > restores one token per 10 ms\n\n Test Files  1 failed (1)\n      Tests  1 failed | 11 passed (12)', stderr: 'AssertionError: expected true to be false\n ❯ test/bucket.test.ts:58:34\n     56|     for (let i = 0; i < 100; i++) bucket.take();\n     57|\n     58|     expect(bucket.take()).toBe(false);\n       |                                  ^', isError: true }), resultTs: ts('14:10:35') },
    { id: 't13', agentKey: k(ID_TEST), kind: 'tool', tool: 'Edit', category: 'edit', ts: ts('14:11:10'), summary: 'packages/limiter/test/bucket.test.ts (freeze clock with vi.useFakeTimers)', state: 'ok', cwd: `${WT_RL}/packages/limiter`, result: res({ preview: 'Applied 1 edit' }), resultTs: ts('14:11:10') },
    { id: 't14', agentKey: k(ID_TEST), kind: 'tool', tool: 'Bash', category: 'shell', ts: ts('14:11:42'), summary: 'npx vitest run --reporter verbose', state: 'ok', cwd: `${WT_RL}/packages/limiter`,
      result: res({ preview: 'Tests  12 passed (12)', stdout: ` RUN  v5.1.2 /work/demo-ingest-wt/rate-limit/packages/limiter\n\n${LONG_TEST_OUT}\n…`, stderr: '', truncated: true }), resultTs: ts('14:11:49') },
    { id: 't15', agentKey: k(ID_TEST), kind: 'tool', tool: 'Bash', category: 'shell', ts: ts('14:13:58'), summary: 'git add test && git commit -m "Add limiter unit tests"', state: 'ok', cwd: `${WT_RL}/packages/limiter`,
      result: res({ preview: '[feat/rate-limit 2b8f60d] Add limiter unit tests', stdout: '[feat/rate-limit 2b8f60d] Add limiter unit tests\n 1 file changed, 131 insertions(+)', stderr: '' }), resultTs: ts('14:13:59') },
    { id: 't16', agentKey: k(ID_TEST), kind: 'tool', tool: 'Bash', category: 'shell', ts: ts('14:14:05'), summary: 'npx vitest --watch=false --coverage > coverage.log 2>&1 &', state: 'ok', cwd: `${WT_RL}/packages/limiter`,
      result: res({ preview: 'Command running in background with ID: bg_4f2a', background: 'bg_4f2a', sourceTruncated: true }), resultTs: ts('14:14:05') },
    { id: 't17', agentKey: k(ID_DOCS), kind: 'tool', tool: 'Edit', category: 'edit', ts: ts('14:06:12'), summary: 'docs/api/ingest.md (add 429 section)', state: 'ok', cwd: WT_DOCS, result: res({ preview: 'Applied 1 edit' }), resultTs: ts('14:06:12') },
    { id: 't18', agentKey: k(ID_DOCS), kind: 'tool', tool: 'Bash', category: 'shell', ts: ts('14:12:40'), summary: 'npm run docs:lint', state: done ? 'ok' : 'error', cwd: WT_DOCS,
      result: done
        ? res({ preview: 'docs: 0 problems', stdout: 'docs: 0 problems', stderr: '' })
        : res({ preview: 'Error: Exit code 1\ndocs/api/ingest.md:88 MD040 Fenced code blocks should have a language', isError: true, exitCode: 1, stdout: '', stderr: 'docs/api/ingest.md:88 MD040/fenced-code-language Fenced code blocks should have a language specified\n1 problem (1 error)' }),
      resultTs: ts('14:12:48') },
    { id: 't19', agentKey: k(ID_IMPL), kind: 'tool', tool: 'Edit', category: 'edit', ts: ts('14:15:20'), summary: 'src/ingest/routes.ts (register limiter middleware)', state: 'ok', cwd: WT_RL, result: res({ preview: 'Applied 2 edits' }), resultTs: ts('14:15:20') },
    { id: 't20', agentKey: k(ID_IMPL), kind: 'tool', tool: 'Bash', category: 'shell', ts: ts('14:16:02'), summary: 'git commit -am "Wire limiter into ingest router"', state: 'ok', cwd: WT_RL,
      result: res({ preview: '[feat/rate-limit 71d2e9a] Wire limiter into ingest router', stdout: '[feat/rate-limit 71d2e9a] Wire limiter into ingest router\n 1 file changed, 14 insertions(+), 2 deletions(-)', stderr: '' }), resultTs: ts('14:16:03') },
    { id: 't21', agentKey: k(ID_IMPL), kind: 'tool', tool: 'Bash', category: 'shell', ts: ts('14:16:55'), summary: 'npm run test:integration -- --grep "rate limit"', state: done ? 'interrupted' : 'pending', cwd: WT_RL,
      ...(done ? { result: res({ preview: '[Request interrupted by user for tool use]', interrupted: true }), resultTs: ts('14:18:40') } : {}) },
    { id: 't22', agentKey: k(null), kind: 'tool', tool: 'mcp__tracker__update_issue', category: 'mcp', ts: ts('14:12:02'), summary: 'update_issue DEMO-142 status "in review"', state: 'ok', result: res({ preview: '{"ok":true}' }), resultTs: ts('14:12:03') },
    { id: 'm2', agentKey: k(null), kind: 'message', role: 'assistant', ts: ts('14:16:30'), summary: 'Waiting on the implementer; docs agent failed lint, will retry after merge.' },
  ];
  return A.sort((x, y) => (x.ts ?? '').localeCompare(y.ts ?? ''));
}

// ---------- git ----------
interface C { id: string; parents: string[]; subject: string; min: number; refs?: string[]; wt?: string[]; attr?: CommitView['attributions'] }

function git(done: boolean, opts: { prunable?: boolean } = {}): GitView {
  const S = (id: string): string => (id === 'c9' ? '9c41b7e' + fakeSha(id).slice(7) : id === 'c10' ? '2b8f60d' + fakeSha(id).slice(7) : id === 'c11' ? '71d2e9a' + fakeSha(id).slice(7) : id === 'c5' ? '4e1d0c2' + fakeSha(id).slice(7) : fakeSha(id));
  const list: C[] = [
    ...(done ? [{ id: 'c13', parents: ['c12', 'c11'], subject: "Merge branch 'feat/rate-limit'", min: 21, refs: ['HEAD -> main'], wt: [ROOT],
      attr: [{ agentKey: k(null), confidence: 'verified' as const, evidence: 'git merge stdout "Merge made by the \'ort\' strategy" + HEAD sha matched' }] }] : []),
    { id: 'c12', parents: ['c5'], subject: 'Fix flaky health check timeout', min: 13, refs: done ? [] : ['HEAD -> main'], wt: done ? [] : [ROOT],
      attr: [
        { agentKey: k(null), confidence: 'unknown', evidence: 'Two agents report commit "a0c…" — short sha is ambiguous' },
      ] },
    { id: 'c11', parents: ['c10'], subject: 'Wire limiter into ingest router', min: 16, refs: ['feat/rate-limit'], wt: [WT_RL],
      attr: [{ agentKey: k(ID_IMPL), confidence: 'verified', evidence: 'git commit stdout "[feat/rate-limit 71d2e9a]" at 14:16:03 matches repo commit' }] },
    { id: 'c14', parents: ['c5'], subject: 'Document 429 responses and Retry-After', min: 12, refs: ['docs/429-response'], wt: [WT_DOCS],
      attr: [{ agentKey: k(ID_DOCS), confidence: 'inferred', evidence: 'Commit time and worktree match the docs agent cwd; no commit output in transcript' }] },
    { id: 'c10', parents: ['c9'], subject: 'Add limiter unit tests', min: 14, attr: [{ agentKey: k(ID_TEST), confidence: 'verified', evidence: 'git commit stdout "[feat/rate-limit 2b8f60d]" at 14:13:59 matches repo commit' }] },
    { id: 'c9', parents: ['c5'], subject: 'Add token bucket limiter', min: 7, attr: [{ agentKey: k(ID_IMPL), confidence: 'verified', evidence: 'git commit stdout "[feat/rate-limit 9c41b7e]" at 14:07:31 matches repo commit' }] },
    { id: 'c5', parents: ['c3', 'c4'], subject: "Merge branch 'fix/upstream-timeout'", min: -50, refs: [], wt: opts.prunable ? [WT_OLD] : [] },
    { id: 'c4', parents: ['c2'], subject: 'Raise upstream timeout to 30s', min: -75, refs: ['fix/upstream-timeout'] },
    { id: 'c3', parents: ['c2'], subject: 'Bump fastify to 5.2', min: -90 },
    { id: 'c2', parents: ['c1'], subject: 'Add structured request logging', min: -200, refs: ['tag: v0.3.0'] },
    { id: 'c1', parents: ['c0'], subject: 'Initial ingest endpoint', min: -400 },
  ];
  const commits: CommitView[] = list.map((c) => ({
    sha: S(c.id), parents: c.parents.map(S), subject: c.subject, authorTs: BASE_TS + c.min * 60,
    refs: c.refs ?? [], worktreeHeads: c.wt ?? [], attributions: c.attr ?? [],
  }));
  const headOf = (p: string): string | undefined => commits.find((c) => c.worktreeHeads.includes(p))?.sha;
  const worktrees: WorktreeView[] = [
    { path: ROOT, head: headOf(ROOT), branch: 'main', detached: false, isMain: true, prunable: false, agentKeys: [k(null), k(ID_EXPLORE)] },
    { path: WT_RL, head: headOf(WT_RL), branch: 'feat/rate-limit', detached: false, isMain: false, prunable: false, agentKeys: [k(ID_IMPL), k(ID_TEST)] },
    { path: WT_DOCS, head: headOf(WT_DOCS), branch: 'docs/429-response', detached: false, isMain: false, prunable: false, agentKeys: [k(ID_DOCS)] },
  ];
  if (opts.prunable) {
    worktrees.push({ path: WT_OLD, head: headOf(WT_OLD), detached: true, isMain: false, prunable: true, agentKeys: [] });
  }
  return { state: 'ok', repoRoot: ROOT, worktrees, commits, limit: commits.length, truncated: true };
}

const DIAG = { records: 412, malformed: 0, ignoredTypes: { 'file-history-snapshot': 6 }, duplicates: 3 };
const SESSION = { sessionId: SID, title: 'Rate limiting for ingest API (mock)', cwd: ROOT, mtimeMs: Date.UTC(2026, 10, 30, 14, 16, 58), file: '~/.claude/projects/-work-demo-ingest/7f3c9a12.jsonl (mock)' };
const SCENARIOS = [
  { id: 'parallel-worktrees', label: 'Parallel agents in worktrees' },
  { id: 'nested-terminal', label: 'Nested agent, shell output' },
  { id: 'degraded', label: 'Missing output and errors' },
];

type FullModel = Omit<ViewModel, 'activities'> & { activities: FullActivity[] };

function base(done: boolean, extra: Partial<FullModel> = {}): FullModel {
  return {
    mode: 'mock', state: 'ok', session: SESSION, project: ROOT,
    agents: agents(done), activities: activities(done), git: git(done, { prunable: !done }),
    replay: { scenario: 'parallel-worktrees', scenarios: SCENARIOS, playing: !done, speed: done ? 1 : 2, t: done ? 1320000 : 1017000, end: 1320000 },
    updatedAt: Date.UTC(2026, 10, 30, 14, done ? 22 : 16, done ? 0 : 58),
    diagnostics: DIAG,
    ...extra,
  };
}

function longNames(): FullModel {
  const LONG_ROOT = '/tmp/claude-1000/-home-dev-projects-demo/9f3c2a1e-77b4-4c1e-8d0a-0e5f3b2c9d71/scratchpad/live/demo-repo';
  const map: [string, string][] = [
    [WT_RL, `${LONG_ROOT}/.claude/worktrees/agent-a4cffdc7db654a0a8`],
    [WT_DOCS, `${LONG_ROOT}/.claude/worktrees/agent-a9ec5d3beadf678b4`],
    [WT_OLD, `${LONG_ROOT}/.claude/worktrees/agent-ac44c5076c80b28f4`],
    [ROOT, LONG_ROOT],
    ['feat/rate-limit', 'worktree-agent-a4cffdc7db654a0a8'],
    ['docs/429-response', 'worktree-agent-a9ec5d3beadf678b4'],
  ];
  let json = JSON.stringify(base(false));
  for (const [from, to] of map) json = json.split(from).join(to);
  const m = JSON.parse(json) as FullModel;
  const c0 = m.git.commits[0];
  if (c0) c0.refs = [...c0.refs, 'origin/main', 'worktree-agent-ac44c5076c80b28f4', 'tag: v0.4.0-rc.1'];
  m.activities.push({
    id: 'long1', agentKey: k(ID_TEST), kind: 'tool', tool: 'Bash', category: 'shell', ts: ts('14:14:20'), state: 'ok', cwd: `${LONG_ROOT}/.claude/worktrees/agent-a4cffdc7db654a0a8`,
    summary: `mkdir -p ${LONG_ROOT}/.claude/worktrees/agent-a4cffdc7db654a0a8/docs && git -C ${LONG_ROOT} commit -m "docs: add usage guide" --author "Mock Dev <dev@example.invalid>"`,
    result: res({ preview: '[worktree-agent-a4cffdc7db654a0a8 9b91fb3] docs: add usage guide', stdout: '[worktree-agent-a4cffdc7db654a0a8 9b91fb3] docs: add usage guide', stderr: '' }), resultTs: ts('14:14:21'),
  });
  return m;
}

// ---------- second session: a smaller, finished bug-fix run (board / compare views) ----------
const SID_UP = '2d9e4b70-81c3-4f5a-a6d2-5e0c7b19f3a4';
const ku = (id: string | null): string => `${SID_UP}:${id ?? 'root'}`;
const UP_ROOT = '/work/demo-uploader';
const tu = (hms: string): string => `2026-11-30T${hms}Z`;
const ID_UP_EXPLORE = 'e0b1c2d94f17';
const ID_UP_FIX = 'f3a96d21c0b8';

function uploader(): FullModel {
  const agents: AgentView[] = [
    { key: ku(null), agentId: null, parentKey: null, parentResolved: true, description: 'Find out why the upload retry test fails intermittently on CI and fix it',
      model: 'claude-mock-model', status: 'completed', statusEvidence: 'Final assistant turn ended with stop_reason end_turn',
      launched: true, firstTs: tu('13:18:40'), lastTs: tu('13:42:11'), cwds: [UP_ROOT], worktreePaths: [UP_ROOT], toolCount: 6, errorCount: 0 },
    { key: ku(ID_UP_EXPLORE), agentId: ID_UP_EXPLORE, parentKey: ku(null), parentResolved: true, agentType: 'Explore',
      description: 'Locate the upload retry logic and every test that depends on its timing',
      status: 'completed', statusEvidence: 'Task tool result returned to lead at 13:22:30',
      launched: true, firstTs: tu('13:19:02'), lastTs: tu('13:22:30'), cwds: [UP_ROOT], worktreePaths: [UP_ROOT], toolCount: 5, errorCount: 0 },
    { key: ku(ID_UP_FIX), agentId: ID_UP_FIX, parentKey: ku(null), parentResolved: true, agentType: 'general-purpose',
      description: 'Make the upload retry test deterministic: replace real sleeps with fake timers and assert the backoff schedule',
      status: 'completed', statusEvidence: 'Task tool result returned to lead at 13:32:10',
      launched: true, firstTs: tu('13:23:05'), lastTs: tu('13:32:10'), cwds: [UP_ROOT], worktreePaths: [UP_ROOT], toolCount: 7, errorCount: 1 },
  ];
  const A: FullActivity[] = [
    { id: 'u-m1', agentKey: ku(null), kind: 'message', role: 'user', ts: tu('13:18:40'), summary: 'The upload retry test fails about 1 in 10 CI runs. Find out why and fix it.' },
    { id: 'u-t1', agentKey: ku(null), kind: 'tool', tool: 'Agent', category: 'agent', ts: tu('13:19:02'), summary: 'Explore: find retry logic and timing-dependent tests', state: 'ok', result: res({ preview: 'Retry lives in src/upload/retry.ts; test/upload.retry.test.ts sleeps 250 ms between attempts.' }), resultTs: tu('13:22:30') },
    { id: 'u-t2', agentKey: ku(ID_UP_EXPLORE), kind: 'tool', tool: 'Grep', category: 'search', ts: tu('13:20:04'), summary: 'pattern "retryDelay" in src/', state: 'ok', cwd: UP_ROOT, result: res({ preview: 'src/upload/retry.ts:12\nsrc/upload/client.ts:47' }), resultTs: tu('13:20:05') },
    { id: 'u-t3', agentKey: ku(ID_UP_EXPLORE), kind: 'tool', tool: 'Read', category: 'read', ts: tu('13:20:40'), summary: 'test/upload.retry.test.ts', state: 'ok', cwd: UP_ROOT, result: res({ preview: '96 lines read' }), resultTs: tu('13:20:40') },
    { id: 'u-t4', agentKey: ku(null), kind: 'tool', tool: 'Agent', category: 'agent', ts: tu('13:23:05'), summary: 'general-purpose: make retry test deterministic', state: 'ok', result: res({ preview: 'Test now uses fake timers; 50 consecutive runs green.' }), resultTs: tu('13:32:10') },
    { id: 'u-t5', agentKey: ku(ID_UP_FIX), kind: 'tool', tool: 'Bash', category: 'shell', ts: tu('13:24:10'), summary: 'npx vitest run test/upload.retry.test.ts --repeat 20', state: 'error', cwd: UP_ROOT,
      result: res({ preview: 'FAIL test/upload.retry.test.ts > retries a 503 three times (2 of 20 runs)', stdout: ' Tests  2 failed | 38 passed (40)', stderr: 'AssertionError: expected 2 to be 3', isError: true, exitCode: 1 }), resultTs: tu('13:24:52') },
    { id: 'u-t6', agentKey: ku(ID_UP_FIX), kind: 'tool', tool: 'Edit', category: 'edit', ts: tu('13:27:30'), summary: 'test/upload.retry.test.ts (vi.useFakeTimers, advance by backoff)', state: 'ok', cwd: UP_ROOT, result: res({ preview: 'Applied 3 edits' }), resultTs: tu('13:27:30') },
    { id: 'u-t7', agentKey: ku(ID_UP_FIX), kind: 'tool', tool: 'Bash', category: 'shell', ts: tu('13:29:12'), summary: 'npx vitest run test/upload.retry.test.ts --repeat 50', state: 'ok', cwd: UP_ROOT,
      result: res({ preview: 'Tests  100 passed (100)', stdout: ' Tests  100 passed (100)', stderr: '' }), resultTs: tu('13:30:01') },
    { id: 'u-t8', agentKey: ku(ID_UP_FIX), kind: 'tool', tool: 'Bash', category: 'shell', ts: tu('13:31:46'), summary: 'git commit -am "Make upload retry test use fake timers"', state: 'ok', cwd: UP_ROOT,
      result: res({ preview: '[main 5a7c3e1] Make upload retry test use fake timers', stdout: '[main 5a7c3e1] Make upload retry test use fake timers\n 1 file changed, 22 insertions(+), 9 deletions(-)', stderr: '' }), resultTs: tu('13:31:47') },
    { id: 'u-t9', agentKey: ku(null), kind: 'tool', tool: 'Edit', category: 'edit', ts: tu('13:36:20'), summary: 'src/upload/retry.ts (jittered backoff on 503)', state: 'ok', cwd: UP_ROOT, result: res({ preview: 'Applied 2 edits' }), resultTs: tu('13:36:20') },
    { id: 'u-t10', agentKey: ku(null), kind: 'tool', tool: 'Bash', category: 'shell', ts: tu('13:39:58'), summary: 'git commit -am "Retry uploads on 503 with jittered backoff"', state: 'ok', cwd: UP_ROOT,
      result: res({ preview: '[main c18f9b4] Retry uploads on 503 with jittered backoff', stdout: '[main c18f9b4] Retry uploads on 503 with jittered backoff\n 1 file changed, 11 insertions(+), 3 deletions(-)', stderr: '' }), resultTs: tu('13:40:02') },
    { id: 'u-t11', agentKey: ku(null), kind: 'tool', tool: 'Bash', category: 'shell', ts: tu('13:41:50'), summary: 'npm test -- upload', state: 'ok', cwd: UP_ROOT, result: res({ preview: 'Tests  41 passed (41)' }), resultTs: tu('13:42:05') },
  ];
  const U2 = 'c18f9b4' + fakeSha('u2').slice(7);
  const U1 = '5a7c3e1' + fakeSha('u1').slice(7);
  const U0 = fakeSha('u0');
  const B = Date.UTC(2026, 10, 30, 13, 0, 0) / 1000;
  const commits: CommitView[] = [
    { sha: U2, parents: [U1], subject: 'Retry uploads on 503 with jittered backoff', authorTs: B + 40 * 60, refs: ['HEAD -> main'], worktreeHeads: [UP_ROOT],
      attributions: [{ agentKey: ku(null), confidence: 'verified', evidence: 'git commit stdout "[main c18f9b4]" at 13:40:02 matches repo commit', activityId: 'u-t10' }] },
    { sha: U1, parents: [U0], subject: 'Make upload retry test use fake timers', authorTs: B + 31 * 60, refs: [], worktreeHeads: [],
      attributions: [{ agentKey: ku(ID_UP_FIX), confidence: 'verified', evidence: 'git commit stdout "[main 5a7c3e1]" at 13:31:47 matches repo commit', activityId: 'u-t8' }] },
    { sha: U0, parents: [fakeSha('u-1')], subject: 'Stream large uploads in 8 MiB chunks', authorTs: B - 3 * 3600, refs: ['origin/main'], worktreeHeads: [], attributions: [] },
  ];
  return {
    mode: 'mock', state: 'ok', project: UP_ROOT,
    session: { sessionId: SID_UP, title: 'Fix flaky upload retry test (mock)', cwd: UP_ROOT, mtimeMs: Date.UTC(2026, 10, 30, 13, 42, 11), file: '~/.claude/projects/-work-demo-uploader/2d9e4b70.jsonl (mock)' },
    agents, activities: A.sort((x, y) => (x.ts ?? '').localeCompare(y.ts ?? '')),
    git: { state: 'ok', repoRoot: UP_ROOT, worktrees: [{ path: UP_ROOT, head: U2, branch: 'main', detached: false, isMain: true, prunable: false, agentKeys: [ku(null), ku(ID_UP_EXPLORE), ku(ID_UP_FIX)] }], commits, limit: commits.length, truncated: true },
    updatedAt: Date.UTC(2026, 10, 30, 13, 42, 11),
    diagnostics: { records: 138, malformed: 0, ignoredTypes: {}, duplicates: 0 },
  };
}

export const commitDetailText = (sha: string, m: Pick<ViewModel, 'git'>): string => {
  const c = m.git.commits.find((x) => x.sha === sha);
  if (!c) return '';
  return [
    `commit ${c.sha}`,
    ...(c.parents.length > 1 ? [`Merge: ${c.parents.map((p) => p.slice(0, 7)).join(' ')}`] : []),
    'Author: Mock Author <mock@example.invalid>',
    `Date:   ${new Date((c.authorTs ?? 0) * 1000).toISOString().replace('T', ' ').slice(0, 19)} +0000`,
    '',
    `    ${c.subject}`,
    '',
    ...(m.git.repoRoot === UP_ROOT
      ? [' test/upload.retry.test.ts | 31 ++++++++++++++++++++---------', ' 1 file changed, 22 insertions(+), 9 deletions(-)']
      : [' packages/limiter/src/bucket.ts   | 84 ++++++++++++++++++++++++', ' packages/limiter/src/index.ts    | 12 ++++', ' 2 files changed, 96 insertions(+)']),
  ].join('\n');
};

const empty = (extra: Partial<FullModel>): FullModel => ({
  mode: 'live', state: 'empty', agents: [], activities: [],
  git: { state: 'ok', worktrees: [], commits: [], limit: 100, truncated: false },
  updatedAt: Date.UTC(2026, 10, 30, 9, 41, 7), diagnostics: { records: 0, malformed: 0, ignoredTypes: {}, duplicates: 0 }, ...extra,
});

const raw: (Omit<PreviewScenario, 'model'> & { model: FullModel })[] = [
  { id: 'overview', label: 'Overview: lead + 4 subagents, 3 worktrees (mock, replay running)', theme: 'dark', model: base(false), ui: { tab: 'timeline', follow: true } },
  {
    id: 'agent-detail-terminal', label: 'Nested test agent selected, Terminal tab (mock)', theme: 'dark', model: base(false),
    ui: { selectedAgent: k(ID_TEST), tab: 'terminal', detailsOpen: true, expanded: ['t12'] },
  },
  {
    id: 'worktree-commit-graph', label: 'Implementer selected, commit details open (mock)', theme: 'dark', model: base(false),
    ui: { selectedAgent: k(ID_IMPL), selectedCommit: fakeSha('c9').replace(/^.{7}/, '9c41b7e'), tab: 'timeline', expanded: ['t7'] },
  },
  {
    id: 'replay-completed', label: 'Completed run, replay finished (mock, light)', theme: 'light',
    model: base(true, { replay: { scenario: 'parallel-worktrees', scenarios: SCENARIOS, playing: false, speed: 1, t: 1320000, end: 1320000 } }),
    ui: { tab: 'timeline' },
  },
  {
    id: 'empty-degraded', label: 'Live session with no events, no Git repository', theme: 'dark',
    model: empty({ session: { ...SESSION, title: 'Untitled session', sessionId: '0b8e2d44-mock-empty' }, project: '/work/scratch', message: 'Log file has 0 records (last modified 09:40:52).', git: { state: 'no-repo', message: '/work/scratch is not inside a work tree', worktrees: [], commits: [], limit: 100, truncated: false } }),
    ui: {},
  },
  { id: 'no-session', label: 'No session selected', theme: 'dark', model: empty({ mode: 'none', state: 'no-session', git: { state: 'disabled', worktrees: [], commits: [], limit: 100, truncated: false } }), ui: {} },
  { id: 'untrusted', label: 'Untrusted workspace', theme: 'dark', model: empty({ mode: 'none', state: 'untrusted', git: { state: 'disabled', worktrees: [], commits: [], limit: 100, truncated: false } }), ui: {} },
  { id: 'error', label: 'Log read error + Git missing', theme: 'dark', model: empty({ state: 'error', message: 'EACCES: permission denied reading session log', git: { state: 'git-missing', worktrees: [], commits: [], limit: 100, truncated: false } }), ui: {} },
  { id: 'uploader', label: 'Second session: finished bug fix on main (mock)', theme: 'dark', model: uploader(), ui: { tab: 'timeline' } },
  { id: 'loading', label: 'Loading', theme: 'dark', model: empty({ state: 'loading' }), ui: {} },
  {
    // Mirrors what real sessions look like: Claude Code's own worktrees under .claude/worktrees with long
    // hex branch names, long absolute paths, many refs on one commit. Used to catch layout overflow.
    id: 'long-names', label: 'Long branch names and paths (mock, live-like)', theme: 'dark', model: longNames(),
    ui: { selectedAgent: k(ID_TEST), tab: 'timeline' },
  },
  {
    id: 'narrow', label: 'Narrow panel, agents pane (mock)', theme: 'dark', model: base(false),
    ui: { selectedAgent: k(ID_DOCS), pane: 'agents' },
  },
];

/** Synthetic long session for performance checks: n light rows, details generated on request. */
export function stressScenario(n: number): PreviewScenario {
  const b = base(false);
  const agentKeys = b.agents.map((a) => a.key);
  const tools = ['Bash', 'Read', 'Edit', 'Grep', 'Write'] as const;
  const cats = { Bash: 'shell', Read: 'read', Edit: 'edit', Grep: 'search', Write: 'write' } as const;
  const t0 = Date.UTC(2026, 10, 30, 8, 0, 0);
  const rows: ActivityView[] = [];
  for (let i = 0; i < n; i++) {
    const tool = tools[i % tools.length]!;
    const shell = tool === 'Bash';
    const ts = new Date(t0 + i * 1500).toISOString();
    rows.push({
      id: `stress-${i}`, seq: i, agentKey: agentKeys[i % agentKeys.length]!, kind: 'tool', tool, category: cats[tool], ts,
      summary: shell ? `npm run test -- --shard=${i % 16}/16 --reporter=dot packages/pkg-${i % 40}` : `/work/demo-ingest/packages/pkg-${i % 40}/src/file-${i}.ts`,
      state: i % 37 === 0 ? 'error' : 'ok', cwd: '/work/demo-ingest',
      result: { preview: shell ? `> test shard ${i % 16}\n${'.'.repeat(60)}\n${i % 37 === 0 ? '1 failed' : 'all passed'}` : '120 lines read', hasMore: shell, hasStderr: shell && i % 37 === 0,
        truncated: false, sourceTruncated: false, interrupted: false, isError: i % 37 === 0, exitCode: 'not-recorded' },
      resultTs: new Date(t0 + i * 1500 + 700).toISOString(),
    });
  }
  return {
    id: 'stress-20k', label: `Stress: ${n} activities (mock)`, theme: 'dark',
    model: { ...b, activities: rows, updatedAt: t0 + n * 1500 + 1000 },
    ui: { tab: 'timeline', follow: true },
    detail: (id) => {
      const i = Number(id.replace('stress-', ''));
      if (!Number.isFinite(i)) return undefined;
      return { command: rows[i]?.summary, result: { preview: '', stdout: Array.from({ length: 200 }, (_, k) => `line ${k} of shard ${i % 16}`).join('\n'), stderr: i % 37 === 0 ? 'AssertionError: expected 1 to be 2' : '', truncated: false, sourceTruncated: false, interrupted: false, isError: i % 37 === 0, exitCode: 'not-recorded' } };
    },
  };
}

export const scenarios: PreviewScenario[] = raw.map((r) => {
  const { rows, details } = lighten(r.model.activities);
  return { ...r, model: { ...r.model, activities: rows }, detail: (id: string) => details.get(id) };
});


// ---------- board: several tracked sessions (?board=3) ----------
// Pane ids map to the scenario shown when the pane is opened.
export const boardScenario: Record<string, string> = {
  'mock:ingest': 'overview',
  'mock:uploader': 'uploader',
  'mock:config': 'error',
};

export function boardPanes(): BoardPane[] {
  const t = (hms: string): string => ts(hms);
  return [
    {
      id: 'mock:ingest', title: 'Rate limiting for ingest API', project: ROOT, mode: 'mock', state: 'ok', running: true,
      updatedAt: Date.UTC(2026, 10, 30, 14, 16, 58),
      agents: [
        { key: k(null), name: 'Lead agent', status: 'unknown', depth: 0, latest: { tool: 'Agent', summary: 'general-purpose: implement token-bucket limiter', state: 'pending', ts: t('14:04:10') } },
        { key: k(ID_IMPL), name: 'general-purpose', shortId: ID_IMPL.slice(0, 7), status: 'unknown', depth: 1, worktree: 'feat/rate-limit',
          latest: { tool: 'Bash', summary: 'npm run test:integration -- --grep "rate limit"', state: 'pending', ts: t('14:16:55') } },
        { key: k(ID_TEST), name: 'test-writer', shortId: ID_TEST.slice(0, 7), status: 'completed', depth: 2, worktree: 'feat/rate-limit',
          latest: { tool: 'Bash', summary: 'npx vitest run --reporter verbose', state: 'ok', ts: t('14:11:42') } },
        { key: k(ID_DOCS), name: 'docs-writer', shortId: ID_DOCS.slice(0, 7), status: 'failed', depth: 1, worktree: 'docs/429-response',
          latest: { tool: 'Bash', summary: 'npm run docs:lint', state: 'error', ts: t('14:12:40') } },
      ],
      worktrees: [
        { path: WT_RL, name: 'feat/rate-limit', isMain: false, commits: 3, lastCommit: { sha: '71d2e9a' + fakeSha('c11').slice(7), subject: 'Wire limiter into ingest router' } },
        { path: WT_DOCS, name: 'docs/429-response', isMain: false, commits: 1, lastCommit: { sha: fakeSha('c14'), subject: 'Document 429 responses and Retry-After' } },
      ],
      recentCommits: [
        { sha: '71d2e9a' + fakeSha('c11').slice(7), subject: 'Wire limiter into ingest router', agentKey: k(ID_IMPL), agentName: 'general-purpose', worktree: 'feat/rate-limit', ts: Date.UTC(2026, 10, 30, 14, 15, 48) / 1000 },
        { sha: fakeSha('c14'), subject: 'Document 429 responses and Retry-After', agentKey: k(ID_DOCS), agentName: 'docs-writer', worktree: 'docs/429-response', ts: Date.UTC(2026, 10, 30, 14, 12, 5) / 1000 },
        { sha: fakeSha('c12'), subject: 'Add limiter unit tests', agentKey: k(ID_TEST), agentName: 'test-writer', worktree: 'feat/rate-limit', ts: Date.UTC(2026, 10, 30, 14, 9, 31) / 1000 },
      ],
    },
    {
      id: 'mock:uploader', title: 'Fix flaky upload retry test', project: '/work/demo-uploader', mode: 'mock', state: 'ok', running: false,
      updatedAt: Date.UTC(2026, 10, 30, 13, 42, 11),
      agents: [
        { key: ku(null), name: 'Lead agent', status: 'completed', depth: 0, latest: { tool: 'Bash', summary: 'npm test -- upload', state: 'ok', ts: t('13:41:50') } },
        { key: ku(ID_UP_EXPLORE), name: 'Explore', shortId: ID_UP_EXPLORE.slice(0, 7), status: 'completed', depth: 1, latest: { tool: 'Read', summary: 'test/upload.retry.test.ts', state: 'ok', ts: t('13:20:40') } },
        { key: ku(ID_UP_FIX), name: 'general-purpose', shortId: ID_UP_FIX.slice(0, 7), status: 'completed', depth: 1, latest: { tool: 'Bash', summary: 'git commit -am "Make upload retry test use fake timers"', state: 'ok', ts: t('13:31:46') } },
      ],
      worktrees: [
        { path: '/work/demo-uploader', name: 'main', isMain: true, commits: 2, lastCommit: { sha: 'c18f9b4' + fakeSha('u2').slice(7), subject: 'Retry uploads on 503 with jittered backoff' } },
      ],
      recentCommits: [
        { sha: 'c18f9b4' + fakeSha('u2').slice(7), subject: 'Retry uploads on 503 with jittered backoff', agentKey: ku(null), agentName: 'Lead agent', worktree: 'main', ts: Date.UTC(2026, 10, 30, 13, 40, 2) / 1000 },
        { sha: '5a7c3e1' + fakeSha('u1').slice(7), subject: 'Make upload retry test use fake timers', agentKey: ku(ID_UP_FIX), agentName: 'general-purpose', worktree: 'main', ts: Date.UTC(2026, 10, 30, 13, 31, 47) / 1000 },
      ],
    },
    {
      id: 'mock:config', title: 'Migrate config loader to zod', project: '/work/demo-config', mode: 'mock', state: 'error', running: false,
      message: 'EACCES: permission denied reading the session log.',
      updatedAt: Date.UTC(2026, 10, 30, 12, 5, 0),
      agents: [], worktrees: [], recentCommits: [],
    },
  ];
}

/** readme=1 overrides: every pane reads as a healthy live session (no error pane on the board). */
export const readmePane: Record<string, Partial<BoardPane>> = {
  'mock:config': {
    state: 'ok', message: undefined, running: true, updatedAt: Date.UTC(2026, 10, 30, 14, 15, 20),
    agents: [
      { key: 'cfg:root', name: 'Lead agent', status: 'unknown', depth: 0, latest: { tool: 'Agent', summary: 'general-purpose: port env parsing to zod schemas', state: 'pending', ts: ts('14:02:12') } },
      { key: 'cfg:schema', name: 'general-purpose', shortId: '3c7e1a0', status: 'unknown', depth: 1, worktree: 'feat/zod-config',
        latest: { tool: 'Edit', summary: 'src/config/schema.ts (z.object for database + queue)', state: 'ok', ts: ts('14:15:02') } },
    ],
    worktrees: [{ path: '/work/demo-config-wt/zod', name: 'feat/zod-config', isMain: false, commits: 1, lastCommit: { sha: fakeSha('z1'), subject: 'Add zod schema for server config' } }],
    recentCommits: [
      { sha: fakeSha('z1'), subject: 'Add zod schema for server config', agentKey: 'cfg:schema', agentName: 'general-purpose', worktree: 'feat/zod-config', ts: Date.UTC(2026, 10, 30, 14, 9, 40) / 1000 },
    ],
  },
};
