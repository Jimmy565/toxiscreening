const test = require('node:test');
const assert = require('node:assert/strict');

// Keep API tests independent from the persisted shared rate-limit store;
// rate limiting itself is covered by tests/limiter.test.js.
process.env.RATE_LIMIT_DISABLED = 'true';
const { app } = require('../app.js');

const request = async (path, payload, method) => {
  const server = app.listen(0);
  const { port } = await new Promise((resolve) => server.once('listening', () => resolve(server.address())));

  try {
    const http = require('http');
    const body = JSON.stringify(payload || null);

    const response = await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: 'localhost',
        port,
        path,
        method: method || (payload ? 'POST' : 'GET'),
        headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {},
      }, (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      });

      req.on('error', reject);
      if (payload) {
        req.write(body);
      }
      req.end();
    });

    return response;
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
};

test('ToxiScreen health check responds successfully', async () => {
  const response = await request('/api/health');
  assert.equal(response.status, 200);
  assert.match(response.body, /"ok":true/);
});

test('ToxiScreen health check includes the required security headers', async () => {
  const response = await request('/api/health');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['x-frame-options'], 'DENY');
});

test('ToxiScreen rejects empty compound submissions', async () => {
  const response = await request('/api/predict', { query: '' });
  assert.equal(response.status, 400);
  assert.match(response.body, /Please provide a valid compound/);
});

test('ToxiScreen keeps normal compound names as compounds when auto-detecting', async () => {
  const response = await request('/api/predict', { query: 'aspirin', inputType: 'auto' });
  assert.equal(response.status, 200);
  assert.match(response.body, /"query":"aspirin"/);
  assert.match(response.body, /"type":"compound"/);
  const data = JSON.parse(response.body);
  assert.equal(data.activity.model, 'ToxiScreen Activity model v2');
  assert.ok(Array.isArray(data.activity.profiles) && data.activity.profiles.length === 20);
  assert.equal(data.activity.classCount, 20);
  assert.ok(Number.isFinite(data.adme.lipophilicity.ilogp), 'cached predictions must not replay N/A lipophilicity models');
  assert.ok(Number.isFinite(data.adme.lipophilicity.wlogp));
  assert.ok(Number.isFinite(data.adme.lipophilicity.silicosIt));
  const pubChem = data.sources.find((source) => source.source === 'PubChem');
  assert.ok(pubChem.ld50 && Array.isArray(pubChem.ld50.values), 'PubChem source should include reported LD50 values');
  assert.ok(pubChem.ld50.values.some((entry) => entry.species === 'Rat' && entry.route === 'Oral' && Number.isFinite(entry.mgPerKg)));
});

test('ToxiScreen does not mistake lowercase drug names for protein sequences', async () => {
  const response = await request('/api/predict', { query: 'warfarin', inputType: 'auto' });
  assert.equal(response.status, 200);
  const data = JSON.parse(response.body);
  assert.equal(data.type, 'compound');
  assert.equal(data.query, 'warfarin');
  assert.ok(data.activity, 'compound results should include the activity model');
});

test('ToxiScreen accepts protein sequence inputs', async () => {
  const response = await request('/api/predict', { query: 'MKTAYIAKQRQEL', inputType: 'protein' });
  assert.equal(response.status, 200);
  assert.match(response.body, /"query":"MKTAYIAKQRQEL"/);
  assert.match(response.body, /"type":"protein"/);
});

test('ToxiScreen accepts DNA sequence inputs', async () => {
  const response = await request('/api/predict', { query: 'ATGCGTACGTAGCTAGCTAG', inputType: 'dna' });
  assert.equal(response.status, 200);
  assert.match(response.body, /"query":"ATGCGTACGTAGCTAGCTAG"/);
  assert.match(response.body, /"type":"dna"/);
});

test('ToxiScreen stores structured tester feedback', async () => {
  const response = await request('/api/feedback', {
    category: 'ux',
    severity: 'medium',
    compound: 'aspirin',
    device: 'test browser',
    expected: 'Results should be easy to read.',
    actual: 'The result card is crowded.',
  });
  assert.equal(response.status, 201);
  assert.match(response.body, /"category":"ux"/);
});

test('ToxiScreen creates a tester account', async () => {
  const username = `demo_user_${Date.now()}`;
  const response = await request('/api/register', { username, password: 'demo123' });
  assert.equal(response.status, 201);
  const payload = JSON.parse(response.body);
  assert.equal(payload.user.username, username);
  assert.equal(payload.user.role, 'tester');
  assert.ok(payload.token);
});

