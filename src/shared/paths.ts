// Platform-aware path comparison. `flavor` is injectable so Windows behaviour is unit-testable on Linux.
import * as path from 'node:path';

export type PathFlavor = 'posix' | 'win32';

export const hostFlavor = (): PathFlavor => (process.platform === 'win32' ? 'win32' : 'posix');

/** Looks like a Windows absolute path (C:\ or \\server\share)? Used when log cwd flavor differs from host. */
export function detectFlavor(p: string): PathFlavor {
  return /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('\\\\') ? 'win32' : 'posix';
}

/** Canonical key for equality / prefix comparison. Does not touch the filesystem. */
export function normalizeKey(p: string, flavor: PathFlavor = detectFlavor(p)): string {
  const lib = flavor === 'win32' ? path.win32 : path.posix;
  let n = lib.normalize(p);
  if (n.length > 1 && (n.endsWith('/') || n.endsWith('\\'))) {
    // keep root ("/", "C:\") intact
    if (!(flavor === 'win32' && /^[a-zA-Z]:\\$/.test(n))) n = n.slice(0, -1);
  }
  if (flavor === 'win32') n = n.replace(/\//g, '\\').toLowerCase();
  return n;
}

/** true if `child` equals `parent` or lies inside it. */
export function isInside(child: string, parent: string): boolean {
  const flavor = detectFlavor(parent);
  if (detectFlavor(child) !== flavor) return false;
  const c = normalizeKey(child, flavor);
  const p = normalizeKey(parent, flavor);
  if (c === p) return true;
  const sep = flavor === 'win32' ? '\\' : '/';
  return c.startsWith(p.endsWith(sep) ? p : p + sep);
}

export function samePath(a: string, b: string): boolean {
  const f = detectFlavor(a);
  return f === detectFlavor(b) && normalizeKey(a, f) === normalizeKey(b, f);
}

/** Longest enclosing root for `p` among `roots`, or undefined. */
export function enclosingRoot(p: string, roots: string[]): string | undefined {
  let best: string | undefined;
  for (const r of roots) {
    if (isInside(p, r) && (!best || normalizeKey(r).length > normalizeKey(best).length)) best = r;
  }
  return best;
}
