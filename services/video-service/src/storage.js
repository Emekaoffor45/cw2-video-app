const { BlobServiceClient, BlobSASPermissions } = require('@azure/storage-blob');
const { QueueServiceClient } = require('@azure/storage-queue');

const minutesFromNow = (m) => new Date(Date.now() + m * 60 * 1000);

// Azure Blob Storage + Storage Queue.
function createAzureStorage(connectionString) {
  const videos = BlobServiceClient.fromConnectionString(connectionString).getContainerClient('videos');
  const jobs = QueueServiceClient.fromConnectionString(connectionString).getQueueClient('video-jobs');
  // Valet Key pattern: a short-lived link to ONE file with ONE permission.
  const link = (name, permission, minutes) => videos.getBlockBlobClient(name).generateSasUrl({
    permissions: BlobSASPermissions.parse(permission),
    expiresOn: minutesFromNow(minutes),
  });
  return {
    uploadUrl: (name) => link(name, 'cw', 15), // create + write, 15 minutes
    playUrl: (name) => link(name, 'r', 60), // read only, 1 hour
    async fileInfo(name) {
      try {
        const p = await videos.getBlockBlobClient(name).getProperties();
        return { size: p.contentLength, contentType: p.contentType };
      } catch (err) {
        if (err.statusCode === 404) return null;
        throw err;
      }
    },
    async queueJob(job) {
      await jobs.sendMessage(Buffer.from(JSON.stringify(job)).toString('base64'));
    },
  };
}

// Stand-in for tests and for running without Azure. It pretends every upload arrived.
function createFakeStorage() {
  const queued = [];
  return {
    queued,
    uploadUrl: async (name) => 'https://fake.local/upload/' + name,
    playUrl: async (name) => 'https://fake.local/play/' + name,
    fileInfo: async () => ({ size: 1000, contentType: 'video/mp4' }),
    queueJob: async (job) => { queued.push(job); },
  };
}

module.exports = { createAzureStorage, createFakeStorage };
