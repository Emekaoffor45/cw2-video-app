const express = require('express');
const cors = require('cors');
const healthRouter = require('./routes/health');
const videosRouter = require('./routes/videos');

function createApp({ store, storage, safety = null, jwtSecret, allowedOrigin }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(cors({ origin: allowedOrigin })); // only our website may call this from a browser
  app.use(express.json({ limit: '20kb' }));

  app.use('/health', healthRouter('video-service'));
  app.use('/api/v1/videos', videosRouter({ store, storage, safety, jwtSecret }));

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  app.use((err, req, res, next) => {
    if (err.status && err.status < 500) return res.status(err.status).json({ error: 'Bad request' });
    console.error(err); // details go to the logs, never to the user
    res.status(500).json({ error: 'Something went wrong' });
  });
  return app;
}

module.exports = { createApp };
