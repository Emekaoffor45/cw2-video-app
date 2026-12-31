const { CosmosClient } = require('@azure/cosmos');

// Database "videosdb". Partition keys: videos -> /id, comments and ratings -> /videoId.
// The SDK waits and retries by itself when Cosmos DB answers 429 (over the RU/s limit).
function createCosmosStore({ endpoint, key }) {
  const db = new CosmosClient({ endpoint, key }).database('videosdb');
  const videos = db.container('videos');
  const comments = db.container('comments');
  const ratings = db.container('ratings');

  return {
    async createVideo(video) { await videos.items.create(video); },
    async getVideo(id) {
      const { resource } = await videos.item(id, id).read(); // point read, about 1 RU
      return resource || null;
    },
    async updateVideo(id, changes) {
      // Changes only the named fields, so two services can update one video safely.
      const operations = Object.entries(changes).map(([k, value]) => ({ op: 'set', path: '/' + k, value }));
      await videos.item(id, id).patch(operations);
    },
    async listVideos({ search, limit, cursor }) {
      // Looks across partitions, so it costs more RU. Paging keeps each request small.
      const query = {
        query: "SELECT * FROM c WHERE c.status IN ('processing', 'ready') AND NOT IS_DEFINED(c.deletedAt)"
          + (search ? ' AND CONTAINS(c.searchText, @search)' : '')
          + ' ORDER BY c.createdAt DESC OFFSET @start LIMIT @limit',
        parameters: [
          { name: '@start', value: Number(cursor) || 0 },
          { name: '@limit', value: limit + 1 }, // one extra tells us if there is another page
          ...(search ? [{ name: '@search', value: search }] : []),
        ],
      };
      const { resources } = await videos.items.query(query).fetchAll();
      const more = resources.length > limit;
      return {
        items: resources.slice(0, limit),
        nextCursor: more ? String((Number(cursor) || 0) + limit) : null,
      };
    },
    async addComment(comment) { await comments.items.create(comment); },
    async listComments(videoId, limit) {
      // All of one video's comments share a partition, so this reads one place only.
      const { resources } = await comments.items.query({
        query: 'SELECT * FROM c WHERE c.videoId = @id ORDER BY c.createdAt DESC OFFSET 0 LIMIT @limit',
        parameters: [{ name: '@id', value: videoId }, { name: '@limit', value: limit }],
      }, { partitionKey: videoId }).fetchAll();
      return resources;
    },
    async saveRating(rating) { await ratings.items.upsert(rating); }, // rating again replaces the old one
    async ratingSummary(videoId) {
      const { resources } = await ratings.items.query({
        query: 'SELECT COUNT(1) AS total, SUM(c.stars) AS stars FROM c WHERE c.videoId = @id',
        parameters: [{ name: '@id', value: videoId }],
      }, { partitionKey: videoId }).fetchAll();
      const { total = 0, stars = 0 } = resources[0] || {};
      return { count: total, average: total ? stars / total : 0 };
    },
  };
}

module.exports = { createCosmosStore };
