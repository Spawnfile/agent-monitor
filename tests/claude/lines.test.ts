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
