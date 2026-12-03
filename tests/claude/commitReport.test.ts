import { describe, expect, it } from 'vitest';
import { reportsCommitSha } from '../../src/claude/commitReport';

describe('reportsCommitSha', () => {
  it.each([
    'git commit -q -m x && git rev-parse HEAD',
    'git commit -q -m x && git rev-parse --short HEAD',
    'git commit -q -m x && git rev-parse --short=9 HEAD',
    'git add a && git commit -q -m "docs: a\n\nbody; with | ops && more" && git log --oneline -1',
    'git commit -q -m x && git log -n 1 --format=%H',
    'git commit -q -m x && git log --max-count=1 --format="%h %s"',
    'git commit -q -m x && git log -n1',
    'git commit -q -m x 2>&1 && git status --short && git log -1 --oneline',
    'git commit -q --amend --no-edit && git rev-parse HEAD',
    'git commit -q -m a && git commit -q -m b && git rev-parse HEAD',
    'git -C /w/a commit -q -m x && git -C /w/a rev-parse HEAD',
    'git -C "/w/a b" commit -q -m x && git -C "/w/a b" log -1',
    'git commit -q -F - <<\'EOF\' && git rev-parse HEAD\nmsg; with | ops\nEOF',
    'git commit -q -m x; if ($?) { git rev-parse HEAD }',
  ])('claims: %s', (cmd) => expect(reportsCommitSha(cmd)).toBe(true));

  it.each([
    // not bare HEAD
    'git commit -q -m x && git rev-parse HEAD~1',
    'git commit -q -m x && git rev-parse HEAD^',
    'git commit -q -m x && git rev-parse HEAD:src/a.ts',
    // chained by anything other than &&
    'git commit -q -m x || true && git log -1',
    'git commit -q -m x; git rev-parse HEAD',
    'git commit -q -m x\ngit rev-parse HEAD',
    'git commit -q -m x | cat && git rev-parse HEAD',
    'git commit -q -m x & git rev-parse HEAD',
    // directory or HEAD moved in between
    'git commit -q -m x && cd ../o && git log -1',
    'git commit -q -m x && pushd ../o && git rev-parse HEAD',
    'git commit -q -m x && Set-Location ../o && git rev-parse HEAD',
    'git commit -q -m x && git checkout main && git rev-parse HEAD',
    // a ref, path or several commits
    'git commit -q -m x && git log -1 origin/main',
    'git commit -q -m x && git log -1 --oneline -- src',
    'git commit -q -m x && git log --oneline -5',
    'git commit -q -m x && git log --oneline',
    // different repositories
    'git -C /w/a commit -q -m x && git -C /w/b rev-parse HEAD',
    'git -C /w/a commit -q -m x && git rev-parse HEAD',
    'git -C "/w/a" commit -q -m x && git -C "/w/b" rev-parse HEAD',
    // no commit / commit only inside a message
    'git log --oneline -1',
    'git rev-parse HEAD',
    'echo "git commit -q" && git rev-parse HEAD',
    'git commit -q -m x; if ($?) { git rev-parse HEAD~1 }',
    'git commit -q -F - <<\'EOF\'\nmsg\nEOF\ngit rev-parse HEAD',
  ])('no claim: %s', (cmd) => expect(reportsCommitSha(cmd)).toBe(false));
});
