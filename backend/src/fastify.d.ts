import type { UserRow } from './types.js';
import type { AppContext } from './context.js';

declare module 'fastify' {
  interface FastifyRequest {
    user: UserRow | null;
    sessionId: string | null;
    permissions: string[] | null;
  }
  interface FastifyInstance {
    ctx: AppContext;
  }
}
