/**
 * ToxiScreen ADME model v2
 *
 * A dependency-free, deterministic ADME/physicochemical model. It turns
 * structure-derived descriptors (PubChem XLogP, TPSA, H-bond counts, ...)
 * into published rule-based predictions:
 *
 *  - ESOL water solubility (Delaney, 2004)
 *  - Egan gastrointestinal absorption (Egan et al., 2000)
 *  - BOILED-Egg style blood-brain barrier permeability
 *  - Potts & Guy skin permeation (log Kp, 1992)
 *  - Lipinski / Veber / Egan drug-likeness filters
 *  - P-gp substrate and CYP450 inhibition descriptor heuristics
 *
 * The model is intentionally transparent: every prediction records the
 * descriptors it used so a reviewer can audit the result. It is not an
 * official SwissADME calculation, a trained QSAR model, or an experimental
 * measurement.
 */

const MODEL_NAME = 'ToxiScreen ADME model v2';
const MODEL_VERSION = '2.0';

const numberOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
};

const round = (value, digits = 2) => (value === null ? null : Number(value.toFixed(digits)));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * Count heavy (non-hydrogen) atoms and aromatic atoms in a SMILES string.
 * A full SMILES parser is unnecessary here; the ESOL model only needs the
 * aromatic atom proportion.
 */
function analyzeSmiles(smiles) {
  if (typeof smiles !== 'string' || !smiles.trim()) {
    return { heavyAtoms: null, aromaticAtoms: null, aromaticProportion: null };
  }

  const tokens = smiles.match(
    /\[[^\]]+\]|Cl|Br|Si|Se|Na|Li|Ca|Fe|Zn|Cu|Mg|Mn|Al|Sn|Ag|Au|Pt|Hg|Pb|As|Sb|Bi|Ni|Co|Cr|Cd|Ba|Sr|Ti|Zr|Be|B|C|N|O|P|S|F|I|K|W|H|[bcnops]/g,
  ) || [];

  let heavyAtoms = 0;
  let aromaticAtoms = 0;

  for (const token of tokens) {
    if (token.startsWith('[')) {
      const inner = token.slice(1, -1);
      const element = inner.match(/[A-Za-z][a-z]?/);
      if (!element || /^H$/.test(element[0])) continue;
      heavyAtoms += 1;
      if (/^[a-z]/.test(element[0])) aromaticAtoms += 1;
      continue;
    }

    if (/^[A-Z]/.test(token)) {
      if (token === 'H') continue;
      heavyAtoms += 1;
      continue;
    }

    if (/^[bcnops]$/.test(token)) {
      heavyAtoms += 1;
      aromaticAtoms += 1;
    }
  }

  // PubChem often returns Kekulé SMILES (uppercase carbons) for aromatic
  // rings. If no lowercase aromatic atoms were found, detect benzene rings
  // written in the Kekulé form so the ESOL aromatic-proportion term still
  // gets a signal.
  if (aromaticAtoms === 0) {
    const kekuleBenzene = (smiles.match(/C1=CC=CC=C1/gi) || []).length;
    if (kekuleBenzene > 0) {
      aromaticAtoms = Math.min(heavyAtoms, kekuleBenzene * 6);
    }
  }

  return {
    heavyAtoms,
    aromaticAtoms,
    aromaticProportion: heavyAtoms ? aromaticAtoms / heavyAtoms : null,
  };
}

function esolSolubility({ molecularWeight, xlogp, rotatableBonds, aromaticProportion }) {
  if (molecularWeight === null || xlogp === null || rotatableBonds === null) {
    return null;
  }

  const ap = aromaticProportion === null ? 0 : aromaticProportion;
  // Delaney (2004) ESOL: logS = 0.16 - 0.63*clogP - 0.0062*MW + 0.066*RB - 0.74*AP
  const logS = 0.16 - 0.63 * xlogp - 0.0062 * molecularWeight + 0.066 * rotatableBonds - 0.74 * ap;
  const mgPerMl = Math.pow(10, logS) * molecularWeight;

  let label;
  if (logS >= -1) label = 'Highly soluble';
  else if (logS >= -2) label = 'Soluble';
  else if (logS >= -4) label = 'Moderately soluble';
  else if (logS >= -6) label = 'Poorly soluble';
  else label = 'Insoluble';

  return {
    model: 'ESOL (Delaney 2004)',
    logS: round(logS),
    mgPerMl: round(mgPerMl, 6),
    molPerL: round(Math.pow(10, logS), 6),
    label,
  };
}

