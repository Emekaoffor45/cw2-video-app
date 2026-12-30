const { createApp } = require('./app');
const { production, setting } = require('./config');
const { createAzureFiles } = require('./files');
const { createAzureQueue } = require('./queue');
const { createCosmosStore } = require('./store');
const { createVideoIndexer } = require('./videoIndexer');
const { createJobHandler } = require('./jobs');
const { createWorker } = require('./worker');

let worker = null;
if (production || process.env.STORAGE_CONNECTION_STRING) {
  const connection = setting('STORAGE_CONNECTION_STRING');
  const queue = createAzureQueue(connection);
  const handler = createJobHandler({
    files: createAzureFiles(connection),
    store: createCosmosStore({ endpoint: setting('COSMOS_ENDPOINT'), key: setting('COSMOS_KEY') }),
    queue,
    // Video Indexer is optional. Without it, videos are still converted and published.
    ai: process.env.VI_ACCOUNT_ID
      ? createVideoIndexer({
        accountId: setting('VI_ACCOUNT_ID'), // the account's GUID
        resourceId: setting('VI_RESOURCE_ID'), // /subscriptions/.../accounts/<name>
        location: setting('VI_LOCATION'), // for example germanywestcentral
      })
      : null,
  });
  worker = createWorker({ queue, handler });
}

const port = process.env.PORT || 3003;
createApp({ worker }).listen(port, () => {
  console.log('processing-service listening on port ' + port + (worker ? '' : ' (no Azure settings, so not reading the queue)'));
});

if (worker) {
  worker.start();
  // Azure sends SIGTERM before it removes a copy. An unfinished job goes back on the queue by itself.
  process.on('SIGTERM', () => { worker.stop(); setTimeout(() => process.exit(0), 20000).unref(); worker.finished.then(() => process.exit(0)); });
}
