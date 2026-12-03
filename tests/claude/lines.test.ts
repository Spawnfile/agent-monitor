import { describe, expect, it } from 'vitest';
import { LineSplitter, SHRINK_KEEP, SHRINK_MIN_LINE, shrinkBase64 } from '../../src/claude/lines';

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

describe('shrinkBase64', () => {
  const b64 = (n: number) => 'QUJD+/09'.repeat(Math.ceil(n / 8)).slice(0, n - 2) + '==';
  const pad = 'x'.repeat(SHRINK_MIN_LINE);

  it('cuts long data/base64 values, keeps ids, text and every other field', () => {
    const rec = {
      type: 'user', uuid: 'u1', pad,
      message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: [
        { type: 'text', text: 'he said \\"data\\":\\"' + b64(9000) + '\\" ok' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64(500_000) } },
      ] }] },
      toolUseResult: { type: 'image', file: { base64: b64(500_000), originalSize: 1 } },
    };
    const line = JSON.stringify(rec);
    const out = shrinkBase64(line);
    expect(out.length).toBeLessThan(line.length - 900_000);
    const got = JSON.parse(out);
    const want = JSON.parse(line);
    expect(got.message.content[0].content[1].source.data).toBe(want.message.content[0].content[1].source.data.slice(0, SHRINK_KEEP));
    expect(got.toolUseResult.file.base64).toBe(want.toolUseResult.file.base64.slice(0, SHRINK_KEEP));
    got.message.content[0].content[1].source.data = want.message.content[0].content[1].source.data;
    got.toolUseResult.file.base64 = want.toolUseResult.file.base64;
    expect(got).toEqual(want); // text (with escaped quotes and an embedded "data":"…"), ids, is_error unchanged
  });

  it('leaves short lines, short runs, other keys and non-base64 strings untouched', () => {
    const small = JSON.stringify({ data: b64(SHRINK_MIN_LINE - 100) });
    expect(shrinkBase64(small)).toBe(small);
    const line = JSON.stringify({
      pad, text: b64(20_000), data: 'not base64 ' + b64(20_000), base64: b64(4000),
      other: { data: b64(20_000) + '\n' }, num: { data: 1 },
    });
    expect(shrinkBase64(line)).toBe(line);
  });

  it('keeps unparseable lines unparseable', () => {
    const truncated = JSON.stringify({ pad, data: b64(20_000) }).slice(0, -5);
    expect(shrinkBase64(truncated)).toBe(truncated);
    const bad = '{"a":1 data":"' + b64(20_000) + '"}' + pad;
    expect(() => JSON.parse(bad)).toThrow();
    expect(() => JSON.parse(shrinkBase64(bad))).toThrow();
  });
});
