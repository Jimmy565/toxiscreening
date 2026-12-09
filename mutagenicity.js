/**
 * ToxiScreen Mutagenicity model v1
 *
 * A dependency-free, deterministic structure-based model for Ames-style
 * mutagenicity risk. It combines two transparent components:
 *
 *  1. Structural alerts (toxicophores) matched against the PubChem SMILES
 *     string, each carrying a literature-motivated log-odds weight.
 *  2. Physicochemical modifiers (lipophilicity, size, polarity, H-bonding)
 *     that shift the score because they influence bacterial uptake and
 *     metabolic activation.
 *
 * The weighted log-odds are passed through a logistic function to produce a
 * 0-1 probability, a 0-100 risk score, and a Negative / Equivocal / Positive
 * call. Every matched alert and modifier is reported so a reviewer can audit
 * the result.
 *
 * This is NOT a trained QSAR classifier, an Ames assay, or a regulatory
 * prediction. It is a decision-support heuristic built from published
 * toxicophore knowledge.
 */

const MODEL_NAME = 'ToxiScreen Mutagenicity model v1';
const MODEL_VERSION = '1.0';

const numberOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
};

const round = (value, digits = 2) => (value === null ? null : Number(value.toFixed(digits)));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * Structural alerts. Patterns are written for SMILES, including both the
 * aromatic (lowercase) and Kekulé (uppercase) forms PubChem may return.
 * `weight` is the additive log-odds contribution.
 */
const STRUCTURAL_ALERTS = [
  {
    id: 'nitro',
    label: 'Nitro group',
    category: 'Nitro / nitroso',
    weight: 3.8,
    pattern: /\[N\+\]\(\[O-\]\)=O|\[N\+\]\(=O\)\[O-\]|O=\[N\+\]\(\[O-\]\)|N\(=O\)=O/,
  },
  {
    id: 'nitrosamine',
    label: 'N-Nitrosamine',
    category: 'Nitro / nitroso',
    weight: 4.2,
    pattern: /N\(N=O\)|NN=O/,
  },
  {
    id: 'nitroso',
    label: 'Nitroso group',
    category: 'Nitro / nitroso',
    weight: 3.4,
    pattern: /N=O/,
  },
  {
    id: 'azo',
    label: 'Azo linkage (-N=N-)',
    category: 'Azo / azide',
    weight: 3.6,
    pattern: /N=N/,
  },
  {
    id: 'azide',
    label: 'Azide group',
    category: 'Azo / azide',
    weight: 3.5,
    pattern: /\[N-\]=\[N\+\]=N|N=N=N|N\[N\+\]=N/,
  },
  {
    id: 'epoxide',
    label: 'Epoxide (three-membered oxirane)',
    category: 'Reactive electrophile',
    weight: 3.6,
    pattern: /C1OC1|C1CO1|C2OC2|C2CO2|\[C\]1\[O\]\[C\]1/,
  },
  {
    id: 'aziridine',
    label: 'Aziridine (three-membered azirane)',
    category: 'Reactive electrophile',
    weight: 3.6,
    pattern: /C1CN1|C1NC1|C2CN2|C2NC2/,
  },
  {
    id: 'michael-acceptor',
    label: 'Michael acceptor (alpha,beta-unsaturated carbonyl)',
    category: 'Reactive electrophile',
    weight: 2.0,
    pattern: /C[0-9]?=CC\(=O\)|C=C(?:\([^)]*\))?C\(=O\)|C=CC=O/,
  },
  {
    id: 'quinone',
    label: 'Quinone',
    category: 'Reactive electrophile',
    weight: 2.0,
    pattern: /C1=CC\(=O\)C=CC1=O|O=C1C=CC\(=O\)C=C1/,
  },
  {
    id: 'aromatic-amine',
    label: 'Aromatic amine (aniline-type)',
    category: 'Aromatic amine',
    weight: 3.1,
    pattern: /(?:N|\[NH2\]|\[NH\])c1|c1[c-z0-9]*N(?!c)/,
  },
  {
    id: 'hydrazine',
    label: 'Hydrazine / hydrazone (N-N)',
    category: 'N-N bond',
    weight: 2.0,
    pattern: /NN/,
  },
  {
    id: 'alkyl-halide',
    label: 'Alkyl halide (reactive leaving group)',
    category: 'Alkylating agent',
    weight: 1.4,
    pattern: /C(?:Cl|Br|I)|C\((?:Cl|Br|I)\)/,
  },
  {
    id: 'aromatic-halide',
    label: 'Aromatic halide',
    category: 'Aryl halide',
    weight: 0.6,
    pattern: /c(?:Cl|Br|I)|c\((?:Cl|Br|I)\)/,
  },
  {
    id: 'sulfonate-ester',
    label: 'Sulfonate ester (alkylating)',
    category: 'Alkylating agent',
    weight: 4.0,
    pattern: /S\(=O\)\(=O\)O[Cc]|OS\(=O\)\(=O\)/,
  },
  {
    id: 'aldehyde',
    label: 'Aldehyde',
    category: 'Carbonyl',
    weight: 0.7,
    pattern: /C=O(?=$|[)\]])/,
  },
];

