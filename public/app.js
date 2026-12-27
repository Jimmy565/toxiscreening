const form = document.getElementById('screening-form');
const loader = document.getElementById('loader');
const resultsBox = document.getElementById('results');
const usernameInput = document.getElementById('username');
const passwordInput = document.getElementById('password');
const authStatus = document.getElementById('auth-status');
const registerBtn = document.getElementById('register-btn');
const loginBtn = document.getElementById('login-btn');
const saveAssessmentBtn = document.getElementById('save-assessment-btn');
const historyList = document.getElementById('history-list');
const sessionLabel = document.getElementById('session-label');
const reviewSummary = document.getElementById('review-summary');
const saveStatus = document.getElementById('save-status');
const wizardSteps = [...document.querySelectorAll('[data-step]')];
const stepIndicators = [...document.querySelectorAll('[data-step-indicator]')];
const backToAccountBtn = document.getElementById('back-to-account');
const newAssessmentBtn = document.getElementById('new-assessment-btn');
const continueReviewBtn = document.getElementById('continue-review-btn');
const backToResultsBtn = document.getElementById('back-to-results');
const accountBtn = document.getElementById('account-btn');
const installBtn = document.getElementById('install-btn');
const feedbackBtn = document.getElementById('feedback-btn');
const feedbackDialog = document.getElementById('feedback-dialog');
const feedbackForm = document.getElementById('feedback-form');
const feedbackStatus = document.getElementById('feedback-status');
const batchFile = document.getElementById('batch-file');
const batchStartBtn = document.getElementById('batch-start-btn');
const batchDownloadBtn = document.getElementById('batch-download-btn');
const batchStatus = document.getElementById('batch-status');
const batchPauseBtn = document.getElementById('batch-pause-btn');
const batchCancelBtn = document.getElementById('batch-cancel-btn');
const batchSpeed = document.getElementById('batch-speed');
const batchText = document.getElementById('batch-text');
const batchUseTextBtn = document.getElementById('batch-use-text-btn');

let currentToken = localStorage.getItem('toxicity_token') || '';
let latestResult = null;
let installPrompt = null;
let currentUserRole = 'user';
let batchEntries = [];
let batchResults = [];
let batchPaused = false;
let batchCancelled = false;

function parseBatchEntries(text) {
  const values = [];
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  const firstRow = (lines[0] || '').split(',').map((cell) => cell.trim().replace(/^"|"$/g, '').toLowerCase());
  const smilesColumn = firstRow.findIndex((cell) => ['smiles', 'canonical_smiles', 'structure'].includes(cell));
  const startAt = smilesColumn >= 0 ? 1 : 0;

  for (const line of lines.slice(startAt)) {
    const trimmed = line.trim();
    const columns = trimmed.split(',').map((cell) => cell.trim().replace(/^"|"$/g, ''));
    let candidate = smilesColumn >= 0 ? columns[smilesColumn] : columns[0];

    if (columns.length > 1
      && /^[A-Za-z][A-Za-z_-]*\d+$/.test(columns[0])
      && (smilesColumn < 0 || smilesColumn === 0)) {
      candidate = columns[1];
    }

    if (candidate && !/^(smiles|canonical_smiles|structure|protein|dna|sequence)$/i.test(candidate)) values.push(candidate);
  }
  return [...new Set(values)].slice(0, 100000);
}

function prepareBatch(text) {
  const entries = parseBatchEntries(text);
  batchEntries = entries;
  batchStartBtn.disabled = !batchEntries.length;
  batchStatus.textContent = `${batchEntries.length.toLocaleString()} unique entries ready.`;
  batchStatus.classList.remove('hidden');
  if (entries.length >= 100000) batchStatus.textContent += ' The 100,000-entry safety limit was applied.';
}

function updateBatchControls(running) {
  batchStartBtn.classList.toggle('hidden', running);
  batchPauseBtn.classList.toggle('hidden', !running);
  batchCancelBtn.classList.toggle('hidden', !running);
  batchDownloadBtn.classList.toggle('hidden', !batchResults.length || running);
}

function renderBatchResults() {
  const container = document.getElementById('batch-results');
  if (!batchResults.length) {
    container.innerHTML = '';
    container.classList.add('hidden');
    return;
  }

  const preview = batchResults.slice(-100);
  const rows = preview.map((result) => `
    <tr>
      <td class="batch-query">${escapeHtml(result.query)}</td>
      <td>${escapeHtml(result.status || result.error || 'Unavailable')}</td>
      <td>${escapeHtml(result.confidence)}</td>
      <td>${escapeHtml(result.toxicity)}</td>
      <td>${escapeHtml(result.mutagenicity)}</td>
      <td>${escapeHtml(result.adme)}</td>
    </tr>
  `).join('');

  container.innerHTML = `
    <p class="section-kicker">Batch results</p>
    <p class="muted">Showing ${preview.length.toLocaleString()} of ${batchResults.length.toLocaleString()} processed entries.</p>
    <div class="batch-results-scroll"><table class="report-table"><thead><tr><th>Input</th><th>Status</th><th>Confidence</th><th>Toxicity</th><th>Mutagenicity</th><th>ADME</th></tr></thead><tbody>${rows}</tbody></table></div>
  `;
  container.classList.remove('hidden');
}

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
  installBtn.classList.remove('hidden');
});

window.addEventListener('appinstalled', () => {
  installPrompt = null;
  installBtn.classList.add('hidden');
});

function resetSession() {
  currentToken = '';
  latestResult = null;
  currentUserRole = 'user';
  localStorage.removeItem('toxicity_token');
  sessionLabel.textContent = 'Guest session';
  authStatus.textContent = '';
  authStatus.classList.add('hidden');
  showStep(1);
}

function showStep(stepNumber) {
  wizardSteps.forEach((step) => step.classList.toggle('active', step.dataset.step === String(stepNumber)));
  stepIndicators.forEach((indicator) => {
    const indicatorStep = Number(indicator.dataset.stepIndicator);
    indicator.classList.toggle('active', indicatorStep === stepNumber);
    indicator.classList.toggle('complete', indicatorStep < stepNumber);
  });
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>\'"]/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;',
  }[character]));
}

function setAuthMessage(message, isError = false) {
  authStatus.textContent = message;
  authStatus.classList.remove('hidden');
  authStatus.style.borderColor = isError ? 'rgba(255, 107, 107, 0.5)' : 'rgba(79, 195, 247, 0.5)';
}

function renderBadge(score) {
  if (score >= 75) {
    return { label: 'High', className: 'score-high' };
  }
  if (score >= 55) {
    return { label: 'Moderate', className: 'score-medium' };
  }
  return { label: 'Low', className: 'score-low' };
}

function renderCards(scores) {
  const entries = [
    ['ToxiScreen hazard triage', scores.hazardTriage, 'Structural-alert triage'],
    ['Activity signal', scores.passPost, 'Public activity prioritization'],
    ['Toxicity signal', scores.toxicity, 'Public hazard context'],
    ['Mutagenicity signal', scores.mutagenicity, 'Alert-based signal'],
    ['ADME signal', scores.adme, 'Descriptor triage'],
  ];

  return entries
    .map(([label, score, description]) => {
      const badge = renderBadge(score);
      return `
        <article class="score-card">
          <h4>${label}</h4>
          <p class="score-description">${description}</p>
          <div class="score-value">${score}</div>
          <span class="score-tag ${badge.className}">${badge.label}</span>
        </article>
      `;
    })
    .join('');
}

function renderSources(sources) {
  if (!sources || !sources.length) {
    return '<p>No online database hits returned.</p>';
  }

  const html = sources
    .map((entry) => {
      const hits = (entry.hits || [])
        .slice(0, 3)
        .map((hit) => `<li><strong>${escapeHtml(hit.name || hit.chemblId || hit.dtxsid || 'Record')}</strong>${hit.smiles ? `<div class="hit-smiles">${escapeHtml(hit.smiles)}</div>` : ''}</li>`)
        .join('');

      const ld50Count = entry.ld50?.count ?? (Array.isArray(entry.ld50?.values) ? entry.ld50.values.length : 0);
      const additional = entry.formula || entry.molecularWeight || entry.smiles
        ? `<li>Formula: ${escapeHtml(entry.formula || 'N/A')}</li><li>MW: ${escapeHtml(entry.molecularWeight || 'N/A')}</li>${entry.smiles ? `<li class="smiles-line"><span>SMILES:</span> ${escapeHtml(entry.smiles)}</li>` : ''}${ld50Count ? `<li>Reported LD50 values: ${ld50Count}</li>` : ''}`
        : '';
      const image = entry.structureImage
        ? `<img class="structure-image" src="${escapeHtml(entry.structureImage)}" alt="2D structure for ${escapeHtml(entry.source)}" loading="lazy" />`
        : '';

      return `
        <li class="source-item">
          <strong>${escapeHtml(entry.source)}</strong>
          <div class="source-meta">${escapeHtml(entry.evidence || 'Public metadata available.')}</div>
          ${image}
          <ul>${additional}${hits || '<li>No additional metadata available.</li>'}</ul>
        </li>
      `;
    })
    .join('');

  return `
    <details class="sources-list">
      <summary>Public database evidence <span>${sources.length} sources</span></summary>
      <ul>${html}</ul>
    </details>
  `;
}

