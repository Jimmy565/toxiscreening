/**
 * ToxiScreen Activity model v2
 *
 * A dependency-free, deterministic structure-based activity-priority model.
 * It complements the ADME and mutagenicity models by turning a PubChem
 * structure into a broad PASS-style spectrum of predicted bioactivity
 * classes. Each class is scored from transparent, literature-motivated
 * chemotype features plus a few physicochemical modifiers, and the weighted
 * evidence is passed through a logistic function to give a Pa (probability
 * the class is active) and Pi (1 - Pa).
 *
 * v2 widens the spectrum from 10 to 20 classes, adding antifungal,
 * antimalarial, antidiabetic, cardiovascular, antidepressant,
 * opioid-analgesic, antihistamine, antipsychotic, anticoagulant and
 * antiulcer chemotypes. Physicochemical modifiers only apply once a
 * structural feature for that class has matched, so a plain aromatic ring
 * cannot masquerade as a predicted activity. The model reports every matched
 * feature so a reviewer can audit the result. The overall activity score is
 * the strongest predicted class probability (higher = more predicted
 * bioactivity, matching the app-wide "higher score needs more attention"
 * convention).
 *
 * This is NOT a trained QSAR classifier, a PASS/POST replacement, or an
 * experimental assay. It is decision-support built from published chemotype
 * knowledge.
 */

const { analyzeSmiles } = require('./adme.js');

const MODEL_NAME = 'ToxiScreen Activity model v2';
const MODEL_VERSION = '2.0';

const numberOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
};

const round = (value, digits = 3) => (value === null ? null : Number(value.toFixed(digits)));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const sigmoid = (value) => 1 / (1 + Math.exp(-value));
const has = (value) => value !== null && value !== undefined;
const inRange = (value, min, max) => has(value) && value >= min && value <= max;
const countMatches = (text, pattern) => (text.match(pattern) || []).length;

/* Shared SMILES motifs. Patterns accept both aromatic (lowercase) and
   Kekulé (uppercase) forms because PubChem returns either. */
