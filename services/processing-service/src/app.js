const express = require('express');
const healthRouter = require('./routes/health');

const SERVICE = 'processing-service';

function createApp({ worker = null } = {}) {
  const app = express();
  app.disable('x-powered-by');

  app.use('/health', healthRouter(SERVICE));

  app.get('/api/v1/processing', (req, res) => {
    res.json({
      service: SERVICE,
      version: 'v1',
      worker: worker ? worker.stats() : { running: false },
      _links: { self: '/api/v1/processing', health: '/health' },
    });
  });

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  return app;
}

module.exports = { createApp };