function renderProfileDetails(sources, scores) {
  const pubChem = sources.find((source) => source.source === 'PubChem') || {};
  const descriptor = (label, value) => `<div class="descriptor"><span>${label}</span><strong>${escapeHtml(value ?? 'N/A')}</strong></div>`;

  return `
    <div class="profile-details">
      <div class="profile-block">
        <p class="section-kicker">Compound properties</p>
        <div class="descriptor-grid">
          ${descriptor('Molecular weight', pubChem.molecularWeight ? `${pubChem.molecularWeight} g/mol` : null)}
          ${descriptor('XlogP', pubChem.xlogp)}
          ${descriptor('TPSA', pubChem.tpsa ? `${pubChem.tpsa} A²` : null)}
          ${descriptor('H-bond donors', pubChem.hBondDonors)}
          ${descriptor('H-bond acceptors', pubChem.hBondAcceptors)}
          ${descriptor('Rotatable bonds', pubChem.rotatableBonds)}
        </div>
      </div>
      <div class="profile-block">
        <p class="section-kicker">Safety alerts</p>
        <p class="profile-copy">${scores.alerts?.length ? `Structural/name alert terms detected: ${escapeHtml(scores.alerts.join(', '))}.` : 'No configured structural alert terms detected in the submitted query.'}</p>
      </div>
      <div class="profile-block">
        <p class="section-kicker">Activity context</p>
        <p class="profile-copy">Public ChEMBL matches are shown as activity context. This is a ToxiScreen view inspired by public activity screening tools.</p>
      </div>
    </div>
  `;
}

function estimateAdme(properties) {
  const number = (value) => (value === null || value === undefined || value === ''
    || !Number.isFinite(Number(value)) ? null : Number(value));
  const mw = number(properties.molecularWeight);
  const xlogp = number(properties.xlogp);
  const tpsa = number(properties.tpsa);
  const hbd = number(properties.hBondDonors);
  const hba = number(properties.hBondAcceptors);
  const rb = number(properties.rotatableBonds);
  const smiles = typeof properties.smiles === 'string' ? properties.smiles : '';
  const withoutHalogens = smiles.replace(/Cl|Br/g, '');
  const aromaticAtoms = (withoutHalogens.match(/[a-z]/g) || []).length;
  const heavyAtoms = (smiles.match(/Cl|Br|[A-Z][a-z]?|[bcnops]/g) || []).length;
  const aromaticProportion = heavyAtoms ? Math.min(1, aromaticAtoms / heavyAtoms) : 0;
  const coverage = [mw, xlogp, tpsa, hbd, hba, rb].filter((value) => value !== null).length;

  let solubility = null;
  if (mw !== null && xlogp !== null && rb !== null) {
    const logS = 0.16 - 0.63 * xlogp - 0.0062 * mw + 0.066 * rb - 0.74 * aromaticProportion;
    solubility = {
      logS,
      mgPerMl: Math.pow(10, logS) * mw,
      label: logS >= -2 ? 'Soluble' : logS >= -4 ? 'Moderately soluble' : 'Poorly soluble',
    };
  }

  const giAbsorption = xlogp !== null && tpsa !== null
    ? (tpsa <= 131.6 && xlogp >= -0.4 && xlogp <= 5.88 ? 'High' : 'Low')
    : null;
  const bbbPermeant = xlogp !== null && tpsa !== null
    ? (tpsa <= 90 && xlogp >= -1 && xlogp <= 4 ? 'Yes' : 'No')
    : null;

  let pgpSubstrate = null;
  if (mw !== null && tpsa !== null) {
    const signals = [
      mw > 400,
      tpsa > 60,
      (hbd || 0) > 1,
      xlogp !== null && xlogp > 2,
    ].filter(Boolean).length;
    pgpSubstrate = signals >= 3 ? 'Likely substrate' : 'Unlikely substrate';
  }

  let cypRisk = null;
  if (mw !== null && xlogp !== null) {
    const signals = [
      xlogp >= 2,
      xlogp >= 2.5 && (tpsa === null ? 999 : tpsa) <= 90,
      (hba || 0) >= 4,
      mw <= 500,
    ].filter(Boolean).length;
    cypRisk = signals >= 4 ? 'High' : signals >= 3 ? 'Moderate' : 'Low';
  }

  const logKp = mw !== null && xlogp !== null
    ? -2.7 + 0.71 * xlogp - 0.0061 * mw - Math.log10(3600)
    : null;

  return {
    mw,
    xlogp,
    tpsa,
    hbd,
    hba,
    rb,
    coverage,
    solubility,
    giAbsorption,
    bbbPermeant,
    pgpSubstrate,
    cypRisk,
    logKp,
  };
}

function formatMetric(value, digits = 2) {
  if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) {
    return null;
  }
  return Number(value).toFixed(digits);
}

function hazardClass(score) {
  const value = Number(score);
  if (!Number.isFinite(value)) return 6;
  if (value >= 85) return 1;
  if (value >= 75) return 2;
  if (value >= 65) return 3;
  if (value >= 55) return 4;
  if (value >= 45) return 5;
  return 6;
}

function renderSeverityBar(score) {
  const active = hazardClass(score);
  const cells = Array.from({ length: 6 }, (_, index) => {
    const level = index + 1;
    return `<span class="severity-cell severity-${level}${level === active ? ' active' : ''}">${level}</span>`;
  }).join('');
  return `
    <div class="severity-bar" role="img" aria-label="Hazard class ${active} of 6">${cells}</div>
    <p class="severity-caption">Predicted hazard class ${active} of 6 (1 = highest concern, 6 = lowest)</p>
  `;
}

function renderConfidenceScale(percent) {
  const value = Math.max(0, Math.min(100, Number(percent) || 0));
  const filled = Math.max(0, Math.min(5, Math.round(value / 20)));
  const cells = Array.from({ length: 5 }, (_, index) => `<span class="scale-cell${index < filled ? ' filled' : ''}"></span>`).join('');
  return `
    <div class="scale-bar">${cells}</div>
    <div class="scale-labels"><span>20%</span><span>40%</span><span>60%</span><span>80%</span><span>100%</span></div>
  `;
}

