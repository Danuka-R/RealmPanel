import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { badRequest, conflict } from '../errors.js';
import {
  INTERNAL_DIR,
  assertPlainName,
  deleteEntry,
  listDirectory,
  makeDirectory,
  openForDownload,
  readTextFile,
  renameEntry,
  resolveInside,
  toRelative,
  writeTextFile,
} from '../services/files.js';
import { newId, nowIso } from '../util.js';
import { clientIp, currentUser, parseBody, parseQuery, requireServerPermission } from './helpers.js';

const pathQuery = z.object({ path: z.string().max(1024).optional().default('') });
const writeSchema = z.object({ path: z.string().min(1).max(1024), content: z.string() });
const mkdirSchema = z.object({ path: z.string().max(1024).optional().default(''), name: z.string().min(1).max(120) });
const renameSchema = z.object({ path: z.string().min(1).max(1024), newName: z.string().min(1).max(120) });

function contentDisposition(filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export async function fileRoutes(app: FastifyInstance): Promise<void> {
  const { ctx } = app;

  const baseDir = (serverId: string) => ctx.servers.serverDir(serverId);

  app.get('/api/servers/:id/files', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.files.read');
    const q = parseQuery(pathQuery, req.query);
    return await listDirectory(baseDir(server.id), q.path);
  });

  app.get('/api/servers/:id/files/read', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.files.read');
    const q = parseQuery(pathQuery, req.query);
    if (!q.path) throw badRequest('Choose a file to open');
    return await readTextFile(baseDir(server.id), q.path);
  });

  app.put('/api/servers/:id/files/write', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.files.write');
    const user = currentUser(req);
    const body = parseBody(writeSchema, req.body);
    const result = await writeTextFile(baseDir(server.id), body.path, body.content);
    ctx.audit.log({
      user,
      action: 'file.write',
      server,
      details: `Saved ${result.path} (${result.size} bytes)`,
      ip: clientIp(req),
    });
    return result;
  });

  app.post('/api/servers/:id/files/mkdir', async (req, reply) => {
    const server = requireServerPermission(ctx, req, 'server.files.write');
    const user = currentUser(req);
    const body = parseBody(mkdirSchema, req.body);
    const result = await makeDirectory(baseDir(server.id), body.path, body.name);
    ctx.audit.log({ user, action: 'file.mkdir', server, details: `Created folder ${result.path}`, ip: clientIp(req) });
    reply.code(201);
    return result;
  });

  app.post('/api/servers/:id/files/rename', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.files.write');
    const user = currentUser(req);
    const body = parseBody(renameSchema, req.body);
    const result = await renameEntry(baseDir(server.id), body.path, body.newName);
    ctx.audit.log({ user, action: 'file.rename', server, details: `Renamed ${body.path} to ${result.path}`, ip: clientIp(req) });
    return result;
  });

  app.delete('/api/servers/:id/files', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.files.write');
    const user = currentUser(req);
    const q = parseQuery(pathQuery, req.query);
    if (!q.path) throw badRequest('Cannot delete the server root folder');
    const result = await deleteEntry(baseDir(server.id), q.path);
    ctx.audit.log({ user, action: 'file.delete', server, details: `Deleted ${result.path}`, ip: clientIp(req) });
    return { ok: true, ...result };
  });

  app.get('/api/servers/:id/files/download', async (req, reply) => {
    const server = requireServerPermission(ctx, req, 'server.files.read');
    const q = parseQuery(pathQuery, req.query);
    const file = await openForDownload(baseDir(server.id), q.path);
    reply
      .header('Content-Type', 'application/octet-stream')
      .header('Content-Length', String(file.size))
      .header('Content-Disposition', contentDisposition(file.name));
    return reply.send(fs.createReadStream(file.absPath));
  });

  // Multipart upload, one or more files into the folder given by ?path=
  app.post('/api/servers/:id/files/upload', async (req, reply) => {
    const server = requireServerPermission(ctx, req, 'server.files.write');
    const user = currentUser(req);
    const q = parseQuery(pathQuery, req.query);
    const base = baseDir(server.id);
    const baseReal = fs.realpathSync(base);
    // Validate the destination folder before reading the upload.
    const targetDir = resolveInside(base, q.path);
    const dirStat = await fs.promises.stat(targetDir).catch(() => null);
    if (!dirStat?.isDirectory()) throw badRequest('The destination folder does not exist');
    const tmpDir = path.join(baseReal, INTERNAL_DIR, 'tmp');
    await fs.promises.mkdir(tmpDir, { recursive: true });

    const uploaded: Array<{ name: string; path: string; size: number }> = [];
    try {
      for await (const part of req.parts()) {
        if (part.type !== 'file') continue;
        if (!['file', 'files', 'files[]'].includes(part.fieldname)) {
          part.file.resume();
          continue;
        }
        const name = assertPlainName(part.filename || '');
        // resolveInside re-checks the final destination (no traversal, no .realmpanel, no symlink escape).
        const relative = q.path ? `${q.path.replace(/\/+$/, '')}/${name}` : name;
        const dest = resolveInside(base, relative);
        if (path.dirname(dest) !== targetDir) throw badRequest('Invalid upload destination', 'INVALID_PATH');
        const existing = await fs.promises.stat(dest).catch(() => null);
        if (existing?.isDirectory()) throw conflict(`A folder named "${name}" already exists here`);
        const tmp = path.join(tmpDir, `upload-${newId()}`);
        try {
          await pipeline(part.file, fs.createWriteStream(tmp));
          if (part.file.truncated) {
            throw badRequest(`"${name}" is larger than the ${Math.round(ctx.config.maxUploadBytes / 1024 / 1024)} MB upload limit`);
          }
          await fs.promises.rename(tmp, dest);
        } catch (err) {
          await fs.promises.rm(tmp, { force: true }).catch(() => undefined);
          throw err;
        }
        const size = (await fs.promises.stat(dest)).size;
        const rel = toRelative(base, dest);
        uploaded.push({ name, path: rel, size });
        ctx.audit.log({ user, action: 'file.upload', server, details: `Uploaded ${rel} (${size} bytes)`, ip: clientIp(req) });
      }
    } finally {
      await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
    if (!uploaded.length) throw badRequest('No files were uploaded');
    reply.code(201);
    return { uploaded, files: await listDirectory(base, q.path), uploadedAt: nowIso(ctx.now()) };
  });
}
