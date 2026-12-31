const test = require('node:test');
const assert = require('node:assert');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { createApp } = require('../src/app');
const { createMemoryStore } = require('../src/stores/memoryStore');
const { createFakeStorage } = require('../src/storage');

const V = '/api/v1/videos';
const bearer = (id, role, secret = 'test') =>
  'Bearer ' + jwt.sign({ name: id, role }, secret, { subject: id, issuer: 'user-service', expiresIn: '1h' });
const ada = bearer('ada', 'creator');
const ben = bearer('ben', 'consumer');
const cat = bearer('cat', 'consumer');

function setup(storageChanges = {}) {
  const storage = Object.assign(createFakeStorage(), storageChanges);
  const store = createMemoryStore();
  const app = createApp({ store, storage, jwtSecret: 'test', allowedOrigin: '*' });
  const call = (method, path, who, body) => {
    const r = request(app)[method](path);
    if (who) r.set('Authorization', who);
    return body ? r.send(body) : r;
  };
  const upload = async (title) => {
    const { body } = await call('post', V, ada, { title, contentType: 'video/mp4' });
    await call('post', V + '/' + body.video.id + '/complete', ada);
    return body.video.id;
  };
  return { store, storage, call, upload };
}

test('a creator uploads: gets a link, then the job goes on the queue', async () => {
  const { storage, call } = setup();
  const start = await call('post', V, ada, { title: 'My dance', contentType: 'video/mp4' });
  assert.strictEqual(start.status, 201);
  assert.ok(start.body.uploadUrl.endsWith('.mp4'));
  const id = start.body.video.id;

  assert.strictEqual((await call('get', V, ben)).body.videos.length, 0); // hidden until it is uploaded
  assert.strictEqual((await call('get', V + '/' + id, ben)).status, 404);

  const done = await call('post', V + '/' + id + '/complete', ada);
  assert.strictEqual(done.status, 202);
  assert.strictEqual(storage.queued[0].videoId, id);

  await call('post', V + '/' + id + '/complete', ada); // a repeat does not queue it twice
  assert.strictEqual(storage.queued.length, 1);
});

test('a consumer cannot upload', async () => {
  const { call } = setup();
  assert.strictEqual((await call('post', V, ben, { title: 'x', contentType: 'video/mp4' })).status, 403);
});

test('nobody else can complete my upload', async () => {
  const { call } = setup();
  const { body } = await call('post', V, ada, { title: 'x', contentType: 'video/mp4' });
  const other = bearer('eve', 'creator');
  assert.strictEqual((await call('post', V + '/' + body.video.id + '/complete', other)).status, 404);
});

test('complete is refused when the file never arrived', async () => {
  const { call, storage } = setup({ fileInfo: async () => null });
  const { body } = await call('post', V, ada, { title: 'x', contentType: 'video/mp4' });
  assert.strictEqual((await call('post', V + '/' + body.video.id + '/complete', ada)).status, 409);
  assert.strictEqual(storage.queued.length, 0);
});

test('view returns a play link and hides internal fields', async () => {
  const { call, upload } = setup();
  const res = await call('get', V + '/' + await upload('Goal!'), ben);
  assert.ok(res.body.playUrl);
  assert.strictEqual(res.body.video.creatorId, undefined);
  assert.strictEqual(res.body.video.blobName, undefined);
});

test('search ignores capitals, and the feed is paged', async () => {
  const { call, upload } = setup();
  for (const t of ['Football goals', 'Cooking rice', 'football skills']) await upload(t);
  assert.strictEqual((await call('get', V + '?search=FOOTBALL', ben)).body.videos.length, 2);

  const page1 = (await call('get', V + '?limit=2', ben)).body;
  assert.strictEqual(page1.videos.length, 2);
  const page2 = (await call('get', V + '?limit=2&cursor=' + page1.nextCursor, ben)).body;
  assert.strictEqual(page2.videos.length, 1);
  assert.strictEqual(page2.nextCursor, null);
});

test('comments are saved per video', async () => {
  const { call, upload } = setup();
  const [a, b] = [await upload('A'), await upload('B')];
  assert.strictEqual((await call('post', V + '/' + a + '/comments', ben, { text: 'Nice!' })).status, 201);
  assert.strictEqual((await call('post', V + '/' + a + '/comments', ben, { text: '  ' })).status, 400);
  assert.strictEqual((await call('get', V + '/' + a + '/comments', cat)).body.comments[0].authorName, 'ben');
  assert.strictEqual((await call('get', V + '/' + b + '/comments', cat)).body.comments.length, 0);
});

test('each person has one rating, and the average is right', async () => {
  const { call, upload } = setup();
  const path = V + '/' + await upload('A') + '/rating';
  await call('put', path, ben, { stars: 1 });
  await call('put', path, ben, { stars: 5 }); // changes the first rating
  const res = await call('put', path, cat, { stars: 4 });
  assert.deepStrictEqual(res.body.rating, { average: 4.5, count: 2 });
  for (const stars of [0, 6, 2.5, '5']) assert.strictEqual((await call('put', path, ben, { stars })).status, 400);
});

test('no token, or a token signed with another secret, is refused', async () => {
  const { call } = setup();
  assert.strictEqual((await call('get', V)).status, 401);
  assert.strictEqual((await call('get', V, bearer('eve', 'creator', 'wrong'))).status, 401);
});

test('after processing, viewers get the converted copy and a thumbnail', async () => {
  const { store, call, upload } = setup();
  const id = await upload('Goal!');
  const before = (await call('get', V + '/' + id, ben)).body;
  assert.strictEqual(before.video.thumbnailUrl, null);
  assert.ok(before.playUrl.endsWith('/play/' + id + '.mp4')); // the original, until the copy is ready
  await store.updateVideo(id, { status: 'ready', playBlobName: 'converted/x.mp4', thumbnailBlobName: 'x.jpg', durationSeconds: 9 });
  const after = (await call('get', V + '/' + id, ben)).body;
  assert.ok(after.playUrl.endsWith('/converted/x.mp4'));
  assert.ok(after.video.thumbnailUrl.endsWith('/thumbnail/x.jpg'));
  assert.strictEqual(after.video.durationSeconds, 9);
});

test('a video that could not be processed is left out of the feed', async () => {
  const { store, call, upload } = setup();
  await store.updateVideo(await upload('Broken'), { status: 'failed' });
  assert.strictEqual((await call('get', V, ben)).body.videos.length, 0);
});

test('only the owner can delete a video, and it disappears for everyone', async () => {
  const { storage, call, upload } = setup();
  const id = await upload('Old clip');
  assert.strictEqual((await call('get', V, ada)).body.videos[0].mine, true);
  assert.strictEqual((await call('get', V, ben)).body.videos[0].mine, false);

  const eve = bearer('eve', 'creator');
  assert.strictEqual((await call('delete', V + '/' + id)).status, 401);
  assert.strictEqual((await call('delete', V + '/' + id, ben)).status, 403);
  assert.strictEqual((await call('delete', V + '/' + id, eve)).status, 403);
  assert.strictEqual((await call('get', V + '/' + id, ben)).status, 200); // still there

  assert.strictEqual((await call('delete', V + '/' + id, ada)).status, 204);
  assert.deepStrictEqual(storage.queued.at(-1), { videoId: id, step: 'delete' });
  assert.strictEqual((await call('get', V, ben)).body.videos.length, 0);
  assert.strictEqual((await call('get', V + '/' + id, ada)).status, 404);
  assert.strictEqual((await call('post', V + '/' + id + '/comments', ben, { text: 'hi' })).status, 404);
});
