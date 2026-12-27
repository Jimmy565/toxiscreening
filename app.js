const express = require('express');
const path = require('node:path');
const cluster = require('node:cluster');
const os = require('node:os');

const { db } = require('./lib/db');
const { createPredictionCache } = require('./lib/cache');
const { createRateLimiter } = require('./lib/limiter');
const { compressionMiddleware, securityHeaders, requestLogger } = require('./lib/middleware');
const { dataSources } = require('./lib/sources');
const logger = require('./lib/logger');

const { createPredictRouter } = require('./routes/predict');
const { createAuthRouter } = require('./routes/auth');
const { createAssessmentsRouter } = require('./routes/assessments');
const { createAdminRouter } = require('./routes/admin');
const { createFeedbackRouter } = require('./routes/feedback');
const { createHealthRouter } = require('./routes/health');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

const { memoryCache, getCachedPrediction, setCachedPrediction } = createPredictionCache(db);

// Rate limits are stored in SQLite so they are shared across cluster workers.
const apiLimiter = createRateLimiter({
  db,
  name: 'api',
  windowMs: 60000,
  max: 2400,
  message: 'API rate limit exceeded. Please try again shortly.',
});
const authLimiter = createRateLimiter({
  db,
  name: 'auth',
  windowMs: 60000,
  max: 120,
  message: 'Too many authentication attempts. Please try again in a minute.',
});

app.use(compressionMiddleware);
app.use(requestLogger);
app.use(securityHeaders);
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', createPredictRouter({ getCachedPrediction, setCachedPrediction, apiLimiter }));
app.use('/api', createAuthRouter({ db, authLimiter }));
app.use('/api', createAssessmentsRouter({ db }));
app.use('/api', createAdminRouter({ db }));
app.use('/api', createFeedbackRouter({ db }));
app.use('/api', createHealthRouter({ memoryCache }));

app.use((req, res, next) => {
  if (req.path.startsWith('/api')) {
    return next();
  }

  return res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

function startServer(port = PORT) {
  const isClusterEnabled = process.env.CLUSTER_MODE === 'true' ||
    (process.env.NODE_ENV === 'production' && Number(process.env.WEB_CONCURRENCY) > 1);

  if (isClusterEnabled && cluster.isPrimary) {
    const numWorkers = Number(process.env.WEB_CONCURRENCY) || os.cpus().length || 2;
    console.log(`Primary cluster process ${process.pid} running. Forking ${numWorkers} workers...`);

    for (let i = 0; i < numWorkers; i++) {
      cluster.fork();
    }

    cluster.on('exit', (worker, code, signal) => {
      logger.warn('cluster_worker_exited', { pid: worker.process.pid, code, signal });
      cluster.fork();
    });

    return null;
  }

  const server = app.listen(port, () => {
    const workerInfo = cluster.worker ? ` [Worker ${cluster.worker.id}]` : '';
    console.log(`Toxicity screening app running at http://localhost:${port}${workerInfo}`);
  });

  const shutdown = () => {
    console.log('Received shutdown signal, closing server gracefully...');
    server.close(() => {
      try {
        db.close();
      } catch (_e) {}
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = { app, startServer, dataSources, memoryCache };