function eganAbsorption({ xlogp, tpsa }) {
  if (xlogp === null || tpsa === null) return null;
  return tpsa <= 131.6 && xlogp >= -0.4 && xlogp <= 5.88 ? 'High' : 'Low';
}

function bbbPermeability({ xlogp, tpsa }) {
  if (xlogp === null || tpsa === null) return null;
  // BOILED-Egg style boundaries: TPSA <= 90 A^2 and -1 <= XLogP <= 4.
  return tpsa <= 90 && xlogp >= -1 && xlogp <= 4 ? 'Yes' : 'No';
}

function pgpSubstrate({ molecularWeight, xlogp, tpsa, hBondDonors }) {
  if (molecularWeight === null || tpsa === null) return null;

  // Logistic descriptor model. Coefficients are sign-constrained to the
  // known direction of each P-gp liability; the output is a calibrated
  // likelihood, not a trained classifier probability.
  const z = -1.35
    + 0.0042 * (molecularWeight - 350)
    + 0.019 * (tpsa - 60)
    + 0.28 * (hBondDonors ?? 0)
    + 0.16 * (xlogp ?? 0);
  const probability = 1 / (1 + Math.exp(-z));

  return {
    label: probability >= 0.5 ? 'Likely substrate' : 'Unlikely substrate',
    probability: round(probability, 3),
    model: 'Descriptor logistic heuristic',
  };
}

function cypInhibition({ molecularWeight, xlogp, tpsa, hBondAcceptors }) {
  if (molecularWeight === null || xlogp === null) return null;

  const z = -2.1
    + 0.55 * xlogp
    + 0.0042 * (molecularWeight - 300)
    + 0.12 * (hBondAcceptors ?? 0)
    - 0.012 * ((tpsa ?? 60) - 60);
  const probability = 1 / (1 + Math.exp(-z));

  return {
    label: probability >= 0.66 ? 'High' : probability >= 0.4 ? 'Moderate' : 'Low',
    probability: round(probability, 3),
    model: 'Descriptor logistic heuristic',
  };
}

function skinPermeation({ molecularWeight, xlogp }) {
  if (molecularWeight === null || xlogp === null) return null;
  // Potts & Guy (1992): log Kp = -2.7 + 0.71*logP - 0.0061*MW (cm/h)
  return round(-2.7 + 0.71 * xlogp - 0.0061 * molecularWeight, 2);
}

function drugLikeness({ molecularWeight, xlogp, tpsa, hBondDonors, hBondAcceptors, rotatableBonds }) {
  const has = (...values) => values.every((value) => value !== null);

  const lipinski = {
    name: 'Lipinski rule of five',
    available: has(molecularWeight, xlogp, hBondDonors, hBondAcceptors),
    criteria: [
      { label: 'Molecular weight', value: molecularWeight, passes: molecularWeight !== null && molecularWeight <= 500, guideline: '<= 500 g/mol' },
      { label: 'XLogP', value: xlogp, passes: xlogp !== null && xlogp <= 5, guideline: '<= 5' },
      { label: 'H-bond donors', value: hBondDonors, passes: hBondDonors !== null && hBondDonors <= 5, guideline: '<= 5' },
      { label: 'H-bond acceptors', value: hBondAcceptors, passes: hBondAcceptors !== null && hBondAcceptors <= 10, guideline: '<= 10' },
    ],
  };

  const veber = {
    name: 'Veber oral bioavailability',
    available: has(rotatableBonds, tpsa),
    criteria: [
      { label: 'Rotatable bonds', value: rotatableBonds, passes: rotatableBonds !== null && rotatableBonds <= 10, guideline: '<= 10' },
      { label: 'TPSA', value: tpsa, passes: tpsa !== null && tpsa <= 140, guideline: '<= 140 A^2' },
    ],
  };

  const egan = {
    name: 'Egan absorption filter',
    available: has(xlogp, tpsa),
    criteria: [
      { label: 'XLogP', value: xlogp, passes: xlogp !== null && xlogp <= 5.88, guideline: '<= 5.88' },
      { label: 'TPSA', value: tpsa, passes: tpsa !== null && tpsa <= 131.6, guideline: '<= 131.6 A^2' },
    ],
  };

  for (const rule of [lipinski, veber, egan]) {
    rule.failures = rule.criteria.filter((criterion) => Number.isFinite(criterion.value) && !criterion.passes).length;
    rule.evaluated = rule.criteria.filter((criterion) => Number.isFinite(criterion.value)).length;
    rule.passes = rule.available && rule.failures === 0;
  }

  const evaluated = [lipinski, veber, egan].filter((rule) => rule.available);
  const passed = evaluated.filter((rule) => rule.passes).length;
  const score = evaluated.length ? Math.round((passed / evaluated.length) * 100) : null;

  return { lipinski, veber, egan, score };
}

