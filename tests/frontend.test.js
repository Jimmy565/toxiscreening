const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('renderToolReports defines the safety-alert chips it renders', () => {
  const start = source.indexOf('function renderToolReports');
  const end = source.indexOf('function renderResult');

  assert.ok(start >= 0, 'renderToolReports should exist');
  assert.ok(end > start, 'renderResult should follow renderToolReports');

  const renderToolReports = source.slice(start, end);
  assert.match(renderToolReports, /const alerts\s*=/, 'alerts must be declared inside renderToolReports');
  assert.match(renderToolReports, /\$\{alerts\}/, 'the safety section should render the alerts chips');
});

test('ADME report keeps the compact summary and CYP flag layout', () => {
  const start = source.indexOf('function renderToolReports');
  const end = source.indexOf('function renderResult');
  const renderToolReports = source.slice(start, end);

  assert.match(renderToolReports, /class="adme-summary"/);
  assert.match(renderToolReports, /class="adme-radar-details"/);
  assert.match(renderToolReports, /class="adme-flag-list"/);
  assert.match(renderToolReports, /class="adme-column"/);
  assert.doesNotMatch(renderToolReports, /class="adme-layout"/);
});

test('Safety report renders reported LD50 values from PubChem', () => {
  const helperStart = source.indexOf('function summarizeLd50');
  const reportStart = source.indexOf('function renderToolReports');
  const reportEnd = source.indexOf('function renderResult');
  assert.ok(helperStart >= 0, 'summarizeLd50 should exist');
  assert.ok(reportStart > helperStart, 'summarizeLd50 should precede renderToolReports');

  const helpers = source.slice(helperStart, reportStart);
  assert.match(helpers, /function renderLd50Panel/);
  assert.match(helpers, /Acute toxicity \(LD50\)/);
  assert.match(helpers, /PubChem Non-Human Toxicity Values/);

  const report = source.slice(reportStart, reportEnd);
  assert.match(report, /const ld50Info = summarizeLd50\(pubChem\)/);
  assert.match(report, /renderLd50Panel\(ld50Info\)/);
  assert.match(report, /ld50Info\.primary/);
});

test('ADME lipophilicity table renders iLOGP, WLOGP and SILICOS-IT rows', () => {
  const start = source.indexOf('function renderToolReports');
  const end = source.indexOf('function renderResult');
  const renderToolReports = source.slice(start, end);

  assert.match(renderToolReports, /\['iLOGP \(ToxiScreen\)'/);
  assert.match(renderToolReports, /\['WLOGP \(ToxiScreen\)'/);
  assert.match(renderToolReports, /\['SILICOS-IT \(ToxiScreen\)'/);
  assert.match(renderToolReports, /lipophilicity\.ilogp/);
  assert.match(renderToolReports, /lipophilicity\.wlogp/);
  assert.match(renderToolReports, /lipophilicity\.silicosIt/);
  assert.doesNotMatch(renderToolReports, /External engines/);
});
