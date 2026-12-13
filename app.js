const express = require('express');
const path = require('path');
const crypto = require('node:crypto');
const cluster = require('node:cluster');
const os = require('node:os');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const { predictAdme, MODEL_NAME, MODEL_VERSION } = require('./adme.js');
const {
  predictMutagenicity,
  MODEL_NAME: MUTAGENICITY_MODEL_NAME,
  MODEL_VERSION: MUTAGENICITY_MODEL_VERSION,
} = require('./mutagenicity.js');
const {
  predictActivity,
  MODEL_NAME: ACTIVITY_MODEL_NAME,
  MODEL_VERSION: ACTIVITY_MODEL_VERSION,
} = require('./activity.js');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const dbPath = process.env.DB_PATH || path.join(__dirname, 'toxicity_app.db');
const db = new DatabaseSync(dbPath);

const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
const ROLES = new Set(['tester', 'reviewer', 'admin']);

if (process.env.NODE_ENV === 'production' && (!process.env.ADMIN_PASSWORD || ADMIN_PASSWORD === 'admin123')) {
  throw new Error('Set a unique ADMIN_PASSWORD before starting in production.');
}

const hashPassword = (password) => crypto.createHash('sha256').update(String(password)).digest('hex');

const createToken = (username) => crypto
  .createHash('sha256')
  .update(`${Date.now()}-${username}-${crypto.randomBytes(16).toString('hex')}`)
  .digest('hex');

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

    CREATE INDEX IF NOT EXISTS idx_prediction_cache_created ON prediction_cache(created_at);
    CREATE INDEX IF NOT EXISTS idx_assessments_user_id ON assessments(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_users_token ON users(token);
    CREATE INDEX IF NOT EXISTS idx_feedback_created_at ON feedback(created_at DESC);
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

const memoryCache = new MemoryLRUCache(10000, 24 * 60 * 60 * 1000);

const getCachedPrediction = (queryKey) => {
  const memoryHit = memoryCache.get(queryKey);
  if (memoryHit) return memoryHit;

  try {
    const row = db.prepare('SELECT result_json, created_at FROM prediction_cache WHERE query_key = ?').get(queryKey);
    if (row) {
      const now = Date.now();
      if (now - row.created_at < 7 * 24 * 60 * 60 * 1000) {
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

// Outbound External API Concurrency Control & Retry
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

const dataSources = [
  {
    name: 'PubChem',
    type: 'Compound registry',
    description: 'Chemical identifiers, structures, and property metadata.',
    reliability: 'High',
  },
  {
    name: 'ChEMBL',
    type: 'Bioactivity database',
    description: 'Compound activity and medicinal chemistry references.',
    reliability: 'High',
  },
  {
    name: 'EPA CompTox',
    type: 'Toxicology inventory',
    description: 'Chemical hazard, exposure, and toxicology context metadata.',
    reliability: 'High',
  },
];

const alertTerms = {
  nitroso: 'nitroso',
  azide: 'azide',
  epoxide: 'epoxide',
  quinone: 'quinone',
  aryl: 'aryl',
  benzene: 'benzene',
  halo: 'halo',
  chlor: 'chlor',
  fluoro: 'fluoro',
  bromo: 'bromo',
  nitro: 'nitro',
  sulfonyl: 'sulfonyl',
};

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

// Sliding Window Rate Limiter
const createRateLimiter = ({ windowMs = 60000, max = 1200, message = 'Too many requests, please try again later.' }) => {
  const hits = new Map();

  setInterval(() => {
    const now = Date.now();
    for (const [ip, data] of hits.entries()) {
      if (now > data.resetTime) {
        hits.delete(ip);
      }
    }
  }, windowMs).unref();

  return (req, res, next) => {
    if (process.env.RATE_LIMIT_DISABLED === 'true') {
      return next();
    }

    const ip = req.ip || req.socket.remoteAddress || 'unknown-client';
    const now = Date.now();
    let record = hits.get(ip);

    if (!record || now > record.resetTime) {
      record = { count: 1, resetTime: now + windowMs };
      hits.set(ip, record);
    } else {
      record.count++;
    }

    res.setHeader('X-RateLimit-Limit', max);
    res.setHeader('X-RateLimit-Remaining', Math.max(0, max - record.count));
    res.setHeader('X-RateLimit-Reset', Math.ceil(record.resetTime / 1000));

    if (record.count > max) {
      res.setHeader('Retry-After', Math.ceil((record.resetTime - now) / 1000));
      return res.status(429).json({ error: message });
    }

    next();
  };
};

const apiLimiter = createRateLimiter({ windowMs: 60000, max: 2400, message: 'API rate limit exceeded. Please try again shortly.' });
const authLimiter = createRateLimiter({ windowMs: 60000, max: 120, message: 'Too many authentication attempts. Please try again in a minute.' });

app.use(compressionMiddleware);
app.use(express.json({ limit: '10mb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

const fetchJson = async (url, options = {}, { timeoutMs = 20000 } = {}) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      ...options,
      headers: {
        Accept: 'application/json',
        ...(options.headers || {}),
      },
      signal: options.signal ?? controller.signal,
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Request failed for ${url}: ${response.status} ${text}`);
    }

    return response.json();
  } finally {
    clearTimeout(timer);
  }
};

const fetchWithRetry = async (url, options = {}, retries = 2) => {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await outboundLimiter.run(() => fetchJson(url, options));
    } catch (err) {
      const isRetryable = err.message && (
        err.message.includes('429') ||
        err.message.includes('503') ||
        err.message.includes('502') ||
        err.message.includes('fetch failed')
      );
      if (attempt < retries && isRetryable) {
        const backoff = (attempt + 1) * 350 + Math.random() * 200;
        await new Promise((res) => setTimeout(res, backoff));
        continue;
      }
      throw err;
    }
  }
};

const cleanQuery = (value = '') => String(value).trim();

const looksLikeSmiles = (value) => {
  const query = cleanQuery(value);
  return query.length >= 2
    && /[A-Za-z]/.test(query)
    && /[=#()\[\]\\/0-9]/.test(query)
    && !/\s/.test(query);
};

const looksLikeProtein = (value) => {
  const query = cleanQuery(value).toUpperCase();
  const validResidues = /^[ACDEFGHIKLMNPQRSTVWY]+$/;
  const hasResiduePattern = /[CDEFGHIKLMNPQRSTVWY]/.test(query);
  return query.length >= 8
    && query.length <= 4000
    && validResidues.test(query)
    && hasResiduePattern
    && (query.match(/[CDEFGHIKLMNPQRSTVWY]/g) || []).length >= 3;
};

const looksLikeDna = (value) => {
  const query = cleanQuery(value).toUpperCase();
  const validBases = /^[ACGTN]+$/;
  const hasSequencePattern = /[ACGT]/.test(query);
  return query.length >= 8
    && query.length <= 10000
    && validBases.test(query)
    && hasSequencePattern
    && (query.match(/[ACGT]/g) || []).length >= 4;
};

const detectSequenceType = (value, inputType = 'auto') => {
  const query = cleanQuery(value);

  if (inputType === 'protein') return 'protein';
  if (inputType === 'dna') return 'dna';
  if (!query) return 'compound';
  // Auto-detection only applies to conventionally uppercased sequences.
  // Protein sequences share the same letters as many lowercase drug names
  // (for example "warfarin"), so a lowercase word stays a compound. Users can
  // still force a lowercase sequence with the explicit protein/DNA input type.
  if (query !== query.toUpperCase()) return 'compound';
  if (looksLikeDna(query)) return 'dna';
  if (looksLikeProtein(query)) return 'protein';
  return 'compound';
};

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

const normalizeSource = (sourceName, details) => ({
  source: sourceName,
  status: 'available',
  ...details,
});

const safeNumber = (value) => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
};

const describeRisk = (score, label) => {
  if (score >= 75) {
    return `${label}: high priority review`;
  }
  if (score >= 55) {
    return `${label}: moderate priority review`;
  }
  return `${label}: low risk signal; confirm with assay`;
};

const getQualityBand = (score) => {
  if (score >= 85) return { label: 'High confidence', className: 'score-high' };
  if (score >= 60) return { label: 'Moderate confidence', className: 'score-medium' };
  return { label: 'Low confidence', className: 'score-low' };
};

async function queryPubChem(searchTerm, inputType = 'auto') {
  const lookupType = inputType === 'smiles' || (inputType === 'auto' && looksLikeSmiles(searchTerm)) ? 'smiles' : 'name';
  const url = `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/${lookupType}/${encodeURIComponent(searchTerm)}/property/MolecularFormula,MolecularWeight,CanonicalSMILES,InChIKey,XLogP,TPSA,HBondDonorCount,HBondAcceptorCount,RotatableBondCount,Complexity/JSON`;
  const data = await fetchWithRetry(url);
  const property = data?.PropertyTable?.Properties?.[0];

  if (!property) {
    return null;
  }

  return normalizeSource('PubChem', {
    cid: property.CID || null,
    formula: property.MolecularFormula || null,
    molecularWeight: safeNumber(property.MolecularWeight),
    xlogp: safeNumber(property.XLogP),
    tpsa: safeNumber(property.TPSA),
    hBondDonors: safeNumber(property.HBondDonorCount),
    hBondAcceptors: safeNumber(property.HBondAcceptorCount),
    rotatableBonds: safeNumber(property.RotatableBondCount),
    complexity: safeNumber(property.Complexity),
    smiles: property.CanonicalSMILES || property.ConnectivitySMILES || null,
    inchiKey: property.InChIKey || null,
    structureImage: property.CID
      ? `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/${property.CID}/PNG`
      : null,
    evidence: 'Structure and composition metadata retrieved from PubChem.',
  });
}

async function queryChEMBL(searchTerm) {
  const exactUrl = `https://www.ebi.ac.uk/chembl/api/data/molecule.json?pref_name__iexact=${encodeURIComponent(searchTerm)}&limit=5`;
  const exactData = await fetchWithRetry(exactUrl);
  let molecules = exactData?.molecules || [];

  if (!molecules.length) {
    const searchUrl = `https://www.ebi.ac.uk/chembl/api/data/molecule.json?search=${encodeURIComponent(searchTerm)}&limit=5`;
    const data = await fetchWithRetry(searchUrl);
    molecules = data?.molecules || [];
  }

  if (!molecules.length) {
    return null;
  }

  return normalizeSource('ChEMBL', {
    count: molecules.length,
    hits: molecules.slice(0, 5).map((molecule) => ({
      name: molecule.pref_name || molecule.molecule_chembl_id || 'Unnamed molecule',
      chemblId: molecule.molecule_chembl_id || null,
      smiles: molecule.molecule_structures?.canonical_smiles || null,
      maxPhase: molecule.max_phase || null,
    })),
    evidence: 'Bioactivity and medicinal chemistry candidate records from ChEMBL.',
  });
}

async function queryComptox(searchTerm) {
  const url = `https://comptox.epa.gov/dashboard-api/search?search=${encodeURIComponent(searchTerm)}&page=1&per_page=5`;
  const data = await fetchWithRetry(url);
  const results = data?.results || data?.data || data?.matches || [];

  if (!Array.isArray(results) || !results.length) {
    return null;
  }

  return normalizeSource('CompTox', {
    count: results.length,
    hits: results.slice(0, 5).map((item) => ({
      name: item.name || item.pref_name || item.synonym || 'Unknown compound',
      casrn: item.casrn || null,
      dtxsid: item.dtxsid || null,
    })),
    evidence: 'Hazard and toxicological inventory context from CompTox.',
  });
}

function inferRiskSignals(query, smiles = '', sourceCount = 0, sourceNames = []) {
  const haystack = `${query} ${smiles}`.toLowerCase();
  const triggered = Object.keys(alertTerms).filter((term) => haystack.includes(term));
  const sourceBoost = sourceCount * 10;

  const hazardTriage = Math.min(92, 30 + sourceBoost + triggered.length * 8 + (haystack.length > 20 ? 8 : 0));
  const passPost = Math.min(90, 36 + sourceBoost + triggered.length * 6 + (sourceNames.includes('ChEMBL') ? 8 : 0));
  const toxicity = Math.min(96, 32 + sourceBoost + triggered.length * 11 + (sourceNames.includes('CompTox') ? 10 : 0));
  const mutagenicity = Math.min(94, 28 + sourceBoost + triggered.length * 12 + (sourceNames.includes('CompTox') ? 8 : 0));
  const adme = Math.min(88, 40 + sourceBoost + (sourceNames.includes('ChEMBL') ? 8 : 0) + (haystack.length > 18 ? 6 : 0));

  const confidence = Math.min(100, 50 + sourceCount * 18 + triggered.length * 4);

  return {
    hazardTriage: Math.round(hazardTriage),
    passPost: Math.round(passPost),
    toxicity: Math.round(toxicity),
    mutagenicity: Math.round(mutagenicity),
    adme: Math.round(adme),
    confidence: Math.round(confidence),
    alerts: triggered,
  };
}

function inferSequenceSignals(query, type = 'protein') {
  const length = query.length;
  const gcContent = (query.match(/[GC]/gi) || []).length / Math.max(length, 1);
  const complexity = Math.min(1, gcContent + (length > 20 ? 0.2 : 0));

  const hazardTriage = Math.min(96, 35 + length * 0.8 + (type === 'dna' ? 12 : 8) + complexity * 20);
  const passPost = Math.min(90, 30 + length * 0.6 + (type === 'protein' ? 10 : 5) + complexity * 15);
  const toxicity = Math.min(96, 32 + length * 0.9 + (type === 'dna' ? 14 : 9) + complexity * 18);
  const mutagenicity = Math.min(96, 28 + length * 0.8 + (type === 'dna' ? 18 : 8) + complexity * 20);
  const adme = Math.min(90, 40 + length * 0.5 + (type === 'protein' ? 12 : 8) + complexity * 14);
  const confidence = Math.min(100, 52 + length * 0.7 + (type === 'dna' ? 9 : 7));

  return {
    hazardTriage: Math.round(hazardTriage),
    passPost: Math.round(passPost),
    toxicity: Math.round(toxicity),
    mutagenicity: Math.round(mutagenicity),
    adme: Math.round(adme),
    confidence: Math.round(confidence),
    alerts: [type === 'dna' ? 'DNA sequence' : 'Protein sequence'],
  };
}

function buildExpertSummary(query, sources, scores, type = 'compound') {
  const quality = getQualityBand(scores.confidence);
  const status = scores.toxicity >= 75 || scores.mutagenicity >= 75 ? 'Requires hazard review' : 'Candidate for further evaluation';

  const isSequence = type === 'protein' || type === 'dna';
  const[sequenceLabel] = isSequence ? [type === 'dna' ? 'DNA' : 'Protein'] : [''];

  return {
    query,
    type,
    status,
    sourceCount: sources.length,
    dataSummary: isSequence
      ? `${sequenceLabel} sequence analyzed with ToxiScreen biomolecule logic. No small-molecule database match was required for this interpretation.`
      : sources.length
        ? `Cross-referenced with ${sources.length} public chemistry sources and a confidence score of ${scores.confidence}/100.`
        : 'No high-confidence public match could be confirmed from the selected online sources.',
    quality,
    analysisProfiles: {
      passPost: isSequence
        ? {
            label: 'Sequence activity signal',
            method: 'Sequence length and composition heuristic; no structure-based activity model is applied to sequences.',
          }
        : {
            label: ACTIVITY_MODEL_NAME,
            method: `${ACTIVITY_MODEL_NAME} (${ACTIVITY_MODEL_VERSION}): broad PASS-style spectrum of 20 chemotype classes (anti-inflammatory, kinase, antimicrobial, antifungal, antimalarial, antidiabetic, cardiovascular, CNS/GPCR, antidepressant, opioid, antihistamine, antipsychotic, anticoagulant, antiulcer, cytotoxicity, antioxidant, endocrine, DNA interaction, nucleoside/antiviral, membrane/surfactant) scored from SMILES features and physicochemical modifiers. Not a PASS/POST replacement or a trained QSAR classifier.`,
          },
      adme: {
        label: MODEL_NAME,
        method: `${MODEL_NAME} (${MODEL_VERSION}): SwissADME-style physicochemical, lipophilicity, water-solubility, pharmacokinetic (GI, BBB, P-gp substrate/inhibitor, CYP1A2/2C19/2C9/2D6/3A4 inhibition and substrate calls, Caco-2 permeability, plasma-protein binding, renal clearance, half-life, log Kp), drug-likeness (Lipinski, Ghose, Veber, Egan, Muegge, bioavailability score) and medicinal-chemistry (PAINS/Brenk alerts, lead-likeness, synthetic accessibility) sections computed from PubChem descriptors and SMILES. Not an official SwissADME calculation.`,
      },
      toxicity: {
        label: 'ToxiScreen hazard triage',
        method: 'Structure/name alert screening and public toxicology context; not an official regulatory prediction.',
      },
      mutagenicity: isSequence
        ? {
            label: 'Mutagenicity signal triage',
            method: 'Sequence length and composition heuristic; no structure-based mutagenicity model is applied to sequences.',
          }
        : {
            label: MUTAGENICITY_MODEL_NAME,
            method: `${MUTAGENICITY_MODEL_NAME} (${MUTAGENICITY_MODEL_VERSION}): SMILES structural-alert toxicophores combined with physicochemical modifiers in a transparent logistic score. Decision-support only; not a trained QSAR classifier or an Ames assay.`,
          },
    },
    notes: isSequence
      ? [
          describeRisk(scores.hazardTriage, `${sequenceLabel} hazard triage`),
          describeRisk(scores.passPost, `${sequenceLabel} activity signal`),
          describeRisk(scores.toxicity, `${sequenceLabel} toxicity signal`),
          describeRisk(scores.mutagenicity, `${sequenceLabel} mutagenicity signal`),
          describeRisk(scores.adme, `${sequenceLabel} ADME signal`),
        ]
      : [
          describeRisk(scores.hazardTriage, 'Hazard triage'),
          describeRisk(scores.passPost, 'Activity model'),
          describeRisk(scores.toxicity, 'Toxicity'),
          describeRisk(scores.mutagenicity, 'Mutagenicity model risk'),
          describeRisk(scores.adme, 'ADME'),
        ],
  };
}

app.get('/api/data-sources', (_req, res) => {
  res.json({ dataSources });
});

app.post('/api/feedback', (req, res) => {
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

app.get('/api/admin/feedback', (req, res) => {
  const token = getTokenFromRequest(req);
  const user = getUserByToken(token);

  if (!user || !userCanReview(user)) {
    return res.status(403).json({ error: 'Reviewer access required.' });
  }

  const rows = db.prepare('SELECT * FROM feedback ORDER BY created_at DESC').all();
  return res.json({ feedback: rows });
});

app.get('/api/admin/assessments', (req, res) => {
  const token = getTokenFromRequest(req);
  const user = getUserByToken(token);

  if (!user || !userCanReview(user)) {
    return res.status(403).json({ error: 'Reviewer access required.' });
  }

  const rows = db.prepare('SELECT a.*, u.username FROM assessments a JOIN users u ON u.id = a.user_id ORDER BY a.created_at DESC').all();

  return res.json({
    assessments: rows.map((row) => ({
      id: row.id,
      query: row.query,
      username: row.username,
      scores: JSON.parse(row.scores),
      overview: JSON.parse(row.overview),
      status: row.status || 'pending',
      reviewerNote: row.reviewer_note || '',
      createdAt: row.created_at,
    })),
  });
});

app.get('/api/admin/export/csv', (req, res) => {
  const token = getTokenFromRequest(req);
  const user = getUserByToken(token);

  if (!user || !userIsAdmin(user)) {
    return res.status(403).json({ error: 'Admin access required.' });
  }

  const rows = db.prepare('SELECT a.*, u.username FROM assessments a JOIN users u ON u.id = a.user_id ORDER BY a.created_at DESC').all();

  const csvRows = [
    ['id', 'username', 'query', 'status', 'confidence', 'toxicity', 'mutagenicity', 'adme', 'reviewer_note'],
    ...rows.map((row) => {
      const scores = JSON.parse(row.scores || '{}');
      return [
        row.id,
        row.username,
        row.query,
        row.status || 'pending',
        scores.confidence || '',
        scores.toxicity || '',
        scores.mutagenicity || '',
        scores.adme || '',
        row.reviewer_note || '',
      ];
    }),
  ];

  const csv = csvRows
    .map((line) => line.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(','))
    .join('\n');

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="toxicity-assessments.csv"');
  return res.send(csv);
});

app.get('/api/admin/users', (req, res) => {
  const user = getUserByToken(getTokenFromRequest(req));

  if (!user || !userIsAdmin(user)) {
    return res.status(403).json({ error: 'Admin access required.' });
  }

  const users = db.prepare('SELECT id, username, role, created_at FROM users ORDER BY created_at DESC').all();
  return res.json({ users: users.map((item) => ({
    id: item.id,
    username: item.username,
    role: normalizedRole(item.role),
    createdAt: item.created_at,
  })) });
});

app.patch('/api/admin/users/:id/role', (req, res) => {
  const user = getUserByToken(getTokenFromRequest(req));

  if (!user || !userIsAdmin(user)) {
    return res.status(403).json({ error: 'Admin access required.' });
  }

  const role = cleanQuery(req.body?.role || '');
  const userId = Number(req.params?.id);

  if (!ROLES.has(role) || !Number.isInteger(userId)) {
    return res.status(400).json({ error: 'Role must be tester, reviewer, or admin and ID must be valid.' });
  }

  const target = db.prepare('SELECT id, username FROM users WHERE id = ?').get(userId);
  if (!target) {
    return res.status(404).json({ error: 'User not found.' });
  }

  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, userId);
  return res.json({ user: { id: target.id, username: target.username, role } });
});

app.post('/api/register', (req, res) => {
  const username = cleanQuery(req.body?.username || '');
  const password = String(req.body?.password || '');

  if (!username || username.length < 3) {
    return res.status(400).json({ error: 'Username must be at least 3 characters long.' });
  }

  if (!password || password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
  }

  const existingUser = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (existingUser) {
    return res.status(409).json({ error: 'Username is already taken.' });
  }

  const token = createToken(username);
  const insert = db.prepare('INSERT INTO users (username, password_hash, token, created_at) VALUES (?, ?, ?, ?)');
  const result = insert.run(username, hashPassword(password), token, new Date().toISOString());

  return res.status(201).json({
    user: {
      id: result.lastInsertRowid,
      username,
      role: 'tester',
    },
    token,
  });
});

app.post('/api/login', (req, res) => {
  const username = cleanQuery(req.body?.username || '');
  const password = String(req.body?.password || '');

  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required.' });
  }

  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || user.password_hash !== hashPassword(password)) {
    return res.status(401).json({ error: 'Invalid credentials.' });
  }

  return res.json({
    user: {
      id: user.id,
      username: user.username,
      role: normalizedRole(user.role),
    },
    token: user.token,
  });
});

app.post('/api/assessments', (req, res) => {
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

app.get('/api/assessments', (req, res) => {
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

app.post('/api/assessments/:id/review', (req, res) => {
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

async function resolvePrediction(rawQuery, inputType = 'auto') {
  const query = cleanQuery(rawQuery || '');
  if (!query || query.length < 2) {
    throw new Error('Please provide a valid compound, protein, or DNA sequence.');
  }

  const validTypes = ['auto', 'name', 'smiles', 'protein', 'dna'];
  if (!validTypes.includes(inputType)) {
    throw new Error('Input type must be auto, name, smiles, protein, or dna.');
  }

  // Bump the schema version whenever the result shape or models change so
  // predictions cached by older deployments are not replayed.
  const cacheKey = `v7:${MODEL_VERSION}:${MUTAGENICITY_MODEL_VERSION}:${ACTIVITY_MODEL_VERSION}:${inputType}:${query.toLowerCase()}`;
  const cached = getCachedPrediction(cacheKey);
  if (cached) {
    return { ...cached, cached: true };
  }

  const sequenceType = detectSequenceType(query, inputType);

  if (sequenceType === 'protein' || sequenceType === 'dna') {
    const riskSignals = inferSequenceSignals(query, sequenceType);
    const overview = buildExpertSummary(query, [], riskSignals, sequenceType);
    const result = {
      query,
      type: sequenceType,
      overview,
      sources: [],
      scores: riskSignals,
      adme: null,
      mutagenicity: null,
      activity: null,
      dataSources,
      limitations: 'These are preliminary biomolecule screening signals generated by ToxiScreen logic and are not a substitute for validated assay or regulatory interpretation.',
    };
    setCachedPrediction(cacheKey, sequenceType, result);
    return result;
  }

  const [pubChemResult, chEMBLResult, compToxResult] = await Promise.allSettled([
    queryPubChem(query, inputType),
    queryChEMBL(query),
    queryComptox(query),
  ]);

  const sources = [
    pubChemResult.status === 'fulfilled' ? pubChemResult.value : null,
    chEMBLResult.status === 'fulfilled' ? chEMBLResult.value : null,
    compToxResult.status === 'fulfilled' ? compToxResult.value : null,
  ].filter(Boolean);

  const sourceNames = sources.map((source) => source.source);
  const primarySource = sources[0] || {
    source: 'Fallback',
    formula: null,
    molecularWeight: null,
    smiles: null,
    evidence: 'No direct match was confirmed in the primary online sources.',
  };

  const riskSignals = inferRiskSignals(query, primarySource.smiles || '', sources.length, sourceNames);
  const adme = predictAdme(primarySource);
  const mutagenicity = predictMutagenicity(primarySource);
  const activity = predictActivity(primarySource);

  // Replace the source-count heuristic with the real ADME model score when
  // structure descriptors are available.
  if (adme.coverage > 0) {
    riskSignals.adme = adme.score;
  }

  // Replace the query-term activity heuristic with the structure-based
  // activity model when a SMILES is available. Without a structure the model
  // cannot match chemotypes, so the heuristic is left in place.
  if (activity.descriptors.smiles) {
    riskSignals.passPost = activity.score;
  }

  // Replace the alert-term heuristic with the structural mutagenicity model
  // when a structure (SMILES) is available. Without a structure the model
  // cannot evaluate toxicophores, so the heuristic is left in place.
  if (mutagenicity.descriptors.smiles) {
    riskSignals.mutagenicity = mutagenicity.score;
  }

  const overview = buildExpertSummary(query, sources, riskSignals, 'compound');

  const result = {
    query,
    type: 'compound',
    overview,
    sources,
    scores: riskSignals,
    adme,
    mutagenicity,
    activity,
    dataSources,
    limitations: `Hazard values are ToxiScreen heuristics. Activity predictions come from the ${ACTIVITY_MODEL_NAME} (${ACTIVITY_MODEL_VERSION}), ADME from the ${MODEL_NAME} (${MODEL_VERSION}), and mutagenicity risk from the ToxiScreen Mutagenicity model v1; all three are transparent decision-support models, not assay results. The ADME report is SwissADME-style but is not an official SwissADME calculation; iLOGP, WLOGP and SILICOS-IT are not reproduced, while MLOGP and Ali log S are ToxiScreen implementations of published equations. Renal clearance and half-life are low-confidence structure-only heuristics. All findings require experimental confirmation.`,
  };

  setCachedPrediction(cacheKey, 'compound', result);
  return result;
}

app.post('/api/predict', apiLimiter, async (req, res) => {
  const query = cleanQuery(req.body?.query || '');
  const inputType = cleanQuery(req.body?.inputType || 'auto');

  try {
    const result = await resolvePrediction(query, inputType);
    return res.json(result);
  } catch (error) {
    if (error.message.includes('valid compound') || error.message.includes('Input type')) {
      return res.status(400).json({ error: error.message });
    }
    console.error('Prediction error:', error);
    return res.status(500).json({
      error: 'The external database lookup failed or the compound could not be resolved. Please validate the input and try again.',
    });
  }
});

app.post('/api/adme', apiLimiter, async (req, res) => {
  const body = req.body || {};
  const properties = body.properties && typeof body.properties === 'object' ? body.properties : body;
  const descriptorKeys = ['molecularWeight', 'xlogp', 'xLogP', 'tpsa', 'hBondDonors', 'hBondAcceptors', 'rotatableBonds', 'smiles'];
  const hasDescriptors = descriptorKeys.some((key) => {
    const value = properties[key];
    return value !== undefined && value !== null && value !== '';
  });

  try {
    if (hasDescriptors) {
      return res.json({ model: MODEL_NAME, version: MODEL_VERSION, adme: predictAdme(properties) });
    }

    const query = cleanQuery(body.query || '');
    if (!query) {
      return res.status(400).json({
        error: 'Provide structure descriptors (molecularWeight, xlogp, tpsa, ...) or a query to resolve through PubChem.',
      });
    }

    const source = await queryPubChem(query, body.inputType === 'smiles' ? 'smiles' : 'name');
    if (!source) {
      return res.status(404).json({ error: 'No PubChem structure record was found for that query.' });
    }

    return res.json({
      model: MODEL_NAME,
      version: MODEL_VERSION,
      query,
      source: 'PubChem',
      adme: predictAdme(source),
    });
  } catch (error) {
    console.error('ADME model error:', error);
    return res.status(502).json({ error: 'Could not resolve descriptors for the ADME model. Please try again.' });
  }
});

app.post('/api/mutagenicity', apiLimiter, async (req, res) => {
  const body = req.body || {};
  const properties = body.properties && typeof body.properties === 'object' ? body.properties : body;
  const descriptorKeys = ['molecularWeight', 'xlogp', 'xLogP', 'tpsa', 'hBondDonors', 'hBondAcceptors', 'rotatableBonds', 'smiles'];
  const hasDescriptors = descriptorKeys.some((key) => {
    const value = properties[key];
    return value !== undefined && value !== null && value !== '';
  });

  try {
    if (hasDescriptors) {
      return res.json({
        model: MUTAGENICITY_MODEL_NAME,
        version: MUTAGENICITY_MODEL_VERSION,
        mutagenicity: predictMutagenicity(properties),
      });
    }

    const query = cleanQuery(body.query || '');
    if (!query) {
      return res.status(400).json({
        error: 'Provide structure descriptors (smiles, molecularWeight, xlogp, ...) or a query to resolve through PubChem.',
      });
    }

    const source = await queryPubChem(query, body.inputType === 'smiles' ? 'smiles' : 'name');
    if (!source) {
      return res.status(404).json({ error: 'No PubChem structure record was found for that query.' });
    }

    return res.json({
      model: MUTAGENICITY_MODEL_NAME,
      version: MUTAGENICITY_MODEL_VERSION,
      query,
      source: 'PubChem',
      mutagenicity: predictMutagenicity(source),
    });
  } catch (error) {
    console.error('Mutagenicity model error:', error);
    return res.status(502).json({ error: 'Could not resolve descriptors for the mutagenicity model. Please try again.' });
  }
});

app.post('/api/activity', apiLimiter, async (req, res) => {
  const body = req.body || {};
  const properties = body.properties && typeof body.properties === 'object' ? body.properties : body;
  const descriptorKeys = ['molecularWeight', 'xlogp', 'xLogP', 'tpsa', 'hBondDonors', 'hBondAcceptors', 'rotatableBonds', 'smiles'];
  const hasDescriptors = descriptorKeys.some((key) => {
    const value = properties[key];
    return value !== undefined && value !== null && value !== '';
  });

  try {
    if (hasDescriptors) {
      return res.json({
        model: ACTIVITY_MODEL_NAME,
        version: ACTIVITY_MODEL_VERSION,
        activity: predictActivity(properties),
      });
    }

    const query = cleanQuery(body.query || '');
    if (!query) {
      return res.status(400).json({
        error: 'Provide structure descriptors (smiles, molecularWeight, xlogp, ...) or a query to resolve through PubChem.',
      });
    }

    const source = await queryPubChem(query, body.inputType === 'smiles' ? 'smiles' : 'name');
    if (!source) {
      return res.status(404).json({ error: 'No PubChem structure record was found for that query.' });
    }

    return res.json({
      model: ACTIVITY_MODEL_NAME,
      version: ACTIVITY_MODEL_VERSION,
      query,
      source: 'PubChem',
      activity: predictActivity(source),
    });
  } catch (error) {
    console.error('Activity model error:', error);
    return res.status(502).json({ error: 'Could not resolve descriptors for the activity model. Please try again.' });
  }
});

app.post('/api/predict/batch', apiLimiter, async (req, res) => {
  const queries = req.body?.queries;
  const inputType = cleanQuery(req.body?.inputType || 'auto');

  if (!Array.isArray(queries) || queries.length === 0) {
    return res.status(400).json({ error: 'Please provide an array of queries in the queries field.' });
  }

  if (queries.length > 250) {
    return res.status(400).json({ error: 'Maximum 250 queries allowed per batch request.' });
  }

  const results = new Array(queries.length);
  const concurrency = 12;
  let cursor = 0;

  const worker = async () => {
    while (cursor < queries.length) {
      const index = cursor++;
      const itemQuery = cleanQuery(queries[index] || '');
      if (!itemQuery || itemQuery.length < 2) {
        results[index] = { query: itemQuery, success: false, error: 'Query too short or empty' };
        continue;
      }
      try {
        const prediction = await resolvePrediction(itemQuery, inputType);
        results[index] = { query: itemQuery, success: true, data: prediction };
      } catch (err) {
        results[index] = { query: itemQuery, success: false, error: err.message || 'Lookup failed' };
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, queries.length) }, () => worker()));

  return res.json({
    total: queries.length,
    inputType,
    results,
  });
});

app.get('/api/health', (_req, res) => {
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
      console.warn(`Worker ${worker.process.pid} exited (${signal || code}). Spawning replacement...`);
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
