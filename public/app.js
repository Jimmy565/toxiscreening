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

      const additional = entry.formula || entry.molecularWeight || entry.smiles
        ? `<li>Formula: ${escapeHtml(entry.formula || 'N/A')}</li><li>MW: ${escapeHtml(entry.molecularWeight || 'N/A')}</li>${entry.smiles ? `<li class="smiles-line"><span>SMILES:</span> ${escapeHtml(entry.smiles)}</li>` : ''}`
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

function renderToolReports(sources, scores, admeModel) {
  const pubChem = sources.find((source) => source.source === 'PubChem') || {};
  const chembl = sources.find((source) => source.source === 'ChEMBL') || {};
  const badge = (score) => {
    const result = renderBadge(score);
    return `<span class="score-tag ${result.className}">${result.label}</span>`;
  };
  const descriptor = (label, value) => `<div class="report-metric"><span>${label}</span><strong>${escapeHtml(value ?? 'N/A')}</strong></div>`;
  const ruleCard = (name, criteria) => {
    const available = criteria.filter((criterion) => Number.isFinite(criterion.value));
    const failures = available.filter((criterion) => !criterion.passes);
    const complete = available.length === criteria.length;
    const status = !complete ? 'Incomplete data' : failures.length ? `${failures.length} outside guideline` : 'Within guideline';
    const statusClass = !complete ? 'rule-incomplete' : failures.length ? 'rule-outside' : 'rule-within';
    const criterionText = criteria.map((criterion) => (
      `${criterion.label}: ${Number.isFinite(criterion.value) ? criterion.value : 'N/A'} (guideline ${criterion.guideline})`
    )).join(' · ');

    return `
      <article class="rule-check ${statusClass}">
        <div><strong>${name}</strong><span>${available.length}/${criteria.length} criteria</span></div>
        <b>${status}</b>
        <p>${escapeHtml(criterionText)}</p>
      </article>
    `;
  };
  const drugLikenessRules = [
    ruleCard('Lipinski rule of five', [
      { label: 'Molecular weight', value: pubChem.molecularWeight, passes: pubChem.molecularWeight <= 500, guideline: '≤ 500 g/mol' },
      { label: 'XLogP', value: pubChem.xlogp, passes: pubChem.xlogp <= 5, guideline: '≤ 5' },
      { label: 'H-bond donors', value: pubChem.hBondDonors, passes: pubChem.hBondDonors <= 5, guideline: '≤ 5' },
      { label: 'H-bond acceptors', value: pubChem.hBondAcceptors, passes: pubChem.hBondAcceptors <= 10, guideline: '≤ 10' },
    ]),
    ruleCard('Veber oral bioavailability filter', [
      { label: 'Rotatable bonds', value: pubChem.rotatableBonds, passes: pubChem.rotatableBonds <= 10, guideline: '≤ 10' },
      { label: 'TPSA', value: pubChem.tpsa, passes: pubChem.tpsa <= 140, guideline: '≤ 140 Å²' },
    ]),
    ruleCard('Egan filter', [
      { label: 'XLogP', value: pubChem.xlogp, passes: pubChem.xlogp <= 5.88, guideline: '≤ 5.88' },
      { label: 'TPSA', value: pubChem.tpsa, passes: pubChem.tpsa <= 131.6, guideline: '≤ 131.6 Å²' },
    ]),
  ].join('');
  const activityRows = (chembl.hits || []).slice(0, 5).map((hit) => `
    <tr><td>${escapeHtml(hit.name || hit.chemblId || 'Record')}</td><td>${escapeHtml(hit.chemblId || 'N/A')}</td><td>${escapeHtml(hit.maxPhase ?? 'N/A')}</td></tr>
  `).join('');
  const alerts = scores.alerts?.length
    ? scores.alerts.map((alert) => `<span class="alert-chip">${escapeHtml(alert)}</span>`).join('')
    : '<span class="muted">No configured alert terms detected.</span>';
  const adme = admeModel && admeModel.coverage !== undefined ? admeModel : estimateAdme(pubChem);
  const admeTag = (value) => {
    if (!value) return '<span class="muted">N/A</span>';
    const tone = /^(High|Yes|Soluble)/.test(value)
      ? 'adme-positive'
      : /^(Low|No|Poorly)/.test(value)
        ? 'adme-negative'
        : 'adme-neutral';
    return `<span class="adme-tag ${tone}">${escapeHtml(value)}</span>`;
  };
  const propertyRow = (label, value) => `<tr><td>${label}</td><td>${escapeHtml(value ?? 'N/A')}</td></tr>`;
  const pharmacokineticRow = (label, value, basis) => `<tr><td>${label}</td><td>${admeTag(value)}</td><td>${escapeHtml(basis)}</td></tr>`;
  const solubilityValue = adme.solubility
    ? (adme.solubility.mgPerMl >= 1
      ? `${adme.solubility.mgPerMl.toFixed(2)} mg/mL`
      : `${(adme.solubility.mgPerMl * 1000).toFixed(1)} µg/mL`)
    : null;

  return `
    <div class="tool-reports">
      <div class="report-tabs" role="tablist" aria-label="Screening reports">
        <button type="button" class="report-tab active" data-report-tab="pass-report">Activity</button>
        <button type="button" class="report-tab" data-report-tab="adme-report">ADME model</button>
        <button type="button" class="report-tab" data-report-tab="tox-report">Safety</button>
      </div>
      <section id="pass-report" class="report-panel active" data-report-panel>
        <div class="report-title"><div><p class="section-kicker">Heuristic activity triage</p><h3>PASS/POST-style prioritization</h3></div><div class="report-score">${scores.passPost}<small>/100</small>${badge(scores.passPost)}</div></div>
        <p class="report-explanation">This ToxiScreen score is a rule-based prioritization signal, not an activity probability and not an output from the PASS or POST prediction models.</p>
        ${chembl.hits?.length ? `<h4 class="report-subheading">ChEMBL compound matches (context only)</h4><table class="report-table"><thead><tr><th>Compound</th><th>ChEMBL ID</th><th>Max phase</th></tr></thead><tbody>${activityRows}</tbody></table>` : '<p class="muted">No ChEMBL compound matches were returned.</p>'}
      </section>
      <section id="adme-report" class="report-panel" data-report-panel>
        <div class="report-title"><div><p class="section-kicker">${escapeHtml(adme.model || 'ToxiScreen ADME model v2')}</p><h3>ADME &amp; pharmacokinetics predictions</h3></div><div class="report-score">${scores.adme}<small>/100</small>${badge(scores.adme)}</div></div>
        <p class="report-explanation">The model converts retrieved physicochemical descriptors into standard rule-based ADME predictions (ESOL solubility, Egan absorption, BOILED-Egg permeability, Potts &amp; Guy skin permeation) and drug-likeness filters. These are decision-support estimates, not experimental measurements or official SwissADME results.</p>

        <h4 class="report-subheading">Physicochemical properties — PubChem</h4>
        <table class="report-table">
          <tbody>
            ${propertyRow('Molecular formula', pubChem.formula)}
            ${propertyRow('Molecular weight', pubChem.molecularWeight ? `${pubChem.molecularWeight} g/mol` : null)}
            ${propertyRow('Lipophilicity (XLogP)', pubChem.xlogp)}
            ${propertyRow('Topological polar surface area (TPSA)', pubChem.tpsa ? `${pubChem.tpsa} Å²` : null)}
            ${propertyRow('H-bond donors', pubChem.hBondDonors)}
            ${propertyRow('H-bond acceptors', pubChem.hBondAcceptors)}
            ${propertyRow('Rotatable bonds', pubChem.rotatableBonds)}
            ${propertyRow('Molecular complexity', pubChem.complexity)}
            ${propertyRow('InChIKey', pubChem.inchiKey)}
          </tbody>
        </table>

        <h4 class="report-subheading">Water solubility — ESOL model</h4>
        <div class="report-metrics">
          ${descriptor('Predicted log S', adme.solubility ? adme.solubility.logS.toFixed(2) : null)}
          ${descriptor('Predicted solubility', solubilityValue)}
          ${descriptor('Solubility class', adme.solubility?.label)}
        </div>

        <h4 class="report-subheading">Pharmacokinetics — model predictions</h4>
        <table class="report-table">
          <thead><tr><th>Property</th><th>Prediction</th><th>Method / rule</th></tr></thead>
          <tbody>
            ${pharmacokineticRow('GI absorption', adme.giAbsorption, 'Egan rule: TPSA ≤ 131.6 Å² and −0.4 ≤ XLogP ≤ 5.88')}
            ${pharmacokineticRow('BBB permeant', adme.bbbPermeant, 'BOILED-Egg-style rule: TPSA ≤ 90 Å² and −1 ≤ XLogP ≤ 4')}
            ${pharmacokineticRow('P-gp substrate', adme.pgpSubstrate, adme.pgpProbability === null || adme.pgpProbability === undefined ? 'Descriptor heuristic: MW, TPSA, H-bond donors, lipophilicity' : `Descriptor logistic model, p = ${Number(adme.pgpProbability).toFixed(2)}`)}
            ${pharmacokineticRow('CYP450 inhibition risk', adme.cypRisk, adme.cypProbability === null || adme.cypProbability === undefined ? 'Descriptor heuristic: lipophilicity, TPSA, H-bond acceptors, MW' : `Descriptor logistic model, p = ${Number(adme.cypProbability).toFixed(2)}`)}
            <tr><td>Skin permeation (log Kp)</td><td><strong>${adme.logKp === null ? 'N/A' : adme.logKp.toFixed(2)}</strong></td><td>Potts &amp; Guy estimate, log Kp (cm/h)</td></tr>
          </tbody>
        </table>
        <p class="methodology-note">Model coverage: ${adme.coverage}/6 physicochemical descriptors${adme.confidence === undefined ? '' : ` · Model confidence: ${adme.confidence}/100`}. Missing descriptors are shown as N/A rather than imputed. Predictions are decision-support estimates and require experimental confirmation.</p>

        <h4 class="report-subheading">Drug-likeness guideline filters</h4>
        <div class="rule-checks">${drugLikenessRules}</div>
        ${pubChem.structureImage ? `<img class="structure-image" src="${escapeHtml(pubChem.structureImage)}" alt="2D molecular structure from PubChem" loading="lazy" />` : ''}
        ${pubChem.smiles ? `<p class="smiles-line"><span>Canonical SMILES:</span> ${escapeHtml(pubChem.smiles)}</p>` : ''}
      </section>
      <section id="tox-report" class="report-panel" data-report-panel>
        <div class="report-title"><div><p class="section-kicker">Heuristic safety screening</p><h3>Mutagenicity &amp; toxicology signals</h3></div><div class="report-score">${scores.hazardTriage}<small>/100</small>${badge(scores.hazardTriage)}</div></div>
        <p class="report-explanation">The mutagenicity value is a ToxiScreen heuristic signal based on configured alert terms and source availability. It is not a validated mutagenicity model output or experimental result.</p>
        <div class="alert-list">${alerts}</div>
        <div class="report-metrics">${descriptor('Mutagenicity screening signal', scores.mutagenicity)}${descriptor('Toxicity context signal', scores.toxicity)}${descriptor('Public sources returned', sources.length)}</div>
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

    ${renderToolReports(sources, scores, payload.adme)}
    ${renderSources(sources)}
  `;

  saveAssessmentBtn.classList.toggle('hidden', !currentToken);
  resultsBox.querySelectorAll('[data-report-tab]').forEach((tab) => {
    tab.addEventListener('click', () => {
      resultsBox.querySelectorAll('[data-report-tab]').forEach((item) => item.classList.toggle('active', item === tab));
      resultsBox.querySelectorAll('[data-report-panel]').forEach((panel) => panel.classList.toggle('active', panel.id === tab.dataset.reportTab));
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
  navigator.serviceWorker.register('/service-worker.js').catch(() => {});
}
