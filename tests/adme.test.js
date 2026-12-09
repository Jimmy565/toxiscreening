const test = require('node:test');
const assert = require('node:assert/strict');
const { predictAdme, analyzeSmiles, MODEL_NAME, MODEL_VERSION } = require('../adme.js');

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

  assert.equal(adme.model, MODEL_NAME);
  assert.equal(adme.version, MODEL_VERSION);
  assert.equal(adme.coverage, 6);
  assert.equal(adme.solubility.model, 'ESOL (Delaney 2004)');
  assert.ok(adme.solubility.logS < -1 && adme.solubility.logS > -3);
  assert.equal(adme.giAbsorption, 'High');
  assert.equal(adme.bbbPermeant, 'Yes');
  assert.equal(adme.drugLikeness.lipinski.passes, true);
  assert.ok(adme.drugLikeness.veber.available);
  assert.equal(adme.pharmacokinetics.cypIsoforms.length, 5);
  assert.equal(adme.waterSolubility.esol.model, 'ESOL (Delaney 2004)');
  assert.ok(adme.medicinalChemistry.pains.count >= 0);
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
  assert.equal(adme.medicinalChemistry.leadlikeness.passes, false);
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
  assert.equal(adme.lipophilicity.xlogp3, null);
  assert.equal(adme.waterSolubility.esol, null);
  assert.equal(adme.drugLikeness.bioavailabilityScore, null);
  assert.equal(adme.physicochemical.fractionCsp3, 1);
});

test('ADME v3 reproduces the SwissADME-style section shape for paracetamol', () => {
  const adme = predictAdme({
    molecularWeight: 151.16,
    xlogp: 0.5,
    tpsa: 49.3,
    hBondDonors: 2,
    hBondAcceptors: 3,
    rotatableBonds: 1,
    formula: 'C8H9NO2',
    smiles: 'CC(=O)NC1=CC=C(C=C1)O',
  });

  // Physicochemical section
  assert.equal(adme.physicochemical.formula, 'C8H9NO2');
  assert.equal(adme.physicochemical.fractionCsp3, 0.125);
  assert.ok(Math.abs(adme.physicochemical.molarRefractivity - 42.78) < 1);
  assert.equal(adme.physicochemical.heavyAtoms, 11);
  assert.equal(adme.physicochemical.aromaticHeavyAtoms, 6);

  // Lipophilicity and water solubility sections
  assert.equal(adme.lipophilicity.methods.xlogp3, 'PubChem XLogP3');
  assert.equal(adme.lipophilicity.xlogp3, 0.5);
  assert.ok(Number.isFinite(adme.lipophilicity.fragmentLogP));
  assert.ok(Number.isFinite(adme.lipophilicity.consensus));
  assert.equal(adme.waterSolubility.esol.model, 'ESOL (Delaney 2004)');
  assert.ok(Number.isFinite(adme.waterSolubility.consensus.logS));

  // Pharmacokinetics section
  assert.equal(adme.pharmacokinetics.giAbsorption, 'High');
  assert.equal(adme.pharmacokinetics.bbbPermeant, 'Yes');
  assert.equal(adme.pharmacokinetics.pgpSubstrate, 'Unlikely substrate');
  assert.equal(adme.pharmacokinetics.cypIsoforms.length, 5);
  assert.ok(adme.pharmacokinetics.cypIsoforms.every((isoform) => isoform.inhibitor === false));
  assert.ok(adme.pharmacokinetics.logKp < -6 && adme.pharmacokinetics.logKp > -7.5);

  // Drug-likeness section
  assert.equal(adme.drugLikeness.lipinski.passes, true);
  assert.equal(adme.drugLikeness.lipinski.failures, 0);
  assert.equal(adme.drugLikeness.ghose.passes, false);
  assert.equal(adme.drugLikeness.ghose.failures, 1);
  assert.equal(adme.drugLikeness.veber.passes, true);
  assert.equal(adme.drugLikeness.egan.passes, true);
  assert.equal(adme.drugLikeness.muegge.passes, false);
  assert.equal(adme.drugLikeness.muegge.failures, 1);
  assert.equal(adme.drugLikeness.bioavailabilityScore, 0.55);

  // Medicinal chemistry section
  assert.equal(adme.medicinalChemistry.pains.count, 0);
  assert.equal(adme.medicinalChemistry.brenk.count, 1);
  assert.ok(adme.medicinalChemistry.brenk.alerts.includes('Hydroquinone / para-aminophenol'));
  assert.equal(adme.medicinalChemistry.leadlikeness.passes, false);
  assert.equal(adme.medicinalChemistry.leadlikeness.failures, 1);
  assert.ok(adme.medicinalChemistry.syntheticAccessibility.score >= 1);
});

test('Medicinal chemistry detects a catechol PAINS alert', () => {
  const adme = predictAdme({
    molecularWeight: 110.11,
    xlogp: 0.9,
    tpsa: 40.5,
    hBondDonors: 2,
    hBondAcceptors: 2,
    rotatableBonds: 0,
    formula: 'C6H6O2',
    smiles: 'Oc1ccccc1O',
  });

  assert.ok(adme.medicinalChemistry.pains.alerts.includes('Catechol'));
  assert.ok(adme.medicinalChemistry.brenk.alerts.some((alert) => /Hydroquinone|Catechol/.test(alert)));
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