function renderAdmeRadar(adme) {
  const descriptors = adme.descriptors || {};
  const clamp01 = (value) => Math.max(0, Math.min(1, value));
  const numeric = (value) => (value === null || value === undefined || value === ''
    || !Number.isFinite(Number(value)) ? null : Number(value));
  const xlogp = numeric(adme.lipophilicity?.consensus ?? descriptors.xlogp);
  const molecularWeight = numeric(descriptors.molecularWeight);
  const tpsa = numeric(descriptors.tpsa);
  const rotatableBonds = numeric(descriptors.rotatableBonds);
  const logS = numeric(adme.waterSolubility?.consensus?.logS ?? adme.solubility?.logS);
  const fractionCsp3 = numeric(descriptors.fractionCsp3);

  const axes = [
    { label: 'LIPO', value: xlogp === null ? null : clamp01((xlogp + 0.7) / 5.7), display: xlogp === null ? 'N/A' : xlogp.toFixed(2) },
    { label: 'SIZE', value: molecularWeight === null ? null : clamp01(molecularWeight / 500), display: molecularWeight === null ? 'N/A' : molecularWeight.toFixed(0) },
    { label: 'POLAR', value: tpsa === null ? null : clamp01(tpsa / 130), display: tpsa === null ? 'N/A' : tpsa.toFixed(0) },
    { label: 'INSOLU', value: logS === null ? null : clamp01(-logS / 6), display: logS === null ? 'N/A' : logS.toFixed(2) },
    { label: 'INSATU', value: fractionCsp3 === null ? null : clamp01(fractionCsp3), display: fractionCsp3 === null ? 'N/A' : `${Math.round(fractionCsp3 * 100)}% sp3` },
    { label: 'FLEX', value: rotatableBonds === null ? null : clamp01(rotatableBonds / 9), display: rotatableBonds === null ? 'N/A' : rotatableBonds.toFixed(0) },
  ];

  const cx = 150;
  const cy = 138;
  const radius = 96;
  const point = (index, distance) => {
    const angle = -Math.PI / 2 + index * (Math.PI / 3);
    return [cx + Math.cos(angle) * distance, cy + Math.sin(angle) * distance];
  };
  const polygon = (distance) => axes
    .map((_, index) => point(index, distance).map((value) => value.toFixed(1)).join(','))
    .join(' ');
  const grid = [0.25, 0.5, 0.75, 1]
    .map((scale) => `<polygon points="${polygon(radius * scale)}" class="radar-grid" />`)
    .join('');
  const spokes = axes.map((_, index) => {
    const [x, y] = point(index, radius);
    return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" class="radar-spoke" />`;
  }).join('');
  const labels = axes.map((axis, index) => {
    const [x, y] = point(index, radius + 20);
    return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" class="radar-label" text-anchor="middle" dominant-baseline="middle">${axis.label}</text>`;
  }).join('');
  const valuePoints = axes
    .map((axis, index) => point(index, radius * (axis.value ?? 0)))
    .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
    .join(' ');
  const dots = axes.map((axis, index) => {
    if (axis.value === null) return '';
    const [x, y] = point(index, radius * axis.value);
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.6" class="radar-dot" />`;
  }).join('');
  const values = axes.map((axis) => `<span><b>${axis.label}</b> ${axis.display}</span>`).join('');

  return `
    <div class="radar-card">
      <h4 class="panel-kicker">Bioavailability radar</h4>
      <svg viewBox="0 0 300 286" class="radar-svg" role="img" aria-label="Bioavailability radar">${grid}${spokes}<polygon points="${valuePoints}" class="radar-area" />${dots}${labels}</svg>
      <div class="radar-values">${values}</div>
    </div>
  `;
}

function renderMutagenicityPanel(model) {
  if (!model || !model.descriptors) {
    return `
      <div class="mutagenicity-card">
        <div class="mutagenicity-head">
          <h4 class="panel-kicker">Mutagenicity (Ames) model</h4>
          <span class="status-chip neutral">N/A</span>
        </div>
        <p class="mutagenicity-note">The structure-based mutagenicity model requires a small-molecule structure (SMILES). Sequence inputs use the sequence signal shown above.</p>
      </div>
    `;
  }

  const tone = model.classification === 'Positive'
    ? 'fail'
    : model.classification === 'Equivocal'
      ? 'neutral'
      : 'pass';
  const alerts = model.alerts?.length
    ? model.alerts.map((alert) => `<span class="alert-chip">${escapeHtml(alert.label)}</span>`).join('')
    : '<span class="muted">No structural alerts matched.</span>';
  const modifiers = model.modifiers?.length
    ? `<span class="mutagenicity-label">Descriptor modifiers</span><div class="alert-list">${model.modifiers.map((modifier) => `<span class="modifier-chip">${escapeHtml(modifier.label)}</span>`).join('')}</div>`
    : '';

  return `
    <div class="mutagenicity-card">
      <div class="mutagenicity-head">
        <h4 class="panel-kicker">Mutagenicity (Ames) model</h4>
        <span class="status-chip ${tone}">${escapeHtml(model.classification)} risk</span>
      </div>
      <div class="mutagenicity-metrics">
        <div class="report-metric"><span>Risk score</span><strong>${model.score}<small>/100</small></strong></div>
        <div class="report-metric"><span>Probability</span><strong>${Number(model.probability).toFixed(3)}</strong></div>
        <div class="report-metric"><span>Model confidence</span><strong>${model.confidence}%</strong></div>
        <div class="report-metric"><span>Descriptor coverage</span><strong>${model.coverage}/7</strong></div>
      </div>
      <div class="mutagenicity-alerts">
        <span class="mutagenicity-label">Structural alerts</span>
        <div class="alert-list">${alerts}</div>
        ${modifiers}
      </div>
      <p class="mutagenicity-note">${escapeHtml(model.model)}: SMILES structural-alert toxicophores combined with physicochemical modifiers in a transparent logistic score. Decision-support only — not an Ames assay or a trained QSAR classifier.</p>
    </div>
  `;
}

function summarizeLd50(pubChem) {
  const raw = pubChem?.ld50;
  const values = (Array.isArray(raw) ? raw : Array.isArray(raw?.values) ? raw.values : [])
    .filter((entry) => entry && typeof entry === 'object');
  const numeric = (entry) => (Number.isFinite(Number(entry.mgPerKg)) ? Number(entry.mgPerKg) : null);
  const routeRank = (route) => (route === 'Oral' ? 0 : route ? 1 : 2);
  const speciesRank = (species) => ({ Rat: 0, Mouse: 1, Rabbit: 2 }[species] ?? 3);
  const sorted = values.slice().sort((a, b) => {
    const byRoute = routeRank(a.route) - routeRank(b.route);
    if (byRoute) return byRoute;
    const bySpecies = speciesRank(a.species) - speciesRank(b.species);
    if (bySpecies) return bySpecies;
    const aDose = numeric(a);
    const bDose = numeric(b);
    if (aDose !== null && bDose !== null) return aDose - bDose;
    return 0;
  });

  const lowest = (entries) => entries.slice().sort((a, b) => numeric(a) - numeric(b))[0];
  const ratOral = lowest(values.filter((entry) => entry.species === 'Rat' && entry.route === 'Oral' && numeric(entry) !== null));
  if (ratOral) return { source: raw?.source || 'PubChem Non-Human Toxicity Values', values: sorted, primary: { entry: ratOral, label: 'Lowest reported rat oral LD50' } };
  const oral = lowest(values.filter((entry) => entry.route === 'Oral' && numeric(entry) !== null));
  if (oral) return { source: raw?.source || 'PubChem Non-Human Toxicity Values', values: sorted, primary: { entry: oral, label: `Lowest reported oral LD50 (${oral.species || 'species N/A'})` } };
  if (!values.length) return { source: raw?.source || 'PubChem Non-Human Toxicity Values', values: [], primary: null };
  const first = sorted[0];
  const context = [first.species, first.route].filter(Boolean).join(' ') || 'reported';
  return { source: raw?.source || 'PubChem Non-Human Toxicity Values', values: sorted, primary: { entry: first, label: `Reported LD50 (${context})` } };
}

function renderLd50Panel(info) {
  if (!info.values.length) {
    return `
      <div class="ld50-card">
        <div class="ld50-head">
          <h4 class="panel-kicker">Acute toxicity (LD50)</h4>
          <span class="status-chip neutral">N/A</span>
        </div>
        <p class="ld50-note">No LD50 values were reported in PubChem Non-Human Toxicity Values for this compound.</p>
      </div>
    `;
  }

  const shown = info.values.slice(0, 8);
  const rows = shown.map((entry) => `
    <tr>
      <td>${escapeHtml(entry.species || 'Not specified')}</td>
      <td>${escapeHtml(entry.route || 'Not specified')}</td>
      <td>${escapeHtml(entry.doseText || entry.raw)}${entry.note ? ` <span class="table-note-inline">${escapeHtml(entry.note)}</span>` : ''}</td>
    </tr>
  `).join('');
  return `
    <div class="ld50-card">
      <div class="ld50-head">
        <h4 class="panel-kicker">Acute toxicity (LD50)</h4>
        <span class="status-chip neutral">${info.values.length} reported value${info.values.length === 1 ? '' : 's'}</span>
      </div>
      <div class="ld50-summary">
        <div class="report-metric">
          <span>${escapeHtml(info.primary.label)}</span>
          <strong>${escapeHtml(info.primary.entry.doseText || info.primary.entry.raw)}</strong>
        </div>
      </div>
      <div class="table-scroll">
        <table class="adme-table ld50-table">
          <thead><tr><th>Species</th><th>Route</th><th>Reported LD50</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      ${info.values.length > shown.length ? `<p class="ld50-note">Showing ${shown.length} of ${info.values.length} reported values.</p>` : ''}
      <p class="ld50-note">Literature values from ${escapeHtml(info.source)}. LD50 values vary by species, route, and study and are not ToxiScreen predictions or a direct measure of human toxicity; confirm against primary sources.</p>
    </div>
  `;
}

