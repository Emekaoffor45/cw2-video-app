const test = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const { createApp } = require('../src/app');
const { createMemoryStore } = require('../src/stores/memoryStore');

const ada = { name: 'Ada', email: 'Ada@Example.com', password: 'correct-horse', role: 'creator' };
const setup = () => {
  const store = createMemoryStore();
  return { store, api: request(createApp({ store, jwtSecret: 'test', allowedOrigin: '*' })) };
};

test('register, log in, and read my own profile', async () => {
  const { api } = setup();
  const reg = await api.post('/api/v1/users/register').send(ada);
  assert.strictEqual(reg.status, 201);
  assert.deepStrictEqual(reg.body.user, { name: 'Ada', email: 'ada@example.com', role: 'creator' });

  const login = await api.post('/api/v1/users/login').send({ email: 'ada@example.com', password: ada.password });
  assert.strictEqual(login.status, 200);

  const me = await api.get('/api/v1/users/me').set('Authorization', 'Bearer ' + login.body.token);
  assert.strictEqual(me.body.user.role, 'creator');
});

test('the password is hashed and never returned', async () => {
  const saved = [];
  const store = createMemoryStore();
  const create = store.create;
  store.create = (u) => { saved.push(u); return create(u); };
  const res = await request(createApp({ store, jwtSecret: 'test', allowedOrigin: '*' }))
    .post('/api/v1/users/register').send(ada);
  assert.ok(saved[0].passwordHash.startsWith('$2'));
  assert.ok(!JSON.stringify(saved[0]).includes(ada.password));
  assert.ok(!JSON.stringify(res.body).includes('passwordHash'));
});

test('the same email cannot register twice', async () => {
  const { api } = setup();
  await api.post('/api/v1/users/register').send(ada);
  const again = await api.post('/api/v1/users/register').send({ ...ada, email: 'ADA@example.com' });
  assert.strictEqual(again.status, 409);
});

test('wrong password and unknown email get the same answer', async () => {
  const { api } = setup();
  await api.post('/api/v1/users/register').send(ada);
  const wrong = await api.post('/api/v1/users/login').send({ email: ada.email, password: 'nope-nope' });
  const unknown = await api.post('/api/v1/users/login').send({ email: 'x@y.com', password: 'nope-nope' });
  assert.strictEqual(wrong.status, 401);
  assert.strictEqual(unknown.status, 401);
  assert.deepStrictEqual(wrong.body, unknown.body);
});

test('bad details are refused', async () => {
  const { api } = setup();
  for (const bad of [{ name: '' }, { email: 'nope' }, { password: 'short' }, { role: 'admin' }]) {
    const res = await api.post('/api/v1/users/register').send({ ...ada, ...bad });
    assert.strictEqual(res.status, 400, JSON.stringify(bad));
  }
});

test('profile needs a valid token', async () => {
  const { api } = setup();
  assert.strictEqual((await api.get('/api/v1/users/me')).status, 401);
  assert.strictEqual((await api.get('/api/v1/users/me').set('Authorization', 'Bearer fake')).status, 401);
});
