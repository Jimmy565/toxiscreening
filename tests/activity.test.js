const test = require('node:test');
const assert = require('node:assert/strict');
const {
  predictActivity,
  detectActivityClasses,
  ACTIVITY_CLASSES,
  MODEL_NAME,
  MODEL_VERSION,
} = require('../activity.js');

test('Activity model predicts an NSAID-like class for aspirin', () => {
  const result = predictActivity({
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
  assert.equal(result.topActivity, 'Anti-inflammatory / COX-inhibitor-like');
  assert.ok(result.score >= 40 && result.score <= 70);
  assert.equal(result.profiles[0].id, 'anti-inflammatory');
  assert.ok(result.profiles[0].evidence.some((feature) => feature.label === 'Carboxylic acid'));
  assert.equal(result.coverage, 7);
  assert.ok(result.confidence >= 90);
});

test('Activity model raises ibuprofen to a high anti-inflammatory call', () => {
  const result = predictActivity({
    molecularWeight: 206.28,
    xlogp: 3.5,
    tpsa: 37.3,
    smiles: 'CC(C)Cc1ccc(cc1)C(C)C(=O)O',
  });

  assert.equal(result.classification, 'High');
  assert.equal(result.profiles[0].id, 'anti-inflammatory');
  assert.ok(result.profiles[0].evidence.some((feature) => feature.label === 'Arylpropionic acid'));
});

test('Activity model flags polyaromatic DNA-intercalating chemotypes', () => {
  const result = predictActivity({
    molecularWeight: 179.22,
    xlogp: 3.4,
    tpsa: 12.9,
    smiles: 'c1ccc2nc3ccccc3cc2c1',
  });

  assert.equal(result.classification, 'High');
  assert.equal(result.profiles[0].id, 'dna-interaction');
  assert.ok(result.profiles[0].evidence.some((feature) => feature.label === 'Acridine / fused polyaromatic'));
});

test('Activity model detects antioxidant and nucleoside chemotypes', () => {
  const catechol = predictActivity({ smiles: 'Oc1ccccc1O' });
  assert.equal(catechol.profiles[0].id, 'antioxidant');
  assert.ok(catechol.profiles[0].evidence.some((feature) => feature.label === 'Catechol'));

  const acyclovir = predictActivity({
    molecularWeight: 225.21,
    xlogp: -1.6,
    tpsa: 113,
    smiles: 'Nc1nc2c(ncn2COCCO)c(=O)[nH]1',
  });
  assert.equal(acyclovir.profiles[0].id, 'nucleoside-antiviral');
  assert.ok(acyclovir.profiles[0].evidence.some((feature) => feature.label === 'Purine / deazapurine'));
  assert.ok(acyclovir.profiles[0].evidence.some((feature) => feature.label === 'Acyclic linker'));
});

test('Activity model keeps inert aromatics low', () => {
  const benzene = predictActivity({ smiles: 'c1ccccc1', molecularWeight: 78.11, xlogp: 2.1 });
  assert.equal(benzene.classification, 'Low');
  assert.ok(benzene.score < 20);
});

test('Activity model reports missing structure data without imputing', () => {
  const result = predictActivity({});

  assert.equal(result.coverage, 0);
  assert.ok(result.confidence <= 44);
  assert.ok(result.score < 20);
  assert.match(result.notes.join(' '), /No SMILES/i);
});

test('Activity model returns a sorted, auditable profile for every class', () => {
  const { profiles } = detectActivityClasses({ smiles: 'CC(=O)OC1=CC=CC=C1C(=O)O' });

  assert.equal(profiles.length, ACTIVITY_CLASSES.length);
  for (let index = 1; index < profiles.length; index += 1) {
    assert.ok(profiles[index - 1].pa >= profiles[index].pa);
  }
  assert.ok(profiles.every((profile) => profile.pa >= 0 && profile.pa <= 1));
  assert.ok(profiles.every((profile) => Number.isFinite(profile.decision.logit)));
});
