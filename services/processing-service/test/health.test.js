const test = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const { createApp } = require('../src/app');

test('GET /health returns ok for processing-service', async () => {
  const res = await request(createApp()).get('/health');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.status, 'ok');
  assert.strictEqual(res.body.service, 'processing-service');
});

test('GET /api/v1/processing returns HATEOAS links', async () => {
  const res = await request(createApp()).get('/api/v1/processing');
  assert.strictEqual(res.status, 200);
  assert.ok(res.body._links.self);
});

test('unknown route returns 404', async () => {
  const res = await request(createApp()).get('/nope');
  assert.strictEqual(res.status, 404);
});
