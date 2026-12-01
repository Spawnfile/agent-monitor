import { describe, expect, it } from 'vitest';
import { AutoFollow, pickAutoSession } from '../../src/monitor/autoFollow';
import type { SessionInfo } from '../../src/shared/types';

const s = (id: string, mtimeMs = 0): SessionInfo => ({ sessionId: id, mtimeMs, file: `/x/${id}.jsonl` });

describe('pickAutoSession', () => {
  it('nothing to pick when there are no sessions', () => {
    expect(pickAutoSession([], undefined, undefined)).toBeUndefined();
  });
  it('no current session → first', () => {
    expect(pickAutoSession([s('b'), s('a')], undefined, undefined)?.sessionId).toBe('b');
  });
  it('first scan with a current session → keep it', () => {
    expect(pickAutoSession([s('b'), s('a')], 'a', undefined)).toBeUndefined();
  });
  it('switches to a session that appeared since the last scan', () => {
    expect(pickAutoSession([s('c'), s('b'), s('a')], 'a', new Set(['a', 'b']))?.sessionId).toBe('c');
  });
  it('does not flip between sessions that already existed', () => {
    expect(pickAutoSession([s('b'), s('a')], 'a', new Set(['a', 'b']))).toBeUndefined();
  });
});

describe('AutoFollow', () => {
  function harness() {
    let current: string | undefined;
    const opened: string[] = [];
    const af = new AutoFollow({ open: (x) => { opened.push(x.sessionId); current = x.sessionId; }, currentId: () => current });
    return { af, opened };
  }

  it('attaches when a terminal session appears later, then follows a newer one', () => {
    const { af, opened } = harness();
    af.start();
    af.consider([]); af.consider([s('a')]); af.consider([s('a')]); af.consider([s('b'), s('a')]);
    expect(opened).toEqual(['a', 'b']);
  });

  it('does nothing while stopped', () => {
    const { af, opened } = harness();
    af.start();
    af.consider([s('a')]);
    af.stop();
    af.consider([s('b'), s('a')]);
    expect(opened).toEqual(['a']);
  });
});