/** Return the structural alerts that match a SMILES string. */
function detectStructuralAlerts(smiles) {
  if (typeof smiles !== 'string' || !smiles.trim()) return [];
  return STRUCTURAL_ALERTS
    .filter((alert) => alert.pattern.test(smiles))
    .map(({ id, label, category, weight }) => ({ id, label, category, weight }));
}

/**
 * Physicochemical modifiers. These are intentionally small nudges: the
 * structural alerts carry the main signal.
 */
function descriptorModifiers({ molecularWeight, xlogp, tpsa, hBondAcceptors }) {
  const modifiers = [];

  if (xlogp !== null && xlogp > 5) {
    modifiers.push({ label: 'High lipophilicity (XLogP > 5)', delta: 0.35 });
  } else if (xlogp !== null && xlogp < 0) {
    modifiers.push({ label: 'Low lipophilicity (XLogP < 0)', delta: -0.2 });
  }

  if (molecularWeight !== null && molecularWeight > 500) {
    modifiers.push({ label: 'Large molecule (MW > 500 g/mol)', delta: -0.35 });
  }

  if (tpsa !== null && tpsa > 120) {
    modifiers.push({ label: 'High polar surface area (TPSA > 120 A^2)', delta: -0.3 });
  }

  if (hBondAcceptors !== null && hBondAcceptors >= 8) {
    modifiers.push({ label: 'Many H-bond acceptors (>= 8)', delta: -0.15 });
  }

  return modifiers;
}

/**
 * Build the full mutagenicity profile from PubChem-style descriptor fields.
 * Missing descriptors stay null and are never imputed.
 */
function predictMutagenicity(properties = {}) {
  const descriptors = {
    molecularWeight: numberOrNull(properties.molecularWeight),
    xlogp: numberOrNull(properties.xlogp ?? properties.xLogP),
    tpsa: numberOrNull(properties.tpsa),
    hBondDonors: numberOrNull(properties.hBondDonors),
    hBondAcceptors: numberOrNull(properties.hBondAcceptors),
    rotatableBonds: numberOrNull(properties.rotatableBonds),
    complexity: numberOrNull(properties.complexity),
    formula: properties.formula ?? null,
    smiles: typeof properties.smiles === 'string' ? properties.smiles : null,
    inchiKey: properties.inchiKey ?? null,
  };

  const alerts = detectStructuralAlerts(descriptors.smiles);
  const modifiers = descriptorModifiers(descriptors);

  const baseLogit = -3.2;
  const alertLogit = alerts.reduce((sum, alert) => sum + alert.weight, 0);
  const modifierLogit = modifiers.reduce((sum, modifier) => sum + modifier.delta, 0);
  const logit = baseLogit + alertLogit + modifierLogit;

  const probability = 1 / (1 + Math.exp(-logit));
  const score = Math.round(clamp(probability, 0, 1) * 100);

  let classification;
  if (probability >= 0.6) classification = 'Positive';
  else if (probability >= 0.4) classification = 'Equivocal';
  else classification = 'Negative';

  let risk;
  if (probability >= 0.6) risk = 'High';
  else if (probability >= 0.4) risk = 'Moderate';
  else risk = 'Low';

  const coverage = [
    descriptors.smiles,
    descriptors.molecularWeight,
    descriptors.xlogp,
    descriptors.tpsa,
    descriptors.hBondDonors,
    descriptors.hBondAcceptors,
    descriptors.rotatableBonds,
  ].filter((value) => value !== null && value !== undefined && value !== '').length;

  const confidence = descriptors.smiles
    ? Math.round(clamp(55 + coverage * 6, 55, 96))
    : Math.round(clamp(22 + coverage * 4, 20, 45));

  return {
    model: MODEL_NAME,
    version: MODEL_VERSION,
    probability: round(probability, 3),
    score,
    classification,
    risk,
    alerts,
    modifiers,
    coverage,
    confidence,
    decision: {
      baseLogit: round(baseLogit, 2),
      alertLogit: round(alertLogit, 2),
      modifierLogit: round(modifierLogit, 2),
      logit: round(logit, 3),
    },
    descriptors,
    notes: [
      'Predictions combine SMILES structural alerts with physicochemical modifiers in a transparent logistic score.',
      'Decision-support only: not a trained QSAR classifier, an Ames assay, or a regulatory prediction.',
      descriptors.smiles
        ? `Structural alert coverage: ${coverage}/7 descriptors available.`
        : 'No SMILES was available, so structural alerts could not be evaluated; confidence is correspondingly low.',
    ],
  };
}

module.exports = {
  predictMutagenicity,
  detectStructuralAlerts,
  descriptorModifiers,
  STRUCTURAL_ALERTS,
  MODEL_NAME,
  MODEL_VERSION,
};