function renderActivitySummary(model) {
  if (!model || !model.descriptors || !model.descriptors.smiles) {
    return `
      <div class="activity-card">
        <div class="activity-head">
          <h4 class="panel-kicker">Activity model</h4>
          <span class="status-chip neutral">N/A</span>
        </div>
        <p class="activity-note">The structure-based activity model requires a small-molecule SMILES. The table below falls back to the source and risk-signal view for sequence inputs.</p>
      </div>
    `;
  }

  const tone = model.classification === 'High'
    ? 'pass'
    : model.classification === 'Moderate'
      ? 'warn'
      : 'info';
  const topProfile = model.profiles?.[0];
  const evidence = topProfile?.evidence?.length
    ? topProfile.evidence.map((feature) => `<span class="activity-chip">${escapeHtml(feature.label)}</span>`).join('')
    : '<span class="muted">No chemotype features matched.</span>';

  return `
    <div class="activity-card">
      <div class="activity-head">
        <h4 class="panel-kicker">Activity model</h4>
        <span class="status-chip ${tone}">${escapeHtml(model.classification)} activity</span>
      </div>
      <div class="activity-metrics">
        <div class="report-metric"><span>Activity score</span><strong>${model.score}<small>/100</small></strong></div>
        <div class="report-metric"><span>Top Pa (best class)</span><strong>${Number(model.probability).toFixed(3)}</strong></div>
        <div class="report-metric"><span>Classes scored</span><strong>${model.classCount ?? model.profiles?.length ?? 0}</strong></div>
        <div class="report-metric"><span>Descriptor coverage</span><strong>${model.coverage}/7</strong></div>
      </div>
      <div class="activity-evidence">
        <span class="activity-label">Top predicted class</span>
        <p class="activity-top"><strong>${escapeHtml(model.topActivity)}</strong> · ${escapeHtml(model.topCategory || 'PASS-style spectrum')} · Pa ${Number(model.probability).toFixed(3)} · Confidence ${model.confidence}%${model.breadth ? ` · ${model.breadth} class${model.breadth === 1 ? '' : 'es'} above 0.5` : ''}</p>
        <div class="alert-list">${evidence}</div>
      </div>
      <p class="activity-note">${escapeHtml(model.model)}: broad PASS-style spectrum (${model.classCount ?? model.profiles?.length ?? 0} chemotype classes) scored with transparent per-class logistic models. Decision-support only — not a PASS/POST replacement, a trained QSAR classifier, or an assay result.</p>
    </div>
  `;
}

