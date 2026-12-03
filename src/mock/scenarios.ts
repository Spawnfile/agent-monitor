// Synthetic, clearly-labelled Mock Mode scenarios (spec §10.1–10.2).
// Every id, path, SHA, prompt and output below is FAKE. Mock Mode never reads real logs or runs git:
// this module only imports pure helpers (see tests/mock/isolation.test.ts).
import type { GitSnapshot, SourceOp } from '../monitor/contracts';
import {
  Timeline, Transcript, spawn, agentResult, commit, wt, gitOk, gitNoRepo, fakeSha, bigOutput,
  type MockCommit, type MockWorktree, type SpawnOpts,
} from './builders';

export interface MockScenario {
  id: string;
  label: string;
  /** Human description incl. the spec M-ids it exercises. */
  description: string;
  /** Spec §10.2 fixture ids covered. */
  mIds: string[];
  /** Git state before the first event; Replay emits it together with the reset op. */
  initialGit: GitSnapshot;
  /** Chronological (non-decreasing t, ms from scenario start). */
  events: { t: number; ops: SourceOp[]; git?: GitSnapshot }[];
  /** Deliberate anomalies, so tests can tell intent from bugs. */
  intentional?: {
    offscreenShas?: string[];
    orphanToolResultIds?: string[];
    orphanMetaToolUseIds?: string[];
    malformedLines?: number;
    duplicateUuids?: string[];
    pendingToolUseIds?: string[];
  };
}

const short = (sha: string): string => sha.slice(0, 7);

/** Assign `git log --decorate`-style refs to commits from branch tips + main HEAD. */
function withRefs(commits: MockCommit[], branches: Record<string, string>, headBranch: string): MockCommit[] {
  return commits.map((c) => {
    const refs: string[] = [];
    for (const [name, sha] of Object.entries(branches)) {
      if (sha !== c.sha) continue;
      refs.push(name === headBranch ? `HEAD -> ${name}` : name);
    }
    refs.sort((a, b) => (a.startsWith('HEAD') ? -1 : b.startsWith('HEAD') ? 1 : a.localeCompare(b)));
    return { ...c, refs };
  });
}

