const path = require('path');
const express = require('express');
const { ticketsRouter } = require('./routes/tickets');
const logger = require('./logger');

// Builds the Express app around a repository so tests can inject an in-memory one.
function createApp(repo) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  // Used by the ECS container health check. Fails if the database is unreachable,
  // so ECS replaces a task that has lost its connection to RDS.
  app.get('/health', async (req, res) => {
    try {
      await repo.ping();
      res.json({ status: 'ok' });
    } catch (err) {
      logger.warn('health check failed', { code: err.code || err.message });
      res.status(503).json({ status: 'unavailable' });
    }
  });

  app.use('/tickets', ticketsRouter(repo));

  // Web UI for the demo, plus the browser builds of its animation libraries.
  const modules = path.join(__dirname, '..', 'node_modules');
  const vendor = { gsap: 'gsap/dist', motion: 'motion/dist', lenis: 'lenis/dist' };
  for (const [name, dir] of Object.entries(vendor)) {
    app.use(`/vendor/${name}`, express.static(path.join(modules, dir), { maxAge: '7d' }));
  }
  app.use(express.static(path.join(__dirname, '..', 'public')));

  // Malformed JSON body
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'request body is not valid JSON' });
    }
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'request body too large' });
    }
    next(err);
  });

  app.use((req, res) => res.status(404).json({ error: 'route not found' }));

  // Anything else: log the details to CloudWatch, return a generic message.
  app.use((err, req, res, next) => {
    logger.error('unhandled error', {
      method: req.method,
      path: req.originalUrl,
      code: err.code,
      message: err.message,
      stack: err.stack
    });
    res.status(500).json({ error: 'unexpected server error' });
  });

  return app;
}

module.exports = { createApp };
