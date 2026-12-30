const express = require('express');

// Liveness/readiness probe used by Azure Container Apps and Kubernetes.
module.exports = (service) => {
  const router = express.Router();
  router.get('/', (req, res) => {
    res.json({ status: 'ok', service, uptimeSeconds: Math.round(process.uptime()) });
  });
  return router;
};
