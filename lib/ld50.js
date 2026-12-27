/**
 * Parser helpers for reported LD50 values from PubChem PUG View
 * ("Non-Human Toxicity Values"). Values are literature data, not predictions.
 */

const SPECIES_PATTERNS = [
  ['Guinea pig', /\bguinea\s*pigs?\b/i],
  ['Rat', /\brats?\b/i],
  ['Mouse', /\bmice?\b|\bmouse\b/i],
  ['Rabbit', /\brabbits?\b/i],
  ['Hamster', /\bhamsters?\b/i],
  ['Dog', /\bdogs?\b/i],
  ['Cat', /\bcats?\b/i],
  ['Monkey', /\bmonkeys?\b/i],
  ['Ferret', /\bferrets?\b/i],
  ['Frog', /\bfrogs?\b/i],
  ['Human', /\bhumans?\b/i],
];

const ROUTE_PATTERNS = [
  ['Oral', /\boral\b|\bpo\b|\bgavage\b/i],
  ['Intravenous', /\biv\b|\bi\.v\.\b|\bintravenous\b/i],
  ['Intraperitoneal', /\bip\b|\bi\.p\.\b|\bintraperitoneal\b/i],
  ['Subcutaneous', /\bsc\b|\bs\.c\.\b|\bsubcutaneous\b|\bsubcut\b/i],
  ['Intramuscular', /\bim\b|\bi\.m\.\b|\bintramuscular\b/i],
  ['Rectal', /\brectal\b/i],
  ['Dermal', /\bdermal\b|\btopical\b|\bskin\b/i],
  ['Inhalation', /\binhalation\b|\binhaled\b/i],
];

const DOSE_RE = /([<>~≈]?\s*\d[\d,]*(?:\.\d+)?)\s*(mg\s*\/\s*kg|g\s*\/\s*kg|µg\s*\/\s*kg|ug\s*\/\s*kg|mg\s*\/\s*L|g\s*\/\s*L|mg\s*\/\s*m3|mg\s*\/\s*m³|ppm)(?![a-z])/i;

function canonicalUnit(unit) {
  const compact = String(unit || '').toLowerCase().replace(/\s+/g, '');
  if (compact === 'ug/kg' || compact === 'µg/kg') return 'µg/kg';
  if (compact === 'mg/kg') return 'mg/kg';
  if (compact === 'g/kg') return 'g/kg';
  if (compact === 'mg/l') return 'mg/L';
  if (compact === 'g/l') return 'g/L';
  if (compact === 'mg/m3' || compact === 'mg/m³') return 'mg/m³';
  return compact;
}

function parseLd50Text(rawText) {
  if (typeof rawText !== 'string') return null;
  const raw = rawText.replace(/\s+/g, ' ').trim();
  if (!/LD\s*50/i.test(raw)) return null;

  let working = raw.replace(/^.*?LD\s*50\s*[:\-]?\s*/i, '').trim();
  let note = null;
  const noteMatch = working.match(/\s*\/([^/]+)\/\s*$/);
  if (noteMatch) {
    note = noteMatch[1].trim() || null;
    working = working.slice(0, noteMatch.index).trim();
  }

  const doseMatch = working.match(DOSE_RE);
  if (!doseMatch) return null;

  const qualifier = (doseMatch[1].match(/^[<>~≈]/) || [''])[0] || '';
  const numericText = doseMatch[1].replace(/[<>~≈\s,]/g, '');
  const dose = Number(numericText);
  const unit = canonicalUnit(doseMatch[2]);
  const mgPerKg = Number.isFinite(dose) && unit === 'mg/kg'
    ? dose
    : Number.isFinite(dose) && unit === 'g/kg'
      ? dose * 1000
      : null;

  const beforeDose = working.slice(0, doseMatch.index);
  const species = (SPECIES_PATTERNS.find(([, pattern]) => pattern.test(beforeDose)) || [null])[0];
  const route = (ROUTE_PATTERNS.find(([, pattern]) => pattern.test(beforeDose)) || [null])[0];
  const doseText = `${qualifier}${Number.isFinite(dose) ? numericText : doseMatch[1].trim()} ${unit}`;

  return {
    raw,
    species,
    route,
    dose: Number.isFinite(dose) ? dose : null,
    unit,
    doseText,
    mgPerKg,
    note,
  };
}

function extractLd50Values(viewJson, maxValues = 12) {
  const values = [];
  const seen = new Set();

  const walk = (node) => {
    if (!node || typeof node !== 'object' || values.length >= maxValues) return;
    if (Array.isArray(node)) {
      for (const item of node) {
        if (values.length >= maxValues) break;
        walk(item);
      }
      return;
    }

    const markup = node.Value?.StringWithMarkup;
    if (Array.isArray(markup)) {
      for (const part of markup) {
        const text = part && typeof part.String === 'string' ? part.String : '';
        if (!/LD\s*50/i.test(text)) continue;
        const parsed = parseLd50Text(text);
        if (!parsed) continue;
        const key = parsed.raw.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        values.push(parsed);
        if (values.length >= maxValues) return;
      }
    }

    for (const [key, child] of Object.entries(node)) {
      if (key === 'Value') continue;
      if (child && typeof child === 'object') walk(child);
    }
  };

  walk(viewJson);
  return values;
}

module.exports = {
  parseLd50Text,
  extractLd50Values,
};
