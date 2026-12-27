const express = require('express');
const { cleanQuery } = require('../lib/scoring');
const { dataSources } = require('../lib/sources');

const createFeedbackRouter = ({ db }) => {
  const router = express.Router();

  router.get('/data-sources', (_req, res) => {
    res.json({ dataSources });
  });

  router.post('/feedback', (req, res) => {
    const fields = ['category', 'severity', 'compound', 'device', 'expected', 'actual', 'details', 'contact'];
    const feedback = Object.fromEntries(fields.map((field) => [field, cleanQuery(req.body?.[field] || '')]));

    if (!['bug', 'ux', 'scientific', 'feature', 'other'].includes(feedback.category)) {
      return res.status(400).json({ error: 'Choose a valid feedback category.' });
    }

    if (!['low', 'medium', 'high'].includes(feedback.severity)) {
      return res.status(400).json({ error: 'Choose a valid feedback severity.' });
    }

    if (!feedback.expected || !feedback.actual) {
      return res.status(400).json({ error: 'Expected and actual behavior are required.' });
    }

    if (fields.some((field) => feedback[field].length > 2000)) {
      return res.status(400).json({ error: 'Feedback fields must be 2,000 characters or fewer.' });
    }

    const result = db.prepare(`
      INSERT INTO feedback (category, severity, compound, device, expected, actual, details, contact, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      feedback.category,
      feedback.severity,
      feedback.compound,
      feedback.device,
      feedback.expected,
      feedback.actual,
      feedback.details,
      feedback.contact,
      new Date().toISOString(),
    );

    return res.status(201).json({ feedback: { id: result.lastInsertRowid, ...feedback } });
  });

  return router;
};

module.exports = { createFeedbackRouter };
