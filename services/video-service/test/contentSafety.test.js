const test = require('node:test');
const assert = require('node:assert');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { createApp } = require('../src/app');
const { createContentSafety } = require('../src/contentSafety');
const { createMemoryStore } = require('../src/stores/memoryStore');
const { createFakeStorage } = require('../src/storage');

const answer = (severity) => ({ ok: true, json: async () => ({ categoriesAnalysis: [{ category: 'Hate', severity }, { category: 'Violence', severity: 0 }] }) });
const make = (fetchFn) => createContentSafety({ endpoint: 'https://safety.test/', credential: { getToken: async () => ({ token: 't' }) }, fetchFn });

test('blocks medium and high scores, allows safe and low ones', async () => {
  const results = [];
  for (const s of [0, 2, 4, 6]) results.push(await make(async () => answer(s)).isHarmful('x'));
  assert.deepStrictEqual(results, [false, false, true, true]);
});

test('calls the right address with the identity token', async () => {
  let call;
  await make(async (url, options) => { call = { url, ...options }; return answer(0); }).isHarmful('hello');
  assert.strictEqual(call.url, 'https://safety.test/contentsafety/text:analyze?api-version=2024-09-01');
  assert.strictEqual(call.headers.Authorization, 'Bearer t');
  assert.strictEqual(JSON.parse(call.body).text, 'hello');
});

test('if the checker is down, people can still post', async () => {
  assert.strictEqual(await make(async () => ({ ok: false, status: 429 })).isHarmful('x'), false);
  assert.strictEqual(await make(async () => { throw new Error('offline'); }).isHarmful('x'), false);
});

test('a harmful comment or title is refused and not saved', async () => {
  const store = createMemoryStore();
  const safety = { isHarmful: async (t) => t.includes('BAD') };
  const app = createApp({ store, storage: createFakeStorage(), safety, jwtSecret: 'test', allowedOrigin: '*' });
  const who = 'Bearer ' + jwt.sign({ name: 'ada', role: 'creator' }, 'test', { subject: 'ada', issuer: 'user-service', expiresIn: '1h' });
  const post = (path, body) => request(app).post('/api/v1/videos' + path).set('Authorization', who).send(body);

  assert.strictEqual((await post('', { title: 'BAD', contentType: 'video/mp4' })).status, 422);
  assert.strictEqual((await post('', { title: 'ok', description: 'BAD', contentType: 'video/mp4' })).status, 422);
  const { id } = (await post('', { title: 'Fine', contentType: 'video/mp4' })).body.video;
  await post('/' + id + '/complete');
  assert.strictEqual((await post('/' + id + '/comments', { text: 'BAD words' })).status, 422);
  assert.strictEqual((await post('/' + id + '/comments', { text: 'Nice' })).status, 201);
  assert.deepStrictEqual((await store.listComments(id, 9)).map((c) => c.text), ['Nice']);
});
