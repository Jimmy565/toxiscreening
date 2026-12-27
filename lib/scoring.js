const { MODEL_NAME, MODEL_VERSION } = require('../adme.js');
const {
  MODEL_NAME: MUTAGENICITY_MODEL_NAME,
  MODEL_VERSION: MUTAGENICITY_MODEL_VERSION,
} = require('../mutagenicity.js');
const {
  MODEL_NAME: ACTIVITY_MODEL_NAME,
  MODEL_VERSION: ACTIVITY_MODEL_VERSION,
} = require('../activity.js');

const cleanQuery = (value = '') => String(value).trim();

const looksLikeSmiles = (value) => {
  const query = cleanQuery(value);
  return query.length >= 2
    && /[A-Za-z]/.test(query)
    && /[=#()\[\]\\/0-9]/.test(query)
    && !/\s/.test(query);
};

const looksLikeProtein = (value) => {
  const query = cleanQuery(value).toUpperCase();
  const validResidues = /^[ACDEFGHIKLMNPQRSTVWY]+$/;
  const hasResiduePattern = /[CDEFGHIKLMNPQRSTVWY]/.test(query);
  return query.length >= 8
    && query.length <= 4000
    && validResidues.test(query)
    && hasResiduePattern
    && (query.match(/[CDEFGHIKLMNPQRSTVWY]/g) || []).length >= 3;
};

const looksLikeDna = (value) => {
  const query = cleanQuery(value).toUpperCase();
  const validBases = /^[ACGTN]+$/;
  const hasSequencePattern = /[ACGT]/.test(query);
  return query.length >= 8
    && query.length <= 10000
    && validBases.test(query)
    && hasSequencePattern
    && (query.match(/[ACGT]/g) || []).length >= 4;
};

const detectSequenceType = (value, inputType = 'auto') => {
  const query = cleanQuery(value);

  if (inputType === 'protein') return 'protein';
  if (inputType === 'dna') return 'dna';
  if (!query) return 'compound';
  // Auto-detection only applies to conventionally uppercased sequences.
  // Protein sequences share the same letters as many lowercase drug names
  // (for example "warfarin"), so a lowercase word stays a compound. Users can
  // still force a lowercase sequence with the explicit protein/DNA input type.
  if (query !== query.toUpperCase()) return 'compound';
  if (looksLikeDna(query)) return 'dna';
  if (looksLikeProtein(query)) return 'protein';
  return 'compound';
};

const describeRisk = (score, label) => {
  if (score >= 75) {
    return `${label}: high priority review`;
  }
  if (score >= 55) {
    return `${label}: moderate priority review`;
  }
  return `${label}: low risk signal; confirm with assay`;
};

const getQualityBand = (score) => {
  if (score >= 85) return { label: 'High confidence', className: 'score-high' };
  if (score >= 60) return { label: 'Moderate confidence', className: 'score-medium' };
  return { label: 'Low confidence', className: 'score-low' };
};

const alertTerms = {
  nitroso: 'nitroso',
  azide: 'azide',
  epoxide: 'epoxide',
  quinone: 'quinone',
  aryl: 'aryl',
  benzene: 'benzene',
  halo: 'halo',
  chlor: 'chlor',
  fluoro: 'fluoro',
  bromo: 'bromo',
  nitro: 'nitro',
  sulfonyl: 'sulfonyl',
};

function inferRiskSignals(query, smiles = '', sourceCount = 0, sourceNames = []) {
  const haystack = `${query} ${smiles}`.toLowerCase();
  const triggered = Object.keys(alertTerms).filter((term) => haystack.includes(term));
  const sourceBoost = sourceCount * 10;

  const hazardTriage = Math.min(92, 30 + sourceBoost + triggered.length * 8 + (haystack.length > 20 ? 8 : 0));
  const passPost = Math.min(90, 36 + sourceBoost + triggered.length * 6 + (sourceNames.includes('ChEMBL') ? 8 : 0));
  const toxicity = Math.min(96, 32 + sourceBoost + triggered.length * 11 + (sourceNames.includes('CompTox') ? 10 : 0));
  const mutagenicity = Math.min(94, 28 + sourceBoost + triggered.length * 12 + (sourceNames.includes('CompTox') ? 8 : 0));
  const adme = Math.min(88, 40 + sourceBoost + (sourceNames.includes('ChEMBL') ? 8 : 0) + (haystack.length > 18 ? 6 : 0));

  const confidence = Math.min(100, 50 + sourceCount * 18 + triggered.length * 4);

  return {
    hazardTriage: Math.round(hazardTriage),
    passPost: Math.round(passPost),
    toxicity: Math.round(toxicity),
    mutagenicity: Math.round(mutagenicity),
    adme: Math.round(adme),
    confidence: Math.round(confidence),
    alerts: triggered,
  };
}

function inferSequenceSignals(query, type = 'protein') {
  const length = query.length;
  const gcContent = (query.match(/[GC]/gi) || []).length / Math.max(length, 1);
  const complexity = Math.min(1, gcContent + (length > 20 ? 0.2 : 0));

  const hazardTriage = Math.min(96, 35 + length * 0.8 + (type === 'dna' ? 12 : 8) + complexity * 20);
  const passPost = Math.min(90, 30 + length * 0.6 + (type === 'protein' ? 10 : 5) + complexity * 15);
  const toxicity = Math.min(96, 32 + length * 0.9 + (type === 'dna' ? 14 : 9) + complexity * 18);
  const mutagenicity = Math.min(96, 28 + length * 0.8 + (type === 'dna' ? 18 : 8) + complexity * 20);
  const adme = Math.min(90, 40 + length * 0.5 + (type === 'protein' ? 12 : 8) + complexity * 14);
  const confidence = Math.min(100, 52 + length * 0.7 + (type === 'dna' ? 9 : 7));

  return {
    hazardTriage: Math.round(hazardTriage),
    passPost: Math.round(passPost),
    toxicity: Math.round(toxicity),
    mutagenicity: Math.round(mutagenicity),
    adme: Math.round(adme),
    confidence: Math.round(confidence),
    alerts: [type === 'dna' ? 'DNA sequence' : 'Protein sequence'],
  };
}

function buildExpertSummary(query, sources, scores, type = 'compound') {
  const quality = getQualityBand(scores.confidence);
  const status = scores.toxicity >= 75 || scores.mutagenicity >= 75 ? 'Requires hazard review' : 'Candidate for further evaluation';

  const isSequence = type === 'protein' || type === 'dna';
  const [sequenceLabel] = isSequence ? [type === 'dna' ? 'DNA' : 'Protein'] : [''];

  return {
    query,
    type,
    status,
    sourceCount: sources.length,
    dataSummary: isSequence
      ? `${sequenceLabel} sequence analyzed with ToxiScreen biomolecule logic. No small-molecule database match was required for this interpretation.`
      : sources.length
        ? `Cross-referenced with ${sources.length} public chemistry sources and a confidence score of ${scores.confidence}/100.`
        : 'No high-confidence public match could be confirmed from the selected online sources.',
    quality,
    analysisProfiles: {
      passPost: isSequence
        ? {
            label: 'Sequence activity signal',
            method: 'Sequence length and composition heuristic; no structure-based activity model is applied to sequences.',
          }
        : {
            label: ACTIVITY_MODEL_NAME,
            method: `${ACTIVITY_MODEL_NAME} (${ACTIVITY_MODEL_VERSION}): broad PASS-style spectrum of 20 chemotype classes (anti-inflammatory, kinase, antimicrobial, antifungal, antimalarial, antidiabetic, cardiovascular, CNS/GPCR, antidepressant, opioid, antihistamine, antipsychotic, anticoagulant, antiulcer, cytotoxicity, antioxidant, endocrine, DNA interaction, nucleoside/antiviral, membrane/surfactant) scored from SMILES features and physicochemical modifiers. Not a PASS/POST replacement or a trained QSAR classifier.`,
          },
      adme: {
        label: MODEL_NAME,
        method: `${MODEL_NAME} (${MODEL_VERSION}): SwissADME-style physicochemical, lipophilicity, water-solubility, pharmacokinetic (GI, BBB, P-gp substrate/inhibitor, CYP1A2/2C19/2C9/2D6/3A4 inhibition and substrate calls, Caco-2 permeability, plasma-protein binding, renal clearance, half-life, log Kp), drug-likeness (Lipinski, Ghose, Veber, Egan, Muegge, bioavailability score) and medicinal-chemistry (PAINS/Brenk alerts, lead-likeness, synthetic accessibility) sections computed from PubChem descriptors and SMILES. Not an official SwissADME calculation.`,
      },
      toxicity: {
        label: 'ToxiScreen hazard triage',
        method: 'Structure/name alert screening and public toxicology context; not an official regulatory prediction.',
      },
      mutagenicity: isSequence
        ? {
            label: 'Mutagenicity signal triage',
            method: 'Sequence length and composition heuristic; no structure-based mutagenicity model is applied to sequences.',
          }
        : {
            label: MUTAGENICITY_MODEL_NAME,
            method: `${MUTAGENICITY_MODEL_NAME} (${MUTAGENICITY_MODEL_VERSION}): SMILES structural-alert toxicophores combined with physicochemical modifiers in a transparent logistic score. Decision-support only; not a trained QSAR classifier or an Ames assay.`,
          },
    },
    notes: isSequence
      ? [
          describeRisk(scores.hazardTriage, `${sequenceLabel} hazard triage`),
          describeRisk(scores.passPost, `${sequenceLabel} activity signal`),
          describeRisk(scores.toxicity, `${sequenceLabel} toxicity signal`),
          describeRisk(scores.mutagenicity, `${sequenceLabel} mutagenicity signal`),
          describeRisk(scores.adme, `${sequenceLabel} ADME signal`),
        ]
      : [
          describeRisk(scores.hazardTriage, 'Hazard triage'),
          describeRisk(scores.passPost, 'Activity model'),
          describeRisk(scores.toxicity, 'Toxicity'),
          describeRisk(scores.mutagenicity, 'Mutagenicity model risk'),
          describeRisk(scores.adme, 'ADME'),
        ],
  };
}

module.exports = {
  cleanQuery,
  looksLikeSmiles,
  looksLikeProtein,
  looksLikeDna,
  detectSequenceType,
  describeRisk,
  getQualityBand,
  alertTerms,
  inferRiskSignals,
  inferSequenceSignals,
  buildExpertSummary,
};
