const express = require('express');
const { hashPassword, verifyPassword, createToken } = require('../lib/security');
const { cleanQuery } = require('../lib/scoring');
const { normalizedRole } = require('../lib/auth');

const createAuthRouter = ({ db, authLimiter }) => {
  const router = express.Router();

  router.post('/register', authLimiter, (req, res) => {
    const username = cleanQuery(req.body?.username || '');
    const password = String(req.body?.password || '');

    if (!username || username.length < 3) {
      return res.status(400).json({ error: 'Username must be at least 3 characters long.' });
    }

    if (!password || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
    }

    const existingUser = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (existingUser) {
      return res.status(409).json({ error: 'Username is already taken.' });
    }

    const token = createToken(username);
    const insert = db.prepare('INSERT INTO users (username, password_hash, token, created_at) VALUES (?, ?, ?, ?)');
    const result = insert.run(username, hashPassword(password), token, new Date().toISOString());

    return res.status(201).json({
      user: {
        id: result.lastInsertRowid,
        username,
        role: 'tester',
      },
      token,
    });
  });

  router.post('/login', authLimiter, (req, res) => {
    const username = cleanQuery(req.body?.username || '');
    const password = String(req.body?.password || '');

    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }

    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    const passwordCheck = verifyPassword(password, user?.password_hash || null);

    if (!user || !passwordCheck.valid) {
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    // Auto-rehash legacy SHA-256 passwords on next successful login.
    if (passwordCheck.needsRehash) {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?')
        .run(hashPassword(password), user.id);
    }

    return res.json({
      user: {
        id: user.id,
        username: user.username,
        role: normalizedRole(user.role),
      },
      token: user.token,
    });
  });

  return router;
};

module.exports = { createAuthRouter };
