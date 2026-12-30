const { createApp } = require('./app');
const { production, setting } = require('./config');
const { createMemoryStore } = require('./stores/memoryStore');
const { createCosmosStore } = require('./stores/cosmosStore');

const useAzure = production || process.env.COSMOS_ENDPOINT;
const store = useAzure
  ? createCosmosStore({ endpoint: setting('COSMOS_ENDPOINT'), key: setting('COSMOS_KEY') })
  : createMemoryStore();

const app = createApp({
  store,
  jwtSecret: setting('JWT_SECRET', 'dev-only-secret'),
  allowedOrigin: setting('ALLOWED_ORIGIN', '*'),
});

const port = process.env.PORT || 3001;
app.listen(port, () => {
  console.log('user-service listening on port ' + port + (useAzure ? ' (Cosmos DB)' : ' (in-memory data)'));
});
