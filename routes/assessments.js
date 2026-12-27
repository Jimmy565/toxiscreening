const express = require('express');
const { cleanQuery } = require('../lib/scoring');
const { getTokenFromRequest, getUserByToken, userCanReview } = require('../lib/auth');

const createAssessmentsRouter = ({ db }) => {
  const router = express.Router();

  router.post('/assessments', (req, res) => {
    const token = getTokenFromRequest(req);
    const user = getUserByToken(token);

    if (!user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    const query = cleanQuery(req.body?.query || '');
    const scores = req.body?.scores || {};
    const overview = req.body?.overview || {};

    if (!query) {
      return res.status(400).json({ error: 'Assessment query is required.' });
    }

    const insert = db.prepare('INSERT INTO assessments (user_id, query, scores, overview, status, reviewer_note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const result = insert.run(user.id, query, JSON.stringify(scores), JSON.stringify(overview), 'pending', '', new Date().toISOString());

    return res.status(201).json({
      assessment: {
        id: result.lastInsertRowid,
        userId: user.id,
        query,
        scores,
        overview,
        status: 'pending',
        reviewerNote: '',
      },
    });
  });

  router.get('/assessments', (req, res) => {
    const token = getTokenFromRequest(req);
    const user = getUserByToken(token);

    if (!user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    const rows = db.prepare('SELECT * FROM assessments WHERE user_id = ? ORDER BY created_at DESC').all(user.id);

    return res.json({
      assessments: rows.map((row) => ({
        id: row.id,
        query: row.query,
        scores: JSON.parse(row.scores),
        overview: JSON.parse(row.overview),
        status: row.status || 'pending',
        reviewerNote: row.reviewer_note || '',
        createdAt: row.created_at,
      })),
    });
  });

  router.post('/assessments/:id/review', (req, res) => {
    const token = getTokenFromRequest(req);
    const user = getUserByToken(token);

    if (!user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    const assessmentId = Number(req.params?.id);
    if (!Number.isInteger(assessmentId)) {
      return res.status(400).json({ error: 'A valid assessment ID is required.' });
    }

    const status = String(req.body?.status || '').toLowerCase();
    const reviewerNote = String(req.body?.reviewerNote || '');

    if (!['pending', 'approved', 'rejected'].includes(status)) {
      return res.status(400).json({ error: 'Status must be one of: pending, approved, rejected.' });
    }

    const assessment = userCanReview(user)
      ? db.prepare('SELECT * FROM assessments WHERE id = ?').get(assessmentId)
      : db.prepare('SELECT * FROM assessments WHERE id = ? AND user_id = ?').get(assessmentId, user.id);
    if (!assessment) {
      return res.status(404).json({ error: 'Assessment not found.' });
    }

    if (userCanReview(user)) {
      db.prepare('UPDATE assessments SET status = ?, reviewer_note = ? WHERE id = ?').run(status, reviewerNote, assessmentId);
    } else {
      db.prepare('UPDATE assessments SET status = ?, reviewer_note = ? WHERE id = ? AND user_id = ?')
        .run(status, reviewerNote, assessmentId, user.id);
    }

    return res.json({
      assessment: {
        id: assessment.id,
        query: assessment.query,
        status,
        reviewerNote,
        scores: JSON.parse(assessment.scores),
        overview: JSON.parse(assessment.overview),
      },
    });
  });

  return router;
};

module.exports = { createAssessmentsRouter };
