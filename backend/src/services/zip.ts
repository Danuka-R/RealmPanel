import { ZipArchive } from 'archiver';
import fs from 'node:fs';
import path from 'node:path';
import yauzl from 'yauzl';
import { badRequest } from '../errors.js';
import { INTERNAL_DIR } from './files.js';
import { isPathInside } from '../util.js';

/** Creates a zip of the whole server directory (except .realmpanel) or of specific top-level entries. */
export function createZipArchive(
  serverDir: string,
  targets: string[] | 'full',
  outPath: string,
): Promise<{ size: number }> {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(outPath);
    const archive = new ZipArchive({ zlib: { level: 6 } });
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      try {
        archive.abort();
      } catch {
        /* ignore */
      }
      output.destroy();
      reject(err);
    };
    output.on('close', () => {
      if (settled) return;
      settled = true;
      resolve({ size: archive.pointer() });
    });
    output.on('error', fail);
    archive.on('error', fail);
    archive.on('warning', (err: NodeJS.ErrnoException) => {
      // Missing files (e.g. a world folder removed mid-backup) are non-fatal.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') fail(err as Error);
    });
    archive.pipe(output);
    if (targets === 'full') {
      archive.glob('**/*', {
        cwd: serverDir,
        dot: true,
        ignore: [`${INTERNAL_DIR}/**`, `${INTERNAL_DIR}`],
        follow: false,
      });
    } else {
      for (const rel of targets) {
        const abs = path.join(serverDir, rel);
        if (!fs.existsSync(abs)) continue;
        const st = fs.lstatSync(abs);
        if (st.isDirectory()) archive.directory(abs, rel);
        else if (st.isFile()) archive.file(abs, { name: rel });
      }
    }
    archive.finalize().catch(fail);
  });
}

/** Validates a zip entry name and returns its safe path inside destDir (or null when it must be skipped). */
export function safeZipEntryPath(destDir: string, entryName: string): string | null {
  if (!entryName || entryName.length > 1024) throw badRequest('Backup contains an invalid entry name');
  if (entryName.includes('\0') || entryName.includes('\\')) throw badRequest('Backup contains an unsafe entry name');
  if (entryName.startsWith('/') || /^[A-Za-z]:/.test(entryName)) throw badRequest('Backup contains an absolute path');
  const segments = entryName.split('/').filter((s) => s !== '' && s !== '.');
  if (segments.some((s) => s === '..')) throw badRequest('Backup contains a path traversal entry');
  if (segments.length === 0) return null;
  if (segments[0] === INTERNAL_DIR) return null;
  const target = path.resolve(destDir, ...segments);
  if (!isPathInside(destDir, target)) throw badRequest('Backup contains an unsafe path');
  return target;
}

/** Extracts a zip into destDir, rejecting absolute paths, ".." traversal and symlink entries. */
export function extractZipSafely(zipPath: string, destDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (openErr, zipfile) => {
      if (openErr || !zipfile) return fail(openErr ?? new Error('Could not open backup archive'));
      zipfile.on('error', fail);
      zipfile.on('end', () => {
        if (settled) return;
        settled = true;
        resolve();
      });
      zipfile.on('entry', (entry: yauzl.Entry) => {
        let target: string | null;
        try {
          target = safeZipEntryPath(destDir, entry.fileName);
          // Skip symlinks stored in the archive (unix mode bits in the upper 16 bits).
          const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
          if (mode === 0o120000) target = null;
        } catch (err) {
          zipfile.close();
          return fail(err as Error);
        }
        if (!target) {
          zipfile.readEntry();
          return;
        }
        const isDir = entry.fileName.endsWith('/');
        if (isDir) {
          fs.mkdir(target, { recursive: true }, (err) => {
            if (err) return fail(err);
            zipfile.readEntry();
          });
          return;
        }
        fs.mkdir(path.dirname(target), { recursive: true }, (err) => {
          if (err) return fail(err);
          zipfile.openReadStream(entry, (streamErr, stream) => {
            if (streamErr || !stream) return fail(streamErr ?? new Error('Could not read backup entry'));
            const out = fs.createWriteStream(target!);
            stream.on('error', fail);
            out.on('error', fail);
            out.on('close', () => {
              if (!settled) zipfile.readEntry();
            });
            stream.pipe(out);
          });
        });
      });
      zipfile.readEntry();
    });
  });
}

/** Lists top level entry names in a zip (used by tests and diagnostics). */
export function listZipEntries(zipPath: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (err, zipfile) => {
      if (err || !zipfile) return reject(err ?? new Error('Could not open zip'));
      const names: string[] = [];
      zipfile.on('error', reject);
      zipfile.on('end', () => resolve(names));
      zipfile.on('entry', (entry) => {
        names.push(entry.fileName);
        zipfile.readEntry();
      });
      zipfile.readEntry();
    });
  });
}