function renderToolReports(sources, scores, admeModel, query = '', mutagenicityModel = null, activityModel = null) {
  const pubChem = sources.find((source) => source.source === 'PubChem') || {};
  const chembl = sources.find((source) => source.source === 'ChEMBL') || {};
  const adme = admeModel && admeModel.coverage !== undefined ? admeModel : estimateAdme(pubChem);
  const descriptors = adme.descriptors || {};
  const descriptorCount = [
    pubChem.formula,
    pubChem.molecularWeight,
    pubChem.xlogp,
    pubChem.tpsa,
    pubChem.hBondDonors,
    pubChem.hBondAcceptors,
    pubChem.rotatableBonds,
    pubChem.complexity,
    pubChem.inchiKey,
    pubChem.smiles,
  ].filter((value) => value !== null && value !== undefined && value !== '').length;

  const cell = (value, suffix = '') => (value === null || value === undefined || value === ''
    ? '<span class="muted">N/A</span>'
    : `${escapeHtml(String(value))}${suffix}`);
  const number = (value, digits = 2, suffix = '') => {
    if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) {
      return '<span class="muted">N/A</span>';
    }
    return `${Number(value).toFixed(digits)}${suffix}`;
  };
  const admeTag = (value) => {
    if (!value) return '<span class="muted">N/A</span>';
    const tone = /^(High|Yes|Soluble|Highly)/.test(value)
      ? 'adme-positive'
      : /^(Low|No|Poorly|Insoluble)/.test(value)
        ? 'adme-negative'
        : 'adme-neutral';
    return `<span class="adme-tag ${tone}">${escapeHtml(value)}</span>`;
  };
  const statusChip = (passes) => {
    if (passes === null || passes === undefined) return '<span class="status-chip neutral">N/A</span>';
    return passes ? '<span class="status-chip pass">Pass</span>' : '<span class="status-chip fail">Fail</span>';
  };
  const twoColumnTable = (rows) => `
    <table class="adme-table">
      <tbody>
        ${rows.map(([label, value]) => `<tr><th scope="row">${escapeHtml(label)}</th><td>${value}</td></tr>`).join('')}
      </tbody>
    </table>
  `;
  const banner = (kicker, title) => `
    <div class="results-banner">
      <span>${escapeHtml(kicker)}</span>
      <h3>${escapeHtml(title)}</h3>
    </div>
  `;
  const printAction = `
    <div class="results-actions">
      <button type="button" class="secondary" data-print-report>Print report</button>
    </div>
  `;
  const structureFigure = () => (pubChem.structureImage
    ? `<div class="molecule-image"><img class="structure-image" src="${escapeHtml(pubChem.structureImage)}" alt="2D molecular structure from PubChem" loading="lazy" /><span class="molecule-fallback">Structure unavailable</span></div>`
    : '<div class="molecule-image empty"><span class="molecule-fallback">Structure unavailable</span></div>');

  const solubilityValue = adme.solubility
    ? (adme.solubility.mgPerMl >= 1
      ? `${adme.solubility.mgPerMl.toFixed(2)} mg/mL`
      : `${(adme.solubility.mgPerMl * 1000).toFixed(1)} µg/mL`)
    : null;

  const admeSignal = Number.isFinite(Number(adme.score))
    ? 100 - Number(adme.score)
    : (Number.isFinite(Number(scores.adme)) ? 100 - Number(scores.adme) : 0);
  const modelProfiles = activityModel?.profiles?.length && activityModel?.descriptors?.smiles
    ? activityModel.profiles
    : null;
  const activitySignals = [
    ['Activity-priority heuristic', scores.passPost],
    ['Hazard triage', scores.hazardTriage],
    ['Toxicity context', scores.toxicity],
    ['Mutagenicity model', scores.mutagenicity],
    ['ADME model compliance', admeSignal],
  ].sort((a, b) => b[1] - a[1]);
  const passRows = modelProfiles
    ? modelProfiles.map((profile, index) => `<tr><td>${index + 1}</td><td>${Number(profile.pa).toFixed(3)}</td><td>${Number(profile.pi).toFixed(3)}</td><td>${escapeHtml(profile.label)}<span class="activity-category">${escapeHtml(profile.category)}</span></td></tr>`).join('')
    : activitySignals.map(([name, value], index) => {
      const pa = Math.max(0, Math.min(1, value / 100));
      return `<tr><td>${index + 1}</td><td>${pa.toFixed(3)}</td><td>${(1 - pa).toFixed(3)}</td><td>${escapeHtml(name)}</td></tr>`;
    }).join('');
  const activitySignalCount = modelProfiles ? modelProfiles.length : activitySignals.length;
  const activityNote = modelProfiles
    ? 'Pa is the Activity model probability for each PASS-style chemotype class; Pi is 1 - Pa. The v2 spectrum scores 20 classes from SMILES features and physicochemical modifiers. These are decision-support estimates, not PASS model outputs or experimental measurements.'
    : 'Pa and Pi are ToxiScreen priority probabilities (signal strength vs. its complement), not PASS model outputs. Values are decision-support estimates, not experimental measurements.';
  const chemblRows = (chembl.hits || []).slice(0, 5).map((hit) => `
    <tr><td>${escapeHtml(hit.name || hit.chemblId || 'Record')}</td><td>${escapeHtml(hit.chemblId || 'N/A')}</td><td>${escapeHtml(hit.maxPhase ?? 'N/A')}</td></tr>
  `).join('');
  const ld50Info = summarizeLd50(pubChem);

  const heavyAtoms = descriptors.heavyAtoms ?? null;
  const aromaticAtoms = descriptors.aromaticAtoms ?? null;
  const fractionCsp3 = Number.isFinite(Number(descriptors.fractionCsp3))
    ? Number(descriptors.fractionCsp3)
    : null;
  const molarRefractivity = Number.isFinite(Number(descriptors.molarRefractivity))
    ? Number(descriptors.molarRefractivity)
    : (Number.isFinite(Number(adme.physicochemical?.molarRefractivity)) ? Number(adme.physicochemical.molarRefractivity) : null);

  const lipophilicity = adme.lipophilicity || {
    xlogp3: descriptors.xlogp ?? pubChem.xlogp ?? null,
    ilogp: null,
    wlogp: null,
    mlogp: null,
    silicosIt: null,
    fragmentLogP: null,
    consensus: descriptors.xlogp ?? pubChem.xlogp ?? null,
  };
  const waterSolubility = adme.waterSolubility || {
    esol: adme.solubility || null,
    esolVariant: null,
    ali: null,
    consensus: adme.solubility
      ? { logS: adme.solubility.logS, label: adme.solubility.label }
      : null,
  };
  const pharmacokinetics = adme.pharmacokinetics || {
    giAbsorption: adme.giAbsorption ?? null,
    bbbPermeant: adme.bbbPermeant ?? null,
    pgpSubstrate: adme.pgpSubstrate ?? null,
    pgpProbability: adme.pgpProbability ?? null,
    pgpInhibitor: adme.pgpInhibitor ?? null,
    pgpInhibitorProbability: adme.pgpInhibitorProbability ?? null,
    cypIsoforms: adme.cypIsoforms || [],
    cypSubstrates: adme.cypSubstrates || [],
    caco2: adme.caco2 ?? null,
    proteinBinding: adme.proteinBinding ?? null,
    renalClearance: adme.renalClearance ?? null,
    halfLife: adme.halfLife ?? null,
    logKp: adme.logKp ?? null,
  };
  const drugLikeness = adme.drugLikeness || {};
  const lipinski = drugLikeness.lipinski;
  const veber = drugLikeness.veber;
  const egan = drugLikeness.egan;
  const medicinalChemistry = adme.medicinalChemistry || {};

  const logSValue = (value) => {
    if (!Number.isFinite(Number(value))) return '<span class="muted">N/A</span>';
    return Number(value).toFixed(2);
  };
  const flagTag = (value, favorable) => {
    if (value === null || value === undefined || value === '') {
      return '<span class="muted">N/A</span>';
    }
    const tone = favorable === true ? 'adme-positive' : favorable === false ? 'adme-negative' : 'adme-neutral';
    return `<span class="adme-tag ${tone}">${escapeHtml(String(value))}</span>`;
  };
  const ruleSummary = (rule) => {
    if (!rule || !rule.available) return '<span class="status-chip neutral">N/A</span>';
    const count = rule.failures;
    return `<span class="status-chip ${rule.passes ? 'pass' : 'fail'}">${rule.passes ? 'Yes' : 'No'}</span> <span class="table-note-inline">${count} ${count === 1 ? 'violation' : 'violations'}</span>`;
  };
  const alertSummary = (detection) => {
    if (!detection) return '<span class="muted">N/A</span>';
    if (!detection.count) return '<span class="status-chip pass">0 alerts</span>';
    const chips = (detection.alerts || [])
      .map((alert) => `<span class="alert-chip">${escapeHtml(alert)}</span>`)
      .join('');
    return `<div class="adme-alert-group"><span class="status-chip warn">${detection.count} ${detection.count === 1 ? 'alert' : 'alerts'}</span><div class="alert-list">${chips}</div></div>`;
  };
  const admeSection = (title, content, key) => `
    <section class="adme-section adme-section-${key}">
      <div class="adme-section-head">
        <h4 class="panel-kicker">${escapeHtml(title)}</h4>
      </div>
      ${content}
    </section>
  `;

  const pgpValue = pharmacokinetics.pgpSubstrate === 'Likely substrate'
    ? 'Yes'
    : pharmacokinetics.pgpSubstrate === 'Unlikely substrate'
      ? 'No'
      : pharmacokinetics.pgpSubstrate ?? null;
  const pgpProbability = Number.isFinite(Number(pharmacokinetics.pgpProbability))
    ? `<span class="table-note-inline">p=${Number(pharmacokinetics.pgpProbability).toFixed(2)}</span>`
    : '';
  const pgpInhibitorValue = pharmacokinetics.pgpInhibitor === 'Likely inhibitor'
    ? 'Yes'
    : pharmacokinetics.pgpInhibitor === 'Unlikely inhibitor'
      ? 'No'
      : pharmacokinetics.pgpInhibitor ?? null;
  const pgpInhibitorProbability = Number.isFinite(Number(pharmacokinetics.pgpInhibitorProbability))
    ? `<span class="table-note-inline">p=${Number(pharmacokinetics.pgpInhibitorProbability).toFixed(2)}</span>`
    : '';
  const cypFlag = (isoform, kind) => {
    const active = kind === 'inhibitor' ? Boolean(isoform.inhibitor) : Boolean(isoform.substrate);
    const value = active ? 'Yes' : 'No';
    const probability = Number.isFinite(Number(isoform.probability))
      ? ` p=${Number(isoform.probability).toFixed(2)}`
      : '';
    const label = String(isoform.label || '').replace(/^CYP/i, '');
    const title = `${isoform.label} ${kind}: ${value}${probability}`;
    return `<span class="adme-flag ${active ? 'is-warn' : 'is-ok'}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">${escapeHtml(label)} ${value}</span>`;
  };
  const cypInhibitionFlags = pharmacokinetics.cypIsoforms?.length
    ? pharmacokinetics.cypIsoforms.map((isoform) => cypFlag(isoform, 'inhibitor')).join('')
    : '<span class="muted">N/A</span>';
  const cypSubstrateFlags = pharmacokinetics.cypSubstrates?.length
    ? pharmacokinetics.cypSubstrates.map((isoform) => cypFlag(isoform, 'substrate')).join('')
    : '<span class="muted">N/A</span>';

  const caco2 = pharmacokinetics.caco2;
  const caco2Value = caco2 && Number.isFinite(Number(caco2.papp))
    ? `${number(caco2.papp, 2)} <span class="table-note-inline">${escapeHtml(caco2.pappUnit || '10^-6 cm/s')}</span> ${flagTag(caco2.label, caco2.label !== 'Low')}`
    : '<span class="muted">N/A</span>';
  const binding = pharmacokinetics.proteinBinding;
  const freeFraction = binding && Number.isFinite(Number(binding.percentFree))
    ? `${Number(binding.percentFree).toFixed(1)}%`
    : 'N/A';
  const bindingValue = binding && Number.isFinite(Number(binding.percentBound))
    ? `<span title="Free fraction ${freeFraction}">${number(binding.percentBound, 1, '% bound')} <span class="adme-tag adme-neutral">${escapeHtml(binding.label)}</span></span>`
    : '<span class="muted">N/A</span>';
  const renal = pharmacokinetics.renalClearance;
  const renalValue = renal && Number.isFinite(Number(renal.mLPerMin))
    ? `${number(renal.mLPerMin, 1, ' mL/min')} <span class="adme-tag adme-neutral">${escapeHtml(renal.label)}</span>`
    : '<span class="muted">N/A</span>';
  const halfLife = pharmacokinetics.halfLife;
  const halfLifeValue = halfLife && Number.isFinite(Number(halfLife.hours))
    ? `${number(halfLife.hours, 1, ' h')} <span class="adme-tag adme-neutral">${escapeHtml(halfLife.label)}</span>`
    : '<span class="muted">N/A</span>';

  const physchemTable = twoColumnTable([
    ['Formula', cell(adme.physicochemical?.formula ?? pubChem.formula)],
    ['Molecular weight', number(adme.physicochemical?.molecularWeight ?? pubChem.molecularWeight, 2, ' g/mol')],
    ['Num. heavy atoms', cell(heavyAtoms)],
    ['Num. arom. heavy atoms', cell(aromaticAtoms)],
    ['Fraction Csp3', fractionCsp3 === null ? '<span class="muted">N/A</span>' : fractionCsp3.toFixed(3)],
    ['Num. rotatable bonds', cell(descriptors.rotatableBonds ?? pubChem.rotatableBonds)],
    ['Num. H-bond acceptors', cell(descriptors.hBondAcceptors ?? pubChem.hBondAcceptors)],
    ['Num. H-bond donors', cell(descriptors.hBondDonors ?? pubChem.hBondDonors)],
    ['Molar refractivity', number(molarRefractivity, 2, ' cm³/mol')],
    ['TPSA', number(descriptors.tpsa ?? pubChem.tpsa, 1, ' Å²')],
  ]);

  const lipophilicityTable = twoColumnTable([
    ['XLOGP3 (PubChem)', number(lipophilicity.xlogp3, 2)],
    ['iLOGP (ToxiScreen)', number(lipophilicity.ilogp, 2)],
    ['WLOGP (ToxiScreen)', number(lipophilicity.wlogp, 2)],
    ['MLOGP (ToxiScreen)', number(lipophilicity.mlogp, 2)],
    ['SILICOS-IT (ToxiScreen)', number(lipophilicity.silicosIt, 2)],
    ['Consensus logP (ToxiScreen)', number(lipophilicity.consensus, 2)],
    ['Fragment logP (ToxiScreen)', number(lipophilicity.fragmentLogP, 2)],
  ]);

  const waterSolubilityTable = twoColumnTable([
    ['ESOL (Delaney 2004)', logSValue(waterSolubility.esol?.logS)],
    ['Ali log S (ToxiScreen)', logSValue(waterSolubility.ali?.logS)],
    ['Consensus log S', logSValue(waterSolubility.consensus?.logS)],
    ['ESOL variant (ToxiScreen)', logSValue(waterSolubility.esolVariant?.logS)],
    ['Solubility class', admeTag(waterSolubility.consensus?.label || waterSolubility.esol?.label)],
    ['ESOL solubility', solubilityValue ? escapeHtml(solubilityValue) : '<span class="muted">N/A</span>'],
  ]);

  const pharmacokineticsTable = twoColumnTable([
    ['GI absorption', flagTag(pharmacokinetics.giAbsorption, pharmacokinetics.giAbsorption === 'High')],
    ['BBB permeant', flagTag(pharmacokinetics.bbbPermeant, pharmacokinetics.bbbPermeant === 'Yes')],
    ['P-gp substrate', pgpValue ? `${flagTag(pgpValue, pgpValue === 'No')} ${pgpProbability}` : '<span class="muted">N/A</span>'],
    ['P-gp inhibitor', pgpInhibitorValue ? `${flagTag(pgpInhibitorValue, pgpInhibitorValue === 'No')} ${pgpInhibitorProbability}` : '<span class="muted">N/A</span>'],
    ['CYP inhibition', `<div class="adme-flag-list">${cypInhibitionFlags}</div>`],
    ['CYP substrates', `<div class="adme-flag-list">${cypSubstrateFlags}</div>`],
    ['Caco-2 permeability', caco2Value],
    ['Protein binding', bindingValue],
    ['Renal clearance (est.)', renalValue],
    ['Half-life (est.)', halfLifeValue],
    ['Log Kp (cm/s)', number(pharmacokinetics.logKp, 2)],
  ]);

  const bioavailabilityScore = drugLikeness.bioavailabilityScore;
  const drugLikenessTable = twoColumnTable([
    ['Lipinski rule of five', ruleSummary(lipinski)],
    ['Ghose filter', ruleSummary(drugLikeness.ghose)],
    ['Veber oral bioavailability', ruleSummary(veber)],
    ['Egan absorption filter', ruleSummary(egan)],
    ['Muegge filter', ruleSummary(drugLikeness.muegge)],
    ['Bioavailability score', Number.isFinite(Number(bioavailabilityScore)) ? Number(bioavailabilityScore).toFixed(2) : '<span class="muted">N/A</span>'],
  ]);

  const ruleCriteria = [
    ['Lipinski rule of five', lipinski],
    ['Ghose filter', drugLikeness.ghose],
    ['Veber oral bioavailability', veber],
    ['Egan absorption filter', egan],
    ['Muegge filter', drugLikeness.muegge],
    ['Lead-likeness', medicinalChemistry.leadlikeness],
  ];
  const criteriaRows = ruleCriteria
    .flatMap(([name, rule]) => (rule?.available
      ? rule.criteria.map((criterion) => `<tr><td>${escapeHtml(name)}</td><td>${escapeHtml(criterion.label)}</td><td>${number(criterion.value, 2)}</td><td><span class="table-note-inline">${escapeHtml(criterion.guideline)}</span></td><td>${statusChip(criterion.passes)}</td></tr>`)
      : []))
    .join('');
  const criteriaDetails = criteriaRows
    ? `<details class="adme-details"><summary>Rule criteria and thresholds</summary><div class="table-scroll"><table class="adme-table adme-criteria-table"><thead><tr><th>Rule</th><th>Criterion</th><th>Value</th><th>Guideline</th><th>Result</th></tr></thead><tbody>${criteriaRows}</tbody></table></div></details>`
    : '';

  const synthetic = medicinalChemistry.syntheticAccessibility;
  const syntheticValue = synthetic
    ? `${number(synthetic.score, 2)} <span class="adme-tag ${synthetic.label === 'Easy' ? 'adme-positive' : synthetic.label === 'Hard' ? 'adme-negative' : 'adme-neutral'}">${escapeHtml(synthetic.label)}</span>`
    : '<span class="muted">N/A</span>';
  const medicinalChemistryTable = twoColumnTable([
    ['PAINS alerts', alertSummary(medicinalChemistry.pains)],
    ['Brenk alerts', alertSummary(medicinalChemistry.brenk)],
    ['Leadlikeness', ruleSummary(medicinalChemistry.leadlikeness)],
    ['Synthetic accessibility', syntheticValue],
  ]);

  const admeSections = `
    <div class="adme-column">
      ${admeSection('Physicochemical properties', physchemTable, 'physchem')}
      ${admeSection('Lipophilicity', lipophilicityTable, 'lipo')}
      ${admeSection('Water solubility', waterSolubilityTable, 'water')}
    </div>
    <div class="adme-column">
      ${admeSection('Pharmacokinetics', pharmacokineticsTable, 'pk')}
      ${admeSection('Drug-likeness', drugLikenessTable + criteriaDetails, 'drug')}
      ${admeSection('Medicinal chemistry', medicinalChemistryTable, 'medchem')}
    </div>
  `;
  const admeScoreValue = Number.isFinite(Number(adme.score)) ? `${adme.score}<small>/100</small>` : 'N/A';
  const admeConfidenceValue = Number.isFinite(Number(adme.confidence)) ? `${adme.confidence}%` : 'N/A';


  const toxClass = hazardClass(scores.hazardTriage);
  const alerts = scores.alerts?.length
    ? scores.alerts.map((alert) => `<span class="alert-chip">${escapeHtml(alert)}</span>`).join('')
    : '<span class="muted">No configured alert terms detected.</span>';
  const toxRows = [
    ['Name', escapeHtml(query || 'Input compound')],
    ['Molecular formula', cell(pubChem.formula)],
    ['Molweight', number(pubChem.molecularWeight, 2)],
    ['Number of H-bond acceptors', cell(pubChem.hBondAcceptors)],
    ['Number of H-bond donors', cell(pubChem.hBondDonors)],
    ['Number of heavy atoms', cell(heavyAtoms)],
    ['Number of aromatic atoms', cell(aromaticAtoms)],
    ['Number of rotatable bonds', cell(pubChem.rotatableBonds)],
    ['Molecular complexity', cell(pubChem.complexity)],
    ['Topological polar surface area', number(pubChem.tpsa, 1, ' Å²')],
    ['Octanol/water partition coefficient (XLogP)', number(pubChem.xlogp, 2)],
  ].map(([label, value]) => `<tr><th scope="row">${escapeHtml(label)}</th><td>${value}</td></tr>`).join('');

  return `
    <div class="tool-reports">
      <div class="report-tabs" role="tablist" aria-label="Screening reports">
        <button type="button" class="report-tab active" data-report-tab="pass-report">Activity</button>
        <button type="button" class="report-tab" data-report-tab="adme-report">ADME model</button>
        <button type="button" class="report-tab" data-report-tab="tox-report">Safety</button>
      </div>

      <section id="pass-report" class="report-panel active" data-report-panel>
        ${banner(activityModel?.model || 'ToxiScreen', 'Biological activity prediction results')}
        <p class="pass-summary">${descriptorCount} descriptors · ${activitySignalCount} predicted signals · ${chembl.hits?.length || 0} ChEMBL matches</p>
        ${renderActivitySummary(activityModel)}
        <table class="pass-table">
          <thead><tr><th>No</th><th>Pa</th><th>Pi</th><th>Activity</th></tr></thead>
          <tbody>${passRows}</tbody>
        </table>
        <p class="results-note">${activityNote}</p>
        ${chembl.hits?.length ? `<h4 class="panel-kicker">Known compound matches</h4><table class="pass-table compact"><thead><tr><th>Compound</th><th>ChEMBL ID</th><th>Max phase</th></tr></thead><tbody>${chemblRows}</tbody></table>` : ''}
        ${printAction}
      </section>

      <section id="adme-report" class="report-panel" data-report-panel>
        ${banner(adme.model || 'ToxiScreen ADME model v4', 'ADME & pharmacokinetics prediction results')}
        <p class="pass-summary">${descriptorCount} descriptors · six-section ADME profile</p>
        <div class="adme-summary">
          <div class="adme-compound">
            <h4 class="panel-kicker">Input compound</h4>
            <p class="molecule-name">${escapeHtml(query || 'Unknown compound')}</p>
            <p class="molecule-meta">${cell(pubChem.formula)} · ${number(pubChem.molecularWeight, 2, ' g/mol')}</p>
            ${pubChem.smiles ? `<p class="molecule-smiles"><span>SMILES:</span> ${escapeHtml(pubChem.smiles)}</p>` : ''}
          </div>
          <div class="adme-score-card">
            <div class="report-metric" title="ADME liability score; higher means more liabilities"><span>Liability</span><strong>${admeScoreValue}</strong></div>
            <div class="report-metric" title="Model confidence"><span>Confidence</span><strong>${admeConfidenceValue}</strong></div>
            <div class="report-metric" title="Descriptor coverage"><span>Coverage</span><strong>${adme.coverage ?? 0}<small>/6</small></strong></div>
          </div>
        </div>
        <details class="adme-radar-details">
          <summary>Bioavailability radar</summary>
          ${renderAdmeRadar(adme)}
        </details>
        <div class="adme-sections">${admeSections}</div>
        <p class="results-note">This is a ToxiScreen SwissADME-style report: six sections of transparent, descriptor-based estimates computed from PubChem descriptors and SMILES. The v4 pharmacokinetic section adds CYP substrate calls, P-gp inhibition, Caco-2 permeability, plasma-protein binding, renal clearance and half-life; renal clearance and half-life are low-confidence heuristics. It is not an official SwissADME calculation or an experimental measurement. iLOGP and SILICOS-IT are ToxiScreen approximations (solvation-inspired and fragment-based), WLOGP implements Wildman-Crippen (1999), and MLOGP and Ali log S are ToxiScreen implementations of published equations; none are official SwissADME or SILICOS-IT engine outputs. The consensus averages the available XLOGP3/iLOGP/WLOGP/MLOGP/SILICOS-IT values; the fragment logP, molar refractivity and ESOL variant rows are ToxiScreen estimates. Missing descriptors are reported as N/A and never imputed.</p>
        ${printAction}
      </section>

      <section id="tox-report" class="report-panel" data-report-panel>
        ${banner('ToxiScreen', 'Toxicity prediction results for input compound')}
        <p class="pass-summary">${sources.length} public sources · Confidence ${scores.confidence}% · Hazard class ${toxClass}/6</p>
        <div class="tox-layout">
          <div class="tox-structure">
            <h4 class="panel-kicker">Chemical structure</h4>
            ${structureFigure()}
            <p class="molecule-meta">${escapeHtml(query || 'Input compound')}${pubChem.formula ? ` · ${escapeHtml(pubChem.formula)}` : ''}</p>
          </div>
          <div class="tox-center">
            <div class="result-card">
              <span>Predicted hazard score</span>
              <strong>${scores.hazardTriage}<small>/100</small></strong>
            </div>
            <div class="result-card class-card">Predicted toxicity class: ${toxClass}</div>
            ${renderSeverityBar(scores.hazardTriage)}
            <div class="result-card metric-card">
              <span>Model confidence</span>
              <strong>${scores.confidence}%</strong>
            </div>
            <div class="result-card metric-card">
              <span>Source coverage</span>
              <strong>${Math.min(3, sources.length)}/3</strong>
            </div>
            ${ld50Info.primary
              ? `<div class="result-card metric-card"><span>${escapeHtml(ld50Info.primary.label)}</span><strong>${escapeHtml(ld50Info.primary.entry.doseText || ld50Info.primary.entry.raw)}</strong></div>`
              : '<div class="result-card metric-card"><span>Reported LD50</span><strong>N/A</strong></div>'}
            ${renderConfidenceScale(scores.confidence)}
          </div>
          <div class="tox-properties">
            <h4 class="panel-kicker">Compound properties</h4>
            <div class="tox-table-wrap">
              <table class="tox-table">
                <thead><tr><th>Property</th><th>Value</th></tr></thead>
                <tbody>${toxRows}</tbody>
              </table>
            </div>
          </div>
        </div>
        <div class="tox-alerts">
          <h4 class="panel-kicker">Structural &amp; query alerts</h4>
          <div class="alert-list">${alerts}</div>
        </div>
        ${renderLd50Panel(ld50Info)}
        ${renderMutagenicityPanel(mutagenicityModel)}
        <p class="results-note">Hazard class uses ToxiScreen source/alert heuristics. Reported LD50 values come from PubChem Non-Human Toxicity Values and are literature data, not ToxiScreen predictions. Mutagenicity risk comes from the ToxiScreen Mutagenicity model v1 (structural alerts + physicochemical modifiers). None of these is a validated regulatory prediction or experimental assay result.</p>
        ${printAction}
      </section>
    </div>
  `;
}

