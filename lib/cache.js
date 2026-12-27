// Two-Tier High-Performance Cache (In-Memory LRU + SQLite)
class MemoryLRUCache {
  constructor(maxSize = 10000, ttlMs = 24 * 60 * 60 * 1000) {
    this.maxSize = maxSize;
    this.ttlMs = ttlMs;
    this.cache = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  get(key) {
    const entry = this.cache.get(key);
    if (!entry) {
      this.misses++;
      return null;
    }
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      this.misses++;
      return null;
    }
    this.cache.delete(key);
    this.cache.set(key, entry);
    this.hits++;
    return entry.value;
  }

  set(key, value) {
    if (this.cache.size >= this.maxSize) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
    this.cache.set(key, {
      value,
      expiresAt: Date.now() + this.ttlMs,
    });
  }

  getStats() {
    return {
      size: this.cache.size,
      maxSize: this.maxSize,
      hits: this.hits,
      misses: this.misses,
      hitRate: (this.hits + this.misses) > 0 ? Number((this.hits / (this.hits + this.misses)).toFixed(3)) : 0,
    };
  }
}

const createPredictionCache = (
  db,
  { maxSize = 10000, memoryTtlMs = 24 * 60 * 60 * 1000, dbTtlMs = 7 * 24 * 60 * 60 * 1000 } = {},
) => {
  const memoryCache = new MemoryLRUCache(maxSize, memoryTtlMs);

  const getCachedPrediction = (queryKey) => {
    const memoryHit = memoryCache.get(queryKey);
    if (memoryHit) return memoryHit;

    try {
      const row = db.prepare('SELECT result_json, created_at FROM prediction_cache WHERE query_key = ?').get(queryKey);
      if (row) {
        const now = Date.now();
        if (now - row.created_at < dbTtlMs) {
          const parsed = JSON.parse(row.result_json);
          memoryCache.set(queryKey, parsed);
          return parsed;
        }
        db.prepare('DELETE FROM prediction_cache WHERE query_key = ?').run(queryKey);
      }
    } catch (_err) {
      // Graceful fallback if SQLite cache query fails
    }
    return null;
  };

  const setCachedPrediction = (queryKey, queryType, result) => {
    memoryCache.set(queryKey, result);
    try {
      db.prepare(`
        INSERT INTO prediction_cache (query_key, query_type, result_json, created_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(query_key) DO UPDATE SET
          result_json = excluded.result_json,
          created_at = excluded.created_at
      `).run(queryKey, queryType, JSON.stringify(result), Date.now());
    } catch (_err) {
      // Non-fatal if cache save encounters error
    }
  };

  return { memoryCache, getCachedPrediction, setCachedPrediction };
};

module.exports = { MemoryLRUCache, createPredictionCache };
