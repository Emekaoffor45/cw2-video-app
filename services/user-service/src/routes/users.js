const crypto = require('node:crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const asyncHandler = require('../asyncHandler');
const { requireLogin } = require('../auth');

const ROLES = ['creator', 'consumer'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// The user's id is a hash of their email. That gives us two things:
//  - login finds the user with one cheap point read, not a search across partitions
//  - Cosmos DB itself refuses a second account with the same email
const idFor = (email) => crypto.createHash('sha256').update(email).digest('hex');
const cleanEmail = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');

module.exports = ({ store, jwtSecret }) => {
  const router = express.Router();

  const publicUser = (u) => ({ name: u.name, email: u.email, role: u.role });
  const session = (u) => ({
    user: publicUser(u),
    token: jwt.sign({ name: u.name, role: u.role }, jwtSecret, {
      algorithm: 'HS256', subject: u.id, issuer: 'user-service', expiresIn: '2h',
    }),
  });

  router.get('/', (req, res) => {
    res.json({
      service: 'user-service',
      version: 'v1',
      _links: {
        self: '/api/v1/users', register: '/api/v1/users/register',
        login: '/api/v1/users/login', me: '/api/v1/users/me', health: '/health',
      },
    });
  });

  router.post('/register', asyncHandler(async (req, res) => {
    const { password, role } = req.body;
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    const email = cleanEmail(req.body.email);

    if (!name || name.length > 60) return res.status(400).json({ error: 'Name must be 1 to 60 characters' });
    if (!EMAIL.test(email) || email.length > 254) return res.status(400).json({ error: 'Enter a valid email' });
    // bcrypt only uses the first 72 bytes, so longer passwords are refused.
    if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password) > 72) {
      return res.status(400).json({ error: 'Password must be 8 to 72 characters' });
    }
    if (!ROLES.includes(role)) return res.status(400).json({ error: 'Role must be creator or consumer' });

    const user = {
      id: idFor(email), name, email, role,
      passwordHash: await bcrypt.hash(password, 10), // the real password is never stored
      createdAt: new Date().toISOString(),
    };
    if (!(await store.create(user))) return res.status(409).json({ error: 'That email is already registered' });
    res.status(201).json(session(user));
  }));

  router.post('/login', asyncHandler(async (req, res) => {
    const email = cleanEmail(req.body.email);
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const user = await store.get(idFor(email));
    // Same message for both cases, so nobody can test which emails have accounts.
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return res.status(401).json({ error: 'Wrong email or password' });
    }
    res.json(session(user));
  }));

  router.get('/me', requireLogin(jwtSecret), asyncHandler(async (req, res) => {
    const user = await store.get(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ user: publicUser(user) });
  }));

  return router;
};