function renderResult(payload) {
  latestResult = payload;
  const { overview, sources, scores, limitations } = payload;

  resultsBox.innerHTML = `
    <div class="summary-box">
      <div class="result-heading"><div><p class="section-kicker">Screening snapshot</p><h3>${escapeHtml(overview.query)}</h3></div><span class="confidence-mark">${scores.confidence}<small>/100</small></span></div>
      <div class="result-status">${escapeHtml(overview.status)}</div>
      <p class="confidence-copy"><strong>Confidence:</strong> ${scores.confidence}/100 (${escapeHtml(overview.quality.label)})</p>
      <p>${escapeHtml(overview.dataSummary)}</p>
      <div class="notes-list">${overview.notes.map((note) => `<span>${escapeHtml(note)}</span>`).join('')}</div>
      <p class="methodology-note">${escapeHtml(limitations || 'Preliminary screening signals require expert and experimental confirmation.')}</p>
    </div>

    ${renderToolReports(sources, scores, payload.adme, overview.query, payload.mutagenicity, payload.activity)}
    ${renderSources(sources)}
  `;

  saveAssessmentBtn.classList.toggle('hidden', !currentToken);
  resultsBox.querySelectorAll('[data-report-tab]').forEach((tab) => {
    tab.addEventListener('click', () => {
      resultsBox.querySelectorAll('[data-report-tab]').forEach((item) => item.classList.toggle('active', item === tab));
      resultsBox.querySelectorAll('[data-report-panel]').forEach((panel) => panel.classList.toggle('active', panel.id === tab.dataset.reportTab));
    });
  });
  resultsBox.querySelectorAll('[data-print-report]').forEach((button) => {
    button.addEventListener('click', () => window.print());
  });
  resultsBox.querySelectorAll('.molecule-image img.structure-image').forEach((image) => {
    image.addEventListener('error', () => {
      const container = image.closest('.molecule-image');
      if (container) container.classList.add('empty');
      image.remove();
    });
  });
}