const CARBOXYLIC_ACID = /C\(=O\)O|C\(=O\)\[O-\]|OC\(=O\)/;
const ACETATE = /OC\(=O\)C|OC\(=O\)/;
const ARYLPROPIONIC = /C\(C\)C\(=O\)O|CC\(C\)C\(=O\)O/;
const NITRO = /\[N\+\]\(\[O-\]\)=O|\[N\+\]\(=O\)\[O-\]|N\(=O\)=O/;
const SULFONAMIDE = /S\(=O\)\(=O\)N|NS\(=O\)\(=O\)/;
const SULFONATE = /S\(=O\)\(=O\)O[Cc]|OS\(=O\)\(=O\)/;
const BASIC_NITROGEN = /\[NH2\]|\[NH\]|\[N\]|N1CC|N\(C\)C(?!\(=O\))/;
const PIPERIDINE = /N1CCNCC1|N1CCCCC1|N1CCCC1|C1CCNCC1|C1CNCCN1/;
const AMINOPYRIMIDINE = /c1ncnc|c1ncn|n1cnc|n1ccc\(n\)|c1ncc\(n\)nc1/;
const QUINAZOLINE = /c1ccc2ncncc2c1|c1ncc2ccccc2n1|c1ncnc2ccccc12|c1ccc2ncnc2c1/;
const INDOLE = /c1ccc2\[nH\]ccc2c1|c1ccc2[nH]cc2c1/;
const BETA_LACTAM = /C1\(=O\)NC1|C1\(=O\)NCC1|N1C\(=O\)C1/;
const QUATERNARY_N = /\[N\+\]/;
const CATECHOL = /c1ccc\(O\)c\(O\)c1|Oc1ccccc1O|c1cc\(O\)c\(O\)cc1/;
const HYDROQUINONE = /Oc1ccc\(O\)cc1|c1cc\(O\)ccc1O/;
const THIOL = /\[SH\]|S[H]/;
const STEROID = /C1CCC2|C12CCC3|C1CC2CCC3|C2CCC3C/;
const ACRIDINE = /c1ccc2nc3ccccc3cc2c1|c1ccc2cc3ccccc3cc2c1/;
const ANTHRAQUINONE = /C1=CC\(=O\)C2=CC=CC=C2C1=O|O=C1c2ccccc2C\(=O\)c2ccccc21/;
const PURINE = /ncn2|n1cnc2|n1cnc|n1c\(N\)nc2|c1ncnc2|n1cncc2/;
const PYRIMIDINONE = /c1nc\(=O\)\[nH\]c\(=O\)|C1=NC\(=O\)NC\(=O\)N1|c1nc\(=O\)nc\(=O\)/;
const SUGAR = /C1OC\(|OC1OC\(|OC1C\(O\)|OC1C\(CO\)|C1OC\(CO\)/;
const LONG_ALKYL = /C{8,}/;
const SULFATE_HEAD = /S\(=O\)\(=O\)\[O-\]|OS\(=O\)\(=O\)/;
const PEG = /OCCO|COCCO/;
const METHYLXANTHINE = /N1C=NC2=C1C\(=O\)N|Cn1cnc2c1c\(=O\)n\(C\)c\(=O\)n2/;
const MICHAEL_ACCEPTOR = /C[0-9]?=CC\(=O\)|C=C\([^)]*\)C\(=O\)|C=CC=O/;

/* v2 expansion patterns. Aromatic lowercase and Kekulé uppercase encodings
   are both accepted because PubChem returns either style. */
const AZOLE = /c1ncncc1|c1ncnn1|n1cnnc1|n1cncn1|c1ncc\[nH\]1|C1=CN=CN=C1|C1=NN=CN1|n1ccnc1|n1cncc1/;
const BENZIMIDAZOLE = /c[0-9]nc[0-9]ccccc[0-9]\[nH\][0-9]|c[0-9]ccc[0-9]\[nH\]c[0-9]c[0-9]|c[0-9]ccc[0-9]nc[0-9]c[0-9]|c1ccc2\[nH\]cnc2c1|c1ccc2nc\[nH\]c2c1|c1ccc2ncnc2c1|C1=CC=C2NC=NC2=C1|C1=CC=C2N=CN=C2C1/;
const SULFOXIDE = /S\(=O\)|\[S\]\(=O\)/;
const AMINOQUINOLINE = /Nc1ccnc2ccccc12|Nc1ccc2ncccc2c1|NC1=CC=NC2=CC=CC=C12|NC1=CC=C2N=CC=CC2=C1/;
const QUINOLINE = /c1ccc2ncccc2c1|c1ccc2ncncc2c1|c1ccc2nc3ccccc3cc2c1|C1=CC=C2N=CC=CC2=C1/;
const ENDOPEROXIDE = /O1OC|C1OOC|OO1/;
const BIGUANIDE = /C\(=N\)N.{0,4}C\(=N\)N|N=C\(N\)N.{0,4}C\(=N\)N|NC\(=N\)NC\(=N\)N/;
const SULFONYLUREA = /S\(=O\)\(=O\)NC\(=O\)N|NS\(=O\)\(=O\)NC\(=O\)|S\(=O\)\(=O\)NC\(=O\)/;
const THIAZOLIDINEDIONE = /C1\(=O\)NC\(=O\)CS1|S1CC\(=O\)NC1=O|C1C\(=O\)NC\(=O\)S1/;
const GLIPTIN = /F\[C@H\]1CCN|F\[C@@H\]1CCN|C#N.*F/;
const BETA_BLOCKER = /CC\(O\)COc1|NCC\(O\)COc1|CC\(O\)CNCc1ccccc1|OCC\(O\)CN/;
const ACE_INHIBITOR = /N1CCC.{0,8}1C\(=O\)O|N1CCCC1C\(=O\)O|C1CCCN1C\(=O\)/;
const STATIN = /CC\(O\)CC\(O\)CC\(=O\)O|C\[C@H\]\(O\)C\[C@H\]\(O\)CC\(=O\)O|C\[C@@H\]\(O\)C\[C@@H\]\(O\)CC\(=O\)O/;
const DIHYDROPYRIDINE = /C1=C\(C\)NC\(C\)=C|C1=C\(C\)N=C\(C\)C=C1|C1=C\(C\)NC\(C\)=C1/;
const TETRAZOLE = /c1nnn\[nH\]1|c1nnnn1|C1=NN=NN1/;
const SSRI = /OCC\(N\)C|Oc[0-9]ccc\(cc[0-9]\)C\(F\)\(F\)F|OCCNC|C\(F\)\(F\)F.*OCC/;
const TRICYCLIC = /C1c2ccccc2CCc2ccccc21|C1=Cc2ccccc2CCc2ccccc21|C1c2ccccc2C=CCc2ccccc21|c1ccc2c\(c1\)CCc1ccccc1N2/;
const PROPARGLYAMINE = /C#CCN|NCC#C/;
const OPIATE_SCAFFOLD = /C\[C@?\]23c4c5ccc\(O\)|c4c5ccc\(O\)c4O|O\[C@H\]2\[C@@H\]|C23C4=C5C=CC\(O\)=C4O/;
const PHENYL_PIPERIDINE = /N1CCC\(CC1\)C\(=O\)|N1CCC\(CC1\)c1ccccc1|C1CCN\(CC1\)C\(=O\)|N1CCC\(CC1\)C/;
const DIARYL_KETONE = /C\(=O\).{0,24}c1ccccc1.*c1ccccc1/;
const DIARYL_METHINE = /C\(c[0-9][a-z()=]{0,24}\)c[0-9]/;
const BENZHYDRYL = /C\(c1ccccc1\)\(c1ccccc1\)|C\(c1ccccc1\)c1ccccc1/;
const ETHYLENEDIAMINE = /NCCN|N\(C\)CCN/;
const ETHANOLAMINE = /OCCN|NCCO/;
const PIPERAZINE = /N1CCN|C1CNCCN1|C1CN\(CCN1\)/;
const PHENOTHIAZINE = /c1ccc2c\(c1\)Nc1ccccc1S2|c1ccc2c\(c1\)Sc1ccccc1N2|N1c2ccccc2Sc2ccccc21|N1c2ccccc2Sc2ccc\([^)]*\)cc21|C1=CC=C2NC3=CC=CC=C3SC2=C1/;
const BUTYROPHENONE = /C\(=O\)CCC1CCN|C\(=O\)CCCN1|C\(=O\)CCC1CCN/;
const COUMARIN = /c1ccc2c\(c1\)oc\(=O\)cc2|O=C1C=Cc2ccccc2O1|c1ccc2c\(c1\)oc\(=O\)c2|c1c\(O\)c2ccccc2oc1=O|O=c1oc2ccccc2c\(O\)c1/;
const OXAZOLIDINONE = /C1\(=O\)NCC\(C1\)|N1C\(=O\)COC1|C1\(=O\)NCC1/;
const GUANIDINE = /C\(=N\)N|N=C\(N\)N|NC\(=N\)NC/;
const IMIDAZOLE = /c[0-9]c\(.{1,30}\)nc\[nH\][0-9]|c1ncc\[nH\]1|c1ncncc1|n1ccnc1|C1=CN=CN1/;
const CYCLOHEXANOL_AMINE = /C1CCCCC1O|OC1CCCCC1|C1\(O\)CCCCC1/;

