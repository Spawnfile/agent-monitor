// Does a shell command print the sha of the commit it just made? `git commit -q` prints nothing, so agents chain a
// report: `git commit -q … && git rev-parse HEAD` or `&& git log --oneline -1`. The first sha line of the output is
// then the new commit, but only when nothing between the two can fail past, change directory or move HEAD.

const GIT = String.raw`git(?:\s+-C\s+(\S+))?\s+`;
const COMMIT_RE = new RegExp(String.raw`^${GIT}commit\b`);
const REV_PARSE_RE = new RegExp(String.raw`^${GIT}rev-parse(?:\s+--short(?:=\d+)?)?\s+HEAD$`);
const LOG_RE = new RegExp(String.raw`^${GIT}log((?:\s+\S+)*)$`);
const PS_IF_OK_RE = /^if\s*\(\$\?\)\s*\{\s*([^{}]*?)\s*\}$/;
// Commands that leave HEAD or the repository somewhere else.
const MOVES_RE = /^(?:cd|pushd|popd|Set-Location|sl|chdir)\b|^git(?:\s+-C\s+\S+)?\s+(?:checkout|switch|reset|rebase|merge|cherry-pick|revert|commit|stash|pull)\b/;

/**
 * Heredoc bodies dropped and quoted strings replaced by `"<n>"` (same text, same n), so operators and newlines
 * inside a commit message do not count while quoted -C paths still compare. `2>&1` / `&>` are not operators.
 */
function mask(cmd: string): string {
  const noRedirect = cmd.replace(/\d?>&\d?|&>/g, ' ');
  const noHeredoc = noRedirect.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\n|$)/g, ' $3');
  const quoted = new Map<string, number>();
  return noHeredoc.replace(/'[^']*'|"(?:\\[\s\S]|[^"\\])*"/g, (q) => {
    if (!quoted.has(q)) quoted.set(q, quoted.size);
    return `"${quoted.get(q)}"`;
  });
}

/** `-1`, `-n 1`, `-n1`, `--max-count=1` and otherwise only flags (no ref or path). */
function logsOneCommit(args: string): boolean {
  const t = args.trim().split(/\s+/).filter(Boolean);
  let one = false;
  for (let i = 0; i < t.length; i++) {
    const a = t[i]!;
    if (a === '-1' || a === '-n1' || a === '--max-count=1') one = true;
    else if (a === '-n' && t[i + 1] === '1') { one = true; i++; }
    else if (!a.startsWith('-') || /^-(?:n|\d)|^--max-count/.test(a)) return false;
  }
  return one;
}

/** The repository the segment reports HEAD of (-C path, '' = cwd), or undefined when it is no such report. */
function reportRepo(seg: string): string | undefined {
  const r = REV_PARSE_RE.exec(seg);
  if (r) return r[1] ?? '';
  const l = LOG_RE.exec(seg);
  if (l && logsOneCommit(l[2] ?? '')) return l[1] ?? '';
  return undefined;
}

export function reportsCommitSha(command: string): boolean {
  const parts = mask(command).split(/(&&|\|\||[;|&\n])/);
  const segs: string[] = [];
  const ops: string[] = [];
  for (let i = 0; i < parts.length; i++) (i % 2 ? ops : segs).push(parts[i]!.trim());
  for (let i = 0; i < segs.length; i++) {
    const c = COMMIT_RE.exec(segs[i]!);
    if (!c) continue;
    const repo = c[1] ?? '';
    // PowerShell 5.1 has no `&&`: `git commit …; if ($?) { git rev-parse HEAD }`.
    const ps = ops[i] === ';' ? PS_IF_OK_RE.exec(segs[i + 1] ?? '') : null;
    if (ps) {
      if (reportRepo(ps[1]!) === repo) return true;
      continue;
    }
    for (let j = i + 1; j < segs.length && ops[j - 1] === '&&'; j++) {
      const s = segs[j]!;
      if (reportRepo(s) === repo) return true;
      if (MOVES_RE.test(s)) break;
    }
  }
  return false;
}
