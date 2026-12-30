const express = require('express');
const healthRouter = require('./routes/health');

const SERVICE = 'processing-service';

function createApp() {
  const app = express();
  app.use(express.json());

  app.use('/health', healthRouter(SERVICE));

  app.get('/api/v1/processing', (req, res) => {
    res.json({ service: SERVICE, version: 'v1', _links: { self: '/api/v1/processing', health: '/health' } });
  });

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  return app;
}

module.exports = { createApp };