// =============================================================================================
// parallel-worktrees — M01, M02, M03, M05, M06, M08
// =============================================================================================
function parallelWorktrees(): MockScenario {
  const tl = new Timeline('parallel-worktrees');
  const SID = 'mock-0001-parallel-worktrees';
  const REPO = '/mock/repo';
  const WT_A = '/mock/repo-wt/feat-a';
  const WT_B = '/mock/repo-wt/feat-b';

  const offscreen = fakeSha('pw:offscreen-history');
  const c0 = commit('pw:c0', [offscreen], 'chore: mock project skeleton', 0);
  const c1 = commit('pw:c1', [c0.sha], 'feat: mock config loader', 60);
  const c2 = commit('pw:c2', [c1.sha], 'test: mock config tests', 120);
  const a1 = commit('pw:a1', [c2.sha], 'feat: add mock parser', 1200 + 23);
  const a2 = commit('pw:a2', [a1.sha], 'fix: mock parser lint warnings', 1200 + 35);
  const d1 = commit('pw:d1', [c2.sha], 'docs: draft getting-started section', 1200 + 18);
  const b1 = commit('pw:b1', [d1.sha], 'docs: add mock user guide', 1200 + 30);

  type State = { commits: MockCommit[]; branches: Record<string, string>; wts: MockWorktree[] };
  const snap = (s: State): GitSnapshot => gitOk(REPO, s.wts, withRefs(s.commits, s.branches, 'main'));
  const mainWt = wt(REPO, c2.sha, 'main', { isMain: true });

  const s0: State = { commits: [c0, c1, c2], branches: { main: c2.sha }, wts: [mainWt] };
  const initialGit = snap(s0);
  tl.git(0, initialGit);

  const root = new Transcript(tl, { sessionId: SID, agentId: null, cwd: REPO, gitBranch: 'main' });
  root.prompt(0, 'Mock task: implement the parser, write docs and run lint in parallel (synthetic prompt).');
  root.say(600, 'Mock plan: one worktree per feature, three parallel subagents.');
  root.tool(1000, 1300, 'Read', { file_path: `${REPO}/README.md` }, '# mock-repo\nSynthetic README for Claude Agent Lens mock mode.\n');

  root.shell(2000, 2600, 'git worktree add ../repo-wt/feat-a -b agent/feat-a', {
    stdout: "Preparing worktree (new branch 'agent/feat-a')\nHEAD is now at " + short(c2.sha) + ' test: mock config tests\n',
  });
  const s1: State = { ...s0, branches: { ...s0.branches, 'agent/feat-a': c2.sha }, wts: [mainWt, wt(WT_A, c2.sha, 'agent/feat-a')] };
  tl.git(2700, snap(s1));
  root.shell(3000, 3600, 'git worktree add ../repo-wt/feat-b -b agent/feat-b', {
    stdout: "Preparing worktree (new branch 'agent/feat-b')\nHEAD is now at " + short(c2.sha) + ' test: mock config tests\n',
  });
  const s2: State = { ...s1, branches: { ...s1.branches, 'agent/feat-b': c2.sha }, wts: [...s1.wts, wt(WT_B, c2.sha, 'agent/feat-b')] };
  tl.git(3700, snap(s2));
  const sD: State = { ...s2, commits: [...s2.commits, d1], branches: { ...s2.branches, 'agent/feat-b': d1.sha }, wts: [mainWt, wt(WT_A, c2.sha, 'agent/feat-a'), wt(WT_B, d1.sha, 'agent/feat-b')] };
  tl.git(18000, snap(sD));

  // --- three parallel subagents (M01) ---
  const optA: SpawnOpts = {
    agentId: 'mock-agent-0a', agentType: 'general-purpose', description: 'Mock: implement parser',
    prompt: [
      'Synthetic prompt. Work only in the worktree /mock/repo-wt/feat-a (branch agent/feat-a).',
      '',
      'Goal: implement `parse(src)` in src/parser.ts so it splits the input into lines.',
      '1. Read src/parser.ts and the existing tests.',
      '2. Implement the function; keep the public signature.',
      '3. Run `npm test` and `npm run lint`; fix what you can.',
      '4. Commit with a conventional message (feat: …), then start `npm run watch` in the background.',
      '',
      'Report the commit hash and anything left failing.',
    ].join('\n'),
    cwd: WT_A, gitBranch: 'agent/feat-a', spawnDepth: 1, async: true,
  };
  const optB: SpawnOpts = {
    agentId: 'mock-agent-0b', agentType: 'general-purpose', description: 'Mock: write docs',
    prompt: [
      'Synthetic prompt. Write the user guide in /mock/repo-wt/feat-b (branch agent/feat-b).',
      '',
      '- Delegate the getting-started section to a writer subagent and wait for it.',
      '- Lint the docs with markdownlint before committing.',
      '- Commit the remaining docs yourself (quiet commit is fine).',
    ].join('\n'),
    cwd: WT_B, gitBranch: 'agent/feat-b', spawnDepth: 1, async: true,
  };
  const optC: SpawnOpts = {
    agentId: 'mock-agent-0c', agentType: 'mock-linter', description: 'Mock: lint main',
    prompt: [
      'Synthetic prompt. On main (/mock/repo), run the type checker.',
      'If it fails, stop and report the first error verbatim. Do not edit files.',
    ].join('\n'),
    cwd: REPO, gitBranch: 'main', spawnDepth: 1, async: false,
  };
  const A = spawn(tl, root, 4000, optA);
  const B = spawn(tl, root, 4500, optB);
  const C = spawn(tl, root, 5000, optC);

  // Agent A: success, error, large output, verified commit, pending background command.
  const a = A.child;
  a.say(6000, 'Mock: reading parser sources.');
  a.tool(7000, 7200, 'Read', { file_path: `${WT_A}/src/parser.ts` }, 'export function parse(src: string) { /* mock */ }\n');
  a.tool(9000, 9300, 'Edit', { file_path: `${WT_A}/src/parser.ts`, old_string: '/* mock */', new_string: 'return src.split("\\n");' }, 'The file has been updated (mock).');
  a.shell(12000, 13500, 'npm test', { stdout: '\n> mock-repo test\n> vitest run\n\n ✓ parser.test.ts (4 tests)\n Test Files  1 passed (1)\n', description: 'Run unit tests' });
  a.shell(15000, 15800, 'npm run lint', {
    stdout: '\n> mock-repo lint\n> eslint src\n',
    stderr: `${WT_A}/src/parser.ts\n  3:10  error  'src' is possibly undefined  mock/no-undef\n\n✖ 1 problem (1 error, 0 warnings)\n`,
    isError: true, description: 'Lint sources',
  });
  a.shell(18000, 20500, 'npm run build', { stdout: bigOutput('pw:build', 72 * 1024), description: 'Build (large output)' });
  a.shell(22000, 22600, 'git add -A && git commit -m "feat: add mock parser"', {
    stdout: `[agent/feat-a ${short(a1.sha)}] feat: add mock parser\n 2 files changed, 41 insertions(+), 3 deletions(-)\n`,
    description: 'Commit parser',
  });
  const s3: State = { ...sD, commits: [...sD.commits, a1], branches: { ...sD.branches, 'agent/feat-a': a1.sha }, wts: [mainWt, wt(WT_A, a1.sha, 'agent/feat-a'), wt(WT_B, d1.sha, 'agent/feat-b')] };
  tl.git(23000, snap(s3));
  const bgId = a.call(24000, 'Bash', { command: 'npm run watch', description: 'Start watcher in background', run_in_background: true });
  a.shell(33000, 34200, 'git commit -am "fix: mock parser lint warnings"', {
    stdout: `[agent/feat-a ${short(a2.sha)}] fix: mock parser lint warnings\n 1 file changed, 2 insertions(+), 2 deletions(-)\n`,
  });
  a.say(37000, 'Mock: parser done; watcher left running in background (no output captured).');
  tl.meta(40000, a.metaFile, { ...A.meta, finished: true });

  // Agent B: spawns nested child D (M02); its commit is observed but never claimed (M08 unknown).
  const b = B.child;
  b.say(7000, 'Mock: outlining docs.');
  b.tool(8000, 8200, 'Glob', { pattern: 'docs/**/*.md' }, 'docs/index.md');
  b.shell(8500, 9200, 'git status --short', { stdout: '', description: 'Check worktree is clean' });
  const optD: SpawnOpts = {
    agentId: 'mock-agent-0d', agentType: 'mock-writer', description: 'Mock: draft guide section',
    prompt: [
      'Synthetic prompt. In /mock/repo-wt/feat-b/docs, draft docs/guide.md with a "Getting started" section:',
      'install, first run, where logs go. Keep it under 40 lines.',
      'Commit only guide.md with message "docs: draft getting-started section".',
    ].join('\n'),
    cwd: `${WT_B}/docs`, gitBranch: 'agent/feat-b', spawnDepth: 2, async: false,
  };
  const D = spawn(tl, b, 10000, optD);
  const d = D.child;
  d.tool(11000, 11200, 'Read', { file_path: `${WT_B}/docs/index.md` }, '# Mock docs index\n');
  d.tool(13000, 13400, 'Write', { file_path: `${WT_B}/docs/guide.md`, content: '# Mock guide\n' }, 'File created successfully (mock).');
  d.shell(16000, 16300, 'ls', { stdout: 'guide.md\nindex.md\n' });
  d.shell(17000, 17600, 'git add guide.md && git commit -m "docs: draft getting-started section"', {
    stdout: `[agent/feat-b ${short(d1.sha)}] docs: draft getting-started section\n 1 file changed, 12 insertions(+)\n create mode 100644 docs/guide.md\n`,
    description: 'Commit guide draft',
  });
  d.say(20000, 'Mock: section drafted.');
  tl.meta(20500, d.metaFile, { ...D.meta, finished: true });
  b.result(21000, D.toolUseId, [{ type: 'text', text: 'Mock: section drafted.' }], { toolUseResult: agentResult(optD, 'completed') });
  b.shell(24000, 25500, 'npx markdownlint-cli2 "docs/**/*.md"', {
    stdout: 'markdownlint-cli2 v0.0.0-mock\nLinting: 2 file(s)\n',
    stderr: 'docs/guide.md:7 MD013/line-length Line length [Expected: 80; Actual: 96]\n',
    isError: true, description: 'Lint docs',
  });
  b.tool(26000, 26300, 'Edit', { file_path: `${WT_B}/docs/guide.md`, old_string: 'long line', new_string: 'short line' }, 'The file has been updated (mock).');
  b.shell(28000, 28900, 'git add docs && git commit -q -m "docs: add mock user guide"', { stdout: '', description: 'Commit docs quietly' });
  const s4: State = { ...s3, commits: [...s3.commits, b1], branches: { ...s3.branches, 'agent/feat-b': b1.sha }, wts: [mainWt, wt(WT_A, a1.sha, 'agent/feat-a'), wt(WT_B, b1.sha, 'agent/feat-b')] };
  tl.git(30000, snap(s4));
  b.say(32000, 'Mock: docs committed.');
  const s5: State = { ...s4, commits: [...s4.commits, a2], branches: { ...s4.branches, 'agent/feat-a': a2.sha }, wts: [mainWt, wt(WT_A, a2.sha, 'agent/feat-a'), wt(WT_B, b1.sha, 'agent/feat-b')] };
  tl.git(35000, snap(s5));
  tl.meta(48000, b.metaFile, { ...B.meta, finished: true });

  // Agent C: fails (explicit is_error on the Agent tool_result in root — VALIDATION C14).
  const c = C.child;
  c.shell(6000, 6400, 'git rev-parse --abbrev-ref HEAD', { stdout: 'main\n', description: 'Confirm branch' });
  c.shell(9000, 11500, 'npx tsc --noEmit', {
    stdout: '', stderr: "src/config.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'. (mock)\n", isError: true, description: 'Type check',
  });
  c.say(17000, 'Mock: type check failed; aborting.');
  root.result(19000, C.toolUseId, 'Mock agent failed: synthetic lint failure (no real error).', { isError: true });

  // Root wrap-up.
  root.say(50000, 'Mock: parser and docs agents finished; lint agent failed.');
  // Deliberately no SHAs here: b1 must stay without any hash evidence (unknown attribution).
  root.shell(52000, 52500, "git branch --list 'agent/*'", { stdout: '  agent/feat-a\n  agent/feat-b\n' });
  root.say(56000, 'Mock: summary written. (end of synthetic session)');
  tl.git(58000, snap(s5));

  return {
    id: 'parallel-worktrees',
    label: 'Parallel agents + worktrees',
    description:
      'Root + 3 parallel subagents (M01) and a nested child spawned from a subagent, spawnDepth 2 (M02); main + 2 linked worktrees (M03); ' +
      'shell success, stderr/is_error and >64 KiB output (M05); background command with no result (M06); ' +
      'commits with verified hashes in stdout (one by the nested child) vs. a commit observed on a worktree without a claim (M08); agents finishing over time, one failed agent.',
    mIds: ['M01', 'M02', 'M03', 'M05', 'M06', 'M08'],
    initialGit,
    events: tl.build(),
    intentional: { offscreenShas: [offscreen], pendingToolUseIds: [bgId] },
  };
}

