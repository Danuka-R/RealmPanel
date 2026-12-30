import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { badRequest } from '../errors.js';
import { actorOf, clientIp, currentUser, parseBody, requirePermission, requireServerPermission } from './helpers.js';

const optionalDuration = z.preprocess(
  (v) => (v === '' || v === undefined ? undefined : v === null ? null : typeof v === 'string' ? Number(v) : v),
  z.union([z.number().int().min(1).max(5_256_000), z.null()]).optional(),
);

const playerName = z.string().trim().min(1, 'Enter a player name').max(16);

const playerSchema = z.object({ player: playerName });
const opSchema = z.object({ player: playerName, level: z.coerce.number().int().min(1).max(4).default(4) });
const kickSchema = z.object({ player: playerName, reason: z.string().max(100).optional().nullable() });
const banSchema = z.object({
  player: playerName,
  reason: z.string().max(200).optional().nullable(),
  durationMinutes: optionalDuration,
});
const banIpSchema = z.object({
  ip: z.string().trim().min(2).max(64),
  reason: z.string().max(200).optional().nullable(),
  durationMinutes: optionalDuration,
});
const muteSchema = z.object({
  player: playerName,
  reason: z.string().max(200).optional().nullable(),
  durationMinutes: optionalDuration,
});
const importSchema = z.object({
  mode: z.enum(['merge', 'replace']).default('merge'),
  data: z.any(),
});
const blacklistSchema = z.object({
  kind: z.enum(['player', 'ip']),
  value: z.string().trim().min(1, 'Enter a player name or IP address').max(64),
  reason: z.string().max(200).optional().nullable(),
});

