// Live tailing of one session: main transcript, subagent transcripts and their meta files (C1, C3).
// Polling is the source of truth; fs.watch is only an advisory trigger.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { SessionInfo } from '../shared/types';
import type { FileRef, SourceOp } from '../monitor/contracts';

const READ_BLOCK = 1024 * 1024;
const DEBOUNCE_MS = 150;
export const MAX_DETAIL_BYTES = 4 * 1024 * 1024;

/** offset = bytes read from the file; textOffset = bytes already handed out as decoded text (decoder may hold ≤3). */
interface Tail { agentId: string | null; offset: number; textOffset: number; ino: number; decoder: StringDecoder }
interface MetaSeen { mtimeMs: number; size: number }

export class LiveSource {
  private readonly mainFile: string;
  private readonly subDir: string;
  private readonly projectDir: string;
  private tails = new Map<string, Tail>();
  private metas = new Map<string, MetaSeen>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private debounce: ReturnType<typeof setTimeout> | undefined;
  private watchers = new Map<string, fs.FSWatcher>();
  private running: Promise<void> | undefined;
  private again = false;
  private started = false;
  private disposed = false;

  constructor(
    readonly root: string,
    readonly session: SessionInfo,
    private readonly onOps: (ops: SourceOp[]) => void,
    private readonly pollMs: number,
    private readonly onError?: (e: unknown) => void,
  ) {
    this.mainFile = session.file;
    this.projectDir = path.dirname(session.file);
    this.subDir = path.join(this.projectDir, session.sessionId, 'subagents');
  }

  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    this.tryWatch(this.projectDir, name => name.startsWith(this.session.sessionId));
    void this.pollNow();
  }

  /** Runs a poll now (or queues one if a poll is in flight). Resolves when no poll is pending. */
  async pollNow(): Promise<void> {
    if (this.disposed) return;
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.clearTimer();
    this.running = (async () => {
      do {
        this.again = false;
        try {
          await this.pollOnce();
        } catch (e) {
          this.onError?.(e);
        }
      } while (this.again && !this.disposed);
    })();
    try {
      await this.running;
    } finally {
      this.running = undefined;
      this.schedule();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = undefined;
    for (const w of this.watchers.values()) {
      try { w.close(); } catch { /* ignore */ }
    }
    this.watchers.clear();
  }

  /** Absolute path of a transcript of this session. */
  pathOf(file: FileRef): string {
    if (file.sessionId !== this.session.sessionId) throw new Error('transcript belongs to another session');
    if (file.agentId === null) return this.mainFile;
    if (!/^[A-Za-z0-9_-]+$/.test(file.agentId)) throw new Error('invalid agent id');
    return path.join(this.subDir, `agent-${file.agentId}.jsonl`);
  }

  /** Reads exactly [byteOffset, byteOffset+byteLength) of a transcript (one record line) for on-demand detail. */
  async readRange(file: FileRef, byteOffset: number, byteLength: number): Promise<string> {
    if (!Number.isSafeInteger(byteOffset) || !Number.isSafeInteger(byteLength) || byteOffset < 0 || byteLength <= 0) {
      throw new Error('invalid byte range');
    }
    if (byteLength > MAX_DETAIL_BYTES) throw new Error(`record is ${byteLength} bytes (> 4 MB); detail not loaded`);
    const p = this.pathOf(file);
    let fh: fs.promises.FileHandle;
    try {
      fh = await fs.promises.open(p, 'r');
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'ENOENT') throw new Error('transcript file no longer exists');
      throw new Error(`cannot open transcript (${code ?? 'error'})`);
    }
    try {
      const st = await fh.stat();
      if (st.size < byteOffset + byteLength) throw new Error('transcript was truncated or replaced; refresh the session');
      const buf = Buffer.alloc(byteLength);
      let got = 0;
      while (got < byteLength) {
        const { bytesRead } = await fh.read(buf, got, byteLength - got, byteOffset + got);
        if (bytesRead <= 0) break;
        got += bytesRead;
      }
      if (got < byteLength) throw new Error('transcript was truncated while reading; refresh the session');
      return buf.toString('utf8');
    } finally {
      await fh.close();
    }
  }

  // ───────────────────────── internals ─────────────────────────

  private schedule(): void {
    if (this.disposed || !this.started) return;
    this.clearTimer();
    this.timer = setTimeout(() => void this.pollNow(), Math.max(50, this.pollMs));
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private trigger = (): void => {
    if (this.disposed) return;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.debounce = undefined;
      void this.pollNow();
    }, DEBOUNCE_MS);
  };

  private tryWatch(dir: string, filter?: (name: string) => boolean): void {
    if (this.watchers.has(dir) || this.disposed) return;
    try {
      const w = fs.watch(dir, { persistent: false }, (_ev, name) => {
        if (!filter || !name || filter(String(name))) this.trigger();
      });
      w.on('error', () => {
        try { w.close(); } catch { /* ignore */ }
        this.watchers.delete(dir);
      });
      this.watchers.set(dir, w);
    } catch {
      // fs.watch unsupported (network drive, missing dir, platform limits): polling still covers it.
    }
  }

  private async listFiles(): Promise<{ transcripts: Map<string, string | null>; metas: Map<string, string> }> {
    const transcripts = new Map<string, string | null>([[this.mainFile, null]]);
    const metas = new Map<string, string>();
    let names: string[] = [];
    try {
      names = await fs.promises.readdir(this.subDir);
      this.tryWatch(this.subDir);
    } catch {
      /* no subagents yet */
    }
    for (const n of names) {
      const t = /^agent-(.+)\.jsonl$/.exec(n);
      if (t?.[1]) { transcripts.set(path.join(this.subDir, n), t[1]); continue; }
      const m = /^agent-(.+)\.meta\.json$/.exec(n);
      if (m?.[1]) metas.set(path.join(this.subDir, n), m[1]);
    }
    return { transcripts, metas };
  }

  private async pollOnce(): Promise<void> {
    const { transcripts, metas } = await this.listFiles();
    const stats = new Map<string, fs.Stats>();
    for (const f of transcripts.keys()) {
      try { stats.set(f, await fs.promises.stat(f)); } catch { /* not there (yet) */ }
    }

    // Reset detection first so the 'reset' op precedes every re-read chunk in this batch.
    let reset = false;
    for (const [f, t] of this.tails) {
      const st = stats.get(f);
      if (!st || st.size < t.offset || (t.ino !== 0 && st.ino !== 0 && st.ino !== t.ino)) { reset = true; break; }
    }
    const ops: SourceOp[] = [];
    if (reset) {
      this.tails.clear();
      this.metas.clear();
      ops.push({ kind: 'reset' });
    }

    for (const [f, agentId] of transcripts) {
      const st = stats.get(f);
      if (!st) continue;
      let t = this.tails.get(f);
      if (!t) {
        t = { agentId, offset: 0, textOffset: 0, ino: st.ino, decoder: new StringDecoder('utf8') };
        this.tails.set(f, t);
      }
      if (st.size <= t.offset) continue;
      const file: FileRef = { sessionId: this.session.sessionId, agentId: t.agentId };
      // Deliver block by block so a large backlog is never held whole; pending ops (reset) go out with the first block.
      await this.readNew(f, t, st.size, async (chunk, offset) => {
        ops.push({ kind: 'chunk', file, chunk, offset });
        const batch = ops.splice(0);
        if (!this.disposed) this.onOps(batch);
        await new Promise<void>(resolve => setImmediate(resolve));
      });
      if (this.disposed) return;
    }

    for (const [f, agentId] of metas) {
      let st: fs.Stats;
      try { st = await fs.promises.stat(f); } catch { continue; }
      const seen = this.metas.get(f);
      if (seen && seen.mtimeMs === st.mtimeMs && seen.size === st.size) continue;
      let meta: unknown;
      try {
        meta = JSON.parse(await fs.promises.readFile(f, 'utf8'));
      } catch {
        continue; // partially written or unreadable: retry next poll (not recorded as seen)
      }
      this.metas.set(f, { mtimeMs: st.mtimeMs, size: st.size });
      ops.push({ kind: 'meta', file: { sessionId: this.session.sessionId, agentId }, meta });
    }

    if (ops.length && !this.disposed) this.onOps(ops);
  }

  /** Reads [t.offset, end) and advances the offset; UTF-8 sequences split across reads are held by the decoder. Each decoded block goes to `emit` (awaited) before the next read. */
  private async readNew(file: string, t: Tail, end: number, emit: (chunk: string, offset: number) => Promise<void>): Promise<void> {
    const fh = await fs.promises.open(file, 'r');
    try {
      const buf = Buffer.alloc(Math.min(READ_BLOCK, end - t.offset));
      while (t.offset < end) {
        const want = Math.min(buf.length, end - t.offset);
        const { bytesRead } = await fh.read(buf, 0, want, t.offset);
        if (bytesRead <= 0) break;
        t.offset += bytesRead;
        const text = t.decoder.write(buf.subarray(0, bytesRead));
        if (text) {
          const offset = t.textOffset;
          t.textOffset += Buffer.byteLength(text);
          await emit(text, offset);
          if (this.disposed) break;
        }
      }
    } finally {
      await fh.close();
    }
  }
}