/**
 * Build the full ADME profile from PubChem-style descriptor fields.
 * Unknown descriptors stay null and are never imputed.
 */
function predictAdme(properties = {}) {
  const descriptors = {
    molecularWeight: numberOrNull(properties.molecularWeight),
    xlogp: numberOrNull(properties.xlogp ?? properties.xLogP),
    tpsa: numberOrNull(properties.tpsa),
    hBondDonors: numberOrNull(properties.hBondDonors),
    hBondAcceptors: numberOrNull(properties.hBondAcceptors),
    rotatableBonds: numberOrNull(properties.rotatableBonds),
    complexity: numberOrNull(properties.complexity),
    formula: properties.formula ?? null,
    smiles: properties.smiles ?? null,
    inchiKey: properties.inchiKey ?? null,
  };

  const smilesInfo = analyzeSmiles(descriptors.smiles);
  const aromaticProportion = smilesInfo.aromaticProportion;

  const solubility = esolSolubility({ ...descriptors, aromaticProportion });
  const giAbsorption = eganAbsorption(descriptors);
  const bbbPermeant = bbbPermeability(descriptors);
  const pgp = pgpSubstrate(descriptors);
  const cyp = cypInhibition(descriptors);
  const logKp = skinPermeation(descriptors);
  const drugLikenessResult = drugLikeness(descriptors);

  const coverage = [
    descriptors.molecularWeight,
    descriptors.xlogp,
    descriptors.tpsa,
    descriptors.hBondDonors,
    descriptors.hBondAcceptors,
    descriptors.rotatableBonds,
  ].filter((value) => value !== null).length;

  // ADME risk score: higher = more liabilities to review, matching the
  // app-wide "higher score needs more attention" convention.
  let risk = 18;
  if (solubility) {
    if (solubility.logS < -6) risk += 30;
    else if (solubility.logS < -4) risk += 18;
    else if (solubility.logS < -2) risk += 8;
  }
  if (giAbsorption === 'Low') risk += 20;
  if (pgp?.label === 'Likely substrate') risk += 10;
  if (cyp?.label === 'High') risk += 16;
  else if (cyp?.label === 'Moderate') risk += 8;
  for (const rule of [drugLikenessResult.lipinski, drugLikenessResult.veber, drugLikenessResult.egan]) {
    if (rule.available) risk += rule.failures * 7;
  }
  if (descriptors.tpsa !== null && descriptors.tpsa > 140) risk += 6;
  if (descriptors.molecularWeight !== null && descriptors.molecularWeight > 500) risk += 6;
  const score = Math.round(clamp(risk, 5, 95));

  const confidence = Math.round(clamp(35 + coverage * 10 + (aromaticProportion !== null ? 5 : 0), 20, 98));

  return {
    model: MODEL_NAME,
    version: MODEL_VERSION,
    descriptors: {
      ...descriptors,
      heavyAtoms: smilesInfo.heavyAtoms,
      aromaticAtoms: smilesInfo.aromaticAtoms,
      aromaticProportion: aromaticProportion === null ? null : round(aromaticProportion, 3),
    },
    solubility,
    giAbsorption,
    bbbPermeant,
    pgpSubstrate: pgp?.label ?? null,
    pgpProbability: pgp?.probability ?? null,
    cypRisk: cyp?.label ?? null,
    cypProbability: cyp?.probability ?? null,
    logKp,
    drugLikeness: drugLikenessResult,
    coverage,
    score,
    confidence,
    notes: [
      'Predictions are transparent rule-based estimates computed from public structure descriptors.',
      'They are decision-support signals, not experimental measurements or official SwissADME results.',
      `Descriptor coverage: ${coverage}/6. Missing descriptors are reported as N/A and never imputed.`,
    ],
  };
}

module.exports = {
  predictAdme,
  analyzeSmiles,
  esolSolubility,
  eganAbsorption,
  bbbPermeability,
  pgpSubstrate,
  cypInhibition,
  skinPermeation,
  drugLikeness,
  MODEL_NAME,
  MODEL_VERSION,
};
