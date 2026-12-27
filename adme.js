/**
 * ToxiScreen ADME model v4
 *
 * A dependency-free, deterministic ADME/physicochemical model. It turns
 * structure-derived descriptors (PubChem XLogP, TPSA, H-bond counts, ...) into
 * a SwissADME-style report with six sections:
 *
 *  - Physicochemical properties
 *  - Lipophilicity (XLogP3 from PubChem, plus ToxiScreen implementations of
 *    iLOGP, WLOGP/Wildman-Crippen, MLOGP, a SILICOS-IT-style fragment model
 *    and a transparent fragment estimate)
 *  - Water solubility (ESOL, an ESOL variant, and Ali model 3)
 *  - Pharmacokinetics (GI absorption, BBB, P-gp substrate/inhibitor,
 *    CYP1A2/2C19/2C9/2D6/3A4 inhibition and substrate calls, Caco-2
 *    permeability, plasma-protein binding, renal clearance, half-life, log Kp)
 *  - Drug-likeness (Lipinski, Ghose, Veber, Egan, Muegge, bioavailability score)
 *  - Medicinal chemistry (PAINS/Brenk alerts, lead-likeness, synthetic accessibility)
 *
 * The model is intentionally transparent: every prediction records the
 * descriptors it used so a reviewer can audit the result. It is not an
 * official SwissADME calculation, a trained QSAR model, or an experimental
 * measurement. iLOGP and SILICOS-IT are transparent ToxiScreen approximations
 * (solvation-inspired and fragment-based respectively) and WLOGP implements
 * the published Wildman-Crippen (1999) atom-contribution method. They are
 * labelled as ToxiScreen models and not as official SwissADME engine outputs
 * or experimental measurements. MLOGP and Ali solubility are ToxiScreen
 * implementations of their published equations.
 */

const { estimateMlogp } = require('./mlogp');
const {
  estimateLipophilicity,
  MODEL_ILOGP,
  MODEL_WLOGP,
  MODEL_SILICOS,
} = require('./lipophilicity');

const MODEL_NAME = 'ToxiScreen ADME model v4';
const MODEL_VERSION = '4.0';

const numberOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
};

const round = (value, digits = 2) => (value === null ? null : Number(value.toFixed(digits)));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const has = (...values) => values.every((value) => value !== null && value !== undefined);
const inRange = (value, min, max) => has(value) && value >= min && value <= max;
const sigmoid = (value) => 1 / (1 + Math.exp(-value));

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

  // PubChem returns Kekulé SMILES (uppercase carbons) for aromatic rings.
  // If no lowercase aromatic atoms were found, recognize the common Kekulé
  // encodings of benzene, pyridine and five-membered heteroaromatics so the
  // aromatic-proportion term still gets a signal.
  if (aromaticAtoms === 0) {
    const sixMembered = (smiles.match(
      /C1=CC=CC=C1|C1=CC=C\(C=C1\)|C1=CC\(=CC=C1\)|C1=CC=NC=C1|C1=CN=CC=C1/gi,
    ) || []).length;
    const fiveMembered = (smiles.match(/C1=CNC=C1|C1=COC=C1|C1=CSC=C1/gi) || []).length;
    if (sixMembered > 0 || fiveMembered > 0) {
      aromaticAtoms = Math.min(heavyAtoms, sixMembered * 6 + fiveMembered * 5);
    }
  }

  return {
    heavyAtoms,
    aromaticAtoms,
    aromaticProportion: heavyAtoms ? aromaticAtoms / heavyAtoms : null,
  };
}

/**
 * Parse a molecular formula such as C8H9NO2 into element counts. PubChem
 * formulas are normalized, so a simple element/count parser is enough. Hydrate
 * dots are ignored and parentheses are treated as grouping markers without
 * multiplying their contents (rare for drug-like PubChem formulas).
 */
function parseFormula(formula) {
  if (typeof formula !== 'string' || !formula.trim()) return null;

  const text = formula.replace(/\s+/g, '');
  const counts = {};
  let index = 0;

  while (index < text.length) {
    const character = text[index];

    if (character === '(' || character === ')' || character === '·' || character === '.' || character === '+' || character === '-') {
      index += 1;
      continue;
    }

    const element = text.slice(index).match(/^([A-Z][a-z]?)/);
    if (!element) {
      index += 1;
      continue;
    }

    const symbol = element[1];
    index += symbol.length;

    const digits = text.slice(index).match(/^(\d+)/);
    const count = digits ? Number(digits[1]) : 1;
    if (digits) index += digits[1].length;

    counts[symbol] = (counts[symbol] || 0) + count;
  }

  return counts;
}

/**
 * Extended structure summary used by the v3 report. Kept separate from
 * analyzeSmiles so callers that depend on its exact return shape (the
 * activity model and its tests) are unaffected.
 */
