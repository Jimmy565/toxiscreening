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

test('Activity v2 expands the spectrum to twenty classes', () => {
  const result = predictActivity({
    molecularWeight: 180.16,
    xlogp: 1.2,
    tpsa: 63.6,
    hBondDonors: 1,
    hBondAcceptors: 4,
    rotatableBonds: 3,
    smiles: 'CC(=O)OC1=CC=CC=C1C(=O)O',
  });

  assert.equal(MODEL_NAME, 'ToxiScreen Activity model v2');
  assert.equal(MODEL_VERSION, '2.0');
  assert.equal(ACTIVITY_CLASSES.length, 20);
  assert.equal(result.classCount, 20);
  assert.equal(result.profiles.length, 20);
  assert.equal(result.topCategory, result.profiles[0].category);
  assert.match(result.notes.join(' '), /20 PASS-style/i);
});

test('Activity v2 recognizes added anti-infective and metabolic chemotypes', () => {
  const fluconazole = predictActivity({
    molecularWeight: 306.27,
    xlogp: 0.5,
    tpsa: 81.6,
    smiles: 'OC(Cn1cncn1)(Cn1cncn1)c1ccc(F)cc1F',
  });
  assert.equal(fluconazole.profiles[0].id, 'antifungal');

  const chloroquine = predictActivity({
    molecularWeight: 319.87,
    xlogp: 4.6,
    tpsa: 28.2,
    smiles: 'CCN(CC)CCCC(C)Nc1ccnc2ccccc12',
  });
  assert.equal(chloroquine.profiles[0].id, 'antimalarial');

  const metformin = predictActivity({
    molecularWeight: 129.16,
    xlogp: -1.4,
    tpsa: 88.7,
    smiles: 'CN(C)C(=N)NC(=N)N',
  });
  assert.equal(metformin.profiles[0].id, 'antidiabetic');
});

test('Activity v2 recognizes added cardiovascular and CNS chemotypes', () => {
  const propranolol = predictActivity({
    molecularWeight: 259.34,
    xlogp: 3.5,
    tpsa: 41.5,
    smiles: 'CC(C)NCC(O)COc1cccc2ccccc12',
  });
  assert.equal(propranolol.profiles[0].id, 'cardiovascular');

  const fluoxetine = predictActivity({
    molecularWeight: 309.33,
    xlogp: 4.0,
    tpsa: 21.3,
    smiles: 'CNCCC(c1ccccc1)Oc2ccc(cc2)C(F)(F)F',
  });
  assert.equal(fluoxetine.profiles[0].id, 'antidepressant');

  const morphine = predictActivity({
    molecularWeight: 285.34,
    xlogp: 0.9,
    tpsa: 52.9,
    smiles: 'CN1CC[C@]23c4c5ccc(O)c4O[C@H]2[C@@H](O)C=C[C@H]3[C@H]1C5',
  });
  assert.equal(morphine.profiles[0].id, 'opioid-analgesic');

  const diphenhydramine = predictActivity({
    molecularWeight: 255.35,
    xlogp: 3.3,
    tpsa: 12.5,
    smiles: 'CN(C)CCOC(c1ccccc1)c1ccccc1',
  });
  assert.equal(diphenhydramine.profiles[0].id, 'antihistamine');

  const chlorpromazine = predictActivity({
    molecularWeight: 318.86,
    xlogp: 5.4,
    tpsa: 31.8,
    smiles: 'CN(C)CCCN1c2ccccc2Sc2ccc(Cl)cc21',
  });
  assert.equal(chlorpromazine.profiles[0].id, 'antipsychotic');
});

test('Activity v2 recognizes added hemostasis and acid-suppression chemotypes', () => {
  const warfarin = predictActivity({
    molecularWeight: 308.33,
    xlogp: 3.0,
    tpsa: 63.6,
    smiles: 'CC(=O)CC(c1ccccc1)c1c(O)c2ccccc2oc1=O',
  });
  assert.equal(warfarin.profiles[0].id, 'anticoagulant');

  const omeprazole = predictActivity({
    molecularWeight: 345.42,
    xlogp: 2.2,
    tpsa: 77.1,
    smiles: 'COc1ccc2[nH]c(S(=O)Cc3nc4ccccc4[nH]3)nc2c1',
  });
  assert.equal(omeprazole.profiles[0].id, 'antiulcer');
});
