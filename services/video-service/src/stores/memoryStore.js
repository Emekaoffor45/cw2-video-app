// Keeps everything in memory. Used by the tests and for running on a laptop without Azure.
function createMemoryStore() {
  const videos = new Map();
  const comments = [];
  const ratings = new Map();
  const newestFirst = (a, b) => b.createdAt.localeCompare(a.createdAt);

  return {
    async createVideo(video) { videos.set(video.id, { ...video }); },
    async getVideo(id) { return videos.get(id) || null; },
    async updateVideo(id, changes) { Object.assign(videos.get(id), changes); },
    async listVideos({ search, limit, cursor }) {
      const start = Number(cursor) || 0;
      const all = [...videos.values()]
        .filter((v) => ['processing', 'ready'].includes(v.status) && !v.deletedAt)
        .filter((v) => !search || v.searchText.includes(search))
        .sort(newestFirst);
      const next = start + limit;
      return { items: all.slice(start, next), nextCursor: next < all.length ? String(next) : null };
    },
    async addComment(comment) { comments.push(comment); },
    async listComments(videoId, limit) {
      return comments.filter((c) => c.videoId === videoId).sort(newestFirst).slice(0, limit);
    },
    async saveRating(rating) { ratings.set(rating.videoId + '/' + rating.id, rating); },
    async ratingSummary(videoId) {
      const stars = [...ratings.values()].filter((r) => r.videoId === videoId).map((r) => r.stars);
      return { count: stars.length, average: stars.length ? stars.reduce((a, b) => a + b) / stars.length : 0 };
    },
  };
}

module.exports = { createMemoryStore };
