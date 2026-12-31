const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createJobHandler, NotReadyError } = require('../src/jobs');
const { createWorker } = require('../src/worker');
const { readJob } = require('../src/queue');
const { readReport, createVideoIndexer } = require('../src/videoIndexer');

let folder;
test.before(async () => { folder = await fs.mkdtemp(path.join(os.tmpdir(), 'test-')); });
test.after(() => fs.rm(folder, { recursive: true, force: true }));

const probe = (file) => JSON.parse(execFileSync('ffprobe',
  ['-v', 'error', '-show_entries', 'stream=codec_name,codec_type,width,height', '-of', 'json', file])).streams;

function makeVideo(name, size, extra = []) {
  const file = path.join(folder, name);
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=' + size + ':rate=30',
    '-f', 'lavfi', '-i', 'sine=duration=2', ...extra, file]);
  return file;
}

function setup({ video, source, ai } = {}) {
  const records = new Map([['v1', { id: 'v1', title: 'My Cat', description: '', creatorName: 'Ada', blobName: 'v1.mp4', status: 'processing', ...video }]]);
  const store = {
    getVideo: async (id) => (records.has(id) ? { ...records.get(id) } : null),
    updateVideo: async (id, changes) => { Object.assign(records.get(id), changes); },
    removeVideo: async (id) => { records.delete(id); },
  };
  const saved = [];
  const files = {
    download: async (name, to) => { saved.push('download'); await fs.copyFile(source, to); },
    saveVideo: async (name, from) => { saved.push(name); await fs.copyFile(from, path.join(folder, 'out.mp4')); },
    saveThumbnail: async (name, from) => { saved.push(name); await fs.copyFile(from, path.join(folder, 'out.jpg')); },
    removeAll: async (v) => { saved.push('removed ' + v.blobName); },
    readUrl: async () => 'https://fake/v1', // async, like the real one
  };
  const sent = [];
  const queue = { send: async (job, delay) => { sent.push({ ...job, delay }); } };
  return { records, saved, sent, handler: createJobHandler({ files, store, queue, ai }) };
}

test('a tall phone video becomes a 720x1280 H.264 MP4 with sound and a thumbnail', async () => {
  const { handler, records, saved } = setup({ source: makeVideo('tall.mp4', '1080x1920') });
  await handler.run({ videoId: 'v1' });
  const video = records.get('v1');
  assert.strictEqual(video.status, 'ready');
  assert.strictEqual(video.durationSeconds, 2);
  assert.deepStrictEqual(saved, ['download', 'converted/v1.mp4', 'v1.jpg']);
  const [picture, sound] = probe(path.join(folder, 'out.mp4'));
  assert.deepStrictEqual([picture.codec_name, picture.width, picture.height], ['h264', 720, 1280]);
  assert.strictEqual(sound.codec_name, 'aac');
  assert.strictEqual(probe(path.join(folder, 'out.jpg'))[0].width, 480);

  await handler.run({ videoId: 'v1' }); // the same message delivered twice does no extra work
  assert.strictEqual(saved.length, 3);
});

test('a small WebM is converted without being enlarged', async () => {
  const source = makeVideo('small.webm', '320x240', ['-c:v', 'libvpx', '-c:a', 'libvorbis']);
  const { handler, records } = setup({ source, video: { blobName: 'v1.webm' } });
  await handler.run({ videoId: 'v1' });
  assert.strictEqual(records.get('v1').status, 'ready');
  assert.strictEqual(probe(path.join(folder, 'out.mp4'))[0].width, 320);
});

test('a file that is not a video is marked failed and not retried', async () => {
  const source = path.join(folder, 'fake.mp4');
  await fs.writeFile(source, '#EXTM3U\nfile:///etc/passwd\n');
  const { handler, records } = setup({ source });
  await handler.run({ videoId: 'v1' });
  assert.strictEqual(records.get('v1').status, 'failed');
});

test('a job that arrives before the upload is saved waits', async () => {
  const { handler } = setup({ video: { status: 'uploading' } });
  await assert.rejects(handler.run({ videoId: 'v1' }), NotReadyError);
});

