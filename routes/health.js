const express = require('express');
const cluster = require('node:cluster');
const { dataSources } = require('../lib/sources');

const createHealthRouter = ({ memoryCache }) => {
  const router = express.Router();

  router.get('/health', (_req, res) => {
    const mem = process.memoryUsage();
    res.json({
      ok: true,
      service: 'toxicity-screening-app',
      version: '2.0.0',
      uptime: Math.round(process.uptime()),
      sources: dataSources.length,
      cache: memoryCache.getStats(),
      memory: {
        heapUsedMb: Math.round(mem.heapUsed / 1024 / 1024),
        rssMb: Math.round(mem.rss / 1024 / 1024),
      },
      cluster: {
        workerId: cluster.worker ? cluster.worker.id : null,
        isPrimary: cluster.isPrimary,
      },
    });
  });

  return router;
};

module.exports = { createHealthRouter };
