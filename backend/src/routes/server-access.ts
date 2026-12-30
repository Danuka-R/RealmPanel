import type { FastifyRequest } from 'fastify';
import type { AppContext } from '../context.js';
import type { BackupActor } from '../services/backups.js';
import type { ServerRow } from '../types.js';
import { actorOf, getOwnedServer } from './helpers.js';

/** Loads a server owned by the signed-in user plus an audit actor for it. */
export function getOwnedServerActions(ctx: AppContext, req: FastifyRequest): { server: ServerRow; actor: BackupActor } {
  const server = getOwnedServer(ctx, req);
  return { server, actor: actorOf(req) };
}