test('the AI step submits, checks again later, then makes the video searchable', async () => {
  const answers = [null, { description: 'Shows cat.', searchWords: 'cat sofa' }];
  const ai = { submit: async () => 'vi1', result: async () => answers.shift() };
  const { handler, records, sent } = setup({ ai, video: { status: 'ready', playBlobName: 'converted/v1.mp4' } });
  await handler.run({ videoId: 'v1' });
  for (let i = 0; i < 3; i += 1) await handler.run(sent[i]);
  assert.strictEqual(sent.length, 3);
  assert.strictEqual(sent[1].delay, 30);
  const video = records.get('v1');
  assert.strictEqual(video.aiStatus, 'done');
  assert.strictEqual(video.searchText, 'my cat  ada cat sofa');
});

test('if the AI step keeps failing, the video stays playable', async () => {
  const { handler, records } = setup({ video: { status: 'ready' } });
  await handler.giveUp({ videoId: 'v1', step: 'describe' });
  assert.strictEqual(records.get('v1').status, 'ready');
  assert.strictEqual(records.get('v1').aiStatus, 'failed');
});

function message(job, attempts = 1) {
  const log = [];
  return {
    log, job, attempts,
    hideFor: async (s) => { log.push('hide ' + s); },
    done: async () => { log.push('done'); },
    setAside: async () => { log.push('aside'); },
  };
}

test('worker: finishes good jobs, delays failed ones, sets aside broken ones', async () => {
  const good = message({ videoId: 'a' });
  const bad = message({ videoId: 'b' }, 2);
  const early = message({ videoId: 'c' });
  const poison = message({ videoId: 'd' }, 6);
  const junk = message(null);
  const waiting = [good, bad, early, poison, junk];
  const gaveUp = [];
  const worker = createWorker({
    queue: { receive: async () => waiting.shift() || null },
    handler: {
      run: async ({ videoId }) => {
        if (videoId === 'b') throw new Error('storage is down');
        if (videoId === 'c') throw new NotReadyError('wait');
      },
      giveUp: async (job) => { gaveUp.push(job.videoId); },
    },
  });
  while (await worker.runOnce());
  assert.deepStrictEqual([good, bad, early, poison, junk].map((m) => m.log.join()), ['done', 'hide 60', 'hide 5', 'aside', 'aside']);
  assert.deepStrictEqual(gaveUp, ['d']);
});

test('worker: a long job keeps its message hidden, and stop() ends the loop', async () => {
  const slow = message({ videoId: 'a' });
  const waiting = [slow];
  const worker = createWorker({
    keepAliveMs: 20, idleMs: 5,
    queue: { receive: async () => waiting.shift() || null },
    handler: { run: () => new Promise((r) => { setTimeout(r, 90); }) },
  });
  worker.start();
  await new Promise((r) => { setTimeout(r, 150); });
  worker.stop();
  await worker.finished;
  assert.ok(slow.log.filter((x) => x === 'hide 120').length >= 2);
  assert.strictEqual(slow.log.at(-1), 'done');
});

test('queue messages from video-service can be read, and rubbish is spotted', () => {
  const encode = (s) => Buffer.from(s).toString('base64');
  assert.deepStrictEqual(readJob(encode('{"videoId":"v1","blobName":"v1.mp4"}')), { videoId: 'v1', blobName: 'v1.mp4' });
  assert.strictEqual(readJob('%%%'), null);
  assert.strictEqual(readJob(encode('{"other":1}')), null);
});

test('Video Indexer: signs in once, and turns the report into words', async () => {
  const calls = [];
  const report = {
    state: 'Processed',
    summarizedInsights: { labels: [{ name: 'cat' }], keywords: [{ name: 'Tuna' }] },
    videos: [{ insights: { transcript: [{ text: 'Hello there' }] } }],
  };
  const ai = createVideoIndexer({
    accountId: 'acc', resourceId: '/subscriptions/x', location: 'germanywestcentral',
    credential: { getToken: async () => ({ token: 't' }) },
    fetchFn: async (url) => {
      calls.push(url);
      return { ok: true, json: async () => (url.includes('generateAccessToken') ? { accessToken: 'a' } : { id: 'vi1', ...report }) };
    },
  });
  assert.strictEqual(await ai.submit({ name: 'v1', videoUrl: 'https://x?a=1&b=2' }), 'vi1');
  assert.deepStrictEqual(await ai.result('vi1'), { description: 'Shows cat. Mentions Tuna.', searchWords: 'cat tuna hello there' });
  assert.strictEqual(calls.filter((u) => u.includes('generateAccessToken')).length, 1);
  assert.strictEqual(readReport({}).description, null);
});

