const test = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const { createApp } = require('../src/app');
const { createMemoryStore } = require('../src/stores/memoryStore');
const { createFakeStorage } = require('../src/storage');

const app = createApp({
  store: createMemoryStore(), storage: createFakeStorage(), jwtSecret: 'test', allowedOrigin: '*',
});

test('GET /health returns ok for video-service', async () => {
  const res = await request(app).get('/health');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.service, 'video-service');
});

test('GET /api/v1/videos/info returns HATEOAS links', async () => {
  const res = await request(app).get('/api/v1/videos/info');
  assert.strictEqual(res.status, 200);
  assert.ok(res.body._links.videos);
});

test('unknown route returns 404', async () => {
  assert.strictEqual((await request(app).get('/nope')).status, 404);
});
