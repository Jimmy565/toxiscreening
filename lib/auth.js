const { db } = require('./db');

const ROLES = new Set(['tester', 'reviewer', 'admin']);

const getTokenFromRequest = (req) => {
  const bodyToken = req.body?.token || req.query?.token;
  const headerToken = req.headers.authorization || req.headers.Authorization;

  if (bodyToken) {
    return String(bodyToken);
  }

  if (headerToken && typeof headerToken === 'string' && headerToken.startsWith('Bearer ')) {
    return headerToken.replace('Bearer ', '');
  }

  return null;
};

const getUserByToken = (token) => {
  if (!token) {
    return null;
  }

  return db.prepare('SELECT * FROM users WHERE token = ?').get(String(token));
};

const normalizedRole = (role) => role === 'user' ? 'tester' : (ROLES.has(role) ? role : 'tester');
const userIsAdmin = (user) => user && normalizedRole(user.role) === 'admin';
const userCanReview = (user) => user && ['admin', 'reviewer'].includes(normalizedRole(user.role));

module.exports = {
  ROLES,
  getTokenFromRequest,
  getUserByToken,
  normalizedRole,
  userIsAdmin,
  userCanReview,
};
