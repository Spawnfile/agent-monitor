import { describe, expect, it } from 'vitest';
import { MASK, sanitizeText } from '../../src/shared/sanitize';

describe('sanitizeText', () => {
  it('strips ANSI CSI/OSC and control chars but keeps \\n and \\t', () => {
    const s = '\x1b[31mred\x1b[0m\tok\n\x1b]0;title\x07next\x1b]8;;http://x\x1b\\link\x00\x07\x08\r\nend‮';
    expect(sanitizeText(s)).toBe('red\tok\nnextlink\nend');
  });
  it('leaves HTML-ish text literal (webview renders as text)', () => {
    const s = '<script>alert(1)</script><img src=x onerror=y>';
    expect(sanitizeText(s)).toBe(s);
  });
  it('masks secret-like values', () => {
    const cases = [
      'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUV',
      'sk-ABCDEFGHIJKLMNOPQRSTUVWX',
      'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123',
      'gho_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123',
      'github_pat_11ABCDEFG0123456789_abcdefghijk',
      'AKIAABCDEFGHIJKLMNOP',
      'xoxb-1234567890-abcdefghij',
      'xoxp-1234567890-abcdefghij',
    ];
    for (const c of cases) {
      const out = sanitizeText(`token=${c} rest`);
      expect(out, c).toBe(`token=${MASK} rest`);
    }
    expect(sanitizeText('Authorization: Bearer abc.def-ghi')).toBe(`Authorization: Bearer ${MASK}`);
    const pem = 'a\n-----BEGIN RSA PRIVATE KEY-----\nMIIabc\nxyz\n-----END RSA PRIVATE KEY-----\nb';
    expect(sanitizeText(pem)).toBe(`a\n${MASK}\nb`);
    expect(sanitizeText('-----BEGIN OPENSSH PRIVATE KEY-----\nMIIabc (cut')).toBe(MASK);
  });
  it('does not mask ordinary words', () => {
    expect(sanitizeText('sk-learn and task-runner ghp_short')).toBe('sk-learn and task-runner ghp_short');
  });
});
