import { describe, expect, it } from 'vitest';
import { LineSplitter } from '../../src/claude/lines';

describe('LineSplitter', () => {
  it('buffers a partial trailing line', () => {
    const s = new LineSplitter();
    expect(s.push('{"a":1}\n{"b"')).toEqual(['{"a":1}']);
    expect(s.push(':2}')).toEqual([]);
    expect(s.push('\n')).toEqual(['{"b":2}']);
  });
  it('strips CR from CRLF and skips empty lines', () => {
    const s = new LineSplitter();
    expect(s.push('a\r\n\r\n\nb\r')).toEqual(['a']);
    expect(s.push('\nc\r\n')).toEqual(['b', 'c']);
  });
  it('handles CR split from LF across chunks', () => {
    const s = new LineSplitter();
    expect(s.push('x\r')).toEqual([]);
    expect(s.push('\n')).toEqual(['x']);
  });
  it('flush and reset', () => {
    const s = new LineSplitter();
    s.push('tail');
    expect(s.flush()).toEqual(['tail']);
    s.push('gone');
    s.reset();
    expect(s.push('\n')).toEqual([]);
  });
});

describe('LineSplitter.pushRefs byte ranges', () => {
  // Expected refs straight from the bytes: one per non-empty line, CR excluded from the length.
  const expected = (bytes: Buffer) => {
    const out: { line: string; byteOffset: number; byteLength: number }[] = [];
    let off = 0;
    for (;;) {
      const nl = bytes.indexOf(0x0a, off);
      if (nl < 0) break;
      let end = nl;
      if (end > off && bytes[end - 1] === 0x0d) end--;
      if (end > off) out.push({ line: bytes.subarray(off, end).toString('utf8'), byteOffset: off, byteLength: end - off });
      off = nl + 1;
    }
    return out;
  };
  // Feeds raw byte slices through a streaming UTF-8 decoder, like LiveSource, so characters split across reads.
  const feed = (bytes: Buffer, sizes: number[]) => {
    const s = new LineSplitter();
    const dec = new TextDecoder('utf-8');
    const out: ReturnType<LineSplitter['pushRefs']> = [];
    let pos = 0;
    let textOff = 0;
    for (let i = 0; pos < bytes.length; i++) {
      const n = sizes[i % sizes.length]!;
      const text = dec.decode(bytes.subarray(pos, pos + n), { stream: true });
      pos += n;
      out.push(...s.pushRefs(text, textOff));
      textOff += Buffer.byteLength(text);
    }
    out.push(...s.pushRefs(dec.decode(), textOff));
    return { out, pending: s.pending };
  };
  const long = 'é😀日a\r'.repeat(5000).replace(/\r/g, '') + 'ß';
  const text = ['{"a":"çalışma ✓"}', '', long, `x${long}y`, '😀', '{"b":2}\r', '\r', 'tail'].join('\r\n') + '\r\n' + 'z\n';

  it('a line spanning many chunks, multi-byte chars split across chunk edges, CRLF: exact offsets', () => {
    const bytes = Buffer.from(text, 'utf8');
    const want = expected(bytes);
    expect(want.length).toBeGreaterThan(5);
    for (const sizes of [[1], [2, 3], [7], [4093], [1 << 20], [5, 1, 64, 3]]) {
      const { out, pending } = feed(bytes, sizes);
      expect(out).toEqual(want);
      expect(pending).toBe(0);
    }
  });

  it('a partial line is held across chunks and counted as pending', () => {
    const s = new LineSplitter();
    expect(s.pushRefs('ab😀', 10)).toEqual([]);
    expect(s.pushRefs('cd', 16)).toEqual([]);
    expect(s.pending).toBe(6);
    expect(s.pushRefs('e\r\nf', 18)).toEqual([{ line: 'ab😀cde', byteOffset: 10, byteLength: 9 }]);
    expect(s.pending).toBe(1);
    expect(s.pushRefs('\n', 22)).toEqual([{ line: 'f', byteOffset: 21, byteLength: 1 }]);
  });

  it('a gap makes offsets unknown until the buffer drains, then they resume', () => {
    const s = new LineSplitter();
    expect(s.pushRefs('abc', 0)).toEqual([]);
    expect(s.pushRefs('d\nx', 100)).toEqual([{ line: 'abcd' }]);
    expect(s.pushRefs('\n', 106)).toEqual([{ line: 'x' }]);
    expect(s.pushRefs('y\n', 107)).toEqual([{ line: 'y', byteOffset: 107, byteLength: 1 }]);
  });
});
