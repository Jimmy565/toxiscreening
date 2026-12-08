const test = require('node:test');
const assert = require('node:assert/strict');
const { predictAdme, analyzeSmiles } = require('../adme.js');

test('ADME model computes ESOL solubility for aspirin', () => {
  const adme = predictAdme({
    molecularWeight: 180.16,
    xlogp: 1.2,
    tpsa: 63.6,
    hBondDonors: 1,
    hBondAcceptors: 4,
    rotatableBonds: 3,
    smiles: 'CC(=O)OC1=CC=CC=C1C(=O)O',
  });

  assert.equal(adme.coverage, 6);
  assert.equal(adme.solubility.model, 'ESOL (Delaney 2004)');
  assert.ok(adme.solubility.logS < -1 && adme.solubility.logS > -3);
  assert.equal(adme.giAbsorption, 'High');
  assert.equal(adme.bbbPermeant, 'Yes');
  assert.equal(adme.drugLikeness.lipinski.passes, true);
  assert.ok(adme.score > 0 && adme.score < 100);
});

test('ADME model flags lipophilic, high-MW liabilities', () => {
  const adme = predictAdme({
    molecularWeight: 720,
    xlogp: 6.8,
    tpsa: 180,
    hBondDonors: 6,
    hBondAcceptors: 12,
    rotatableBonds: 14,
    smiles: 'CCCCCCCCCCCCCCCCCC',
  });

  assert.equal(adme.giAbsorption, 'Low');
  assert.equal(adme.solubility.label, 'Insoluble');
  assert.equal(adme.drugLikeness.lipinski.passes, false);
  assert.ok(adme.score >= 60);
});

test('ADME model reports N/A instead of imputing missing descriptors', () => {
  const adme = predictAdme({ smiles: 'CCO' });

  assert.equal(adme.coverage, 0);
  assert.equal(adme.solubility, null);
  assert.equal(adme.giAbsorption, null);
  assert.equal(adme.bbbPermeant, null);
  assert.equal(adme.logKp, null);
  assert.equal(adme.confidence, 40);
});

test('SMILES analysis separates heavy and aromatic atoms', () => {
  assert.deepEqual(analyzeSmiles('c1ccccc1'), {
    heavyAtoms: 6,
    aromaticAtoms: 6,
    aromaticProportion: 1,
  });

  const kekule = analyzeSmiles('C1=CC=CC=C1');
  assert.equal(kekule.heavyAtoms, 6);
  assert.equal(kekule.aromaticAtoms, 6);
});