function prepareReview() {
  if (!latestResult) return;

  const { overview, scores } = latestResult;
  reviewSummary.innerHTML = `
    <div class="review-summary-row"><span>Compound</span><strong>${escapeHtml(overview.query)}</strong></div>
    <div class="review-summary-row"><span>Screening status</span><strong>${escapeHtml(overview.status)}</strong></div>
    <div class="review-summary-row"><span>Confidence</span><strong>${scores.confidence}/100</strong></div>
    <div class="review-summary-row"><span>Evidence</span><strong>${overview.sourceCount} public sources</strong></div>
  `;
  saveStatus.classList.add('hidden');
  saveAssessmentBtn.classList.toggle('hidden', !currentToken);
}

async function fetchJson(url, options = {}, { timeoutMs = 20000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      signal: options.signal ?? controller.signal,
    });

    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || 'Request failed');
    }

    return payload;
  } finally {
    clearTimeout(timer);
  }
}

async function handleAuth(mode) {
  const username = usernameInput.value.trim();
  const password = passwordInput.value.trim();

  if (!username || !password) {
    setAuthMessage('Username and password are required.', true);
    return;
  }

  try {
    const payload = await fetchJson(`/api/${mode}`, {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });

    currentToken = payload.token || '';
    currentUserRole = payload.user.role || 'user';
    localStorage.setItem('toxicity_token', currentToken);
    sessionLabel.textContent = `${payload.user.username} · ${payload.user.role || 'user'}`;
    setAuthMessage(`${mode === 'register' ? 'Registered' : 'Logged in'} successfully for ${payload.user.username}.`);
    saveAssessmentBtn.classList.toggle('hidden', !currentToken);
    loadHistory();
    showStep(2);
  } catch (error) {
    setAuthMessage(error.message, true);
  }
}

