// Splits appended text into complete lines. Keeps the trailing partial line buffered,
// strips a trailing \r (CRLF logs written on Windows) and drops empty lines.
// Optionally tracks each line's byte range in the source file (live mode: chunks carry their start offset).

export interface LineRef {
  line: string;
  /** Byte offset of the line start in the source file; undefined when offsets are unknown (mock data). */
  byteOffset?: number;
  /** UTF-8 byte length of `line` (excluding \r and \n). */
  byteLength?: number;
}

export class LineSplitter {
  /** Pieces of the trailing partial line, joined once when its newline arrives (no re-concatenation per chunk). */
  private pieces: string[] = [];
  private pendingChars = 0;
  /** UTF-8 byte length of the pieces; tracked only while bufOffset is known. */
  private pendingBytes = 0;
  /** File byte offset of the first pending piece, when known. */
  private bufOffset: number | undefined;

  push(chunk: string): string[] {
    return this.pushRefs(chunk).map(r => r.line);
  }

  /**
   * Like push(), but returns byte ranges. `offset` = byte offset of `chunk` start in the file.
   * Chunks must be contiguous; a gap/mismatch makes offsets unknown until the buffer drains.
   * Each character is scanned and byte-counted once, however many chunks a line spans.
   */
  pushRefs(chunk: string, offset?: number): LineRef[] {
    if (!chunk) return [];
    if (this.pieces.length === 0) {
      this.bufOffset = offset;
      this.pendingBytes = 0;
    } else if (offset !== undefined && this.bufOffset !== undefined && this.bufOffset + this.pendingBytes !== offset) {
      this.bufOffset = undefined; // non-contiguous: do not guess
    } else if (offset === undefined) {
      this.bufOffset = undefined;
    }
    const out: LineRef[] = [];
    let start = 0;
    let cur = this.bufOffset;
    for (;;) {
      const nl = chunk.indexOf('\n', start);
      if (nl < 0) break;
      const tail = chunk.slice(start, nl);
      let raw: string;
      let rawBytes = 0;
      if (this.pieces.length > 0) {
        this.pieces.push(tail);
        raw = this.pieces.join('');
        if (cur !== undefined) rawBytes = this.pendingBytes + Buffer.byteLength(tail);
        this.pieces = [];
        this.pendingChars = 0;
        this.pendingBytes = 0;
      } else {
        raw = tail;
        if (cur !== undefined) rawBytes = Buffer.byteLength(raw);
      }
      const line = stripCr(raw);
      if (line.length > 0) {
        if (cur !== undefined) out.push({ line, byteOffset: cur, byteLength: rawBytes - (raw.length - line.length) });
        else out.push({ line });
      }
      if (cur !== undefined) cur += rawBytes + 1;
      start = nl + 1;
    }
    if (start < chunk.length) {
      const rest = start === 0 ? chunk : chunk.slice(start);
      if (this.pieces.length === 0) this.bufOffset = cur;
      this.pieces.push(rest);
      this.pendingChars += rest.length;
      if (this.bufOffset !== undefined) this.pendingBytes += Buffer.byteLength(rest);
    } else if (this.pieces.length === 0) {
      this.bufOffset = cur;
    }
    return out;
  }

  /** Returns the buffered partial line (if any) as a final line. */
  flush(): string[] {
    const line = stripCr(this.pieces.join(''));
    this.reset();
    return line.length > 0 ? [line] : [];
  }

  reset(): void {
    this.pieces = [];
    this.pendingChars = 0;
    this.pendingBytes = 0;
    this.bufOffset = undefined;
  }

  /** Length of the buffered partial line (diagnostics / tests). */
  get pending(): number {
    return this.pendingChars;
  }
}

function stripCr(s: string): string {
  return s.endsWith('\r') ? s.slice(0, -1) : s;
}
