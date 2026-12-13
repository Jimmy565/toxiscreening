const test = require('node:test');
const assert = require('node:assert/strict');
const { predictAdme, analyzeSmiles, MODEL_NAME, MODEL_VERSION } = require('../adme.js');
const { estimateMlogp } = require('../mlogp.js');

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
  assert.equal(adme.pharmacokinetics.cypSubstrates.length, 5);
  assert.ok(Number.isFinite(adme.pharmacokinetics.caco2.papp));
  assert.ok(Number.isFinite(adme.pharmacokinetics.proteinBinding.percentBound));
  assert.ok(Number.isFinite(adme.pharmacokinetics.renalClearance.mLPerMin));
  assert.ok(Number.isFinite(adme.pharmacokinetics.halfLife.hours));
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
  assert.deepEqual(adme.pharmacokinetics.cypSubstrates, []);
  assert.equal(adme.pharmacokinetics.pgpInhibitor, null);
  assert.equal(adme.pharmacokinetics.caco2, null);
  assert.equal(adme.pharmacokinetics.proteinBinding, null);
  assert.equal(adme.pharmacokinetics.renalClearance, null);
  assert.equal(adme.pharmacokinetics.halfLife, null);
});

test('ADME v4 adds v4 pharmacokinetic processes', () => {
  const adme = predictAdme({
    molecularWeight: 259.34,
    xlogp: 3.5,
    tpsa: 41.5,
    hBondDonors: 2,
    hBondAcceptors: 3,
    rotatableBonds: 5,
    formula: 'C16H21NO2',
    smiles: 'CC(C)NCC(O)COc1cccc2ccccc12',
  });

  assert.equal(adme.model, 'ToxiScreen ADME model v4');
  assert.equal(adme.version, '4.0');

  const pk = adme.pharmacokinetics;
  assert.ok(['Likely inhibitor', 'Unlikely inhibitor'].includes(pk.pgpInhibitor));
  assert.ok(pk.pgpInhibitorProbability >= 0 && pk.pgpInhibitorProbability <= 1);
  assert.equal(pk.cypSubstrates.length, 5);
  assert.ok(pk.cypSubstrates.every((isoform) => typeof isoform.substrate === 'boolean'));
  assert.ok(pk.caco2 && pk.caco2.pappUnit === '10^-6 cm/s');
  assert.ok(pk.proteinBinding && pk.proteinBinding.percentBound >= 0 && pk.proteinBinding.percentBound <= 99.5);
  assert.ok(pk.renalClearance && pk.renalClearance.mLPerMin > 0);
  assert.equal(pk.renalClearance.model, 'ToxiScreen heuristic (low confidence)');
  assert.ok(pk.halfLife && pk.halfLife.hours > 0);
  assert.equal(pk.halfLife.confidence, 'Low');

  // Backward-compatible headline fields mirror the nested report.
  assert.equal(adme.pgpInhibitor, pk.pgpInhibitor);
  assert.deepEqual(adme.cypSubstrates, pk.cypSubstrates);
  assert.deepEqual(adme.caco2, pk.caco2);
});

test('ADME v4 reproduces the SwissADME-style section shape for paracetamol', () => {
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

test('ADME model computes MLOGP and Ali solubility for aspirin', () => {
  const adme = predictAdme({
    molecularWeight: 180.16,
    xlogp: 1.19,
    tpsa: 63.6,
    hBondDonors: 1,
    hBondAcceptors: 4,
    rotatableBonds: 3,
    formula: 'C9H8O4',
    smiles: 'CC(=O)OC1=CC=CC=C1C(=O)O',
  });

  assert.equal(adme.lipophilicity.mlogp, 0.89);
  assert.equal(adme.lipophilicity.mlogpDescriptors.CX, 9);
  assert.equal(adme.lipophilicity.mlogpDescriptors.NO, 4);
  assert.equal(adme.lipophilicity.mlogpDescriptors.POL, 2);
  assert.equal(adme.lipophilicity.methods.mlogp, 'ToxiScreen implementation of Moriguchi (1992)');
  assert.equal(adme.waterSolubility.ali.model, 'Ali et al. model 3 (ToxiScreen implementation)');
  assert.equal(adme.waterSolubility.ali.logS, -2.17);
  assert.ok(adme.waterSolubility.ali.mgPerMl > 1);
});

test('ADME model reports N/A for unavailable MLOGP and Ali inputs', () => {
  const noSmiles = predictAdme({
    molecularWeight: 180.16,
    xlogp: 1.19,
    tpsa: 63.6,
    rotatableBonds: 3,
    formula: 'C9H8O4',
  });
  assert.equal(noSmiles.lipophilicity.mlogp, null);
  assert.equal(noSmiles.lipophilicity.mlogpDescriptors, null);
  assert.ok(Number.isFinite(noSmiles.waterSolubility.ali.logS));

  const noXlogp = predictAdme({ smiles: 'CCO', tpsa: 20.2, molecularWeight: 46.07 });
  assert.equal(noXlogp.waterSolubility.ali, null);

  const unsupported = predictAdme({ smiles: '[Se]C', xlogp: 0.5, tpsa: 20 });
  assert.equal(unsupported.lipophilicity.mlogp, null);
});

test('MLOGP implementation matches published-equation spot checks', () => {
  assert.equal(estimateMlogp('c1ccccc1').value, 3.17);
  assert.equal(estimateMlogp('CCO').value, -0.17);
  assert.equal(estimateMlogp('NCC(=O)O').value, -3.84);
  assert.equal(estimateMlogp('CCO.[Na+]').value, -0.17);
  assert.equal(estimateMlogp('[Se]C'), null);
});