// =============================================================================================
// merge-detached — M04, M12
// =============================================================================================
function mergeDetached(): MockScenario {
  const tl = new Timeline('merge-detached');
  const SID = 'mock-0002-merge-detached';
  const REPO = '/mock/repo';
  const WT_X = '/mock/repo-wt/feature-x';
  const WT_I = '/mock/repo-wt/inspect';
  const WT_S = '/mock/repo-wt/old-spike';

  const m0 = commit('md:m0', [], 'chore: mock initial commit', 0);
  const m1 = commit('md:m1', [m0.sha], 'feat: mock core', 100);
  const s1 = commit('md:s1', [m1.sha], 'spike: mock experiment', 200);
  const f1 = commit('md:f1', [m1.sha], 'feat(x): mock step 1', 300);
  const f2 = commit('md:f2', [f1.sha], 'feat(x): mock step 2', 1200 + 9);
  const m2 = commit('md:m2', [m1.sha], 'chore: bump mock version', 1200 + 15);
  const mm = commit('md:merge', [m2.sha, f2.sha], "Merge branch 'feature/x'", 1200 + 21);

  const snap = (commits: MockCommit[], branches: Record<string, string>, wts: MockWorktree[]): GitSnapshot =>
    gitOk(REPO, wts, withRefs(commits, branches, 'main'));
  const mainAt = (sha: string): MockWorktree => wt(REPO, sha, 'main', { isMain: true });

  const initialGit = snap([m0, m1, s1, f1], { main: m1.sha, 'feature/x': f1.sha, 'spike/old': s1.sha }, [
    mainAt(m1.sha), wt(WT_X, f1.sha, 'feature/x'), wt(WT_S, s1.sha, 'spike/old'),
  ]);
  tl.git(0, initialGit);

  const root = new Transcript(tl, { sessionId: SID, agentId: null, cwd: REPO, gitBranch: 'main' });
  root.prompt(0, 'Mock task: finish feature/x, inspect step 1 detached, then merge (synthetic prompt).');

  // Z: earlier agent that worked in the old spike worktree (later deleted → prunable, M12).
  const optZ: SpawnOpts = { agentId: 'mock-agent-1z', agentType: 'general-purpose', description: 'Mock: check old spike', prompt: 'Synthetic prompt. Look at the old spike worktree and summarise what is uncommitted.\nRecommend keep or delete.', cwd: WT_S, gitBranch: 'spike/old', spawnDepth: 1, async: true };
  const Z = spawn(tl, root, 1000, optZ);
  Z.child.shell(2000, 2400, 'git status --short', { stdout: ' M notes.md\n' });
  Z.child.say(3000, 'Mock: spike is obsolete.');
  tl.meta(3500, Z.child.metaFile, { ...Z.meta, finished: true });

  const optX: SpawnOpts = { agentId: 'mock-agent-1x', agentType: 'general-purpose', description: 'Mock: finish feature x', prompt: 'Synthetic prompt. In /mock/repo-wt/feature-x implement step 2 of feature x.\nRun the unit tests, then commit as "feat(x): mock step 2" and report the hash.', cwd: WT_X, gitBranch: 'feature/x', spawnDepth: 1, async: true };
  const X = spawn(tl, root, 4000, optX);
  const optY: SpawnOpts = { agentId: 'mock-agent-1y', agentType: 'mock-reviewer', description: 'Mock: inspect step 1', prompt: 'Synthetic prompt. Review step 1 in the detached worktree /mock/repo-wt/inspect.\nRun its tests; do not commit. Report failures with file and line.', cwd: WT_I, gitBranch: 'HEAD', spawnDepth: 1, async: true };

  root.shell(4500, 5000, `git worktree add --detach ../repo-wt/inspect ${short(f1.sha)}`, {
    stdout: `Preparing worktree (detached HEAD ${short(f1.sha)})\nHEAD is now at ${short(f1.sha)} feat(x): mock step 1\n`,
  });
  const wtsWithInspect = [mainAt(m1.sha), wt(WT_X, f1.sha, 'feature/x'), wt(WT_I, f1.sha, undefined), wt(WT_S, s1.sha, 'spike/old')];
  tl.git(5200, snap([m0, m1, s1, f1], { main: m1.sha, 'feature/x': f1.sha, 'spike/old': s1.sha }, wtsWithInspect));
  const Y = spawn(tl, root, 5500, optY);

  X.child.tool(6000, 6300, 'Edit', { file_path: `${WT_X}/src/x.ts`, old_string: 'step1', new_string: 'step2' }, 'The file has been updated (mock).');
  X.child.shell(7000, 7800, 'npm test -- x', { stdout: ' ✓ x.test.ts (3 tests)\n Test Files  1 passed (1)\n', description: 'Run feature x tests' });
  X.child.shell(8000, 8600, 'git commit -am "feat(x): mock step 2"', { stdout: `[feature/x ${short(f2.sha)}] feat(x): mock step 2\n 1 file changed, 5 insertions(+)\n` });
  const wts9 = [mainAt(m1.sha), wt(WT_X, f2.sha, 'feature/x'), wt(WT_I, f1.sha, undefined), wt(WT_S, s1.sha, 'spike/old')];
  tl.git(9000, snap([m0, m1, s1, f1, f2], { main: m1.sha, 'feature/x': f2.sha, 'spike/old': s1.sha }, wts9));
  X.child.say(9500, 'Mock: step 2 committed.');

  Y.child.shell(7000, 7400, 'git log --oneline -1', { stdout: `${short(f1.sha)} feat(x): mock step 1\n` });
  Y.child.shell(8000, 9200, 'npm test -- x', {
    stdout: ' ✗ x.test.ts > step 1 > handles empty input (mock)\n', stderr: 'AssertionError: expected [] to equal [""] (mock)\n', isError: true, description: 'Run step 1 tests',
  });
  Y.child.say(10000, 'Mock: step 1 has one failing edge case.');

  // Old spike worktree directory deleted outside git → prunable.
  root.shell(12000, 12300, 'rm -rf ../repo-wt/old-spike', { stdout: '' });
  const wts13 = [mainAt(m1.sha), wt(WT_X, f2.sha, 'feature/x'), wt(WT_I, f1.sha, undefined), wt(WT_S, s1.sha, 'spike/old', { prunable: true })];
  tl.git(13000, snap([m0, m1, s1, f1, f2], { main: m1.sha, 'feature/x': f2.sha, 'spike/old': s1.sha }, wts13));

  root.shell(14500, 15000, 'git commit -am "chore: bump mock version"', { stdout: `[main ${short(m2.sha)}] chore: bump mock version\n 1 file changed, 1 insertion(+), 1 deletion(-)\n` });
  const wts16 = [mainAt(m2.sha), ...wts13.slice(1)];
  tl.git(16000, snap([m0, m1, s1, f1, f2, m2], { main: m2.sha, 'feature/x': f2.sha, 'spike/old': s1.sha }, wts16));

  root.shell(20000, 20800, "git merge --no-ff feature/x -m \"Merge branch 'feature/x'\"", { stdout: "Merge made by the 'ort' strategy.\n src/x.ts | 5 +++++\n 1 file changed, 5 insertions(+)\n" });
  const wts21 = [mainAt(mm.sha), ...wts13.slice(1)];
  tl.git(21000, snap([m0, m1, s1, f1, f2, m2, mm], { main: mm.sha, 'feature/x': f2.sha, 'spike/old': s1.sha }, wts21));
  tl.meta(22000, X.child.metaFile, { ...X.meta, finished: true });
  tl.meta(22500, Y.child.metaFile, { ...Y.meta, finished: true });
  root.say(24000, 'Mock: merged feature/x; detached inspect worktree kept; old spike worktree is prunable.');

  return {
    id: 'merge-detached',
    label: 'Merge, detached HEAD, deleted worktree',
    description:
      'Divergent main and feature/x, a --no-ff merge commit with both parents, a detached-HEAD worktree (M04); ' +
      'a worktree deleted outside git that becomes prunable while its earlier agent remains as last-observed (M12).',
    mIds: ['M04', 'M12'],
    initialGit,
    events: tl.build(),
  };
}

