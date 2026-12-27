const { outboundLimiter } = require('./limiter');
const { looksLikeSmiles } = require('./scoring');
const { extractLd50Values } = require('./ld50');

const dataSources = [
  {
    name: 'PubChem',
    type: 'Compound registry',
    description: 'Chemical identifiers, structures, property metadata, and reported LD50 values.',
    reliability: 'High',
  },
  {
    name: 'ChEMBL',
    type: 'Bioactivity database',
    description: 'Compound activity and medicinal chemistry references.',
    reliability: 'High',
  },
  {
    name: 'EPA CompTox',
    type: 'Toxicology inventory',
    description: 'Chemical hazard, exposure, and toxicology context metadata.',
    reliability: 'High',
  },
];

const fetchJson = async (url, options = {}, { timeoutMs = 20000 } = {}) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      ...options,
      headers: {
        Accept: 'application/json',
        ...(options.headers || {}),
      },
      signal: options.signal ?? controller.signal,
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Request failed for ${url}: ${response.status} ${text}`);
    }

    return response.json();
  } finally {
    clearTimeout(timer);
  }
};

const fetchWithRetry = async (url, options = {}, retries = 2, timeoutMs = 20000) => {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await outboundLimiter.run(() => fetchJson(url, options, { timeoutMs }));
    } catch (err) {
      const isRetryable = err.message && (
        err.message.includes('429') ||
        err.message.includes('503') ||
        err.message.includes('502') ||
        err.message.includes('fetch failed')
      );
      if (attempt < retries && isRetryable) {
        const backoff = (attempt + 1) * 350 + Math.random() * 200;
        await new Promise((res) => setTimeout(res, backoff));
        continue;
      }
      throw err;
    }
  }
};

const normalizeSource = (sourceName, details) => ({
  source: sourceName,
  status: 'available',
  ...details,
});

const safeNumber = (value) => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
};

async function queryPubChemLd50(cid) {
  if (!cid) return [];
  const url = `https://pubchem.ncbi.nlm.nih.gov/rest/pug_view/data/compound/${encodeURIComponent(cid)}/JSON?heading=${encodeURIComponent('Non-Human Toxicity Values')}`;
  try {
    const data = await fetchWithRetry(url, {}, 1, 8000);
    return extractLd50Values(data);
  } catch (_err) {
    // LD50 values are optional context; a PUG View failure must not lose the
    // descriptor record from PubChem.
    return [];
  }
}

async function queryPubChem(searchTerm, inputType = 'auto') {
  const lookupType = inputType === 'smiles' || (inputType === 'auto' && looksLikeSmiles(searchTerm)) ? 'smiles' : 'name';
  const url = `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/${lookupType}/${encodeURIComponent(searchTerm)}/property/MolecularFormula,MolecularWeight,CanonicalSMILES,InChIKey,XLogP,TPSA,HBondDonorCount,HBondAcceptorCount,RotatableBondCount,Complexity/JSON`;
  const data = await fetchWithRetry(url);
  const property = data?.PropertyTable?.Properties?.[0];

  if (!property) {
    return null;
  }

  const ld50Values = property.CID ? await queryPubChemLd50(property.CID) : [];

  return normalizeSource('PubChem', {
    cid: property.CID || null,
    formula: property.MolecularFormula || null,
    molecularWeight: safeNumber(property.MolecularWeight),
    xlogp: safeNumber(property.XLogP),
    tpsa: safeNumber(property.TPSA),
    hBondDonors: safeNumber(property.HBondDonorCount),
    hBondAcceptors: safeNumber(property.HBondAcceptorCount),
    rotatableBonds: safeNumber(property.RotatableBondCount),
    complexity: safeNumber(property.Complexity),
    smiles: property.CanonicalSMILES || property.ConnectivitySMILES || null,
    inchiKey: property.InChIKey || null,
    structureImage: property.CID
      ? `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/${property.CID}/PNG`
      : null,
    ld50: {
      source: 'PubChem Non-Human Toxicity Values',
      count: ld50Values.length,
      values: ld50Values,
    },
    evidence: 'Structure, composition, and reported acute toxicity metadata retrieved from PubChem.',
  });
}

async function queryChEMBL(searchTerm) {
  const exactUrl = `https://www.ebi.ac.uk/chembl/api/data/molecule.json?pref_name__iexact=${encodeURIComponent(searchTerm)}&limit=5`;
  const exactData = await fetchWithRetry(exactUrl);
  let molecules = exactData?.molecules || [];

  if (!molecules.length) {
    const searchUrl = `https://www.ebi.ac.uk/chembl/api/data/molecule.json?search=${encodeURIComponent(searchTerm)}&limit=5`;
    const data = await fetchWithRetry(searchUrl);
    molecules = data?.molecules || [];
  }

  if (!molecules.length) {
    return null;
  }

  return normalizeSource('ChEMBL', {
    count: molecules.length,
    hits: molecules.slice(0, 5).map((molecule) => ({
      name: molecule.pref_name || molecule.molecule_chembl_id || 'Unnamed molecule',
      chemblId: molecule.molecule_chembl_id || null,
      smiles: molecule.molecule_structures?.canonical_smiles || null,
      maxPhase: molecule.max_phase || null,
    })),
    evidence: 'Bioactivity and medicinal chemistry candidate records from ChEMBL.',
  });
}

async function queryComptox(searchTerm) {
  const url = `https://comptox.epa.gov/dashboard-api/search?search=${encodeURIComponent(searchTerm)}&page=1&per_page=5`;
  const data = await fetchWithRetry(url);
  const results = data?.results || data?.data || data?.matches || [];

  if (!Array.isArray(results) || !results.length) {
    return null;
  }

  return normalizeSource('CompTox', {
    count: results.length,
    hits: results.slice(0, 5).map((item) => ({
      name: item.name || item.pref_name || item.synonym || 'Unknown compound',
      casrn: item.casrn || null,
      dtxsid: item.dtxsid || null,
    })),
    evidence: 'Hazard and toxicological inventory context from CompTox.',
  });
}

module.exports = {
  dataSources,
  fetchJson,
  fetchWithRetry,
  normalizeSource,
  safeNumber,
  queryPubChem,
  queryPubChemLd50,
  queryChEMBL,
  queryComptox,
};
