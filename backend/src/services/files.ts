import fs from 'node:fs';
import path from 'node:path';
import { badRequest, notFound } from '../errors.js';
import { isPathInside } from '../util.js';

/** Panel-internal folder inside each server directory. It is never exposed by the file manager. */
export const INTERNAL_DIR = '.realmpanel';

const MAX_TEXT_READ = 2 * 1024 * 1024;
const MAX_TEXT_WRITE = 5 * 1024 * 1024;

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  isFile: boolean;
  isSymlink: boolean;
  size: number;
  modifiedAt: string | null;
}

/**
 * Resolves a user supplied relative path inside a server directory.
 * Throws 400 for anything that is absolute, contains "..", escapes the base directory,
 * touches the internal .realmpanel folder, or follows a symlink outside the server folder.
 */
export function resolveInside(baseDir: string, relPath: unknown): string {
  if (relPath === undefined || relPath === null) relPath = '';
  if (typeof relPath !== 'string') throw badRequest('Invalid path', 'INVALID_PATH');
  if (relPath.length > 1024) throw badRequest('Path is too long', 'INVALID_PATH');
  if (relPath.includes('\0')) throw badRequest('Invalid path', 'INVALID_PATH');

  const normalized = relPath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || normalized.startsWith('~')) {
    throw badRequest('Absolute paths are not allowed', 'INVALID_PATH');
  }
  const segments: string[] = [];
  for (const rawSeg of normalized.split('/')) {
    const seg = rawSeg.trim();
    if (seg === '' || seg === '.') continue;
    if (seg === '..') throw badRequest('Path traversal is not allowed', 'PATH_TRAVERSAL');
    // Reject Windows drive-relative and alternate-data-stream style names defensively.
    if (seg.includes(':')) throw badRequest('Invalid path segment', 'INVALID_PATH');
    segments.push(seg);
  }
  if (segments.length === 0) return fs.realpathSync(baseDir);

  if (segments[0] === INTERNAL_DIR) throw badRequest('Access to this folder is not allowed', 'FORBIDDEN_PATH');

  const baseReal = fs.realpathSync(baseDir);
  const candidate = path.resolve(baseReal, ...segments);
  if (!isPathInside(baseReal, candidate)) throw badRequest('Path traversal is not allowed', 'PATH_TRAVERSAL');

  // Follow symlinks: the deepest existing ancestor (or the target itself) must stay inside the base.
  let probe = candidate;
  for (;;) {
    if (fs.existsSync(probe)) {
      const real = fs.realpathSync(probe);
      if (!isPathInside(baseReal, real)) throw badRequest('Path traversal is not allowed', 'PATH_TRAVERSAL');
      if (real === baseReal) break;
      // For symlinked ancestors of a not-yet-existing target, verify the deepest existing ancestor only.
      break;
    }
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  return candidate;
}

/** Relative POSIX path of a resolved absolute path, for display. */
export function toRelative(baseDir: string, absPath: string): string {
  const rel = path.relative(fs.realpathSync(baseDir), absPath);
  return rel.split(path.sep).join('/');
}

export function assertPlainName(name: unknown): string {
  if (typeof name !== 'string') throw badRequest('Invalid name');
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 120) throw badRequest('Name must be 1-120 characters');
  if (trimmed === '.' || trimmed === '..' || trimmed === INTERNAL_DIR) throw badRequest('Invalid name');
  // eslint-disable-next-line no-control-regex
  if (/[\\/:*?"<>|\u0000-\u001f\u007f]/.test(trimmed)) throw badRequest('Name contains characters that are not allowed');
  if (trimmed.startsWith('.') && trimmed.length > 1 && trimmed === INTERNAL_DIR) throw badRequest('Invalid name');
  if (/[. ]$/.test(trimmed)) throw badRequest('Name must not end with a dot or space');
  return trimmed;
}

export async function listDirectory(baseDir: string, relPath: unknown): Promise<{ path: string; entries: FileEntry[] }> {
  const abs = resolveInside(baseDir, relPath);
  const stat = await fs.promises.stat(abs);
  if (!stat.isDirectory()) throw badRequest('Not a directory');
  const items = await fs.promises.readdir(abs, { withFileTypes: true });
  const entries: FileEntry[] = [];
  for (const item of items) {
    if (item.name === INTERNAL_DIR) continue;
    const full = path.join(abs, item.name);
    let st: fs.Stats;
    try {
      st = await fs.promises.lstat(full);
    } catch {
      continue;
    }
    const isSymlink = st.isSymbolicLink();
    let isDir = st.isDirectory();
    let isFile = st.isFile();
    let size = st.size;
    let mtime = st.mtime;
    if (isSymlink) {
      try {
        const target = await fs.promises.stat(full);
        isDir = target.isDirectory();
        isFile = target.isFile();
        size = target.size;
        mtime = target.mtime;
      } catch {
        isFile = false;
        isDir = false;
      }
    }
    entries.push({
      name: item.name,
      path: toRelative(baseDir, full),
      isDir,
      isFile,
      isSymlink,
      size: isDir ? 0 : size,
      modifiedAt: mtime.toISOString(),
    });
  }
  entries.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.isDir ? -1 : 1));
  return { path: toRelative(baseDir, abs), entries };
}

