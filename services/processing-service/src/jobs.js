const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const ffmpeg = require('./ffmpeg');

const AI_WAIT_SECONDS = 30;
const AI_MAX_CHECKS = 60; // about 30 minutes

class NotReadyError extends Error {} // try again shortly

// Every step can safely run twice, because a queue may deliver the same message more than once.
function createJobHandler({ files, store, queue, ai = null }) {
  // STEP 1: make a version every browser can play, plus a thumbnail.
  async function convertVideo(video) {
    if (!video.playBlobName) {
      const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'video-'));
      try {
        const original = path.join(folder, 'original' + path.extname(video.blobName));
        const converted = path.join(folder, 'converted.mp4');
        const picture = path.join(folder, 'thumbnail.jpg');
        await files.download(video.blobName, original);
        const { durationSeconds } = await ffmpeg.inspect(original);
        await ffmpeg.convert(original, converted);
        await ffmpeg.thumbnail(converted, picture);

        const playBlobName = 'converted/' + video.id + '.mp4';
        const thumbnailBlobName = video.id + '.jpg';
        await files.saveVideo(playBlobName, converted);
        await files.saveThumbnail(thumbnailBlobName, picture);
        await store.updateVideo(video.id, { status: 'ready', playBlobName, thumbnailBlobName, durationSeconds });
      } finally {
        await fs.rm(folder, { recursive: true, force: true });
      }
    }
    // The video is already live here. The AI part is an extra and runs as its own job.
    if (ai && !video.aiStatus) {
      await queue.send({ videoId: video.id, step: 'describe', check: 0 });
      await store.updateVideo(video.id, { aiStatus: 'waiting' }); // so the website can say what is going on
    }
  }

  // STEP 2: ask Video Indexer what is in the video, so people can search for it.
  // It takes minutes, so we look again later through the queue and other jobs can run meanwhile.
  async function describeVideo(video, job) {
    if (!ai || video.aiStatus === 'done' || video.aiStatus === 'failed') return;
    if (!video.indexerId) {
      const videoUrl = await files.readUrl(video.playBlobName || video.blobName, 180);
      const indexerId = await ai.submit({ name: video.id, videoUrl });
      try {
        await store.updateVideo(video.id, { indexerId, aiStatus: 'working' });
      } catch (err) {
        await ai.remove(indexerId).catch(() => {}); // the video was deleted meanwhile, so don't leave a copy behind
        throw err;
      }
      return queue.send({ videoId: video.id, step: 'describe', check: 1 }, AI_WAIT_SECONDS);
    }
    const result = await ai.result(video.indexerId);
    if (!result) {
      const check = (job.check || 0) + 1;
      if (check > AI_MAX_CHECKS) return store.updateVideo(video.id, { aiStatus: 'failed' });
      return queue.send({ videoId: video.id, step: 'describe', check }, AI_WAIT_SECONDS);
    }
    console.log('Video Indexer finished', video.id, result.failed ? 'failed' : (result.description ? 'found something' : 'found nothing'));
    if (result.failed) return store.updateVideo(video.id, { aiStatus: 'failed' });
    const own = [video.title, video.description, video.creatorName].join(' ').toLowerCase();
    await store.updateVideo(video.id, {
      aiStatus: 'done', aiDescription: result.description, searchText: own + ' ' + result.searchWords,
    });
  }

  // The owner deleted the video, so clear everything about it. The record goes last:
  // if any step fails, the job runs again and still knows what to clear.
  async function deleteVideo(video) {
    if (!video.deletedAt) throw new NotReadyError('The delete is still being saved');
    // Another copy may be converting it right now. Wait, or it would save new files after we've cleared the old ones.
    if (video.status === 'processing') return queue.send({ videoId: video.id, step: 'delete' }, 30);
    if (ai && video.indexerId) await ai.remove(video.indexerId);
    await files.removeAll(video);
    await store.removeVideo(video.id);
  }

  return {
    async run(job) {
      const video = await store.getVideo(job.videoId);
      if (video && job.step === 'delete') return deleteVideo(video);
      if (video && video.deletedAt) { // no point working on it any more
        if (video.status === 'processing') await store.updateVideo(video.id, { status: 'failed' });
        return;
      }
      if (!video || video.status === 'failed') return;
      // video-service queues the job just before it saves "processing". Wait, or it could overwrite our "ready".
      if (video.status === 'uploading') throw new NotReadyError('The upload is still being saved');
      try {
        await (job.step === 'describe' ? describeVideo(video, job) : convertVideo(video));
      } catch (err) {
        if (!(err instanceof ffmpeg.BadVideoError)) throw err;
        await store.updateVideo(video.id, { status: 'failed', failReason: err.message }); // retrying won't help
      }
    },
    // Called when a job has failed too many times.
    async giveUp(job) {
      const video = await store.getVideo(job.videoId);
      if (!video || job.step === 'delete') return; // already hidden, and the job is kept in the dead-letter queue
      if (job.step === 'describe') await store.updateVideo(video.id, { aiStatus: 'failed' }); // still playable
      else if (video.status === 'processing') {
        await store.updateVideo(video.id, { status: 'failed', failReason: 'We could not process this video' });
      }
    },
  };
}

module.exports = { createJobHandler, NotReadyError };
