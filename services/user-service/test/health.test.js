const test = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const { createApp } = require('../src/app');
const { createMemoryStore } = require('../src/stores/memoryStore');

const app = createApp({ store: createMemoryStore(), jwtSecret: 'test', allowedOrigin: '*' });

test('GET /health returns ok for user-service', async () => {
  const res = await request(app).get('/health');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.service, 'user-service');
});

test('GET /api/v1/users returns HATEOAS links', async () => {
  const res = await request(app).get('/api/v1/users');
  assert.strictEqual(res.status, 200);
  assert.ok(res.body._links.register);
});

test('unknown route returns 404', async () => {
  assert.strictEqual((await request(app).get('/nope')).status, 404);
});
