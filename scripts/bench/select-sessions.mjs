// Writes scripts/bench/sessions.local.json: the largest sessions (lead transcript + <id>/subagents/*.jsonl) under
// ~/.claude/projects, biggest first. Local paths only; the file is gitignored. Prints sizes, never content.
// Files touched in the last 10 minutes (live sessions) are skipped so reruns see the same bytes.
import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
const out = join(dirname(fileURLToPath(import.meta.url)), 'sessions.local.json');
const quiet = Date.now() - 10 * 60 * 1000;
const sessions = [];
for (const proj of readdirSync(root, { withFileTypes: true })) {
  if (!proj.isDirectory()) continue;
  const dir = join(root, proj.name);
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.jsonl')) continue;
    const file = join(dir, f);
    const st = statSync(file);
    if (st.mtimeMs > quiet) continue;
    let bytes = st.size;
    let subFiles = 0;
    try {
      const sub = join(dir, f.slice(0, -6), 'subagents');
      for (const n of readdirSync(sub)) if (n.endsWith('.jsonl')) { bytes += statSync(join(sub, n)).size; subFiles++; }
    } catch { /* no subagents */ }
    sessions.push({ file, bytes, subFiles });
  }
}
sessions.sort((a, b) => b.bytes - a.bytes);
const top = sessions.slice(0, 4);
writeFileSync(out, JSON.stringify({ sessions: top }, null, 2) + '\n');
for (const s of top) console.log(`${(s.bytes / 1048576).toFixed(1)} MB, ${s.subFiles} subagent files`);
