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
  private buf = '';
  /** File byte offset of buf[0], when known. */
  private bufOffset: number | undefined;

  push(chunk: string): string[] {
    return this.pushRefs(chunk).map(r => r.line);
  }

  /**
   * Like push(), but returns byte ranges. `offset` = byte offset of `chunk` start in the file.
   * Chunks must be contiguous; a gap/mismatch makes offsets unknown until the buffer drains.
   */
  pushRefs(chunk: string, offset?: number): LineRef[] {
    if (!chunk) return [];
    if (this.buf.length === 0) {
      this.bufOffset = offset;
    } else if (offset !== undefined && this.bufOffset !== undefined && this.bufOffset + Buffer.byteLength(this.buf) !== offset) {
      this.bufOffset = undefined; // non-contiguous: do not guess
    } else if (offset === undefined) {
      this.bufOffset = undefined;
    }
    const text = this.buf + chunk;
    const out: LineRef[] = [];
    let start = 0;
    let cur = this.bufOffset;
    for (;;) {
      const nl = text.indexOf('\n', start);
      if (nl < 0) break;
      const raw = text.slice(start, nl);
      const line = stripCr(raw);
      const rawBytes = cur !== undefined ? Buffer.byteLength(raw) : 0;
      if (line.length > 0) {
        if (cur !== undefined) out.push({ line, byteOffset: cur, byteLength: rawBytes - (raw.length - line.length) });
        else out.push({ line });
      }
      if (cur !== undefined) cur += rawBytes + 1;
      start = nl + 1;
    }
    this.buf = text.slice(start);
    this.bufOffset = cur;
    return out;
  }

  /** Returns the buffered partial line (if any) as a final line. */
  flush(): string[] {
    const line = stripCr(this.buf);
    this.buf = '';
    this.bufOffset = undefined;
    return line.length > 0 ? [line] : [];
  }

  reset(): void {
    this.buf = '';
    this.bufOffset = undefined;
  }

  /** Length of the buffered partial line (diagnostics / tests). */
  get pending(): number {
    return this.buf.length;
  }
}

function stripCr(s: string): string {
  return s.endsWith('\r') ? s.slice(0, -1) : s;
}

/** Lines at or below this length (UTF-16 code units) are parsed as they are. */
export const SHRINK_MIN_LINE = 64 * 1024;
/** Only base64 runs longer than this are cut. */
export const SHRINK_MIN_RUN = 4096;
/** Characters of a cut run that are kept. Must exceed every prefix the reducer reads from an arbitrary string (120). */
export const SHRINK_KEEP = 256;

const SHRINK_KEY_RE = /"(?:data|base64)":"/g;
const NOT_BASE64_RE = /[^A-Za-z0-9+/=]/;

/**
 * Cuts long base64 string values of the keys `data` / `base64` (image payloads: `source.data`, `toolUseResult.file.base64`)
 * to their first SHRINK_KEEP characters before JSON.parse, so a multi-MB record does not allocate its image strings.
 * The reducer never reads these keys by name; its only generic reader (tool input summary) uses ≤ 120 leading characters
 * and the fact that the string is longer. A run is cut only when it is all base64 characters (no escapes) and ends at a
 * quote, so the token structure and every other value are unchanged, and a line that fails to parse still fails.
 */
export function shrinkBase64(line: string): string {
  if (line.length <= SHRINK_MIN_LINE) return line;
  let parts: string[] | undefined;
  let last = 0;
  SHRINK_KEY_RE.lastIndex = 0;
  for (let m = SHRINK_KEY_RE.exec(line); m; m = SHRINK_KEY_RE.exec(line)) {
    const start = m.index + m[0].length;
    const end = line.indexOf('"', start);
    if (end < 0) break;
    SHRINK_KEY_RE.lastIndex = end; // no quote inside start..end, so no key can start there
    if (end - start <= SHRINK_MIN_RUN || NOT_BASE64_RE.test(line.slice(start, end))) continue;
    (parts ??= []).push(line.slice(last, start + SHRINK_KEEP));
    last = end;
  }
  if (!parts) return line;
  parts.push(line.slice(last));
  return parts.join('');
}
