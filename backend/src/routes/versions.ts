import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DOWNLOADABLE_TYPES, TYPE_LABELS, listVersions, type DownloadableType } from '../minecraft/versions.js';
import { parseQuery } from './helpers.js';

const versionsQuery = z.object({
  type: z.enum(DOWNLOADABLE_TYPES as [DownloadableType, ...DownloadableType[]]),
  snapshots: z
    .string()
    .optional()
    .transform((v) => v === '1' || v === 'true'),
  refresh: z
    .string()
    .optional()
    .transform((v) => v === '1' || v === 'true'),
});

export async function versionRoutes(app: FastifyInstance): Promise<void> {
  const { ctx } = app;

  app.get('/api/versions', async (req) => {
    const q = parseQuery(versionsQuery, req.query);
    const list = await listVersions(q.type, q.snapshots, ctx.fetchImpl);
    return list;
  });

  app.get('/api/versions/types', async () => ({
    types: DOWNLOADABLE_TYPES.map((t) => ({ id: t, label: TYPE_LABELS[t] })),
  }));

  app.get('/api/ports/suggest', async () => {
    const port = await ctx.servers.suggestPort();
    return { port };
  });
}
