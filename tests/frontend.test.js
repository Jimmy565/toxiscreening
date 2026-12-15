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