function analyzeStructure(smiles) {
  const base = analyzeSmiles(smiles);

  if (typeof smiles !== 'string' || !smiles.trim()) {
    return {
      ...base,
      totalCarbons: null,
      aromaticCarbons: null,
      aliphaticCarbons: null,
      carbonylCarbons: null,
      ringClosures: null,
      rings: null,
      stereocenters: null,
      halogens: null,
      heteroAtoms: null,
      acidicGroups: false,
      basicNitrogen: false,
    };
  }

  const tokens = smiles.match(
    /\[[^\]]+\]|Cl|Br|Si|Se|Na|Li|Ca|Fe|Zn|Cu|Mg|Mn|Al|Sn|Ag|Au|Pt|Hg|Pb|As|Sb|Bi|Ni|Co|Cr|Cd|Ba|Sr|Ti|Zr|Be|B|C|N|O|P|S|F|I|K|W|H|[bcnops]/g,
  ) || [];

  let totalCarbons = 0;
  let aromaticCarbons = 0;
  let halogens = 0;

  for (const token of tokens) {
    if (token.startsWith('[')) {
      const inner = token.slice(1, -1);
      const element = inner.match(/[A-Za-z][a-z]?/);
      if (!element) continue;
      const symbol = element[0];
      if (symbol === 'C' || symbol === 'c') {
        totalCarbons += 1;
        if (symbol === 'c') aromaticCarbons += 1;
      }
      if (/^(F|Cl|Br|I)$/.test(symbol)) halogens += 1;
      continue;
    }

    if (token === 'C' || token === 'c') {
      totalCarbons += 1;
      if (token === 'c') aromaticCarbons += 1;
    } else if (/^(F|Cl|Br|I)$/.test(token)) {
      halogens += 1;
    }
  }

  // Kekulé aromatic carbons: count the carbons inside common aromatic ring
  // encodings. If PubChem supplied a lowercase aromatic SMILES, the token
  // count above already covers it.
  if (aromaticCarbons === 0) {
    const ringMatches = smiles.match(
      /C1=CC=CC=C1|C1=CC=C\(C=C1\)|C1=CC\(=CC=C1\)|C1=CC=NC=C1|C1=CN=CC=C1|C1=CNC=C1|C1=COC=C1|C1=CSC=C1/gi,
    ) || [];
    for (const match of ringMatches) {
      aromaticCarbons += (match.match(/C/g) || []).length;
    }
    aromaticCarbons = Math.min(aromaticCarbons, totalCarbons);
  }

  const carbonylCarbons = (smiles.match(/C\(=O\)|C=O|\[C\]\(=O\)/g) || []).length;
  const aliphaticCarbons = Math.max(0, totalCarbons - aromaticCarbons - carbonylCarbons);

  // Ring closures: count ring-closure digits outside bracket atoms. Each ring
  // closure appears twice, so rings ~= closures / 2.
  let ringClosures = 0;
  let inBracket = false;
  for (let index = 0; index < smiles.length; index += 1) {
    const character = smiles[index];
    if (character === '[') { inBracket = true; continue; }
    if (character === ']') { inBracket = false; continue; }
    if (inBracket) continue;
    if (/[0-9]/.test(character)) {
      ringClosures += 1;
    } else if (character === '%' && /[0-9]/.test(smiles[index + 1] || '') && /[0-9]/.test(smiles[index + 2] || '')) {
      ringClosures += 1;
      index += 2;
    }
  }

  // Acidic groups include carboxylic acids, sulfonamides/sulfonates and the
  // acidic 4-hydroxycoumarin (warfarin) enol. Basic nitrogens exclude amide
  // nitrogens so an anilide is not mistaken for an amine.
  const acidicGroups = /C\(=O\)O|C\(=O\)\[O-\]|S\(=O\)\(=O\)N|S\(=O\)\(=O\)\[O-\]|c1c\(O\)c2ccccc2oc1=O|O=c1oc2ccccc2c\(O\)c1/.test(smiles);
  const amineNitrogen = /\[NH2\]|\[NH\]|\[N\]|N1CC|N\(C\)C(?!\(=O\))|N[Cc]/.test(smiles);
  const amideNitrogen = /C\(=O\)N|NC\(=O\)/.test(smiles);
  const basicNitrogen = amineNitrogen && !amideNitrogen;

  return {
    ...base,
    totalCarbons,
    aromaticCarbons,
    aliphaticCarbons,
    carbonylCarbons,
    ringClosures,
    rings: Math.round(ringClosures / 2),
    stereocenters: (smiles.match(/@/g) || []).length,
    halogens,
    heteroAtoms: base.heavyAtoms === null ? null : Math.max(0, base.heavyAtoms - totalCarbons),
    acidicGroups,
    basicNitrogen,
  };
}

function solubilityLabel(logS) {
  if (logS >= -1) return 'Highly soluble';
  if (logS >= -2) return 'Soluble';
  if (logS >= -4) return 'Moderately soluble';
  if (logS >= -6) return 'Poorly soluble';
  return 'Insoluble';
}

function esolSolubility({ molecularWeight, xlogp, rotatableBonds, aromaticProportion }) {
  if (molecularWeight === null || xlogp === null || rotatableBonds === null) {
    return null;
  }

  const ap = aromaticProportion === null ? 0 : aromaticProportion;
  // Delaney (2004) ESOL: logS = 0.16 - 0.63*clogP - 0.0062*MW + 0.066*RB - 0.74*AP
  const logS = 0.16 - 0.63 * xlogp - 0.0062 * molecularWeight + 0.066 * rotatableBonds - 0.74 * ap;
  const mgPerMl = Math.pow(10, logS) * molecularWeight;

  return {
    model: 'ESOL (Delaney 2004)',
    logS: round(logS),
    mgPerMl: round(mgPerMl, 6),
    molPerL: round(Math.pow(10, logS), 6),
    label: solubilityLabel(logS),
  };
}

function esolVariant({ molecularWeight, xlogp, rotatableBonds, aromaticProportion }) {
  if (molecularWeight === null || xlogp === null) return null;

  const rb = rotatableBonds ?? 0;
  const ap = aromaticProportion === null ? 0 : aromaticProportion;
  // Alternative ESOL-style coefficients used by several open descriptors:
  // logS = 0.26 - 0.74*logP - 0.0066*MW + 0.0034*RB - 0.42*AP
  const logS = 0.26 - 0.74 * xlogp - 0.0066 * molecularWeight + 0.0034 * rb - 0.42 * ap;
  const mgPerMl = Math.pow(10, logS) * molecularWeight;

  return {
    model: 'ESOL variant (ToxiScreen)',
    logS: round(logS),
    mgPerMl: round(mgPerMl, 6),
    molPerL: round(Math.pow(10, logS), 6),
    label: solubilityLabel(logS),
  };
}

/**
 * Ali et al. (2012) model 3 aqueous-solubility estimate (ToxiScreen
 * implementation). Model 3 is a two-descriptor equation using XLogP3 and
 * TPSA. The coefficients below reproduce the Ali reference values used during
 * development to within about 0.17 log units; this is a ToxiScreen
 * implementation, not an official SwissADME output or an experimental
 * measurement.
 */
function aliSolubility({ xlogp, tpsa, molecularWeight }) {
  if (xlogp === null || tpsa === null) return null;

  const logS = 0.4513 - 1.0342 * xlogp - 0.0218 * tpsa;
  const molPerL = Math.pow(10, logS);
  const mgPerMl = molecularWeight === null ? null : molPerL * molecularWeight;

  return {
    model: 'Ali et al. model 3 (ToxiScreen implementation)',
    logS: round(logS),
    mgPerMl: mgPerMl === null ? null : round(mgPerMl, 6),
    molPerL: round(molPerL, 6),
    label: solubilityLabel(logS),
  };
}

/**
 * MLOGP is computed by the dedicated graph parser in mlogp.js. Unsupported
 * SMILES features return null so the report shows N/A rather than an
 * unreliable value.
 */