// =============================================================================================
// robustness — M09, M14
// =============================================================================================
export const FAKE_SECRET = 'sk-ant-FAKE-mock0000-0000-0000-0000-000000000000';
export const ORPHAN_META_TOOL_USE_ID = 'toolu_mockORPHANnoSuchAgentCall';
export const ORPHAN_RESULT_TOOL_USE_ID = 'toolu_mockORPHANnoSuchToolCall';

function robustness(): MockScenario {
  const tl = new Timeline('robustness');
  const SID = 'mock-0003-robustness';
  const REPO = '/mock/repo';
  const r0 = commit('rb:r0', [], 'chore: mock init', 0);
  const r1 = commit('rb:r1', [r0.sha], 'feat: mock robustness fixture', 50);
  const initialGit = gitOk(REPO, [wt(REPO, r1.sha, 'main', { isMain: true })], withRefs([r0, r1], { main: r1.sha }, 'main'));
  tl.git(0, initialGit);

  const root = new Transcript(tl, { sessionId: SID, agentId: null, cwd: REPO, gitBranch: 'main' });
  root.prompt(0, 'Mock task: print hostile output (synthetic prompt, çalışma ✓ 日本語).');

  // 1) One JSON line split across two chunks (partial append).
  const callId = root.newToolId();
  const callLine = JSON.stringify(root.toolUseRec(1000, callId, 'Bash', { command: 'printf "%s" "$MOCK_HOSTILE"', description: 'Print hostile mock output' })) + '\n';
  const cut = Math.floor(callLine.length / 2);
  root.raw(1000, callLine.slice(0, cut));
  root.raw(1500, callLine.slice(cut));

  // 2) Hostile output (HTML/script, ANSI, fake secret) delivered with CRLF line endings.
  const hostile =
    '\u001b[31mERROR\u001b[0m <script>alert(1)</script> <img src=x onerror=alert(2)>\n' +
    `ANTHROPIC_API_KEY=${FAKE_SECRET}\n` +
    '\u001b[1;32m✓ bold green\u001b[0m \u0007bell \u001b]0;mock-title\u0007 &amp; &lt;b&gt;\n';
  const resultRec = root.toolResultRec(2000, callId, hostile, false, { stdout: hostile, stderr: '<b>mock stderr</b>', interrupted: false, isImage: false, noOutputExpected: false });
  const noteRec = root.assistantRec(2100, [{ type: 'text', text: 'Mock: output contains <script>alert(1)</script> — must render as text.' }]);
  root.raw(2100, JSON.stringify(resultRec) + '\r\n' + JSON.stringify(noteRec) + '\r\n');

  // 3) Exact duplicate of a record (same uuid) — e.g. re-read after truncate/rotation.
  root.raw(3000, JSON.stringify(resultRec) + '\n');

  // 4) Malformed line.
  root.raw(3500, '{"type":"assistant","uuid":"mock-malformed-line","message":{"role":\n');

  // 5) Unknown / ignored record types and non-object JSON.
  const unknown = root.record(4000, 'mock-future-record', { payload: { anything: true } });
  const attachment = root.record(4000, 'attachment', { attachment: { type: 'mock_attachment', content: 'synthetic' } });
  const system = root.record(4000, 'system', { subtype: 'mock_notice', content: 'Mock system notice', level: 'info' });
  root.raw(4000, [unknown, attachment, system].map((r) => JSON.stringify(r)).join('\n') + '\n[]\n"mock string line"\n');

  // 6) Interrupted shell + MCP-style tool name.
  root.shell(4500, 5200, 'sleep 999', { stdout: 'partial mock output before interrupt\n', interrupted: true, isError: true, stderr: 'Interrupted by user (mock)' });
  root.tool(5300, 5400, 'mcp__mock_server__do_thing', { arg: 'x' }, 'mock mcp result');

  // 7) Orphan subagent: meta.toolUseId matches no Agent tool_use anywhere (unresolved parent).
  const orphan = new Transcript(tl, { sessionId: SID, agentId: 'mock-agent-orphan', cwd: `${REPO}/sub`, gitBranch: 'main' });
  tl.meta(6000, orphan.metaFile, { agentType: 'general-purpose', description: 'Mock: orphan agent (no launch record)', toolUseId: ORPHAN_META_TOOL_USE_ID, spawnDepth: 1 });
  orphan.prompt(6100, 'Synthetic orphan prompt.');
  orphan.shell(6500, 6800, 'echo orphan', { stdout: 'orphan\n' });

  // 8) Orphan tool_result (references a tool_use id that never appears).
  root.result(7000, ORPHAN_RESULT_TOOL_USE_ID, 'mock result for an unknown call');

  // 9) Line whose newline arrives in a later chunk; CRLF across the split.
  const tail = JSON.stringify(root.assistantRec(8000, [{ type: 'text', text: 'Mock: end of robustness run.' }]));
  root.raw(8000, tail);
  root.raw(8500, '\r\n');

  return {
    id: 'robustness',
    label: 'Robustness & hostile output',
    description:
      'A JSON line split across two chunks, CRLF endings, a duplicate record (same uuid), a malformed line, unknown record types and ' +
      'non-object JSON (M09); an orphan subagent whose toolUseId matches nothing, an orphan tool_result; output containing ' +
      `<script>, ANSI/control sequences and a fake ${FAKE_SECRET.slice(0, 12)}… key (M14).`,
    mIds: ['M09', 'M14'],
    initialGit,
    events: tl.build(),
    intentional: {
      malformedLines: 1,
      duplicateUuids: [resultRec.uuid as string],
      orphanMetaToolUseIds: [ORPHAN_META_TOOL_USE_ID],
      orphanToolResultIds: [ORPHAN_RESULT_TOOL_USE_ID],
    },
  };
}