async function loadHistory() {
  if (!currentToken) {
    historyList.innerHTML = '<p class="muted">Login to view your saved assessments.</p>';
    return;
  }

  try {
    const historyPath = ['admin', 'reviewer'].includes(currentUserRole) ? '/api/admin/assessments' : '/api/assessments';
    const payload = await fetchJson(`${historyPath}?token=${encodeURIComponent(currentToken)}`);
    const items = payload.assessments || [];

    if (!items.length) {
      historyList.innerHTML = '<p class="muted">No saved assessments yet.</p>';
      return;
    }

    historyList.innerHTML = items
      .map((item) => `
        <div class="history-item">
          <div class="history-topline"><strong>${escapeHtml(item.query)}</strong><span class="history-score">${item.scores.confidence || 0}</span></div>
          ${['admin', 'reviewer'].includes(currentUserRole) ? `<div class="muted">Submitted by ${escapeHtml(item.username || 'user')}</div>` : ''}
          <div class="muted">${new Date(item.createdAt).toLocaleString()}</div>
          <div class="history-meta"><span>Confidence</span><span>${escapeHtml(item.overview?.status || 'Not available')}</span></div>
        </div>
      `)
      .join('');
  } catch (error) {
    if (error.message === 'Authentication required.') {
      resetSession();
    }
    historyList.innerHTML = `<p class="muted">${escapeHtml(error.message)}</p>`;
  }
}

async function saveAssessment() {
  if (!currentToken || !latestResult) {
    saveStatus.textContent = 'Login first and run an assessment before saving.';
    saveStatus.classList.remove('hidden');
    return;
  }

  try {
    const payload = await fetchJson('/api/assessments', {
      method: 'POST',
      body: JSON.stringify({
        token: currentToken,
        query: latestResult.query,
        scores: latestResult.scores,
        overview: latestResult.overview,
      }),
    });

    saveStatus.textContent = `Assessment saved: ${payload.assessment.query}`;
    saveStatus.classList.remove('hidden');
    loadHistory();
  } catch (error) {
    saveStatus.textContent = error.message;
    saveStatus.classList.remove('hidden');
    saveStatus.style.borderColor = 'rgba(255, 107, 107, 0.5)';
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();

  const formData = new FormData(form);
  const query = (formData.get('query') || '').toString().trim();
  const inputType = (formData.get('inputType') || 'auto').toString();

  if (!query) {
    resultsBox.innerHTML = '<p>Please enter a compound, protein, or DNA sequence.</p>';
    return;
  }

  loader.classList.remove('hidden');
  resultsBox.classList.remove('results-empty');
  resultsBox.innerHTML = '';

  try {
    const response = await fetch('/api/predict', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, inputType }),
    });

    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || 'Prediction request failed');
    }

    renderResult(payload);
    showStep(3);
  } catch (error) {
    resultsBox.innerHTML = `
      <div class="summary-box">
        <h3>Lookup failed</h3>
        <p>${error.message}</p>
      </div>
    `;
  } finally {
    loader.classList.add('hidden');
  }
});

registerBtn.addEventListener('click', () => handleAuth('register'));
loginBtn.addEventListener('click', () => handleAuth('login'));
saveAssessmentBtn.addEventListener('click', saveAssessment);
continueReviewBtn.addEventListener('click', () => {
  prepareReview();
  showStep(4);
});
backToResultsBtn.addEventListener('click', () => showStep(3));
backToAccountBtn.addEventListener('click', () => showStep(1));
newAssessmentBtn.addEventListener('click', () => {
  resultsBox.innerHTML = '<p>Enter a compound to retrieve screening data from public online databases.</p>';
  resultsBox.classList.add('results-empty');
  showStep(2);
});
accountBtn.addEventListener('click', resetSession);
installBtn.addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  installBtn.classList.add('hidden');
});
batchFile.addEventListener('change', async () => {
  const file = batchFile.files?.[0];
  if (!file) return;
  const text = await file.text();
  prepareBatch(text);
});
batchUseTextBtn.addEventListener('click', () => prepareBatch(batchText.value));
batchStartBtn.addEventListener('click', async () => {
  if (!batchEntries.length) return;
  batchStartBtn.disabled = true;
  batchPaused = false;
  batchCancelled = false;
  updateBatchControls(true);
  batchResults = [];
  renderBatchResults();
  let completed = 0;
  const queue = [...batchEntries.entries()];
  const chunkSize = 25;
  const worker = async () => {
    while (queue.length) {
      while (batchPaused && !batchCancelled) await new Promise((resolve) => setTimeout(resolve, 250));
      if (batchCancelled) return;

      const chunk = queue.splice(0, chunkSize);
      if (!chunk.length) break;
      const queries = chunk.map(([, q]) => q);

      try {
        const batchResponse = await fetchJson('/api/predict/batch', {
          method: 'POST',
          body: JSON.stringify({ queries, inputType: 'smiles' }),
        });

        if (Array.isArray(batchResponse.results)) {
          for (const item of batchResponse.results) {
            if (item.success && item.data) {
              const res = item.data;
              batchResults.push({
                query: item.query,
                status: res.overview?.status || 'Assessed',
                confidence: res.scores?.confidence ?? '',
                toxicity: res.scores?.toxicity ?? '',
                mutagenicity: res.scores?.mutagenicity ?? '',
                adme: res.scores?.adme ?? '',
                error: '',
              });
            } else {
              batchResults.push({
                query: item.query,
                status: '',
                confidence: '',
                toxicity: '',
                mutagenicity: '',
                adme: '',
                error: item.error || 'Lookup failed',
              });
            }
          }
        }
      } catch (_err) {
        // Resilient fallback: process chunk item-by-item if batch fails
        for (const query of queries) {
          try {
            const result = await fetchJson('/api/predict', {
              method: 'POST',
              body: JSON.stringify({ query, inputType: 'smiles' }),
            });
            batchResults.push({
              query,
              status: result.overview?.status || 'Assessed',
              confidence: result.scores?.confidence ?? '',
              toxicity: result.scores?.toxicity ?? '',
              mutagenicity: result.scores?.mutagenicity ?? '',
              adme: result.scores?.adme ?? '',
              error: '',
            });
          } catch (error) {
            batchResults.push({
              query,
              status: '',
              confidence: '',
              toxicity: '',
              mutagenicity: '',
              adme: '',
              error: error.message || 'Lookup failed',
            });
          }
        }
      }

      completed += chunk.length;
      batchStatus.textContent = `Processed ${Math.min(completed, batchEntries.length).toLocaleString()} of ${batchEntries.length.toLocaleString()} entries.`;
      renderBatchResults();
    }
  };
  const workerCount = Number(batchSpeed.value) || 10;
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  batchStatus.textContent = batchCancelled
    ? `Batch cancelled: ${batchResults.length.toLocaleString()} results retained.`
    : `Batch complete: ${batchResults.length.toLocaleString()} results ready.`;
  renderBatchResults();
  updateBatchControls(false);
  batchStartBtn.disabled = false;
});
batchPauseBtn.addEventListener('click', () => {
  batchPaused = !batchPaused;
  batchPauseBtn.textContent = batchPaused ? 'Resume' : 'Pause';
  batchStatus.textContent = batchPaused ? `Paused at ${batchResults.length.toLocaleString()} results.` : 'Resuming batch...';
});
batchCancelBtn.addEventListener('click', () => {
  batchCancelled = true;
  batchPaused = false;
});
batchDownloadBtn.addEventListener('click', () => {
  const headers = ['smiles', 'status', 'confidence', 'toxicity', 'mutagenicity', 'adme', 'error'];
  const csv = [headers, ...batchResults.map((row) => headers.map((header) => row[header] ?? ''))]
    .map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(','))
    .join('\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  link.download = 'toxiscreen-batch-results.csv';
  link.click();
  URL.revokeObjectURL(link.href);
});
feedbackBtn.addEventListener('click', () => feedbackDialog.showModal());
document.getElementById('close-feedback-btn').addEventListener('click', () => feedbackDialog.close());
document.getElementById('cancel-feedback-btn').addEventListener('click', () => feedbackDialog.close());
feedbackForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const feedback = Object.fromEntries(new FormData(feedbackForm).entries());
  feedbackStatus.classList.add('hidden');

  try {
    await fetchJson('/api/feedback', { method: 'POST', body: JSON.stringify(feedback) });
    feedbackForm.reset();
    feedbackStatus.textContent = 'Thanks. Your feedback was submitted for review.';
    feedbackStatus.classList.remove('hidden');
  } catch (error) {
    feedbackStatus.textContent = error.message;
    feedbackStatus.classList.remove('hidden');
  }
});

showStep(1);
loadHistory();

if ('serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloadingForUpdate = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloadingForUpdate) return;
    reloadingForUpdate = true;
    window.location.reload();
  });
  navigator.serviceWorker.register('/service-worker.js', { updateViaCache: 'none' }).then((registration) => {
    registration.update().catch(() => {});
  }).catch(() => {});
}
