const { CosmosClient } = require('@azure/cosmos');

// Reads and updates the video records that video-service creates.
function createCosmosStore({ endpoint, key }) {
  const videos = new CosmosClient({ endpoint, key }).database('videosdb').container('videos');
  return {
    async getVideo(id) {
      const { resource } = await videos.item(id, id).read();
      return resource || null;
    },
    // Changes only the named fields, so a rating saved at the same moment is not lost.
    async updateVideo(id, changes) {
      const operations = Object.entries(changes).map(([k, value]) => ({ op: 'set', path: '/' + k, value }));
      await videos.item(id, id).patch(operations);
    },
  };
}

module.exports = { createCosmosStore };
