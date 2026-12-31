const { CosmosClient } = require('@azure/cosmos');

// Reads and updates the video records that video-service creates.
function createCosmosStore({ endpoint, key }) {
  const db = new CosmosClient({ endpoint, key }).database('videosdb');
  const videos = db.container('videos');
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
    async removeVideo(id) {
      const gone = (err) => { if (err.code !== 404) throw err; }; // fine if an earlier try already removed it
      for (const container of [db.container('comments'), db.container('ratings')]) {
        const { resources } = await container.items.query({
          query: 'SELECT c.id FROM c WHERE c.videoId = @id', parameters: [{ name: '@id', value: id }],
        }, { partitionKey: id }).fetchAll();
        for (const item of resources) await container.item(item.id, id).delete().catch(gone);
      }
      await videos.item(id, id).delete().catch(gone);
    },
  };
}

module.exports = { createCosmosStore };