test('ToxiScreen returns saved assessment history for the user', async () => {
  const username = `history_user_${Date.now()}`;
  const registerResponse = await request('/api/register', { username, password: 'demo123' });
  const token = JSON.parse(registerResponse.body).token;

  await request('/api/assessments', {
    token,
    query: 'acetaminophen',
    scores: { hazardTriage: 30, passPost: 40, toxicity: 50, mutagenicity: 45, adme: 60, confidence: 70 },
    overview: { status: 'Candidate for further evaluation' }
  });

  const historyResponse = await request(`/api/assessments?token=${encodeURIComponent(token)}`);
  assert.equal(historyResponse.status, 200);
  const history = JSON.parse(historyResponse.body);
  assert.ok(Array.isArray(history.assessments));
  assert.ok(history.assessments.length >= 1);
});

test('ToxiScreen updates assessment review status and note', async () => {
  const username = `review_user_${Date.now()}`;
  const registerResponse = await request('/api/register', { username, password: 'demo123' });
  const token = JSON.parse(registerResponse.body).token;

  const created = await request('/api/assessments', {
    token,
    query: 'benzene',
    scores: { hazardTriage: 80, passPost: 60, toxicity: 90, mutagenicity: 88, adme: 70, confidence: 82 },
    overview: { status: 'Requires hazard review' }
  });

  const assessmentId = JSON.parse(created.body).assessment.id;
  const reviewResponse = await request(`/api/assessments/${assessmentId}/review`, {
    token,
    status: 'approved',
    reviewerNote: 'Accepted after manual review.'
  });

  assert.equal(reviewResponse.status, 200);
  const reviewPayload = JSON.parse(reviewResponse.body);
  assert.equal(reviewPayload.assessment.status, 'approved');
  assert.match(reviewPayload.assessment.reviewerNote, /manual review/);
});

test('ToxiScreen lists assessments and exports CSV for admins', async () => {
  const adminLogin = await request('/api/login', { username: 'admin', password: 'admin123' });
  const adminToken = JSON.parse(adminLogin.body).token;

  await request('/api/admin/assessments?token=' + encodeURIComponent(adminToken));
  const feedbackResponse = await request('/api/admin/feedback?token=' + encodeURIComponent(adminToken));
  const exportResponse = await request(`/api/admin/export/csv?token=${encodeURIComponent(adminToken)}`);

  assert.equal(feedbackResponse.status, 200);
  assert.match(feedbackResponse.body, /"feedback"/);
  assert.equal(exportResponse.status, 200);
  assert.match(exportResponse.body, /query/i);
});

test('ToxiScreen assigns the reviewer role to a user', async () => {
  const adminLogin = await request('/api/login', { username: 'admin', password: 'admin123' });
  const adminToken = JSON.parse(adminLogin.body).token;
  const username = `role_user_${Date.now()}`;
  const registered = await request('/api/register', { username, password: 'demo123' });
  const userId = JSON.parse(registered.body).user.id;

  const response = await request(`/api/admin/users/${userId}/role`, {
    token: adminToken,
    role: 'reviewer',
  }, 'PATCH');

  assert.equal(response.status, 200);
  assert.equal(JSON.parse(response.body).user.role, 'reviewer');
});

test('ToxiScreen health check returns enhanced metrics for massive usage monitoring', async () => {
  const response = await request('/api/health');
  assert.equal(response.status, 200);
  const data = JSON.parse(response.body);
  assert.equal(data.ok, true);
  assert.equal(data.version, '2.0.0');
  assert.ok(data.cache);
  assert.ok(data.memory);
  assert.ok(typeof data.uptime === 'number');
});

test('ToxiScreen handles high-throughput batch prediction endpoint', async () => {
  const response = await request('/api/predict/batch', {
    queries: ['MKTAYIAKQRQEL', 'ATGCGTACGTAGCTAGCTAG'],
    inputType: 'auto',
  });
  assert.equal(response.status, 200);
  const data = JSON.parse(response.body);
  assert.equal(data.total, 2);
  assert.equal(data.results.length, 2);
  assert.equal(data.results[0].success, true);
  assert.equal(data.results[0].data.type, 'protein');
  assert.equal(data.results[1].success, true);
  assert.equal(data.results[1].data.type, 'dna');
});

test('ToxiScreen returns cached result on subsequent queries', async () => {
  const query = 'MKTAYIAKQRQEL';
  const first = await request('/api/predict', { query, inputType: 'protein' });
  assert.equal(first.status, 200);

  const second = await request('/api/predict', { query, inputType: 'protein' });
  assert.equal(second.status, 200);
  const data = JSON.parse(second.body);
  assert.equal(data.cached, true);
});

