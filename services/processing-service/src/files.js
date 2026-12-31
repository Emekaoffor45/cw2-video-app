const { BlobServiceClient, BlobSASPermissions } = require('@azure/storage-blob');

function createAzureFiles(connectionString) {
  const service = BlobServiceClient.fromConnectionString(connectionString);
  const videos = service.getContainerClient('videos');
  const thumbnails = service.getContainerClient('thumbnails');
  // The converted files never change, so browsers may keep them for a day.
  const headers = (type) => ({ blobHTTPHeaders: { blobContentType: type, blobCacheControl: 'private, max-age=86400' } });

  return {
    async download(name, toPath) { await videos.getBlockBlobClient(name).downloadToFile(toPath); },
    async saveVideo(name, fromPath) { await videos.getBlockBlobClient(name).uploadFile(fromPath, headers('video/mp4')); },
    async saveThumbnail(name, fromPath) { await thumbnails.getBlockBlobClient(name).uploadFile(fromPath, headers('image/jpeg')); },
    async removeAll({ blobName, playBlobName, thumbnailBlobName }) {
      for (const name of [blobName, playBlobName]) if (name) await videos.getBlockBlobClient(name).deleteIfExists();
      if (thumbnailBlobName) await thumbnails.getBlockBlobClient(thumbnailBlobName).deleteIfExists();
    },
    async readUrl(name, minutes) {
      return videos.getBlockBlobClient(name).generateSasUrl({
        permissions: BlobSASPermissions.parse('r'),
        expiresOn: new Date(Date.now() + minutes * 60 * 1000),
      });
    },
  };
}

module.exports = { createAzureFiles };
