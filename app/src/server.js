const mysql = require('mysql2/promise');
const { createApp } = require('./app');
const { mysqlRepository } = require('./repository');
const logger = require('./logger');

const PORT = Number(process.env.PORT) || 3000;

for (const name of ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']) {
  if (!process.env[name]) {
    logger.error('missing required environment variable', { name });
    process.exit(1);
  }
}

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  connectTimeout: 5000,
  dateStrings: false
});
const repo = mysqlRepository(pool);

// RDS is not publicly reachable, so the app creates its own table on start.
// Retries cover the window where the task starts before RDS accepts connections.
async function initWithRetry(retries = 10, delayMs = 3000) {
  for (let i = 1; i <= retries; i++) {
    try {
      await repo.init();
      logger.info('database ready');
      return;
    } catch (err) {
      logger.warn('database not ready', { attempt: i, retries, code: err.code || err.message });
      if (i === retries) throw err;
      await new Promise(r => setTimeout(r, delayMs));
    }
  }
}

async function main() {
  await initWithRetry();
  const server = createApp(repo).listen(PORT, '0.0.0.0', () => {
    logger.info('listening', { port: PORT });
  });

  // ECS sends SIGTERM on stop/deploy, then SIGKILL after stopTimeout (30 s default).
  // Finish in-flight requests and close the pool before that.
  const shutdown = signal => {
    logger.info('shutting down', { signal });
    server.close(async () => {
      await repo.close().catch(() => {});
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 25000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch(err => {
  logger.error('failed to start: database unreachable', { code: err.code, message: err.message });
  process.exit(1);
});