test('ToxiScreen ADME endpoint predicts from submitted descriptors', async () => {
  const response = await request('/api/adme', {
    molecularWeight: 180.16,
    xlogp: 1.2,
    tpsa: 63.6,
    hBondDonors: 1,
    hBondAcceptors: 4,
    rotatableBonds: 3,
    smiles: 'CC(=O)OC1=CC=CC=C1C(=O)O',
  });

  assert.equal(response.status, 200);
  const data = JSON.parse(response.body);
  assert.equal(data.model, 'ToxiScreen ADME model v4');
  assert.equal(data.version, '4.0');
  assert.equal(data.adme.coverage, 6);
  assert.equal(data.adme.giAbsorption, 'High');
  assert.equal(data.adme.waterSolubility.esol.model, 'ESOL (Delaney 2004)');
  assert.equal(data.adme.pharmacokinetics.cypIsoforms.length, 5);
  assert.equal(data.adme.pharmacokinetics.cypSubstrates.length, 5);
  assert.ok(Number.isFinite(data.adme.pharmacokinetics.caco2.papp));
  assert.ok(Number.isFinite(data.adme.pharmacokinetics.proteinBinding.percentBound));
  assert.ok(Number.isFinite(data.adme.pharmacokinetics.renalClearance.mLPerMin));
  assert.ok(Number.isFinite(data.adme.pharmacokinetics.halfLife.hours));
  assert.equal(data.adme.drugLikeness.lipinski.passes, true);
  assert.ok(Number.isFinite(data.adme.medicinalChemistry.syntheticAccessibility.score));
  assert.ok(typeof data.adme.score === 'number');
});

test('ToxiScreen ADME endpoint rejects requests without descriptors or query', async () => {
  const response = await request('/api/adme', {});
  assert.equal(response.status, 400);
  assert.match(response.body, /descriptors|query/i);
});

test('ToxiScreen mutagenicity endpoint flags a structural alert', async () => {
  const response = await request('/api/mutagenicity', {
    smiles: 'O=[N+]([O-])c1ccccc1',
    molecularWeight: 123.11,
    xlogp: 1.85,
    tpsa: 45.8,
  });

  assert.equal(response.status, 200);
  const data = JSON.parse(response.body);
  assert.equal(data.model, 'ToxiScreen Mutagenicity model v1');
  assert.equal(data.mutagenicity.classification, 'Positive');
  assert.ok(data.mutagenicity.alerts.some((alert) => alert.id === 'nitro'));
});

test('ToxiScreen mutagenicity endpoint rejects requests without descriptors or query', async () => {
  const response = await request('/api/mutagenicity', {});
  assert.equal(response.status, 400);
  assert.match(response.body, /descriptors|query/i);
});

test('ToxiScreen activity endpoint predicts chemotype classes', async () => {
  const response = await request('/api/activity', {
    smiles: 'c1ccc2nc3ccccc3cc2c1',
    molecularWeight: 179.22,
    xlogp: 3.4,
    tpsa: 12.9,
  });

  assert.equal(response.status, 200);
  const data = JSON.parse(response.body);
  assert.equal(data.model, 'ToxiScreen Activity model v2');
  assert.equal(data.activity.profiles[0].id, 'dna-interaction');
  assert.equal(data.activity.classification, 'High');
  assert.equal(data.activity.classCount, 20);
});

test('ToxiScreen activity endpoint rejects requests without descriptors or query', async () => {
  const response = await request('/api/activity', {});
  assert.equal(response.status, 400);
  assert.match(response.body, /descriptors|query/i);
});

test('ToxiScreen sends extended security headers and a request id', async () => {
  const response = await request('/api/health');
  assert.equal(response.status, 200);
  const csp = response.headers['content-security-policy'] || '';
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(response.headers['strict-transport-security'] || '', /max-age=/);
  assert.match(response.headers['permissions-policy'] || '', /camera=\(\)/);
  assert.equal(response.headers['cross-origin-opener-policy'], 'same-origin');
  assert.equal(response.headers['referrer-policy'], 'no-referrer');
  assert.ok(response.headers['x-request-id'], 'responses should include a request id');
});

test('ToxiScreen requires authentication for assessment endpoints', async () => {
  const history = await request('/api/assessments');
  assert.equal(history.status, 401);

  const create = await request('/api/assessments', { query: 'benzene' });
  assert.equal(create.status, 401);
});

test('ToxiScreen blocks testers from admin and reviewer endpoints', async () => {
  const username = `tester_authz_${Date.now()}`;
  const registered = await request('/api/register', { username, password: 'demo123' });
  const token = JSON.parse(registered.body).token;
  const userId = JSON.parse(registered.body).user.id;

  const forbiddenPaths = [
    `/api/admin/users?token=${encodeURIComponent(token)}`,
    `/api/admin/assessments?token=${encodeURIComponent(token)}`,
    `/api/admin/feedback?token=${encodeURIComponent(token)}`,
    `/api/admin/export/csv?token=${encodeURIComponent(token)}`,
  ];

  for (const path of forbiddenPaths) {
    const response = await request(path);
    assert.equal(response.status, 403, `${path} should be forbidden for testers`);
  }

  const adminLogin = await request('/api/login', { username: 'admin', password: 'admin123' });
  const adminToken = JSON.parse(adminLogin.body).token;

  const badRole = await request(`/api/admin/users/${userId}/role`, { token: adminToken, role: 'superuser' }, 'PATCH');
  assert.equal(badRole.status, 400);
  assert.match(badRole.body, /Role must be tester, reviewer, or admin/);

  const missingUser = await request('/api/admin/users/999999999/role', { token: adminToken, role: 'reviewer' }, 'PATCH');
  assert.equal(missingUser.status, 404);
});