export async function readTextFile(baseDir: string, relPath: unknown): Promise<{ path: string; content: string; size: number }> {
  const abs = resolveInside(baseDir, relPath);
  const stat = await fs.promises.stat(abs).catch(() => null);
  if (!stat) throw notFound('File not found');
  if (!stat.isFile()) throw badRequest('Not a file');
  if (stat.size > MAX_TEXT_READ) throw badRequest(`File is too large to edit in the panel (max ${MAX_TEXT_READ / 1024 / 1024} MB). Use download instead.`, 'FILE_TOO_LARGE');
  const buf = await fs.promises.readFile(abs);
  if (buf.subarray(0, 8000).includes(0)) throw badRequest('This looks like a binary file and cannot be edited as text', 'BINARY_FILE');
  return { path: toRelative(baseDir, abs), content: buf.toString('utf8'), size: stat.size };
}

export async function writeTextFile(baseDir: string, relPath: unknown, content: unknown): Promise<{ path: string; size: number }> {
  if (typeof content !== 'string') throw badRequest('File content must be text');
  if (Buffer.byteLength(content, 'utf8') > MAX_TEXT_WRITE) throw badRequest('File content is too large (max 5 MB)');
  const abs = resolveInside(baseDir, relPath);
  const existing = await fs.promises.stat(abs).catch(() => null);
  if (existing?.isDirectory()) throw badRequest('Cannot overwrite a directory with a file');
  const parent = path.dirname(abs);
  const parentStat = await fs.promises.stat(parent).catch(() => null);
  if (!parentStat?.isDirectory()) throw badRequest('Parent folder does not exist');
  // Replace symlinks instead of writing through them.
  if (existing?.isSymbolicLink()) await fs.promises.unlink(abs);
  await fs.promises.writeFile(abs, content, 'utf8');
  return { path: toRelative(baseDir, abs), size: Buffer.byteLength(content, 'utf8') };
}

export async function makeDirectory(baseDir: string, relPath: unknown, name?: unknown): Promise<{ path: string }> {
  let target = relPath;
  if (name !== undefined) {
    const plain = assertPlainName(name);
    const parentRel = typeof relPath === 'string' ? relPath : '';
    target = parentRel ? `${parentRel.replace(/\/+$/, '')}/${plain}` : plain;
  }
  const abs = resolveInside(baseDir, target);
  if (abs === fs.realpathSync(baseDir)) throw badRequest('Folder already exists');
  const existing = await fs.promises.stat(abs).catch(() => null);
  if (existing) throw badRequest('A file or folder with that name already exists');
  const parent = path.dirname(abs);
  const parentStat = await fs.promises.stat(parent).catch(() => null);
  if (!parentStat?.isDirectory()) throw badRequest('Parent folder does not exist');
  await fs.promises.mkdir(abs);
  return { path: toRelative(baseDir, abs) };
}

export async function deleteEntry(baseDir: string, relPath: unknown): Promise<{ path: string }> {
  const abs = resolveInside(baseDir, relPath);
  if (abs === fs.realpathSync(baseDir)) throw badRequest('Cannot delete the server root folder');
  const st = await fs.promises.lstat(abs).catch(() => null);
  if (!st) throw notFound('File or folder not found');
  if (st.isDirectory() && !st.isSymbolicLink()) {
    await fs.promises.rm(abs, { recursive: true, force: false });
  } else {
    await fs.promises.unlink(abs);
  }
  return { path: toRelative(baseDir, abs) };
}

export async function renameEntry(baseDir: string, relPath: unknown, newName: unknown): Promise<{ path: string }> {
  const plain = assertPlainName(newName);
  const abs = resolveInside(baseDir, relPath);
  const baseReal = fs.realpathSync(baseDir);
  if (abs === baseReal) throw badRequest('Cannot rename the server root folder');
  const st = await fs.promises.lstat(abs).catch(() => null);
  if (!st) throw notFound('File or folder not found');
  const target = path.join(path.dirname(abs), plain);
  if (!isPathInside(baseReal, target)) throw badRequest('Path traversal is not allowed', 'PATH_TRAVERSAL');
  if (await fs.promises.stat(target).catch(() => null)) throw badRequest('A file or folder with that name already exists');
  await fs.promises.rename(abs, target);
  return { path: toRelative(baseDir, target) };
}

export async function openForDownload(baseDir: string, relPath: unknown): Promise<{ absPath: string; name: string; size: number }> {
  const abs = resolveInside(baseDir, relPath);
  const st = await fs.promises.stat(abs).catch(() => null);
  if (!st) throw notFound('File not found');
  if (!st.isFile()) throw badRequest('Only files can be downloaded');
  return { absPath: abs, name: path.basename(abs), size: st.size };
}