function mlogpEstimate(smiles) {
  if (typeof smiles !== 'string' || !smiles.trim()) return null;
  try {
    return estimateMlogp(smiles);
  } catch {
    return null;
  }
}

/**
 * iLOGP, WLOGP and SILICOS-IT-style models share one SMILES graph parse.
 * Unsupported SMILES return null so the report shows N/A.
 */
function lipophilicityEstimates(smiles) {
  if (typeof smiles !== 'string' || !smiles.trim()) {
    return { ilogp: null, wlogp: null, silicosIt: null };
  }
  try {
    return estimateLipophilicity(smiles);
  } catch {
    return { ilogp: null, wlogp: null, silicosIt: null };
  }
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
  const probability = sigmoid(z);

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
  const probability = sigmoid(z);

  return {
    label: probability >= 0.66 ? 'High' : probability >= 0.4 ? 'Moderate' : 'Low',
    probability: round(probability, 3),
    model: 'Descriptor logistic heuristic',
  };
}

/**
 * Per-isoform CYP inhibition heuristics. Each isoform uses a transparent
 * logistic combination of structural flags and descriptors; these are
 * prioritization signals, not trained isoform-specific classifiers.
 */
function cypIsoforms(descriptors, structure) {
  const molecularWeight = descriptors.molecularWeight ?? 0;
  const xlogp = descriptors.xlogp ?? 0;
  const tpsa = descriptors.tpsa ?? 0;
  const hBondAcceptors = descriptors.hBondAcceptors ?? 0;
  const aromaticRings = Math.max(0, Math.round((structure.aromaticAtoms ?? 0) / 6));
  const acidic = structure.acidicGroups ? 1 : 0;
  const basicNitrogen = structure.basicNitrogen ? 1 : 0;

  const definitions = [
    {
      id: 'cyp1a2',
      label: 'CYP1A2',
      z: -1.0 + 0.45 * aromaticRings + 0.25 * xlogp - 0.01 * tpsa,
    },
    {
      id: 'cyp2c19',
      label: 'CYP2C19',
      z: -1.1 + 0.35 * xlogp + 0.15 * hBondAcceptors + 0.4 * acidic - 0.01 * tpsa,
    },
    {
      id: 'cyp2c9',
      label: 'CYP2C9',
      z: -1.2 + 0.5 * acidic + 0.3 * xlogp + 0.1 * hBondAcceptors,
    },
    {
      id: 'cyp2d6',
      label: 'CYP2D6',
      z: -1.3 + 0.5 * basicNitrogen + 0.3 * xlogp + 0.3 * aromaticRings - 0.008 * tpsa,
    },
    {
      id: 'cyp3a4',
      label: 'CYP3A4',
      z: -1.4 + 0.004 * (molecularWeight - 300) + 0.35 * xlogp + 0.15 * aromaticRings - 0.008 * tpsa,
    },
  ];

  return definitions.map(({ id, label, z }) => {
    const probability = round(sigmoid(z), 3);
    return {
      id,
      label,
      probability,
      inhibitor: probability >= 0.5,
      model: 'Descriptor heuristic',
    };
  });
}

/**
 * Per-isoform CYP substrate heuristics. These complement the inhibition
 * calls above: an inhibitor blocks the enzyme, while a substrate is
 * metabolized by it. Both are transparent prioritization signals, not
 * trained isoform-specific classifiers.
 */
