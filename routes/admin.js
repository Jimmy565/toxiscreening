const express = require('express');
const {
  ROLES,
  getTokenFromRequest,
  getUserByToken,
  normalizedRole,
  userIsAdmin,
  userCanReview,
} = require('../lib/auth');
const { cleanQuery } = require('../lib/scoring');

const createAdminRouter = ({ db }) => {
  const router = express.Router();

  router.get('/admin/feedback', (req, res) => {
    const token = getTokenFromRequest(req);
    const user = getUserByToken(token);

    if (!user || !userCanReview(user)) {
      return res.status(403).json({ error: 'Reviewer access required.' });
    }

    const rows = db.prepare('SELECT * FROM feedback ORDER BY created_at DESC').all();
    return res.json({ feedback: rows });
  });

  router.get('/admin/assessments', (req, res) => {
    const token = getTokenFromRequest(req);
    const user = getUserByToken(token);

    if (!user || !userCanReview(user)) {
      return res.status(403).json({ error: 'Reviewer access required.' });
    }

    const rows = db.prepare('SELECT a.*, u.username FROM assessments a JOIN users u ON u.id = a.user_id ORDER BY a.created_at DESC').all();

    return res.json({
      assessments: rows.map((row) => ({
        id: row.id,
        query: row.query,
        username: row.username,
        scores: JSON.parse(row.scores),
        overview: JSON.parse(row.overview),
        status: row.status || 'pending',
        reviewerNote: row.reviewer_note || '',
        createdAt: row.created_at,
      })),
    });
  });

  router.get('/admin/export/csv', (req, res) => {
    const token = getTokenFromRequest(req);
    const user = getUserByToken(token);

    if (!user || !userIsAdmin(user)) {
      return res.status(403).json({ error: 'Admin access required.' });
    }

    const rows = db.prepare('SELECT a.*, u.username FROM assessments a JOIN users u ON u.id = a.user_id ORDER BY a.created_at DESC').all();

    const csvRows = [
      ['id', 'username', 'query', 'status', 'confidence', 'toxicity', 'mutagenicity', 'adme', 'reviewer_note'],
      ...rows.map((row) => {
        const scores = JSON.parse(row.scores || '{}');
        return [
          row.id,
          row.username,
          row.query,
          row.status || 'pending',
          scores.confidence || '',
          scores.toxicity || '',
          scores.mutagenicity || '',
          scores.adme || '',
          row.reviewer_note || '',
        ];
      }),
    ];

    const csv = csvRows
      .map((line) => line.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(','))
      .join('\n');

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="toxicity-assessments.csv"');
    return res.send(csv);
  });

  router.get('/admin/users', (req, res) => {
    const user = getUserByToken(getTokenFromRequest(req));

    if (!user || !userIsAdmin(user)) {
      return res.status(403).json({ error: 'Admin access required.' });
    }

    const users = db.prepare('SELECT id, username, role, created_at FROM users ORDER BY created_at DESC').all();
    return res.json({
      users: users.map((item) => ({
        id: item.id,
        username: item.username,
        role: normalizedRole(item.role),
        createdAt: item.created_at,
      })),
    });
  });

  router.patch('/admin/users/:id/role', (req, res) => {
    const user = getUserByToken(getTokenFromRequest(req));

    if (!user || !userIsAdmin(user)) {
      return res.status(403).json({ error: 'Admin access required.' });
    }

    const role = cleanQuery(req.body?.role || '');
    const userId = Number(req.params?.id);

    if (!ROLES.has(role) || !Number.isInteger(userId)) {
      return res.status(400).json({ error: 'Role must be tester, reviewer, or admin and ID must be valid.' });
    }

    const target = db.prepare('SELECT id, username FROM users WHERE id = ?').get(userId);
    if (!target) {
      return res.status(404).json({ error: 'User not found.' });
    }

    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, userId);
    return res.json({ user: { id: target.id, username: target.username, role } });
  });

  return router;
};

module.exports = { createAdminRouter };
