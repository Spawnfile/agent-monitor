// Synthetic stress scenario for scripts/mock-models.mjs: 50 subagents × 400 Bash calls × 8 KB output
// (= 20 000 activities) and ~100 commits on main + 5 branches with merges. Everything is FAKE.
import type { MockScenario } from '../src/mock/scenarios';
import type { GitSnapshot } from '../src/monitor/contracts';
import { Timeline, Transcript, spawn, commit, wt, gitOk, bigOutput, type MockCommit } from '../src/mock/builders';

export function stressScenario(agents = 50, callsPerAgent = 400, outBytes = 8 * 1024): MockScenario {
  const tl = new Timeline('stress');
  const SID = 'mock-9999-stress';
  const REPO = '/mock/stress-repo';
  const BRANCHES = 5;

  // Git: 60 commits on main, 5 branches × 8 commits forked from main, 2 merged back.
  const main: MockCommit[] = [];
  for (let i = 0; i < 60; i++) main.push(commit(`st:m${i}`, i ? [main[i - 1]!.sha] : [], `chore: mock main step ${i}`, i * 60));
  const branches: { name: string; path: string; commits: MockCommit[] }[] = [];
  for (let b = 0; b < BRANCHES; b++) {
    const base = main[10 + b * 8]!;
    const cs: MockCommit[] = [];
    for (let k = 0; k < 8; k++) cs.push(commit(`st:b${b}:${k}`, [k ? cs[k - 1]!.sha : base.sha], `feat(b${b}): mock change ${k}`, 700 + b * 100 + k * 10));
    branches.push({ name: `agent/stress-${b}`, path: `/mock/stress-repo-wt/stress-${b}`, commits: cs });
  }
  const merges = [0, 1].map((b) => commit(`st:merge${b}`, [main[59]!.sha, branches[b]!.commits[7]!.sha], `Merge branch 'agent/stress-${b}'`, 4000 + b));
  merges[1]!.parents[0] = merges[0]!.sha;
  const all = [...main, ...branches.flatMap((b) => b.commits), ...merges];
  const tips = new Map<string, string[]>([[merges[1]!.sha, ['HEAD -> main']]]);
  for (const b of branches) tips.set(b.commits[7]!.sha, [b.name]);
  const withRefs = all.map((c) => ({ ...c, refs: tips.get(c.sha) ?? [] }));
  const git: GitSnapshot = gitOk(REPO, [
    wt(REPO, merges[1]!.sha, 'main', { isMain: true }),
    ...branches.map((b) => wt(b.path, b.commits[7]!.sha, b.name)),
  ], withRefs, 200);
  tl.git(0, git);

  const root = new Transcript(tl, { sessionId: SID, agentId: null, cwd: REPO, gitBranch: 'main' });
  root.prompt(0, 'Mock stress task (synthetic prompt): fan out to many agents.');
  const out = bigOutput('stress', outBytes);
  const kids: { t: Transcript; branch?: (typeof branches)[number] }[] = [];
  for (let i = 0; i < agents; i++) {
    const branch = i < BRANCHES ? branches[i] : undefined;
    const { child } = spawn(tl, root, 100 + i * 50, {
      agentId: `mock-stress-${String(i).padStart(2, '0')}`, agentType: i % 3 ? 'general-purpose' : 'mock-tester',
      description: `Mock: stress worker ${i}`, prompt: `Synthetic stress worker ${i}.`,
      cwd: branch ? branch.path : REPO, gitBranch: branch ? branch.name : 'main', spawnDepth: 1, async: true,
    });
    kids.push({ t: child, branch });
  }
  const T0 = 10_000;
  for (let j = 0; j < callsPerAgent; j++) {
    for (let i = 0; i < agents; i++) {
      const t0 = T0 + (j * agents + i) * 2;
      const k = kids[i]!;
      if (k.branch && j % 50 === 49 && (j - 49) / 50 < 8) {
        const c = k.branch.commits[(j - 49) / 50]!;
        k.t.shell(t0, t0 + 1, `git commit -am "${c.subject}"`, { stdout: `[${k.branch.name} ${c.sha.slice(0, 7)}] ${c.subject}\n 1 file changed\n` });
      } else {
        k.t.shell(t0, t0 + 1, `npm run step -- --n ${j}`, { stdout: out, isError: j % 97 === 96 });
      }
    }
  }
  return {
    id: 'stress-20k',
    label: `Stress: ${agents} agents × ${callsPerAgent} calls`,
    description: 'Synthetic performance fixture (not a real session).',
    mIds: ['M15'],
    initialGit: git,
    events: tl.build(),
  };
}