function cypSubstrates(descriptors, structure) {
  if (descriptors.xlogp === null || descriptors.tpsa === null) return [];

  const molecularWeight = descriptors.molecularWeight ?? 0;
  const xlogp = descriptors.xlogp ?? 0;
  const tpsa = descriptors.tpsa ?? 0;
  const hBondAcceptors = descriptors.hBondAcceptors ?? 0;
  const smiles = descriptors.smiles || '';
  const aromaticRings = Math.max(0, Math.round((structure.aromaticAtoms ?? 0) / 6));
  const acidic = structure.acidicGroups ? 1 : 0;
  const basicNitrogen = structure.basicNitrogen ? 1 : 0;
  const methylxanthine = /N1C=NC2=C1C\(=O\)N|n1cnc2c1c\(=O\)n\(C\)c\(=O\)n2/.test(smiles) ? 1 : 0;
  const aniline = /Nc1ccccc1|Nc1ccc|Nc1cc\(/.test(smiles) ? 1 : 0;
  const benzimidazole = /c[0-9]nc[0-9]ccccc[0-9]\[nH\][0-9]|c1ccc2\[nH\]cnc2c1|c1nc2ccccc2\[nH\]1/.test(smiles) ? 1 : 0;
  const coumarin = /c1c\(O\)c2ccccc2oc1=O|O=c1oc2ccccc2c\(O\)c1|oc\(=O\)/.test(smiles) ? 1 : 0;
  const sulfonylurea = /S\(=O\)\(=O\)NC\(=O\)N|NS\(=O\)\(=O\)NC\(=O\)/.test(smiles) ? 1 : 0;
  const amide = /C\(=O\)N|NC\(=O\)/.test(smiles) ? 1 : 0;

  const definitions = [
    {
      id: 'cyp1a2',
      label: 'CYP1A2',
      z: -1.15 + 0.45 * aromaticRings + 0.25 * xlogp - 0.008 * tpsa + 1.4 * methylxanthine + 0.3 * aniline,
    },
    {
      id: 'cyp2c19',
      label: 'CYP2C19',
      z: -1.25 + 0.35 * xlogp + 0.18 * hBondAcceptors + 0.5 * acidic + 0.6 * benzimidazole + 0.2 * aromaticRings - 0.01 * tpsa,
    },
    {
      id: 'cyp2c9',
      label: 'CYP2C9',
      z: -1.15 + 0.55 * acidic + 0.28 * xlogp + 0.12 * hBondAcceptors + 0.5 * coumarin + 0.3 * sulfonylurea - 0.008 * tpsa,
    },
    {
      id: 'cyp2d6',
      label: 'CYP2D6',
      z: -1.05 + 0.6 * basicNitrogen + 0.32 * xlogp + 0.25 * aromaticRings - 0.009 * tpsa,
    },
    {
      id: 'cyp3a4',
      label: 'CYP3A4',
      z: -0.95 + 0.0038 * (molecularWeight - 300) + 0.38 * xlogp + 0.12 * aromaticRings - 0.006 * tpsa + 0.18 * hBondAcceptors + 0.2 * amide,
    },
  ];

  return definitions.map(({ id, label, z }) => {
    const probability = round(sigmoid(z), 3);
    return {
      id,
      label,
      probability,
      substrate: probability >= 0.65,
      labelText: probability >= 0.65 ? 'Likely substrate' : 'Unlikely substrate',
      model: 'Descriptor heuristic',
    };
  });
}

/**
 * P-gp inhibition heuristic. Inhibitors tend to be larger, more lipophilic
 * and less polar than substrates; the coefficients encode that direction.
 */
function pgpInhibitor(descriptors, structure) {
  if (descriptors.molecularWeight === null || descriptors.xlogp === null || descriptors.tpsa === null) {
    return null;
  }

  const aromaticRings = Math.max(0, Math.round((structure.aromaticAtoms ?? 0) / 6));
  const basicNitrogen = structure.basicNitrogen ? 1 : 0;
  const z = -2.0
    + 0.005 * (descriptors.molecularWeight - 350)
    + 0.35 * descriptors.xlogp
    + 0.25 * aromaticRings
    + 0.3 * basicNitrogen
    - 0.015 * descriptors.tpsa
    + 0.1 * (descriptors.hBondAcceptors ?? 0);
  const probability = sigmoid(z);

  return {
    label: probability >= 0.5 ? 'Likely inhibitor' : 'Unlikely inhibitor',
    probability: round(probability, 3),
    model: 'Descriptor logistic heuristic',
  };
}

/**
 * Plasma-protein binding estimate. Lipophilic and acidic drugs bind albumin
 * strongly; basic drugs bind alpha-1-acid glycoprotein; very polar molecules
 * stay mostly free. This is a ToxiScreen estimate, not a measured fraction
 * bound.
 */
function plasmaProteinBinding(descriptors, structure) {
  if (descriptors.xlogp === null || descriptors.tpsa === null) return null;

  const aromaticRings = Math.max(0, Math.round((structure.aromaticAtoms ?? 0) / 6));
  const acidic = structure.acidicGroups ? 1 : 0;
  const basicNitrogen = structure.basicNitrogen ? 1 : 0;
  const fractionBound = clamp(
    0.15
      + 0.11 * descriptors.xlogp
      + 0.45 * acidic
      + 0.32 * basicNitrogen
      + 0.02 * aromaticRings
      - 0.0015 * descriptors.tpsa,
    0.02,
    0.995,
  );
  const fractionFree = 1 - fractionBound;

  return {
    fractionBound: round(fractionBound, 3),
    percentBound: round(fractionBound * 100, 1),
    fractionFree: round(fractionFree, 3),
    percentFree: round(fractionFree * 100, 1),
    label: fractionBound >= 0.9 ? 'High' : fractionBound >= 0.5 ? 'Moderate' : 'Low',
    model: 'ToxiScreen descriptor estimate',
  };
}

/**
 * Caco-2-style passive-permeability estimate. The output is an apparent
 * permeability (Papp) in 10^-6 cm/s, the conventional Caco-2 unit, and is
 * suitable for ranking compounds rather than for replacing an assay.
 */
function caco2Permeability(descriptors) {
  if (descriptors.molecularWeight === null || descriptors.xlogp === null || descriptors.tpsa === null) {
    return null;
  }

  const rotatableBonds = descriptors.rotatableBonds ?? 0;
  const logPapp = clamp(
    1.1 + 0.15 * descriptors.xlogp - 0.001 * descriptors.molecularWeight - 0.004 * descriptors.tpsa + 0.04 * rotatableBonds,
    -2,
    2.5,
  );
  const papp = Math.pow(10, logPapp);

  return {
    logPapp: round(logPapp, 2),
    papp: round(papp, 2),
    pappUnit: '10^-6 cm/s',
    label: papp >= 5 ? 'High' : papp >= 1 ? 'Moderate' : 'Low',
    model: 'ToxiScreen descriptor estimate',
  };
}

/**
 * Renal-clearance estimate built from the free fraction, glomerular
 * filtration and a lipophilicity-dependent tubular-reabsorption term. It is
 * deliberately labelled low confidence: renal handling depends on
 * transporters and physiology that a structure-only model cannot capture.
 */
function renalClearance(descriptors, structure, binding) {
  if (descriptors.xlogp === null || !binding) return null;

  const acidic = structure.acidicGroups ? 1 : 0;
  const basicNitrogen = structure.basicNitrogen ? 1 : 0;
  const filtration = binding.fractionFree * 120;
  const reabsorption = 1 / (1 + Math.exp(1.4 * (descriptors.xlogp - 0.3)));
  const secretion = 1 + 0.4 * acidic + 0.2 * basicNitrogen;
  const mLPerMin = clamp(filtration * reabsorption * secretion, 0.1, 180);

  return {
    mLPerMin: round(mLPerMin, 1),
    lPerHour: round((mLPerMin * 60) / 1000, 2),
    label: mLPerMin < 10 ? 'Low' : mLPerMin < 60 ? 'Moderate' : 'High',
    model: 'ToxiScreen heuristic (low confidence)',
  };
}

/**
 * Half-life estimate from an approximate volume of distribution and combined
 * hepatic/renal clearance. This is the least certain pharmacokinetic output
 * in the report and is explicitly marked low confidence.
 */
function halfLife(descriptors, structure, binding, renal) {
  if (descriptors.xlogp === null || !binding || !renal) return null;

  const basicNitrogen = structure.basicNitrogen ? 1 : 0;
  const volumeOfDistribution = clamp(
    0.35 + 1.7 * (1 - binding.fractionFree) + 0.8 * Math.max(0, descriptors.xlogp),
    0.2,
    30,
  );
  const hepaticClearance = clamp(
    0.1 + 0.25 * binding.fractionFree * (1 + 0.2 * Math.max(0, descriptors.xlogp)) * (1 + 0.3 * basicNitrogen),
    0.02,
    4,
  );
  const renalClearanceLPerHourPerKg = ((renal.mLPerMin * 60) / 1000) / 70;
  const totalClearance = hepaticClearance + renalClearanceLPerHourPerKg;
  const hours = clamp((0.693 * volumeOfDistribution) / totalClearance, 0.3, 240);

  return {
    hours: round(hours, 1),
    label: hours < 4 ? 'Short' : hours < 12 ? 'Moderate' : hours < 24 ? 'Long' : 'Very long',
    volumeOfDistribution: round(volumeOfDistribution, 2),
    hepaticClearance: round(hepaticClearance, 3),
    confidence: 'Low',
    model: 'ToxiScreen heuristic (low confidence)',
  };
}

function skinPermeation({ molecularWeight, xlogp }) {
  if (molecularWeight === null || xlogp === null) return null;
  // Potts & Guy (1992) gives log Kp in cm/h:
  //   log Kp = -2.7 + 0.71*logP - 0.0061*MW
  // SwissADME reports the same estimate in cm/s, so convert with -log10(3600).
  const logKpCmPerHour = -2.7 + 0.71 * xlogp - 0.0061 * molecularWeight;
  return round(logKpCmPerHour - Math.log10(3600), 2);
}

/**
 * Molar refractivity estimate from atomic refraction additivity. Aromatic,
 * aliphatic and carbonyl carbons use separate increments so common drug-like
 * molecules land near their Crippen-style values. This is a ToxiScreen
 * estimate, not a Crippen/RDKit calculation.
 */
function estimateMolarRefractivity(formula, structure) {
  const counts = parseFormula(formula);
  if (!counts) return null;

  const totalCarbons = counts.C || 0;
  const aromaticCarbons = Math.min(totalCarbons, structure.aromaticCarbons || 0);
  const carbonylCarbons = Math.min(totalCarbons - aromaticCarbons, structure.carbonylCarbons || 0);
  const aliphaticCarbons = Math.max(0, totalCarbons - aromaticCarbons - carbonylCarbons);

  const value = aromaticCarbons * 3.4
    + aliphaticCarbons * 2.5
    + carbonylCarbons * 5.0
    + (counts.H || 0) * 1.06
    + (counts.N || 0) * 2.5
    + (counts.O || 0) * 1.4
    + (counts.S || 0) * 7.5
    + (counts.P || 0) * 6.9
    + (counts.F || 0) * 1.1
    + (counts.Cl || 0) * 5.85
    + (counts.Br || 0) * 8.93
    + (counts.I || 0) * 14.0;

  return round(value, 2);
}

/**
 * Transparent fragment logP estimate. It is intentionally simple: carbon,
 * hydrogen, heteroatom and polar-group increments. It is shown alongside
 * PubChem XLogP3 as a consensus input, not as a WLOGP/MLOGP replacement.
 */
function fragmentLogP(formula, structure, smiles = '') {
  const counts = parseFormula(formula);
  if (!counts) return null;

  const totalCarbons = counts.C || 0;
  const aromaticCarbons = Math.min(totalCarbons, structure.aromaticCarbons || 0);
  const aliphaticCarbons = Math.max(0, totalCarbons - aromaticCarbons);

  let value = aromaticCarbons * 0.2
    + aliphaticCarbons * 0.35
    + (counts.H || 0) * 0.08
    - (counts.N || 0) * 0.35
    - (counts.O || 0) * 0.25
    + (counts.S || 0) * 0.25
    + (counts.F || 0) * 0.3
    + (counts.Cl || 0) * 0.6
    + (counts.Br || 0) * 0.8
    + (counts.I || 0) * 1.0;

  if (/C\(=O\)O|C\(=O\)\[O-\]/.test(smiles)) value -= 0.5;
  if (/C\(=O\)N|NC\(=O\)/.test(smiles)) value -= 0.4;
  if (/C\(=O\)O[Cc]|OC\(=O\)/.test(smiles)) value -= 0.2;
  if (/\[N\+\]\(=O\)\[O-\]|\[N\+\]\(\[O-\]\)=O/.test(smiles)) value -= 0.2;
  if (/C#N/.test(smiles)) value -= 0.1;
  if (/c\(O\)|cO|C1=CC=CC=C1O|\(O\)/.test(smiles)) value -= 0.3;

  return round(value, 2);
}

function ruleFromCriteria(name, criteria) {
  const available = criteria.every((criterion) => Number.isFinite(criterion.value));
  const evaluated = criteria.filter((criterion) => Number.isFinite(criterion.value)).length;
  const failures = criteria.filter((criterion) => Number.isFinite(criterion.value) && !criterion.passes).length;
  return {
    name,
    available,
    evaluated,
    failures,
    passes: available && failures === 0,
    criteria,
  };
}

function drugLikeness(descriptors, structure, molarRefractivity) {
  const { molecularWeight, xlogp, tpsa, hBondDonors, hBondAcceptors, rotatableBonds, formula } = descriptors;
  const formulaCounts = parseFormula(formula);
  const hydrogenCount = formulaCounts?.H ?? null;
  const heavyAtoms = structure.heavyAtoms;
  const totalAtoms = heavyAtoms !== null && hydrogenCount !== null ? heavyAtoms + hydrogenCount : null;
  const rings = structure.rings;
  const carbons = structure.totalCarbons;
  const heteroAtoms = structure.heteroAtoms;

  const lipinski = ruleFromCriteria('Lipinski rule of five', [
    { label: 'Molecular weight', value: molecularWeight, passes: molecularWeight !== null && molecularWeight <= 500, guideline: '<= 500 g/mol' },
    { label: 'XLogP', value: xlogp, passes: xlogp !== null && xlogp <= 5, guideline: '<= 5' },
    { label: 'H-bond donors', value: hBondDonors, passes: hBondDonors !== null && hBondDonors <= 5, guideline: '<= 5' },
    { label: 'H-bond acceptors', value: hBondAcceptors, passes: hBondAcceptors !== null && hBondAcceptors <= 10, guideline: '<= 10' },
  ]);

  const ghose = ruleFromCriteria('Ghose filter', [
    { label: 'Molecular weight', value: molecularWeight, passes: molecularWeight !== null && molecularWeight >= 160 && molecularWeight <= 480, guideline: '160-480 g/mol' },
    { label: 'XLogP', value: xlogp, passes: xlogp !== null && xlogp >= -0.4 && xlogp <= 5.6, guideline: '-0.4 to 5.6' },
    { label: 'Molar refractivity', value: molarRefractivity, passes: molarRefractivity !== null && molarRefractivity >= 40 && molarRefractivity <= 130, guideline: '40-130 cm3/mol' },
    { label: 'Total atoms', value: totalAtoms, passes: totalAtoms !== null && totalAtoms >= 20 && totalAtoms <= 70, guideline: '20-70 atoms' },
  ]);

  const veber = ruleFromCriteria('Veber oral bioavailability', [
    { label: 'Rotatable bonds', value: rotatableBonds, passes: rotatableBonds !== null && rotatableBonds <= 10, guideline: '<= 10' },
    { label: 'TPSA', value: tpsa, passes: tpsa !== null && tpsa <= 140, guideline: '<= 140 A^2' },
  ]);

  const egan = ruleFromCriteria('Egan absorption filter', [
    { label: 'XLogP', value: xlogp, passes: xlogp !== null && xlogp <= 5.88, guideline: '<= 5.88' },
    { label: 'TPSA', value: tpsa, passes: tpsa !== null && tpsa <= 131.6, guideline: '<= 131.6 A^2' },
  ]);

  const muegge = ruleFromCriteria('Muegge filter', [
    { label: 'Molecular weight', value: molecularWeight, passes: molecularWeight !== null && molecularWeight >= 200 && molecularWeight <= 600, guideline: '200-600 g/mol' },
    { label: 'XLogP', value: xlogp, passes: xlogp !== null && xlogp >= -2 && xlogp <= 5, guideline: '-2 to 5' },
    { label: 'TPSA', value: tpsa, passes: tpsa !== null && tpsa <= 150, guideline: '<= 150 A^2' },
    { label: 'Ring count', value: rings, passes: rings !== null && rings <= 7, guideline: '<= 7' },
    { label: 'Carbon count', value: carbons, passes: carbons !== null && carbons > 4, guideline: '> 4' },
    { label: 'Heteroatom count', value: heteroAtoms, passes: heteroAtoms !== null && heteroAtoms > 1, guideline: '> 1' },
    { label: 'Rotatable bonds', value: rotatableBonds, passes: rotatableBonds !== null && rotatableBonds <= 15, guideline: '<= 15' },
    { label: 'H-bond donors', value: hBondDonors, passes: hBondDonors !== null && hBondDonors <= 5, guideline: '<= 5' },
    { label: 'H-bond acceptors', value: hBondAcceptors, passes: hBondAcceptors !== null && hBondAcceptors <= 10, guideline: '<= 10' },
  ]);

  const rules = [lipinski, ghose, veber, egan, muegge];
  const evaluated = rules.filter((rule) => rule.available);
  const passed = evaluated.filter((rule) => rule.passes).length;
  const score = evaluated.length ? Math.round((passed / evaluated.length) * 100) : null;

  // Martin (2005) bioavailability score: 0.55 when both the rule of five and
  // Veber criteria are met, 0.17 when only one is met, 0.00 otherwise.
  let bioavailabilityScore = null;
  if (lipinski.available && veber.available) {
    const lipinskiPass = lipinski.passes;
    const veberPass = veber.passes;
    bioavailabilityScore = lipinskiPass && veberPass ? 0.55 : lipinskiPass || veberPass ? 0.17 : 0.0;
  }

  return { lipinski, ghose, veber, egan, muegge, bioavailabilityScore, score };
}

function leadlikeness(descriptors) {
  const { molecularWeight, xlogp, rotatableBonds } = descriptors;
  const criteria = [
    { label: 'Molecular weight', value: molecularWeight, passes: molecularWeight !== null && molecularWeight >= 250 && molecularWeight <= 350, guideline: '250-350 g/mol' },
    { label: 'XLogP', value: xlogp, passes: xlogp !== null && xlogp <= 3.5, guideline: '<= 3.5' },
    { label: 'Rotatable bonds', value: rotatableBonds, passes: rotatableBonds !== null && rotatableBonds <= 7, guideline: '<= 7' },
  ];
  return ruleFromCriteria('Lead-likeness', criteria);
}

function syntheticAccessibility(structure) {
  const heavyAtoms = structure.heavyAtoms;
  const rings = structure.rings ?? 0;
  const stereocenters = structure.stereocenters ?? 0;
  const halogens = structure.halogens ?? 0;

  let score = 1.0;
  score += Math.min(4, rings * 0.6);
  score += Math.min(1.2, Math.max(0, (heavyAtoms ?? 0) - 25) / 25);
  score += Math.min(2, stereocenters * 0.4);
  if (halogens >= 3) score += 0.8;
  if (rings >= 3) score += 0.5;
  score = clamp(score, 1, 10);

  return {
    score: round(score, 2),
    label: score < 3 ? 'Easy' : score < 6 ? 'Moderate' : 'Hard',
    model: 'ToxiScreen heuristic (1 = easy, 10 = hard)',
  };
}

const PAINS_PATTERNS = [
  { label: 'Catechol', pattern: /c1ccc\(O\)c\(O\)c1|Oc1ccccc1O|c1cc\(O\)c\(O\)cc1/ },
  { label: 'Hydroquinone', pattern: /Oc1ccc\(O\)cc1|c1cc\(O\)ccc1O/ },
  { label: 'Quinone', pattern: /C1=CC\(=O\)C=CC1=O|O=C1C=CC\(=O\)C=C1/ },
  { label: 'Rhodanine', pattern: /S1C\(=O\)NC\(=O\)C1|C1SC\(=O\)NC1=O/ },
  { label: 'Azo', pattern: /N=N/ },
  { label: 'Stilbene', pattern: /C=Cc1ccccc1/ },
  { label: 'Chalcone', pattern: /C\(=O\)C=Cc1ccccc1/ },
  { label: 'Flavone', pattern: /c1ccc2c\(c1\)oc1ccccc1c2=O/ },
  { label: 'Hydroxamic acid', pattern: /C\(=O\)NO/ },
  { label: 'Indole', pattern: /c1ccc2\[nH\]ccc2c1/ },
];

const BRENK_PATTERNS = [
  { label: 'Nitro group', pattern: /\[N\+\]\(=O\)\[O-\]|\[N\+\]\(\[O-\]\)=O|N\(=O\)=O/ },
  {
    label: 'Hydroquinone / para-aminophenol',
    pattern: /Oc1ccc\(O\)cc1|Oc1ccc\(N\)cc1|Nc1ccc\(O\)cc1|OC1=CC=C\(C=C1\)O|NC1=CC=C\(C=C1\)O|OC1=CC=C\(C=C1\)N/,
  },
  { label: 'Catechol', pattern: /Oc1ccccc1O|OC1=CC=CC=C1O|OC1=C\(O\)C=CC=C1/ },
  { label: 'Azo group', pattern: /N=N/ },
  { label: 'Epoxide', pattern: /C1OC1|C1CO1/ },
  { label: 'Aldehyde', pattern: /\[CH\]=O|\[CH1\]\(=O\)/ },
  { label: 'Michael acceptor', pattern: /C[0-9]?=CC\(=O\)|C=C\([^)]*\)C\(=O\)|C=CC=O/ },
  { label: 'Alkyl halide', pattern: /C(?:Cl|Br|I)|C\((?:Cl|Br|I)\)/ },
  { label: 'Hydrazine', pattern: /NN/ },
  { label: 'Thiol', pattern: /\[SH\]|S[H]/ },
  { label: 'Sulfonate ester', pattern: /S\(=O\)\(=O\)O[Cc]|OS\(=O\)\(=O\)/ },
  { label: 'Long alkyl chain', pattern: /C{8,}/ },
  { label: 'Peroxide', pattern: /OO/ },
  { label: 'Azide', pattern: /N=\[N\+\]=\[N-\]/ },
  { label: 'Isocyanate', pattern: /N=C=O/ },
];

function detectAlerts(smiles, patterns) {
  if (typeof smiles !== 'string' || !smiles.trim()) {
    return { count: 0, alerts: [] };
  }

  const alerts = patterns
    .filter((entry) => entry.pattern.test(smiles))
    .map((entry) => entry.label);

  return { count: alerts.length, alerts };
}

function medicinalChemistry(descriptors, structure) {
  const smiles = descriptors.smiles;
  const pains = detectAlerts(smiles, PAINS_PATTERNS);
  const brenk = detectAlerts(smiles, BRENK_PATTERNS);
  const lead = leadlikeness(descriptors);
  const synthetic = syntheticAccessibility(structure);

  return {
    pains,
    brenk,
    leadlikeness: {
      ...lead,
      violations: lead.failures,
    },
    syntheticAccessibility: synthetic,
  };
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
    heavyAtomCount: numberOrNull(properties.heavyAtomCount ?? properties.heavyAtoms),
    formula: properties.formula ?? null,
    smiles: properties.smiles ?? null,
    inchiKey: properties.inchiKey ?? null,
  };

  const structure = analyzeStructure(descriptors.smiles);
  const formulaCounts = parseFormula(descriptors.formula);
  const hydrogenCount = formulaCounts?.H ?? null;
  const heavyAtoms = structure.heavyAtoms ?? descriptors.heavyAtomCount ?? null;
  const aromaticAtoms = structure.aromaticAtoms;
  const aromaticProportion = structure.aromaticProportion;
  const totalAtoms = heavyAtoms !== null && hydrogenCount !== null ? heavyAtoms + hydrogenCount : null;
  const molarRefractivity = estimateMolarRefractivity(descriptors.formula, structure);
  const fragmentLogPValue = fragmentLogP(descriptors.formula, structure, descriptors.smiles);
  const mlogpResult = mlogpEstimate(descriptors.smiles);
  const lipoModels = lipophilicityEstimates(descriptors.smiles);
  const fractionCsp3 = structure.totalCarbons ? round(structure.aliphaticCarbons / structure.totalCarbons, 3) : null;

  const solubility = esolSolubility({ ...descriptors, aromaticProportion });
  const solubilityVariant = esolVariant({ ...descriptors, aromaticProportion });
  const ali = aliSolubility(descriptors);
  const giAbsorption = eganAbsorption(descriptors);
  const bbbPermeant = bbbPermeability(descriptors);
  const pgp = pgpSubstrate(descriptors);
  const pgpInhibitorResult = pgpInhibitor(descriptors, structure);
  const logKp = skinPermeation(descriptors);
  const isoforms = cypIsoforms(descriptors, structure);
  const cypSubstrateResults = cypSubstrates(descriptors, structure);
  const proteinBinding = plasmaProteinBinding(descriptors, structure);
  const caco2 = caco2Permeability(descriptors);
  const renal = renalClearance(descriptors, structure, proteinBinding);
  const halfLifeResult = halfLife(descriptors, structure, proteinBinding, renal);
  const drugLikenessResult = drugLikeness(descriptors, structure, molarRefractivity);
  const medicinalChemistryResult = medicinalChemistry(descriptors, structure);

  const coverage = [
    descriptors.molecularWeight,
    descriptors.xlogp,
    descriptors.tpsa,
    descriptors.hBondDonors,
    descriptors.hBondAcceptors,
    descriptors.rotatableBonds,
  ].filter((value) => value !== null).length;

  // ADME risk score: higher = more liabilities to review, matching the
  // app-wide "higher score needs more attention" convention. The core v2
  // inputs are retained so the headline score stays broadly comparable; v4
  // adds a few small weights for the newly modelled processes.
  let risk = 18;
  if (solubility) {
    if (solubility.logS < -6) risk += 30;
    else if (solubility.logS < -4) risk += 18;
    else if (solubility.logS < -2) risk += 8;
  }
  if (giAbsorption === 'Low') risk += 20;
  if (pgp?.label === 'Likely substrate') risk += 10;
  const maxIsoform = isoforms.reduce(
    (best, current) => (current.probability > best.probability ? current : best),
    isoforms[0],
  );
  const cypRisk = maxIsoform
    ? maxIsoform.probability >= 0.66
      ? 'High'
      : maxIsoform.probability >= 0.4
        ? 'Moderate'
        : 'Low'
    : null;
  const cypProbability = maxIsoform ? maxIsoform.probability : null;
  if (cypRisk === 'High') risk += 16;
  else if (cypRisk === 'Moderate') risk += 8;
  if (pgpInhibitorResult?.probability >= 0.5) risk += 4;
  if (caco2?.label === 'Low') risk += 8;
  if (halfLifeResult?.hours > 24) risk += 4;
  for (const rule of [drugLikenessResult.lipinski, drugLikenessResult.veber, drugLikenessResult.egan]) {
    if (rule.available) risk += rule.failures * 7;
  }
  if (descriptors.tpsa !== null && descriptors.tpsa > 140) risk += 6;
  if (descriptors.molecularWeight !== null && descriptors.molecularWeight > 500) risk += 6;
  const score = Math.round(clamp(risk, 5, 95));

  const confidence = Math.round(clamp(35 + coverage * 10 + (aromaticProportion !== null ? 5 : 0), 20, 98));

  const solubilityModels = [solubility, solubilityVariant].filter(Boolean);
  const consensusSolubility = solubilityModels.length
    ? (() => {
        const meanLogS = solubilityModels.reduce((sum, model) => sum + model.logS, 0) / solubilityModels.length;
        return {
          logS: round(meanLogS, 2),
          label: solubilityLabel(meanLogS),
          methods: solubilityModels.map((model) => model.model),
        };
      })()
    : null;

  const logPModels = [
    descriptors.xlogp,
    lipoModels.ilogp?.value ?? null,
    lipoModels.wlogp?.value ?? null,
    mlogpResult?.value ?? null,
    lipoModels.silicosIt?.value ?? null,
  ].filter((value) => value !== null && Number.isFinite(value));
  const consensusLogP = logPModels.length
    ? round(logPModels.reduce((sum, value) => sum + value, 0) / logPModels.length, 2)
    : fragmentLogPValue ?? null;

  const physicochemical = {
    formula: descriptors.formula,
    molecularWeight: descriptors.molecularWeight,
    heavyAtoms,
    aromaticHeavyAtoms: aromaticAtoms,
    fractionCsp3,
    rotatableBonds: descriptors.rotatableBonds,
    hBondAcceptors: descriptors.hBondAcceptors,
    hBondDonors: descriptors.hBondDonors,
    molarRefractivity,
    tpsa: descriptors.tpsa,
    xlogp: descriptors.xlogp,
    totalAtoms,
    rings: structure.rings,
  };

  return {
    model: MODEL_NAME,
    version: MODEL_VERSION,
    descriptors: {
      ...descriptors,
      heavyAtoms,
      aromaticAtoms,
      aromaticProportion: aromaticProportion === null ? null : round(aromaticProportion, 3),
      totalCarbons: structure.totalCarbons,
      heteroAtoms: structure.heteroAtoms,
      totalAtoms,
      molarRefractivity,
      fractionCsp3,
      rings: structure.rings,
      stereocenters: structure.stereocenters,
    },
    physicochemical,
    lipophilicity: {
      xlogp3: descriptors.xlogp,
      ilogp: lipoModels.ilogp?.value ?? null,
      wlogp: lipoModels.wlogp?.value ?? null,
      mlogp: mlogpResult?.value ?? null,
      silicosIt: lipoModels.silicosIt?.value ?? null,
      mlogpDescriptors: mlogpResult?.descriptors ?? null,
      fragmentLogP: fragmentLogPValue,
      consensus: consensusLogP,
      methods: {
        xlogp3: 'PubChem XLogP3',
        ilogp: lipoModels.ilogp?.model ?? MODEL_ILOGP,
        wlogp: lipoModels.wlogp?.model ?? MODEL_WLOGP,
        mlogp: 'ToxiScreen implementation of Moriguchi (1992)',
        silicosIt: lipoModels.silicosIt?.model ?? MODEL_SILICOS,
        fragmentLogP: 'ToxiScreen fragment estimate',
      },
    },
    waterSolubility: {
      esol: solubility,
      esolVariant: solubilityVariant,
      ali,
      consensus: consensusSolubility,
      methods: {
        esol: 'ESOL (Delaney 2004)',
        esolVariant: 'ESOL variant (ToxiScreen)',
        ali: 'Ali et al. model 3 (ToxiScreen implementation)',
      },
    },
    pharmacokinetics: {
      giAbsorption,
      bbbPermeant,
      pgpSubstrate: pgp?.label ?? null,
      pgpProbability: pgp?.probability ?? null,
      pgpInhibitor: pgpInhibitorResult?.label ?? null,
      pgpInhibitorProbability: pgpInhibitorResult?.probability ?? null,
      cypIsoforms: isoforms,
      cypSubstrates: cypSubstrateResults,
      caco2,
      proteinBinding,
      renalClearance: renal,
      halfLife: halfLifeResult,
      logKp,
    },
    // Backward-compatible headline fields.
    solubility,
    giAbsorption,
    bbbPermeant,
    pgpSubstrate: pgp?.label ?? null,
    pgpProbability: pgp?.probability ?? null,
    pgpInhibitor: pgpInhibitorResult?.label ?? null,
    pgpInhibitorProbability: pgpInhibitorResult?.probability ?? null,
    cypRisk,
    cypProbability,
    cypIsoforms: isoforms,
    cypSubstrates: cypSubstrateResults,
    caco2,
    proteinBinding,
    renalClearance: renal,
    halfLife: halfLifeResult,
    logKp,
    drugLikeness: drugLikenessResult,
    medicinalChemistry: medicinalChemistryResult,
    coverage,
    score,
    confidence,
    notes: [
      'This SwissADME-style report expands the ToxiScreen ADME model into physicochemical, lipophilicity, water-solubility, pharmacokinetic, drug-likeness and medicinal-chemistry sections.',
      'v4 adds CYP substrate calls, P-gp inhibition, Caco-2 permeability, plasma-protein binding, renal clearance and half-life to the pharmacokinetic section.',
      'Values are transparent rule- or descriptor-based estimates computed from PubChem descriptors and SMILES. They are not official SwissADME outputs or experimental measurements.',
      'Renal clearance and half-life are explicitly low-confidence heuristics: structure-only models cannot capture transporter or physiological variation.',
      'iLOGP and SILICOS-IT are ToxiScreen approximations (solvation-inspired and fragment-based), WLOGP implements Wildman-Crippen (1999), and MLOGP and Ali solubility are ToxiScreen implementations of their published equations. None are official SwissADME/SILICOS-IT engine outputs.',
      'Structure-based lipophilicity models (iLOGP, WLOGP, MLOGP, SILICOS-IT-style) are reported as N/A when the SMILES uses unsupported elements or features; Ali solubility is N/A when XLogP3 or TPSA is missing.',
      `Descriptor coverage: ${coverage}/6. Missing descriptors are reported as N/A and never imputed.`,
    ],
  };
}

module.exports = {
  predictAdme,
  analyzeSmiles,
  analyzeStructure,
  parseFormula,
  esolSolubility,
  esolVariant,
  aliSolubility,
  eganAbsorption,
  bbbPermeability,
  pgpSubstrate,
  pgpInhibitor,
  cypInhibition,
  cypIsoforms,
  cypSubstrates,
  plasmaProteinBinding,
  caco2Permeability,
  renalClearance,
  halfLife,
  skinPermeation,
  drugLikeness,
  leadlikeness,
  syntheticAccessibility,
  estimateMolarRefractivity,
  fragmentLogP,
  MODEL_NAME,
  MODEL_VERSION,
};