// =============================================================================================
// windows-paths
// =============================================================================================
function windowsPaths(): MockScenario {
  const tl = new Timeline('windows-paths');
  const SID = 'mock-0004-windows-paths';
  const REPO = 'C:\\mock\\repo';
  const GIT_REPO = 'C:/mock/repo';
  const GIT_WT = 'C:/mock/repo-wt/fix-win';

  const w0 = commit('win:w0', [], 'chore: mock windows init', 0);
  const w1 = commit('win:w1', [w0.sha], 'feat: mock windows feature', 40);
  const w2 = commit('win:w2', [w1.sha], 'fix: normalise mock paths', 1200 + 12);
  const mainWt = wt(GIT_REPO, w1.sha, 'main', { isMain: true });
  const initialGit = gitOk(GIT_REPO, [mainWt], withRefs([w0, w1], { main: w1.sha }, 'main'));
  tl.git(0, initialGit);

  const root = new Transcript(tl, { sessionId: SID, agentId: null, cwd: REPO, gitBranch: 'main' });
  root.prompt(0, 'Mock task: fix path handling on Windows (synthetic prompt).');
  root.shell(1000, 1500, 'Get-ChildItem -Name', { tool: 'PowerShell', stdout: 'src\r\npackage.json\r\nREADME.md\r\n' });
  root.shell(2000, 2600, 'git worktree add ..\\repo-wt\\fix-win -b fix/win', {
    tool: 'PowerShell', stdout: "Preparing worktree (new branch 'fix/win')\r\nHEAD is now at " + short(w1.sha) + ' feat: mock windows feature\r\n',
  });
  tl.git(2800, gitOk(GIT_REPO, [mainWt, wt(GIT_WT, w1.sha, 'fix/win')], withRefs([w0, w1], { main: w1.sha, 'fix/win': w1.sha }, 'main')));

  const optW: SpawnOpts = { agentId: 'mock-agent-2w', agentType: 'general-purpose', description: 'Mock: fix windows paths', prompt: 'Synthetic prompt. In C:\\mock\\repo-wt\\fix-win normalise path separators in src\\paths.ts.\nRun npm test in PowerShell and commit the fix.', cwd: 'C:\\mock\\repo-wt\\fix-win\\src', gitBranch: 'fix/win', spawnDepth: 1, async: true };
  const W = spawn(tl, root, 3000, optW);
  const w = W.child;
  w.tool(4000, 4200, 'Read', { file_path: 'C:\\mock\\repo-wt\\fix-win\\src\\paths.ts' }, 'export const sep = "/"; // mock\r\n');
  w.shell(6000, 7000, 'npm test', { tool: 'PowerShell', stderr: 'FAIL src\\paths.test.ts (mock)\r\n', isError: true });
  w.shell(9000, 9600, 'git commit -am "fix: normalise mock paths"', {
    tool: 'PowerShell', stdout: `[fix/win ${short(w2.sha)}] fix: normalise mock paths\r\n 1 file changed, 3 insertions(+)\r\n`,
  });
  tl.git(10000, gitOk(GIT_REPO, [mainWt, wt(GIT_WT, w2.sha, 'fix/win')], withRefs([w0, w1, w2], { main: w1.sha, 'fix/win': w2.sha }, 'main')));
  tl.meta(12000, w.metaFile, { ...W.meta, finished: true });

  // Same directory, different drive-letter/case spelling → must match the same worktree.
  root.cwd = 'c:\\Mock\\Repo';
  root.say(13000, 'Mock: fix committed on fix/win.');

  return {
    id: 'windows-paths',
    label: 'Windows paths',
    description:
      'cwd C:\\mock\\repo with backslashes (and a later lower-case c:\\Mock\\Repo spelling), worktree paths with forward slashes as git prints ' +
      'them on Windows, a subagent in a nested cwd of a linked worktree, PowerShell tool calls with CRLF output and a verified commit (M03, M05, M08 on Windows-style paths).',
    mIds: ['M03', 'M05', 'M08'],
    initialGit,
    events: tl.build(),
  };
}

// =============================================================================================
// empty — M10
// =============================================================================================
function empty(): MockScenario {
  return {
    id: 'empty',
    label: 'Empty / no repository',
    description: 'No transcript events at all and Git state "no-repo" (M10): the UI must show an explanatory empty state.',
    mIds: ['M10'],
    initialGit: gitNoRepo(),
    events: [],
  };
}

export const scenarios: MockScenario[] = [parallelWorktrees(), mergeDetached(), robustness(), windowsPaths(), empty()];

/** "Several sessions" in Open Mock Scenario: these scenarios are tracked together, each with its own replay. */
export const SEVERAL_SESSIONS = ['parallel-worktrees', 'merge-detached', 'windows-paths'];

export function getScenario(id: string): MockScenario | undefined {
  return scenarios.find((s) => s.id === id);
}