test('ToxiScreen reviewers can review but cannot manage users', async () => {
  const adminLogin = await request('/api/login', { username: 'admin', password: 'admin123' });
  const adminToken = JSON.parse(adminLogin.body).token;

  const username = `reviewer_authz_${Date.now()}`;
  const registered = await request('/api/register', { username, password: 'demo123' });
  const reviewerToken = JSON.parse(registered.body).token;
  const userId = JSON.parse(registered.body).user.id;

  const promote = await request(`/api/admin/users/${userId}/role`, { token: adminToken, role: 'reviewer' }, 'PATCH');
  assert.equal(promote.status, 200);

  const list = await request(`/api/admin/assessments?token=${encodeURIComponent(reviewerToken)}`);
  assert.equal(list.status, 200);

  const users = await request(`/api/admin/users?token=${encodeURIComponent(reviewerToken)}`);
  assert.equal(users.status, 403);

  const csv = await request(`/api/admin/export/csv?token=${encodeURIComponent(reviewerToken)}`);
  assert.equal(csv.status, 403);
});

test('ToxiScreen prevents testers from reviewing another user assessment', async () => {
  const owner = await request('/api/register', { username: `owner_${Date.now()}`, password: 'demo123' });
  const ownerToken = JSON.parse(owner.body).token;

  const created = await request('/api/assessments', {
    token: ownerToken,
    query: 'benzene',
    scores: { toxicity: 90 },
    overview: { status: 'Requires hazard review' },
  });
  const assessmentId = JSON.parse(created.body).assessment.id;

  const other = await request('/api/register', { username: `other_${Date.now()}`, password: 'demo123' });
  const otherToken = JSON.parse(other.body).token;

  const response = await request(`/api/assessments/${assessmentId}/review`, {
    token: otherToken,
    status: 'approved',
    reviewerNote: 'should not work',
  });
  assert.equal(response.status, 404);
});

test('ToxiScreen rejects invalid credentials and duplicate usernames', async () => {
  const username = `dup_user_${Date.now()}`;
  const first = await request('/api/register', { username, password: 'demo123' });
  assert.equal(first.status, 201);

  const duplicate = await request('/api/register', { username, password: 'demo123' });
  assert.equal(duplicate.status, 409);

  const badLogin = await request('/api/login', { username, password: 'wrong-password' });
  assert.equal(badLogin.status, 401);

  const missing = await request('/api/login', { username: '' });
  assert.equal(missing.status, 400);
});

test('ToxiScreen batch endpoint validates input', async () => {
  const missing = await request('/api/predict/batch', {});
  assert.equal(missing.status, 400);
  assert.match(missing.body, /array of queries/i);

  const empty = await request('/api/predict/batch', { queries: [] });
  assert.equal(empty.status, 400);

  const tooMany = await request('/api/predict/batch', {
    queries: Array.from({ length: 251 }, (_, index) => `query_${index}`),
  });
  assert.equal(tooMany.status, 400);
  assert.match(tooMany.body, /Maximum 250/i);
});

test('ToxiScreen batch endpoint reports per-item errors without failing the batch', async () => {
  const response = await request('/api/predict/batch', {
    queries: ['', 'x', 'MKTAYIAKQRQEL'],
    inputType: 'auto',
  });
  assert.equal(response.status, 200);

  const data = JSON.parse(response.body);
  assert.equal(data.total, 3);
  assert.equal(data.results[0].success, false);
  assert.match(data.results[0].error, /too short or empty/i);
  assert.equal(data.results[1].success, false);
  assert.match(data.results[1].error, /too short or empty/i);
  assert.equal(data.results[2].success, true);
  assert.equal(data.results[2].data.type, 'protein');
});

test('ToxiScreen batch endpoint captures invalid input types per item', async () => {
  const response = await request('/api/predict/batch', {
    queries: ['MKTAYIAKQRQEL'],
    inputType: 'unknown',
  });
  assert.equal(response.status, 200);

  const data = JSON.parse(response.body);
  assert.equal(data.results[0].success, false);
  assert.match(data.results[0].error, /Input type/);
});
