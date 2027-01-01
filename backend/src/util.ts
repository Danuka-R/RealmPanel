import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function nowIso(now: Date = new Date()): string {
  return now.toISOString();
}

export function newId(): string {
  return crypto.randomUUID();
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** ASCII-only lowercase slug used for container names, file names, etc. */
export function slugify(input: string, fallback = 'server'): string {
  const s = input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return s || fallback;
}

/** Server display name: 1-40 chars, no control characters, trimmed. */
export function sanitizeServerName(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
}

/** Minecraft player name: 1-16 chars, letters, digits, underscore. */
export function isValidPlayerName(name: string): boolean {
  return /^[A-Za-z0-9_]{1,16}$/.test(name);
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/** Ensures a directory exists and returns it. */
export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Numeric-aware version comparison (e.g. "1.21.11" > "1.21.9", "61.0.10" > "61.0.2"). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.\-+_]/);
  const pb = b.split(/[.\-+_]/);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i];
    const y = pb[i];
    if (x === undefined) {
      if (y === undefined) return 0;
      if (/^\d+$/.test(y)) return Number(y) === 0 ? 0 : -1;
      return 1; // "1.2" > "1.2-rc1": a pre-release suffix sorts before the plain release
    }
    if (y === undefined) {
      if (/^\d+$/.test(x)) return Number(x) === 0 ? 0 : 1;
      return -1;
    }
    const nx = /^\d+$/.test(x) ? Number(x) : NaN;
    const ny = /^\d+$/.test(y) ? Number(y) : NaN;
    if (!Number.isNaN(nx) && !Number.isNaN(ny)) {
      if (nx !== ny) return nx < ny ? -1 : 1;
    } else if (x !== y) {
      // Pre-release suffixes sort before the plain release (e.g. 1.21.11-rc1 < 1.21.11)
      const xp = /^(rc|pre|beta|alpha|snapshot)/i.test(x);
      const yp = /^(rc|pre|beta|alpha|snapshot)/i.test(y);
      if (xp !== yp) return xp ? -1 : 1;
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

export function timestampForFile(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

/**
 * Removes terminal control/ANSI sequences, Minecraft formatting codes (including §x hex colours),
 * carriage returns and other non-printable control characters from a console log line.
 * Paper running in a Docker TTY can emit cursor/erase sequences or terminal prompts around log lines.
 */
export function cleanLogLine(line: string): string {
  return (
    line
      // OSC sequences: ESC ] ... BEL or ESC ] ... ESC \
      // eslint-disable-next-line no-control-regex
      .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
      // CSI sequences: ESC [ params intermediates final
      // eslint-disable-next-line no-control-regex
      .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
      // Other two-byte ESC sequences.
      // eslint-disable-next-line no-control-regex
      .replace(/\u001b[@-_]/g, '')
      // Minecraft §x§R§R§G§G§B§B hex colours, then classic § formatting codes.
      .replace(/\u00a7x(?:\u00a7[0-9a-f]){6}/gi, '')
      .replace(/\u00a7[0-9a-fk-or]/gi, '')
      .replace(/\r/g, '')
      // Remaining control characters (keep tabs readable).
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
  );
}

export function fileExists(p: string): boolean {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

export function rmrf(p: string): void {
  fs.rmSync(p, { recursive: true, force: true });
}

export function isPathInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
