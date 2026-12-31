const crypto = require('node:crypto');
const express = require('express');
const asyncHandler = require('../asyncHandler');
const { requireLogin, requireRole } = require('../auth');

const TYPES = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };
const MAX_BYTES = 200 * 1024 * 1024; // 200 MB
const text = (value) => (typeof value === 'string' ? value.trim() : '');
const clamp = (value, fallback, max) => Math.min(Math.max(parseInt(value, 10) || fallback, 1), max);

const HARMFUL = { error: 'This may be harmful to others, so we can\'t post it. Please reword it.' };

module.exports = ({ store, storage, safety, jwtSecret }) => {
  const router = express.Router();

  // What the website sees. Internal fields such as creatorId stay private.
  const publicVideo = async (v, user) => ({
    id: v.id, title: v.title, description: v.description, creatorName: v.creatorName,
    status: v.status, aiDescription: v.aiDescription || null, aiStatus: v.aiStatus || null,
    thumbnailUrl: v.thumbnailBlobName ? await storage.thumbnailUrl(v.thumbnailBlobName) : null,
    durationSeconds: v.durationSeconds || null, createdAt: v.createdAt,
    mine: v.creatorId === user.id, // the website shows Delete only on your own videos
    rating: { average: Math.round(v.ratingAverage * 10) / 10, count: v.ratingCount },
    _links: {
      self: '/api/v1/videos/' + v.id,
      comments: '/api/v1/videos/' + v.id + '/comments',
      rating: '/api/v1/videos/' + v.id + '/rating',
    },
  });
  const publicComment = (c) => ({ id: c.id, text: c.text, authorName: c.authorName, createdAt: c.createdAt });

  router.get('/info', (req, res) => {
    res.json({
      service: 'video-service', version: 'v1',
      _links: { self: '/api/v1/videos/info', videos: '/api/v1/videos', health: '/health' },
    });
  });

  router.use(requireLogin(jwtSecret)); // everything below needs a signed-in user

  // Loads the video for any route with :id. Unfinished uploads are hidden from everyone but their owner.
  router.param('id', asyncHandler(async (req, res, next) => {
    const video = await store.getVideo(req.params.id);
    if (!video || video.deletedAt || (video.status === 'uploading' && video.creatorId !== req.user.id)) {
      return res.status(404).json({ error: 'Video not found' });
    }
    req.video = video;
    next();
  }));

  // UPLOAD, step 1: save the details and hand back a temporary upload link.
  // The browser then sends the file straight to Blob Storage, so big files never pass through here.
  router.post('/', requireRole('creator'), asyncHandler(async (req, res) => {
    const title = text(req.body.title);
    const description = text(req.body.description);
    const { contentType } = req.body;
    if (!title || title.length > 100) return res.status(400).json({ error: 'Title must be 1 to 100 characters' });
    if (description.length > 1000) return res.status(400).json({ error: 'Description is too long' });
    if (!Object.hasOwn(TYPES, contentType)) return res.status(400).json({ error: 'Use an MP4, WebM or MOV video' });
    if (safety && await safety.isHarmful(title + '\n' + description)) return res.status(422).json(HARMFUL);

    const id = crypto.randomUUID();
    const video = {
      id, title, description,
      creatorId: req.user.id, creatorName: req.user.name,
      blobName: id + '.' + TYPES[contentType],
      status: 'uploading',
      searchText: (title + ' ' + description + ' ' + req.user.name).toLowerCase(),
      ratingAverage: 0, ratingCount: 0,
      createdAt: new Date().toISOString(),
    };
    await store.createVideo(video);
    res.status(201).json({ video: await publicVideo(video, req.user), uploadUrl: await storage.uploadUrl(video.blobName) });
  }));

  // UPLOAD, step 2: the browser says the file has arrived. We check, then queue the background work.
  router.post('/:id/complete', asyncHandler(async (req, res) => {
    const { video } = req;
    if (video.creatorId !== req.user.id) return res.status(403).json({ error: 'This is not your video' });
    if (video.status !== 'uploading') return res.json({ video: await publicVideo(video, req.user) }); // already done

    const file = await storage.fileInfo(video.blobName);
    if (!file || !file.size) return res.status(409).json({ error: 'The video file has not arrived yet' });
    if (file.size > MAX_BYTES) return res.status(413).json({ error: 'Videos can be up to 200 MB' });

    // Queue first: if this fails the video stays "uploading" and the browser can simply try again.
    await storage.queueJob({ videoId: video.id, blobName: video.blobName });
    await store.updateVideo(video.id, { status: 'processing' });
    res.status(202).json({ video: await publicVideo({ ...video, status: 'processing' }, req.user) });
  }));

  // FEED and SEARCH
  router.get('/', asyncHandler(async (req, res) => {
    const { items, nextCursor } = await store.listVideos({
      search: text(req.query.search).toLowerCase().slice(0, 100),
      limit: clamp(req.query.limit, 12, 50),
      cursor: /^\d{1,6}$/.test(req.query.cursor) ? req.query.cursor : null,
    });
    res.json({ videos: await Promise.all(items.map((v) => publicVideo(v, req.user))), nextCursor });
  }));

  // VIEW: the converted copy if it is ready, otherwise the original file
  router.get('/:id', asyncHandler(async (req, res) => {
    res.json({ video: await publicVideo(req.video, req.user), playUrl: await storage.playUrl(req.video.playBlobName || req.video.blobName) });
  }));

  // DELETE: only the owner. It disappears at once, and processing-service clears the files afterwards.
  router.delete('/:id', asyncHandler(async (req, res) => {
    if (req.video.creatorId !== req.user.id) return res.status(403).json({ error: 'This is not your video' });
    // Queue first, like "complete" above: the job waits until the video is marked.
    await storage.queueJob({ videoId: req.video.id, step: 'delete' });
    await store.updateVideo(req.video.id, { deletedAt: new Date().toISOString() });
    res.status(204).end();
  }));

  // COMMENT
  router.get('/:id/comments', asyncHandler(async (req, res) => {
    const comments = await store.listComments(req.video.id, clamp(req.query.limit, 20, 100));
    res.json({ comments: comments.map(publicComment) });
  }));

  router.post('/:id/comments', asyncHandler(async (req, res) => {
    const body = text(req.body.text);
    if (!body || body.length > 500) return res.status(400).json({ error: 'Comment must be 1 to 500 characters' });
    if (safety && await safety.isHarmful(body)) return res.status(422).json(HARMFUL);
    const comment = {
      id: crypto.randomUUID(), videoId: req.video.id, text: body,
      authorId: req.user.id, authorName: req.user.name, createdAt: new Date().toISOString(),
    };
    await store.addComment(comment);
    res.status(201).json({ comment: publicComment(comment) });
  }));

  // RATE: the rating's id is the user's id, so each person has one rating per video.
  router.put('/:id/rating', asyncHandler(async (req, res) => {
    const { stars } = req.body;
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
      return res.status(400).json({ error: 'Give 1 to 5 stars' });
    }
    await store.saveRating({ id: req.user.id, videoId: req.video.id, stars, updatedAt: new Date().toISOString() });
    // Keep the average on the video itself, so the feed does not have to add up ratings every time.
    const { average, count } = await store.ratingSummary(req.video.id);
    await store.updateVideo(req.video.id, { ratingAverage: average, ratingCount: count });
    res.json({ yourStars: stars, rating: { average: Math.round(average * 10) / 10, count } });
  }));

  return router;
};
