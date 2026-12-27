const crypto = require('node:crypto');
const zlib = require('node:zlib');
const logger = require('./logger');

// HTTP Compression Middleware for High Throughput
const compressionMiddleware = (req, res, next) => {
  const acceptEncoding = req.headers['accept-encoding'] || '';
  if (!acceptEncoding || req.method === 'HEAD') {
    return next();
  }

  const originalSend = res.send;
  res.send = function (body) {
    if (!body || (typeof body !== 'string' && !Buffer.isBuffer(body))) {
      return originalSend.call(this, body);
    }

    const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body);
    if (buffer.length < 1024) {
      return originalSend.call(this, body);
    }

    if (acceptEncoding.includes('gzip')) {
      res.setHeader('Content-Encoding', 'gzip');
      res.removeHeader('Content-Length');
      zlib.gzip(buffer, (err, compressed) => {
        if (err) return originalSend.call(this, body);
        res.setHeader('Content-Length', compressed.length);
        originalSend.call(this, compressed);
      });
      return;
    } else if (acceptEncoding.includes('deflate')) {
      res.setHeader('Content-Encoding', 'deflate');
      res.removeHeader('Content-Length');
      zlib.deflate(buffer, (err, compressed) => {
        if (err) return originalSend.call(this, body);
        res.setHeader('Content-Length', compressed.length);
        originalSend.call(this, compressed);
      });
      return;
    }

    return originalSend.call(this, body);
  };

  next();
};

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: https://pubchem.ncbi.nlm.nih.gov",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "manifest-src 'self'",
  "worker-src 'self'",
].join('; ');

const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
});

const securityHeaders = (req, res, next) => {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(name, value);
  }
  next();
};

/**
 * Structured request logging. Logs method, path (without query string so
 * tokens are never recorded), status, duration and a correlation ID.
 */
const requestLogger = (req, res, next) => {
  const start = process.hrtime.bigint();
  const requestId = typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : crypto.randomBytes(16).toString('hex');
  res.setHeader('X-Request-Id', requestId);

  let logged = false;
  const logRequest = () => {
    if (logged) return;
    logged = true;

    const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
    logger.info('http_request', {
      requestId,
      method: req.method,
      path: (req.originalUrl || req.url || '').split('?')[0],
      status: res.statusCode,
      durationMs: Math.round(durationMs * 100) / 100,
      ip: req.ip || req.socket?.remoteAddress || null,
    });
  };

  res.on('finish', logRequest);
  res.on('close', logRequest);
  next();
};

module.exports = {
  compressionMiddleware,
  securityHeaders,
  requestLogger,
  SECURITY_HEADERS,
  CONTENT_SECURITY_POLICY,
};
