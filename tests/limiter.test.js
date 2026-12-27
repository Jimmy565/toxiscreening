const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createRateLimiter, ConcurrencyLimiter } = require('../lib/limiter');

const createTestDb = () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE rate_limits (
      bucket TEXT PRIMARY KEY,
      count INTEGER NOT NULL,
      reset_time INTEGER NOT NULL
    );
  `);
  return db;
};

const makeReq = (ip = '127.0.0.1') => ({ ip, socket: { remoteAddress: ip }, headers: {} });

const makeRes = () => {
  const headers = {};
  return {
    headers,
    statusCode: 200,
    body: null,
    setHeader(name, value) {
      headers[String(name).toLowerCase()] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
};

test('rate limiter blocks requests over the limit and sets rate-limit headers', () => {
  const db = createTestDb();
  const limiter = createRateLimiter({ db, windowMs: 60000, max: 2, name: 'test' });
  let allowed = 0;
  const next = () => { allowed++; };

  const first = makeRes();
  limiter(makeReq(), first, next);
  const second = makeRes();
  limiter(makeReq(), second, next);
  const third = makeRes();
  limiter(makeReq(), third, next);

  assert.equal(allowed, 2);
  assert.equal(first.headers['x-ratelimit-limit'], 2);
  assert.equal(first.headers['x-ratelimit-remaining'], 1);
  assert.equal(second.headers['x-ratelimit-remaining'], 0);
  assert.equal(third.statusCode, 429);
  assert.ok(third.headers['retry-after'] >= 1);
  assert.match(third.body.error, /Too many requests/);
});

test('rate limiter state is shared across separate limiter instances (cluster-safe)', () => {
  const db = createTestDb();
  const workerA = createRateLimiter({ db, windowMs: 60000, max: 2, name: 'shared' });
  const workerB = createRateLimiter({ db, windowMs: 60000, max: 2, name: 'shared' });
  let allowed = 0;
  const next = () => { allowed++; };

  workerA(makeReq(), makeRes(), next);
  workerA(makeReq(), makeRes(), next);
  // A second worker instance must see the counter written by the first.
  const blocked = makeRes();
  workerB(makeReq(), blocked, next);

  assert.equal(allowed, 2);
  assert.equal(blocked.statusCode, 429);
});

test('rate limiter resets after the window expires', () => {
  const db = createTestDb();
  const limiter = createRateLimiter({ db, windowMs: 60000, max: 1, name: 'reset' });
  let allowed = 0;
  const next = () => { allowed++; };

  limiter(makeReq(), makeRes(), next);
  limiter(makeReq(), makeRes(), next);
  assert.equal(allowed, 1);

  db.prepare('UPDATE rate_limits SET reset_time = ?').run(Date.now() - 1000);
  limiter(makeReq(), makeRes(), next);
  assert.equal(allowed, 2);
});

test('rate limiter keeps separate buckets per name and client IP', () => {
  const db = createTestDb();
  const api = createRateLimiter({ db, windowMs: 60000, max: 1, name: 'api' });
  const auth = createRateLimiter({ db, windowMs: 60000, max: 1, name: 'auth' });
  let allowed = 0;
  const next = () => { allowed++; };

  api(makeReq('10.0.0.1'), makeRes(), next);
  api(makeReq('10.0.0.2'), makeRes(), next);
  auth(makeReq('10.0.0.1'), makeRes(), next);

  assert.equal(allowed, 3);
});

test('rate limiter can be disabled with RATE_LIMIT_DISABLED', () => {
  process.env.RATE_LIMIT_DISABLED = 'true';
  try {
    const db = createTestDb();
    const limiter = createRateLimiter({ db, windowMs: 60000, max: 1, name: 'disabled' });
    let allowed = 0;
    const next = () => { allowed++; };

    limiter(makeReq(), makeRes(), next);
    limiter(makeReq(), makeRes(), next);

    assert.equal(allowed, 2);
  } finally {
    delete process.env.RATE_LIMIT_DISABLED;
  }
});

test('ConcurrencyLimiter never exceeds its configured concurrency', async () => {
  const limiter = new ConcurrencyLimiter(2);
  let active = 0;
  let peak = 0;

  const tasks = Array.from({ length: 8 }, () => limiter.run(async () => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
  }));

  await Promise.all(tasks);
  assert.equal(peak, 2);
  assert.equal(active, 0);
});