/** Player list management: whitelist, ops, bans, IP bans, mutes, history, import/export, shared blacklist. */
export async function playerRoutes(app: FastifyInstance): Promise<void> {
  const { ctx } = app;

  // Full structured view of every player list for one server.
  app.get('/api/servers/:id/players/manage', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.players');
    const user = currentUser(req);
    const status = await ctx.servers.getStatus(server, { sample: false });
    return {
      online: status.state === 'online' ? status.players : [],
      serverState: status.state,
      maxPlayers: server.max_players,
      whitelist: ctx.players.whitelist(server),
      ops: ctx.players.ops(server),
      banned: ctx.players.bannedPlayers(server),
      bannedIps: ctx.players.bannedIps(server),
      mutes: ctx.players.mutes(server),
      blacklist: ctx.players.blacklistForUser(user.id),
      whitelistEnforced: server.whitelist_enforced === 1,
      lockdownMode: server.lockdown_mode === 1,
    };
  });

  app.get('/api/servers/:id/players/history', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.players');
    const q = req.query as { player?: string; action?: string; limit?: string };
    return {
      history: ctx.players.history(server, {
        player: q.player ? String(q.player).trim().slice(0, 16) : null,
        action: q.action ? String(q.action).trim().slice(0, 32) : null,
        limit: Number(q.limit) || 200,
      }),
    };
  });

  app.get('/api/servers/:id/players/export', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.players');
    return ctx.players.exportLists(server);
  });

  app.post('/api/servers/:id/players/import', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.players');
    const body = parseBody(importSchema, req.body);
    const counts = await ctx.players.importLists(server, body.data, body.mode, actorOf(req));
    return { ok: true, mode: body.mode, counts };
  });

  // ---------------------------------------------------------------- whitelist

  app.post('/api/servers/:id/players/whitelist', async (req, reply) => {
    const server = requireServerPermission(ctx, req, 'server.players');
    const body = parseBody(playerSchema, req.body);
    const entry = await ctx.players.addWhitelist(server, body.player, actorOf(req));
    reply.code(201);
    return { ok: true, entry };
  });

  app.delete('/api/servers/:id/players/whitelist/:player', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.players');
    await ctx.players.removeWhitelist(server, (req.params as { player: string }).player, actorOf(req));
    return { ok: true };
  });

  // ---------------------------------------------------------------- operators

  app.post('/api/servers/:id/players/op', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.players');
    const body = parseBody(opSchema, req.body);
    const entry = await ctx.players.addOp(server, body.player, body.level, actorOf(req));
    return { ok: true, entry };
  });

  app.post('/api/servers/:id/players/deop', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.players');
    const body = parseBody(playerSchema, req.body);
    await ctx.players.removeOp(server, body.player, actorOf(req));
    return { ok: true };
  });

  // ---------------------------------------------------------------- bans

  app.post('/api/servers/:id/players/ban', async (req, reply) => {
    const server = requireServerPermission(ctx, req, 'server.players');
    const body = parseBody(banSchema, req.body);
    const entry = await ctx.players.banPlayer(
      server,
      { player: body.player, reason: body.reason ?? null, durationMinutes: body.durationMinutes ?? null },
      actorOf(req),
    );
    reply.code(201);
    return { ok: true, entry };
  });

  app.post('/api/servers/:id/players/unban', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.players');
    const body = parseBody(playerSchema, req.body);
    await ctx.players.unbanPlayer(server, body.player, actorOf(req));
    return { ok: true };
  });

  app.post('/api/servers/:id/players/ban-ip', async (req, reply) => {
    const server = requireServerPermission(ctx, req, 'server.players');
    const body = parseBody(banIpSchema, req.body);
    const entry = await ctx.players.banIp(
      server,
      { ip: body.ip, reason: body.reason ?? null, durationMinutes: body.durationMinutes ?? null },
      actorOf(req),
    );
    reply.code(201);
    return { ok: true, entry };
  });

  app.post('/api/servers/:id/players/unban-ip', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.players');
    const body = parseBody(z.object({ ip: z.string().trim().min(2).max(64) }), req.body);
    await ctx.players.unbanIp(server, body.ip, actorOf(req));
    return { ok: true };
  });

  // ---------------------------------------------------------------- kick / mute

  app.post('/api/servers/:id/players/kick', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.players');
    const body = parseBody(kickSchema, req.body);
    const command = await ctx.players.kick(server, body.player, body.reason ?? null, actorOf(req));
    return { ok: true, command };
  });

  app.post('/api/servers/:id/players/mute', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.players');
    const body = parseBody(muteSchema, req.body);
    const mute = await ctx.players.mute(server, body.player, body.reason ?? null, body.durationMinutes ?? null, actorOf(req));
    return { ok: true, mute };
  });

  app.post('/api/servers/:id/players/unmute', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.players');
    const body = parseBody(playerSchema, req.body);
    ctx.players.unmute(server, body.player, actorOf(req));
    return { ok: true };
  });

  // ---------------------------------------------------------------- UUID lookup (Mojang with offline fallback)

  app.get('/api/players/lookup', async (req) => {
    currentUser(req);
    const name = String((req.query as { name?: string }).name ?? '').trim();
    if (!name) throw badRequest('Enter a player name to look up');
    return await ctx.players.lookupUuid(name);
  });

  // ---------------------------------------------------------------- shared blacklist (per panel account)

  app.get('/api/blacklist', async (req) => {
    const user = currentUser(req);
    return { entries: ctx.players.blacklistForUser(user.id) };
  });

  app.post('/api/blacklist', async (req, reply) => {
    const user = requirePermission(req, 'server.players');
    const body = parseBody(blacklistSchema, req.body);
    const entry = ctx.players.addBlacklist(user.id, body.kind, body.value, body.reason ?? null, user.username);
    ctx.audit.log({
      user,
      action: 'player.blacklist_add',
      details: `Added ${body.kind === 'ip' ? 'IP' : 'player'} ${entry.value} to the shared blacklist${entry.reason ? `: ${entry.reason}` : ''}`,
      ip: clientIp(req),
    });
    reply.code(201);
    return { entry };
  });

  app.delete('/api/blacklist/:bid', async (req) => {
    const user = requirePermission(req, 'server.players');
    const bid = (req.params as { bid: string }).bid;
    ctx.players.removeBlacklist(user.id, bid);
    ctx.audit.log({ user, action: 'player.blacklist_remove', details: `Removed blacklist entry ${bid}`, ip: clientIp(req) });
    return { ok: true };
  });
}
