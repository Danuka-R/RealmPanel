import { loadConfig } from './config.js';
import { buildApp } from './app.js';
import { panelPort } from './context.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const app = await buildApp({
    config,
    logger: {
      level: config.logLevel,
      redact: ['req.headers.authorization', 'req.headers.cookie'],
    },
  });
  const ctx = app.ctx;

  // Self-restart (used after a panel port change). Systemd restarts the process because of Restart=always.
  ctx.requestRestart = () => {
    if (!config.allowSelfRestart) {
      app.log.warn('Self-restart requested but REALMPANEL_ALLOW_RESTART/systemd is not active. Restart the service manually.');
      return;
    }
    app.log.info('Restarting RealmPanel...');
    const timer = setTimeout(() => {
      void app
        .close()
        .catch(() => undefined)
        .finally(() => {
          setTimeout(() => process.exit(0), 500).unref?.();
        });
    }, 100);
    timer.unref?.();
  };

  ctx.servers.init();
  ctx.scheduler.start();
  ctx.auth.cleanup();

  const interval = setInterval(() => {
    try {
      ctx.auth.cleanup();
    } catch (err) {
      app.log.warn({ err }, 'Session cleanup failed');
    }
  }, 60 * 60 * 1000);
  interval.unref?.();

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'Shutting down RealmPanel');
    clearInterval(interval);
    void app
      .close()
      .catch((err) => app.log.error({ err }, 'Error while closing'))
      .finally(() => {
        setTimeout(() => process.exit(0), 1500).unref?.();
      });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  const port = panelPort(ctx);
  try {
    await app.listen({ port, host: config.host });
    app.log.info(
      { port, host: config.host, dataDir: config.dataDir, runtime: ctx.runtime.kind, web: config.webDistDir ?? 'disabled' },
      'RealmPanel is ready',
    );
    if (ctx.auth.userCount() === 0) app.log.info('First run: open the web interface to create the administrator account.');
  } catch (err) {
    app.log.error({ err, port }, 'Could not start RealmPanel. Is the port already in use?');
    process.exit(1);
  }
}

main().catch((err) => {
  // Logger may not be ready yet.
  console.error('Fatal startup error:', err);
  process.exit(1);
});
