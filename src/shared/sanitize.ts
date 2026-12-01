// Display sanitation for untrusted log / terminal text. Not a security boundary:
// the webview must still render via text nodes. Masking is best-effort, not secret detection.

export const MASK = '‹masked›';

// ESC-based sequences: OSC (… BEL | ESC \), DCS/PM/APC/SOS strings, CSI, two-char escapes.
const OSC_RE = /\x1b\][\s\S]*?(?:\x07|\x1b\\|$)/g;
const STR_RE = /\x1b[PX^_][\s\S]*?(?:\x1b\\|$)/g;
const CSI_RE = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g;
const ESC2_RE = /\x1b[ -/]*[0-~]/g;
// C0 (except \t \n), DEL, C1, bidi overrides/isolates, zero-width no-break.
const CTRL_RE = /[\x00-\x08\x0b-\x1f\x7f-\x9f‪-‮⁦-⁩﻿]/g;

const SECRET_RES: [RegExp, string][] = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, MASK],
  [/(authorization\s*:\s*bearer\s+)[^\s"'`,;]+/gi, `$1${MASK}`],
  [/\bsk-ant-[A-Za-z0-9_-]{8,}/g, MASK],
  [/\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}/g, MASK],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, MASK],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, MASK],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, MASK],
  [/\bxox[abpors]-[A-Za-z0-9-]{10,}/g, MASK],
];

export function stripControl(s: string): string {
  return s
    .replace(/\r\n/g, '\n')
    .replace(OSC_RE, '')
    .replace(STR_RE, '')
    .replace(CSI_RE, '')
    .replace(ESC2_RE, '')
    .replace(CTRL_RE, '');
}

export function maskSecrets(s: string): string {
  let out = s;
  for (const [re, rep] of SECRET_RES) out = out.replace(re, rep);
  return out;
}

/** Strip ANSI/OSC/control characters (keeps \n and \t) and mask secret-looking values. */
export function sanitizeText(s: string): string {
  if (!s) return '';
  return maskSecrets(stripControl(s));
}
