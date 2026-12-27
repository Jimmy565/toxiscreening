// Outbound External API Concurrency Control
class ConcurrencyLimiter {
  constructor(maxConcurrent = 10) {
    this.maxConcurrent = maxConcurrent;
    this.current = 0;
    this.queue = [];
  }

  async run(fn) {
    if (this.current >= this.maxConcurrent) {
      await new Promise((resolve) => this.queue.push(resolve));
    }
    this.current++;
    try {
      return await fn();
    } finally {
      this.current--;
      if (this.queue.length > 0) {
        const next = this.queue.shift();
        next();
      }
    }
  }
}

const outboundLimiter = new ConcurrencyLimiter(10);

/**
 * Fixed-window rate limiter backed by the shared SQLite database so every
 * cluster worker sees the same counters (and limits survive restarts).
 *
 * Each bucket is `<name>:<clientIp>`; a single atomic upsert increments the
 * counter and resets it once the window has elapsed.
 */
const createRateLimiter = ({
  db,
  windowMs = 60000,
  max = 1200,
  message = 'Too many requests, please try again later.',
  name = 'default',
}) => {
  const upsert = db.prepare(`
    INSERT INTO rate_limits (bucket, count, reset_time)
    VALUES (?, 1, ?)
    ON CONFLICT(bucket) DO UPDATE SET
      count = CASE WHEN rate_limits.reset_time <= ? THEN 1 ELSE rate_limits.count + 1 END,
      reset_time = CASE WHEN rate_limits.reset_time <= ? THEN excluded.reset_time ELSE rate_limits.reset_time END
    RETURNING count, reset_time
  `);
  const cleanup = db.prepare('DELETE FROM rate_limits WHERE reset_time <= ?');

  const interval = setInterval(() => {
    try {
      cleanup.run(Date.now());
    } catch (_e) {
      // Non-fatal cleanup failure (for example during shutdown)
    }
  }, Math.max(windowMs, 30000));
  if (typeof interval.unref === 'function') interval.unref();

  return (req, res, next) => {
    if (process.env.RATE_LIMIT_DISABLED === 'true') {
      return next();
    }

    const ip = req.ip || req.socket?.remoteAddress || 'unknown-client';
    const bucket = `${name}:${ip}`;
    const now = Date.now();
    let record;

    try {
      record = upsert.get(bucket, now + windowMs, now, now);
    } catch (_err) {
      // Fail open if the shared rate-limit store is unavailable.
      return next();
    }

    res.setHeader('X-RateLimit-Limit', max);
    res.setHeader('X-RateLimit-Remaining', Math.max(0, max - record.count));
    res.setHeader('X-RateLimit-Reset', Math.ceil(record.reset_time / 1000));

    if (record.count > max) {
      res.setHeader('Retry-After', Math.ceil((record.reset_time - now) / 1000));
      return res.status(429).json({ error: message });
    }

    return next();
  };
};

module.exports = { ConcurrencyLimiter, outboundLimiter, createRateLimiter };
