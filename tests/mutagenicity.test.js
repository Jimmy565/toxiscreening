const test = require('node:test');
const assert = require('node:assert/strict');
const {
  predictMutagenicity,
  detectStructuralAlerts,
  MODEL_NAME,
  MODEL_VERSION,
} = require('../mutagenicity.js');

test('Mutagenicity model returns a low-risk call for aspirin', () => {
  const result = predictMutagenicity({
    molecularWeight: 180.16,
    xlogp: 1.2,
    tpsa: 63.6,
    hBondDonors: 1,
    hBondAcceptors: 4,
    rotatableBonds: 3,
    smiles: 'CC(=O)OC1=CC=CC=C1C(=O)O',
  });

  assert.equal(result.model, MODEL_NAME);
  assert.equal(result.version, MODEL_VERSION);
  assert.equal(result.classification, 'Negative');
  assert.equal(result.risk, 'Low');
  assert.equal(result.alerts.length, 0);
  assert.ok(result.score < 30);
  assert.equal(result.coverage, 7);
  assert.ok(result.confidence >= 90);
});

test('Mutagenicity model flags aromatic nitro groups', () => {
  const result = predictMutagenicity({
    molecularWeight: 123.11,
    xlogp: 1.85,
    tpsa: 45.8,
    smiles: 'O=[N+]([O-])c1ccccc1',
  });

  assert.equal(result.classification, 'Positive');
  assert.equal(result.risk, 'High');
  assert.ok(result.alerts.some((alert) => alert.id === 'nitro'));
  assert.ok(result.probability >= 0.6);
});

test('Mutagenicity model flags alkylating sulfonate esters', () => {
  const result = predictMutagenicity({ smiles: 'COS(=O)(=O)C' });

  assert.equal(result.classification, 'Positive');
  assert.ok(result.alerts.some((alert) => alert.id === 'sulfonate-ester'));
});

test('Mutagenicity model flags aromatic amines and epoxides', () => {
  assert.ok(detectStructuralAlerts('Nc1ccccc1').some((alert) => alert.id === 'aromatic-amine'));
  assert.ok(detectStructuralAlerts('CC1OC1').some((alert) => alert.id === 'epoxide'));
});

test('Mutagenicity model reports missing structure data without imputing', () => {
  const result = predictMutagenicity({});

  assert.equal(result.coverage, 0);
  assert.ok(result.confidence <= 45);
  assert.equal(result.alerts.length, 0);
  assert.match(result.notes.join(' '), /No SMILES/i);
});

test('Mutagenicity model does not mistake conjugated aromatic carbonyls for Michael acceptors', () => {
  // Benzoic acid: the ring is conjugated to the carbonyl but this is not an
  // aliphatic alpha,beta-unsaturated Michael acceptor.
  const result = predictMutagenicity({ smiles: 'O=C(O)c1ccccc1' });
  assert.equal(result.alerts.length, 0);
});
