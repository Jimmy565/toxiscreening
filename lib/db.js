const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword, createToken } = require('./security');

const dbPath = process.env.DB_PATH || path.join(__dirname, '..', 'toxicity_app.db');
const db = new DatabaseSync(dbPath);

const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';

if (process.env.NODE_ENV === 'production' && (!process.env.ADMIN_PASSWORD || ADMIN_PASSWORD === 'admin123')) {
  throw new Error('Set a unique ADMIN_PASSWORD before starting in production.');
}

const initDb = () => {
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA cache_size = -64000;
      PRAGMA busy_timeout = 5000;
      PRAGMA temp_store = MEMORY;
    `);
  } catch (_e) {
    // Non-fatal if environment limits PRAGMA execution
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      token TEXT UNIQUE,
      role TEXT NOT NULL DEFAULT 'user',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS assessments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      query TEXT NOT NULL,
      scores TEXT NOT NULL,
      overview TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      reviewer_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL,
      severity TEXT NOT NULL,
      compound TEXT NOT NULL DEFAULT '',
      device TEXT NOT NULL DEFAULT '',
      expected TEXT NOT NULL,
      actual TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      contact TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS prediction_cache (
      query_key TEXT PRIMARY KEY,
      query_type TEXT NOT NULL,
      result_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rate_limits (
      bucket TEXT PRIMARY KEY,
      count INTEGER NOT NULL,
      reset_time INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_prediction_cache_created ON prediction_cache(created_at);
    CREATE INDEX IF NOT EXISTS idx_assessments_user_id ON assessments(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_users_token ON users(token);
    CREATE INDEX IF NOT EXISTS idx_feedback_created_at ON feedback(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_rate_limits_reset_time ON rate_limits(reset_time);
  `);

  const columns = db.prepare('PRAGMA table_info(users)').all();
  const userColumnNames = new Set(columns.map((column) => column.name));

  if (!userColumnNames.has('role')) {
    db.exec('ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT "user"');
  }

  db.prepare('UPDATE users SET role = ? WHERE role = ?').run('tester', 'user');

  const assessmentColumns = db.prepare('PRAGMA table_info(assessments)').all();
  const assessmentColumnNames = new Set(assessmentColumns.map((column) => column.name));

  if (!assessmentColumnNames.has('status')) {
    db.exec('ALTER TABLE assessments ADD COLUMN status TEXT NOT NULL DEFAULT "pending"');
  }

  if (!assessmentColumnNames.has('reviewer_note')) {
    db.exec('ALTER TABLE assessments ADD COLUMN reviewer_note TEXT NOT NULL DEFAULT ""');
  }

  const existingAdmin = db.prepare('SELECT id FROM users WHERE username = ?').get(ADMIN_USERNAME);
  if (!existingAdmin) {
    db.prepare('INSERT INTO users (username, password_hash, token, role, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(ADMIN_USERNAME, hashPassword(ADMIN_PASSWORD), createToken(ADMIN_USERNAME), 'admin', new Date().toISOString());
  }
};

initDb();

module.exports = { db, dbPath, initDb, ADMIN_USERNAME, ADMIN_PASSWORD };
