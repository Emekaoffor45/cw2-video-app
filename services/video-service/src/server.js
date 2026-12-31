const { createApp } = require('./app');
const { production, setting } = require('./config');
const { createMemoryStore } = require('./stores/memoryStore');
const { createCosmosStore } = require('./stores/cosmosStore');
const { createContentSafety } = require('./contentSafety');
const { createAzureStorage, createFakeStorage } = require('./storage');

const useAzure = production || process.env.COSMOS_ENDPOINT;
const store = useAzure
  ? createCosmosStore({ endpoint: setting('COSMOS_ENDPOINT'), key: setting('COSMOS_KEY') })
  : createMemoryStore();
const storage = production || process.env.STORAGE_CONNECTION_STRING
  ? createAzureStorage(setting('STORAGE_CONNECTION_STRING'))
  : createFakeStorage();

// Optional: without this setting, comments and titles are not checked.
const safety = process.env.CONTENT_SAFETY_ENDPOINT
  ? createContentSafety({ endpoint: process.env.CONTENT_SAFETY_ENDPOINT })
  : null;

const app = createApp({
  store,
  storage,
  safety,
  jwtSecret: setting('JWT_SECRET', 'dev-only-secret'),
  allowedOrigin: setting('ALLOWED_ORIGIN', '*'),
});

const port = process.env.PORT || 3002;
app.listen(port, () => {
  console.log('video-service listening on port ' + port + (useAzure ? ' (Cosmos DB)' : ' (in-memory data)'));
});