test('deleting clears the files, the AI copy and the record, and is safe to repeat', async () => {
  const removed = [];
  const { handler, records, saved } = setup({
    video: { status: 'ready', deletedAt: 'now', indexerId: 'ai1' }, ai: { remove: async (id) => { removed.push(id); } },
  });
  await handler.run({ videoId: 'v1', step: 'delete' });
  assert.deepStrictEqual([removed, saved, records.size], [['ai1'], ['removed v1.mp4'], 0]);
  await handler.run({ videoId: 'v1', step: 'delete' });
  assert.strictEqual(saved.length, 1);
});

test('a delete waits for the mark, and for a conversion that is still running', async () => {
  const early = setup({ video: { status: 'ready' } });
  await assert.rejects(early.handler.run({ videoId: 'v1', step: 'delete' }), NotReadyError);
  assert.deepStrictEqual([early.saved, early.records.size], [[], 1]);

  const busy = setup({ video: { deletedAt: 'now' } });
  await busy.handler.run({ videoId: 'v1', step: 'delete' });
  assert.deepStrictEqual([busy.saved, busy.sent], [[], [{ videoId: 'v1', step: 'delete', delay: 30 }]]);
  await busy.handler.run({ videoId: 'v1' }); // a conversion that hasn't started is dropped
  await busy.handler.run({ videoId: 'v1', step: 'delete' });
  assert.deepStrictEqual([busy.saved, busy.records.size], [['removed v1.mp4'], 0]);
});

test('Video Indexer delete accepts "already gone" and reports real failures', async () => {
  const make = (status) => createVideoIndexer({
    accountId: 'a', resourceId: '/r', location: 'x', credential: { getToken: async () => ({ token: 't' }) },
    fetchFn: async (url, o) => (o.method === 'DELETE' ? { ok: status < 300, status } : { ok: true, json: async () => ({ accessToken: 'x' }) }),
  });
  await make(204).remove('i');
  await make(404).remove('i');
  await assert.rejects(make(500).remove('i'), /500/);
});

test('a Video Indexer error says why, without leaking the private link', async () => {
  const ai = createVideoIndexer({
    accountId: 'a', resourceId: '/r', location: 'x', credential: { getToken: async () => ({ token: 't' }) },
    fetchFn: async (url) => (url.includes('/generateAccessToken')
      ? { ok: true, json: async () => ({ accessToken: 'x' }) }
      : { ok: false, status: 400, text: async () => '{"ErrorType":"URL_BAD","Message":"Cannot read https://s/v.mp4?sv=1&sig=SECRET"}' }),
  });
  await assert.rejects(ai.submit({ name: 'n', videoUrl: 'u' }), (err) => {
    assert.match(err.message, /upload failed with 400.*URL_BAD/);
    assert.ok(!err.message.includes('SECRET'));
    return true;
  });
});

test('Video Indexer is given a real, read-only link to the video', async () => {
  const { createAzureFiles } = require('../src/files');
  const files = createAzureFiles('DefaultEndpointsProtocol=https;AccountName=demo;AccountKey=' + Buffer.from('test').toString('base64') + ';EndpointSuffix=core.windows.net');
  let given;
  const ai = { submit: async ({ videoUrl }) => { given = videoUrl; return 'ai1'; } };
  const { records } = setup({ video: { status: 'ready' } });
  const store = { getVideo: async () => records.get('v1'), updateVideo: async () => {} };
  await createJobHandler({ files, store, queue: { send: async () => {} }, ai }).run({ videoId: 'v1', step: 'describe' });
  const url = new URL(given);
  assert.strictEqual(url.origin + url.pathname, 'https://demo.blob.core.windows.net/videos/v1.mp4');
  assert.strictEqual(url.searchParams.get('sp'), 'r');
});