const structure = (label, weight, pattern) => ({ label, weight, kind: 'structure', pattern });
const descriptor = (label, weight, test) => ({ label, weight, kind: 'descriptor', test });

/**
 * Curated activity classes. `base` is the baseline logit (no evidence), and
 * each matched feature contributes a transparent additive weight.
 */
const ACTIVITY_CLASSES = [
  {
    id: 'anti-inflammatory',
    label: 'Anti-inflammatory / COX-inhibitor-like',
    category: 'NSAID chemotype',
    base: -2.5,
    features: [
      structure('Carboxylic acid', 1.6, CARBOXYLIC_ACID),
      structure('Arylpropionic acid', 0.8, ARYLPROPIONIC),
      descriptor('Aromatic ring present', 0.5, (d) => has(d.aromaticAtoms) && d.aromaticAtoms > 0),
      descriptor('Acetate / ester', 0.5, (d) => has(d.smiles) && ACETATE.test(d.smiles)),
      descriptor('Drug-like size (MW 150-400)', 0.3, (d) => inRange(d.molecularWeight, 150, 400)),
      descriptor('Moderate lipophilicity (XLogP 1-4)', 0.3, (d) => inRange(d.xlogp, 1, 4)),
    ],
  },
  {
    id: 'kinase-inhibition',
    label: 'Kinase inhibition (hinge-binder-like)',
    category: 'ATP-competitive chemotype',
    base: -2.6,
    features: [
      structure('Aminopyrimidine', 1.8, AMINOPYRIMIDINE),
      structure('Quinazoline', 2.6, QUINAZOLINE),
      structure('Indole / indazole', 1.0, INDOLE),
      structure('Nitrile', 0.5, /C#N/),
      structure('Sulfonamide', 0.6, SULFONAMIDE),
      descriptor('Kinase-like size (MW 250-550)', 0.3, (d) => inRange(d.molecularWeight, 250, 550)),
      descriptor('Polar hinge region (TPSA 50-140)', 0.3, (d) => inRange(d.tpsa, 50, 140)),
    ],
  },
  {
    id: 'antimicrobial',
    label: 'Antimicrobial (antibacterial)',
    category: 'Anti-infective chemotype',
    base: -2.8,
    features: [
      structure('Nitro group', 1.2, NITRO),
      structure('Nitro heterocycle', 1.5, /\[N\+\]\(=O\)\[O-\].{0,8}n1|\[N\+\]\(\[O-\]\)=O.{0,8}n1/),
      structure('Sulfonamide', 1.0, SULFONAMIDE),
      structure('Beta-lactam', 1.6, BETA_LACTAM),
      structure('Quaternary ammonium', 0.9, QUATERNARY_N),
      structure('Aryl fluoride', 0.4, /cF|c\(F\)/),
    ],
  },
  {
    id: 'cytotoxicity',
    label: 'Cytotoxicity / antiproliferative',
    category: 'Reactive / stress chemotype',
    base: -2.4,
    features: [
      structure('Michael acceptor', 1.6, MICHAEL_ACCEPTOR),
      structure('Epoxide', 1.7, /C1OC1|C1CO1|C2OC2|C2CO2/),
      structure('Quinone', 1.8, /C1=CC\(=O\)C=CC1=O|O=C1C=CC\(=O\)C=C1/),
      structure('Alkyl halide', 1.2, /C(?:Cl|Br|I)|C\((?:Cl|Br|I)\)/),
      structure('Sulfonate ester', 1.4, SULFONATE),
      structure('Nitro group', 0.6, NITRO),
      descriptor('High lipophilicity (XLogP > 4)', 0.5, (d) => has(d.xlogp) && d.xlogp > 4),
      descriptor('Large molecule (MW > 400)', 0.3, (d) => has(d.molecularWeight) && d.molecularWeight > 400),
      descriptor('Low polar surface (TPSA < 90)', 0.2, (d) => has(d.tpsa) && d.tpsa < 90),
    ],
  },
  {
    id: 'cns-gpcr',
    label: 'CNS / GPCR-active',
    category: 'Neuroactive chemotype',
    base: -2.6,
    features: [
      structure('Basic nitrogen', 1.0, BASIC_NITROGEN),
      structure('Piperidine / piperazine / pyrrolidine', 1.2, PIPERIDINE),
      structure('Amphetamine-like side chain', 1.2, /CC\(N\)Cc1ccccc1|CC\(N\)C\(C\)c1ccccc1/),
      structure('Methylxanthine', 1.8, METHYLXANTHINE),
      descriptor('Aromatic ring present', 0.4, (d) => has(d.aromaticAtoms) && d.aromaticAtoms > 0),
      descriptor('CNS-like lipophilicity (XLogP 1-4)', 0.5, (d) => inRange(d.xlogp, 1, 4)),
      descriptor('Low polar surface (TPSA < 90)', 0.5, (d) => has(d.tpsa) && d.tpsa < 90),
      descriptor('Small molecule (MW < 400)', 0.3, (d) => has(d.molecularWeight) && d.molecularWeight < 400),
    ],
  },
  {
    id: 'antioxidant',
    label: 'Antioxidant (radical-scavenging)',
    category: 'Redox-active chemotype',
    base: -2.8,
    features: [
      structure('Catechol', 3.0, CATECHOL),
      structure('Hydroquinone', 2.2, HYDROQUINONE),
      structure('Polyphenol (>= 3 phenolic OH)', 1.4, /(?:c\(O\)|cO).*(?:c\(O\)|cO).*(?:c\(O\)|cO)/),
      structure('Thiol', 1.4, THIOL),
      descriptor('Aromatic ring present', 0.3, (d) => has(d.aromaticAtoms) && d.aromaticAtoms > 0),
    ],
  },
  {
    id: 'endocrine',
    label: 'Endocrine / steroid-hormone-like',
    category: 'Nuclear-receptor chemotype',
    base: -2.9,
    features: [
      structure('Steroid scaffold', 2.4, STEROID),
      structure('Phenolic ring', 0.5, /c\(O\)|cO/),
      structure('Ring ketone', 0.4, /C[0-9]?=O|C\(=O\)/),
      descriptor('Hormone-like size (MW 250-400)', 0.4, (d) => inRange(d.molecularWeight, 250, 400)),
      descriptor('Lipophilic (XLogP 2.5-6)', 0.4, (d) => inRange(d.xlogp, 2.5, 6)),
    ],
  },
  {
    id: 'dna-interaction',
    label: 'DNA interaction / intercalation',
    category: 'Genotoxic chemotype',
    base: -2.9,
    features: [
      structure('Acridine / fused polyaromatic', 3.6, ACRIDINE),
      structure('Anthraquinone', 2.4, ANTHRAQUINONE),
      structure('Basic side chain', 0.5, BASIC_NITROGEN),
      descriptor('High aromatic proportion (> 0.6)', 0.5, (d) => has(d.aromaticProportion) && d.aromaticProportion > 0.6),
      descriptor('Polycyclic size (MW > 250)', 0.3, (d) => has(d.molecularWeight) && d.molecularWeight > 250),
    ],
  },
  {
    id: 'nucleoside-antiviral',
    label: 'Nucleoside / antiviral-like',
    category: 'Nucleic-acid analogue',
    base: -3.0,
    features: [
      structure('Purine / deazapurine', 2.0, PURINE),
      structure('Pyrimidinone', 1.6, PYRIMIDINONE),
      structure('Sugar-like ring', 1.4, SUGAR),
      structure('Acyclic linker', 0.8, PEG),
      descriptor('Polar (TPSA > 100)', 0.3, (d) => has(d.tpsa) && d.tpsa > 100),
      descriptor('Nucleoside-like size (MW < 400)', 0.2, (d) => has(d.molecularWeight) && d.molecularWeight < 400),
    ],
  },
  {
    id: 'membrane-surfactant',
    label: 'Membrane / surfactant-like',
    category: 'Amphiphile chemotype',
    base: -3.0,
    features: [
      structure('Long alkyl chain (>= 8 C)', 2.0, LONG_ALKYL),
      structure('Sulfate / sulfonate head', 1.0, SULFATE_HEAD),
      structure('PEG / ether linker', 0.6, PEG),
      descriptor('Flexible chain (>= 10 rotatable bonds)', 0.4, (d) => has(d.rotatableBonds) && d.rotatableBonds >= 10),
      descriptor('High lipophilicity (XLogP > 5)', 0.4, (d) => has(d.xlogp) && d.xlogp > 5),
    ],
  },
  /* ----- v2 spectrum expansion ----- */
  {
    id: 'antifungal',
    label: 'Antifungal (azole-like)',
    category: 'Anti-infective chemotype',
    base: -2.6,
    features: [
      structure('Azole ring', 2.0, AZOLE),
      structure('Benzimidazole', 0.8, BENZIMIDAZOLE),
      structure('Halogenated aromatic', 0.5, /c\(Cl\)|c\(F\)|cCl|cF/),
      descriptor('Aromatic ring present', 0.3, (d) => has(d.aromaticAtoms) && d.aromaticAtoms > 0),
      descriptor('Antifungal-like size (MW 200-600)', 0.3, (d) => inRange(d.molecularWeight, 200, 600)),
      descriptor('Lipophilic (XLogP 1-6)', 0.4, (d) => inRange(d.xlogp, 1, 6)),
    ],
  },
  {
    id: 'antimalarial',
    label: 'Antimalarial (quinoline / peroxide)',
    category: 'Antiparasitic chemotype',
    base: -2.7,
    features: [
      structure('4-Aminoquinoline', 2.8, AMINOQUINOLINE),
      structure('Quinoline scaffold', 1.0, QUINOLINE),
      structure('Endoperoxide (artemisinin-like)', 2.4, ENDOPEROXIDE),
      structure('Biguanide', 1.4, BIGUANIDE),
      structure('Sesquiterpene lactone', 0.6, /C1\(=O\)OC|OC\(=O\)C1/),
      descriptor('Antimalarial-like size (MW 250-500)', 0.3, (d) => inRange(d.molecularWeight, 250, 500)),
      descriptor('Lipophilic (XLogP 2-6)', 0.3, (d) => inRange(d.xlogp, 2, 6)),
    ],
  },
  {
    id: 'antidiabetic',
    label: 'Antidiabetic (glucose-lowering)',
    category: 'Metabolic chemotype',
    base: -2.4,
    features: [
      structure('Sulfonylurea', 2.6, SULFONYLUREA),
      structure('Biguanide', 2.2, BIGUANIDE),
      structure('Thiazolidinedione', 2.6, THIAZOLIDINEDIONE),
      structure('Gliptin-like nitrile / fluoropyrrolidine', 1.8, GLIPTIN),
      structure('Trifluoromethyl', 0.6, /C\(F\)\(F\)F/),
      descriptor('Aromatic ring present', 0.3, (d) => has(d.aromaticAtoms) && d.aromaticAtoms > 0),
      descriptor('Oral-drug size (MW 100-400)', 0.3, (d) => inRange(d.molecularWeight, 100, 400)),
      descriptor('Moderate lipophilicity (XLogP 1-5)', 0.3, (d) => inRange(d.xlogp, 1, 5)),
    ],
  },
  {
    id: 'cardiovascular',
    label: 'Cardiovascular (beta-blocker / ACE / CCB / statin)',
    category: 'Cardioactive chemotype',
    base: -2.8,
    features: [
      structure('Beta-blocker aryloxypropanolamine', 2.6, BETA_BLOCKER),
      structure('ACE-inhibitor proline carboxylate', 2.6, ACE_INHIBITOR),
      structure('Statin dihydroxyheptanoate', 2.8, STATIN),
      structure('Dihydropyridine calcium channel blocker', 2.4, DIHYDROPYRIDINE),
      structure('Tetrazole (ARB-like)', 1.8, TETRAZOLE),
      descriptor('Aromatic ring present', 0.3, (d) => has(d.aromaticAtoms) && d.aromaticAtoms > 0),
      descriptor('Cardioactive size (MW 200-500)', 0.3, (d) => inRange(d.molecularWeight, 200, 500)),
      descriptor('Moderate lipophilicity (XLogP 1-5)', 0.3, (d) => inRange(d.xlogp, 1, 5)),
      descriptor('Polar but permeable (TPSA 40-140)', 0.2, (d) => inRange(d.tpsa, 40, 140)),
    ],
  },
  {
    id: 'antidepressant',
    label: 'Antidepressant (SSRI / tricyclic)',
    category: 'Neuroactive chemotype',
    base: -2.9,
    features: [
      structure('Aryloxypropanamine (SSRI-like)', 2.2, SSRI),
      structure('Dibenzocycloheptene / tricyclic', 2.6, TRICYCLIC),
      structure('Propargylamine (MAOI-like)', 1.8, PROPARGLYAMINE),
      structure('Piperidine / piperazine side chain', 0.8, PIPERIDINE),
      descriptor('Aromatic ring present', 0.3, (d) => has(d.aromaticAtoms) && d.aromaticAtoms > 0),
      descriptor('CNS-like lipophilicity (XLogP 2-5)', 0.3, (d) => inRange(d.xlogp, 2, 5)),
      descriptor('Low polar surface (TPSA < 90)', 0.4, (d) => has(d.tpsa) && d.tpsa < 90),
      descriptor('CNS-like size (MW 200-450)', 0.3, (d) => inRange(d.molecularWeight, 200, 450)),
    ],
  },
  {
    id: 'opioid-analgesic',
    label: 'Opioid / analgesic-like',
    category: 'Analgesic chemotype',
    base: -2.7,
    features: [
      structure('Morphinan / opiate scaffold', 2.6, OPIATE_SCAFFOLD),
      structure('4-Phenylpiperidine', 2.4, PHENYL_PIPERIDINE),
      structure('Diaryl ketone (methadone-like)', 1.8, DIARYL_KETONE),
      structure('Cyclohexanol amine (tramadol-like)', 1.6, CYCLOHEXANOL_AMINE),
      structure('Basic nitrogen', 0.4, BASIC_NITROGEN),
      descriptor('Aromatic ring present', 0.3, (d) => has(d.aromaticAtoms) && d.aromaticAtoms > 0),
      descriptor('Lipophilic (XLogP 2-5)', 0.3, (d) => inRange(d.xlogp, 2, 5)),
      descriptor('Analgesic-like size (MW 250-500)', 0.3, (d) => inRange(d.molecularWeight, 250, 500)),
    ],
  },
  {
    id: 'antihistamine',
    label: 'Antihistamine (H1-like)',
    category: 'Anti-allergy chemotype',
    base: -2.7,
    features: [
      structure('Benzhydryl / diaryl methine', 2.2, BENZHYDRYL),
      structure('Diaryl methine', 1.8, DIARYL_METHINE),
      structure('Ethylenediamine linker', 1.2, ETHYLENEDIAMINE),
      structure('Ethanolamine linker', 1.0, ETHANOLAMINE),
      structure('Piperazine / piperidine', 0.8, PIPERAZINE),
      descriptor('Aromatic ring present', 0.3, (d) => has(d.aromaticAtoms) && d.aromaticAtoms > 0),
      descriptor('Lipophilic (XLogP 2-5)', 0.4, (d) => inRange(d.xlogp, 2, 5)),
      descriptor('Low polar surface (TPSA < 90)', 0.3, (d) => has(d.tpsa) && d.tpsa < 90),
      descriptor('Antihistamine-like size (MW 200-500)', 0.3, (d) => inRange(d.molecularWeight, 200, 500)),
    ],
  },
  {
    id: 'antipsychotic',
    label: 'Antipsychotic (phenothiazine / butyrophenone)',
    category: 'Neuroleptic chemotype',
    base: -2.8,
    features: [
      structure('Phenothiazine', 2.8, PHENOTHIAZINE),
      structure('Butyrophenone', 2.6, BUTYROPHENONE),
      structure('Piperazine side chain', 1.0, PIPERAZINE),
      structure('Basic nitrogen', 0.4, BASIC_NITROGEN),
      descriptor('Aromatic ring present', 0.3, (d) => has(d.aromaticAtoms) && d.aromaticAtoms > 0),
      descriptor('Lipophilic (XLogP 2-5)', 0.3, (d) => inRange(d.xlogp, 2, 5)),
      descriptor('Neuroleptic-like size (MW 250-500)', 0.3, (d) => inRange(d.molecularWeight, 250, 500)),
    ],
  },
  {
    id: 'anticoagulant',
    label: 'Anticoagulant (coumarin / direct oral)',
    category: 'Hemostasis chemotype',
    base: -2.8,
    features: [
      structure('Coumarin scaffold', 2.6, COUMARIN),
      structure('Oxazolidinone (direct oral anticoagulant)', 1.8, OXAZOLIDINONE),
      structure('Tetrazole', 0.8, TETRAZOLE),
      descriptor('Aromatic ring present', 0.3, (d) => has(d.aromaticAtoms) && d.aromaticAtoms > 0),
      descriptor('Anticoagulant-like size (MW 250-500)', 0.3, (d) => inRange(d.molecularWeight, 250, 500)),
      descriptor('Moderate lipophilicity (XLogP 1-5)', 0.3, (d) => inRange(d.xlogp, 1, 5)),
      descriptor('Polar surface (TPSA 40-160)', 0.2, (d) => inRange(d.tpsa, 40, 160)),
    ],
  },
  {
    id: 'antiulcer',
    label: 'Antiulcer (PPI / H2-blocker-like)',
    category: 'Acid-suppression chemotype',
    base: -2.8,
    features: [
      structure('Benzimidazole', 1.4, BENZIMIDAZOLE),
      structure('Sulfoxide', 1.6, SULFOXIDE),
      structure('Guanidine / H2-blocker', 1.8, GUANIDINE),
      structure('Imidazole', 0.8, IMIDAZOLE),
      structure('Azole ring', 0.6, AZOLE),
      descriptor('Acid-suppressant size (MW 200-450)', 0.3, (d) => inRange(d.molecularWeight, 200, 450)),
      descriptor('Moderate lipophilicity (XLogP 1-4)', 0.2, (d) => inRange(d.xlogp, 1, 4)),
    ],
  },
];

/**
 * Evaluate every activity class for a structure. Returns the full profile
 * array sorted by descending Pa, with matched evidence and logistic terms.
 * Descriptor modifiers are skipped when no structural feature matched.
 */
function detectActivityClasses(properties = {}) {
  const smilesInfo = analyzeSmiles(properties.smiles);
  const descriptors = {
    molecularWeight: numberOrNull(properties.molecularWeight),
    xlogp: numberOrNull(properties.xlogp ?? properties.xLogP),
    tpsa: numberOrNull(properties.tpsa),
    hBondDonors: numberOrNull(properties.hBondDonors),
    hBondAcceptors: numberOrNull(properties.hBondAcceptors),
    rotatableBonds: numberOrNull(properties.rotatableBonds),
    complexity: numberOrNull(properties.complexity),
    heavyAtoms: smilesInfo.heavyAtoms,
    aromaticAtoms: smilesInfo.aromaticAtoms,
    aromaticProportion: smilesInfo.aromaticProportion,
    formula: properties.formula ?? null,
    smiles: typeof properties.smiles === 'string' && properties.smiles.trim() ? properties.smiles : null,
    inchiKey: properties.inchiKey ?? null,
  };

  const smiles = descriptors.smiles || '';

  const profiles = ACTIVITY_CLASSES.map((activityClass) => {
    const structuralFeatures = activityClass.features.filter((feature) => feature.kind === 'structure');
    const descriptorFeatures = activityClass.features.filter((feature) => feature.kind === 'descriptor');

    const structuralEvidence = structuralFeatures
      .filter((feature) => feature.pattern.test(smiles))
      .map(({ label, weight, kind }) => ({ label, weight, kind }));

    const descriptorEvidence = structuralEvidence.length
      ? descriptorFeatures
        .filter((feature) => feature.test(descriptors))
        .map(({ label, weight, kind }) => ({ label, weight, kind }))
      : [];

    const evidence = [...structuralEvidence, ...descriptorEvidence];
    const featureLogit = evidence.reduce((sum, item) => sum + item.weight, 0);
    const logit = activityClass.base + featureLogit;
    const pa = sigmoid(logit);

    return {
      id: activityClass.id,
      label: activityClass.label,
      category: activityClass.category,
      pa: round(pa, 3),
      pi: round(1 - pa, 3),
      evidence,
      decision: {
        baseLogit: round(activityClass.base, 2),
        featureLogit: round(featureLogit, 2),
        logit: round(logit, 3),
      },
    };
  }).sort((a, b) => b.pa - a.pa);

  return { descriptors, profiles };
}

/**
 * Build the full activity profile from PubChem-style descriptor fields.
 * Missing descriptors stay null and are never imputed.
 */
function predictActivity(properties = {}) {
  const { descriptors, profiles } = detectActivityClasses(properties);

  const coverage = [
    descriptors.smiles,
    descriptors.molecularWeight,
    descriptors.xlogp,
    descriptors.tpsa,
    descriptors.hBondDonors,
    descriptors.hBondAcceptors,
    descriptors.rotatableBonds,
  ].filter((value) => value !== null && value !== undefined && value !== '').length;

  const top = profiles[0];
  const breadth = profiles.filter((profile) => profile.pa >= 0.5).length;
  const score = Math.round(clamp(top.pa, 0, 0.99) * 100);

  let classification;
  if (top.pa >= 0.7) classification = 'High';
  else if (top.pa >= 0.5) classification = 'Moderate';
  else classification = 'Low';

  const confidence = descriptors.smiles
    ? Math.round(clamp(52 + coverage * 6, 52, 96))
    : Math.round(clamp(20 + coverage * 4, 18, 44));

  return {
    model: MODEL_NAME,
    version: MODEL_VERSION,
    score,
    probability: top.pa,
    classification,
    topActivity: top.label,
    topCategory: top.category,
    breadth,
    classCount: profiles.length,
    profiles,
    coverage,
    confidence,
    topThree: profiles.slice(0, 3).map((profile) => ({
      id: profile.id,
      label: profile.label,
      pa: profile.pa,
    })),
    descriptors,
    notes: [
      `v2 evaluates ${profiles.length} PASS-style bioactivity classes, including anti-inflammatory, kinase, antimicrobial, antifungal, antimalarial, antidiabetic, cardiovascular, CNS/antidepressant, opioid, antihistamine, antipsychotic, anticoagulant, antiulcer, antioxidant, endocrine, DNA-interaction, nucleoside/antiviral and membrane chemotypes.`,
      'Activity scores combine SMILES chemotype features with physicochemical modifiers in transparent per-class logistic models.',
      'The overall activity score is the strongest predicted class probability; higher means more predicted bioactivity to review.',
      'Decision-support only: not a PASS/POST replacement, a trained QSAR classifier, or an experimental assay.',
      descriptors.smiles
        ? `Descriptor coverage: ${coverage}/7.`
        : 'No SMILES was available, so chemotype features could not be evaluated; confidence is correspondingly low.',
    ],
  };
}

module.exports = {
  predictActivity,
  detectActivityClasses,
  ACTIVITY_CLASSES,
  MODEL_NAME,
  MODEL_VERSION,
};
