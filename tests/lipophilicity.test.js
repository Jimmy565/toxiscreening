const test = require('node:test');
const assert = require('node:assert/strict');
const { predictAdme } = require('../adme.js');
const {
  estimateLipophilicity,
  estimateWlogp,
  estimateIlogp,
  estimateSilicosIt,
  MODEL_WLOGP,
  MODEL_ILOGP,
  MODEL_SILICOS,
} = require('../lipophilicity.js');

const ASPIRIN = 'CC(=O)OC1=CC=CC=C1C(=O)O';

test('WLOGP matches Wildman-Crippen atom-contribution spot checks', () => {
  assert.equal(estimateWlogp('c1ccccc1').value, 1.69);
  assert.equal(estimateWlogp('C1=CC=CC=C1').value, 1.69);
  assert.equal(estimateWlogp('CCO').value, 0);
  assert.equal(estimateWlogp(ASPIRIN).value, 1.31);
  assert.equal(estimateWlogp(ASPIRIN).model, MODEL_WLOGP);
});

test('WLOGP handles explicit hydrogens, salts and unsupported elements', () => {
  const implicit = estimateWlogp('CCO');
  const explicit = estimateWlogp('[H]OC([H])([H])C([H])([H])[H]');
  assert.equal(explicit.value, implicit.value);
  assert.equal(explicit.atomCount, implicit.atomCount);

  assert.equal(estimateWlogp('CCO.[Na+]').value, 0);
  assert.equal(estimateWlogp('[Se]C'), null);
  assert.equal(estimateWlogp(''), null);
  assert.equal(estimateWlogp(null), null);
});

test('iLOGP and SILICOS-IT-style models return finite values in physical order', () => {
  const ethanol = estimateLipophilicity('CCO');
  const benzene = estimateLipophilicity('c1ccccc1');
  const hexane = estimateLipophilicity('CCCCCC');
  const glucose = estimateLipophilicity('OCC1OC(O)C(O)C(O)C1O');

  assert.equal(ethanol.ilogp.model, MODEL_ILOGP);
  assert.equal(ethanol.silicosIt.model, MODEL_SILICOS);

  for (const model of ['ilogp', 'wlogp', 'silicosIt']) {
    assert.ok(Number.isFinite(hexane[model].value), `${model} hexane`);
    assert.ok(Number.isFinite(benzene[model].value), `${model} benzene`);
    assert.ok(Number.isFinite(ethanol[model].value), `${model} ethanol`);
    assert.ok(Number.isFinite(glucose[model].value), `${model} glucose`);
    assert.ok(hexane[model].value > benzene[model].value, `${model}: hexane > benzene`);
    assert.ok(benzene[model].value > ethanol[model].value, `${model}: benzene > ethanol`);
    assert.ok(ethanol[model].value > glucose[model].value, `${model}: ethanol > glucose`);
  }
});

test('iLOGP and SILICOS-IT-style spot checks for aspirin and ethanol', () => {
  const aspirin = estimateLipophilicity(ASPIRIN);
  assert.equal(aspirin.ilogp.value, 1.38);
  assert.equal(aspirin.silicosIt.value, 1.3);
  assert.ok(aspirin.ilogp.intramolecularHBondBonus > 0, 'salicylate motif gets an intramolecular H-bond bonus');
  assert.equal(aspirin.silicosIt.groups.carboxylicAcid, 1);
  assert.equal(aspirin.silicosIt.groups.ester, 1);

  const ethanol = estimateLipophilicity('CCO');
  assert.equal(ethanol.ilogp.value, -0.3);
  assert.equal(ethanol.silicosIt.value, -0.25);
});

test('lipophilicity estimators return null for unsupported SMILES', () => {
  const unsupported = estimateLipophilicity('[Se]C');
  assert.equal(unsupported.ilogp, null);
  assert.equal(unsupported.wlogp, null);
  assert.equal(unsupported.silicosIt, null);
  assert.equal(estimateIlogp('[Se]C'), null);
  assert.equal(estimateSilicosIt('[Se]C'), null);
});

test('ADME report exposes iLOGP, WLOGP and SILICOS-IT values and consensus', () => {
  const adme = predictAdme({
    molecularWeight: 180.16,
    xlogp: 1.19,
    tpsa: 63.6,
    hBondDonors: 1,
    hBondAcceptors: 4,
    rotatableBonds: 3,
    formula: 'C9H8O4',
    smiles: ASPIRIN,
  });

  const lipo = adme.lipophilicity;
  assert.equal(lipo.ilogp, 1.38);
  assert.equal(lipo.wlogp, 1.31);
  assert.equal(lipo.mlogp, 0.89);
  assert.equal(lipo.silicosIt, 1.3);
  assert.equal(lipo.methods.ilogp, MODEL_ILOGP);
  assert.equal(lipo.methods.wlogp, MODEL_WLOGP);
  assert.equal(lipo.methods.silicosIt, MODEL_SILICOS);
  assert.equal(lipo.methods.mlogp, 'ToxiScreen implementation of Moriguchi (1992)');
  assert.equal(lipo.consensus, 1.21, 'consensus averages XLOGP3 with the four structure models');
});

test('ADME report keeps missing or unsupported lipophilicity models as null', () => {
  const noSmiles = predictAdme({ molecularWeight: 180.16, xlogp: 1.19, tpsa: 63.6 });
  assert.equal(noSmiles.lipophilicity.ilogp, null);
  assert.equal(noSmiles.lipophilicity.wlogp, null);
  assert.equal(noSmiles.lipophilicity.silicosIt, null);
  assert.equal(noSmiles.lipophilicity.consensus, 1.19, 'consensus falls back to XLogP3 when structure models are unavailable');

  const unsupported = predictAdme({ smiles: '[Se]C' });
  assert.equal(unsupported.lipophilicity.ilogp, null);
  assert.equal(unsupported.lipophilicity.wlogp, null);
  assert.equal(unsupported.lipophilicity.silicosIt, null);
  assert.equal(unsupported.lipophilicity.consensus, null);

  const structureOnly = predictAdme({ smiles: 'CCO' });
  assert.ok(Number.isFinite(structureOnly.lipophilicity.consensus));
});
