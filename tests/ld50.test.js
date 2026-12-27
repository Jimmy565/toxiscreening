const test = require('node:test');
const assert = require('node:assert/strict');
const { parseLd50Text, extractLd50Values } = require('../lib/ld50.js');

test('parseLd50Text parses species, route, dose and notes from PubChem strings', () => {
  const rat = parseLd50Text('LD50 Rat oral 1500 mg/kg');
  assert.equal(rat.species, 'Rat');
  assert.equal(rat.route, 'Oral');
  assert.equal(rat.dose, 1500);
  assert.equal(rat.unit, 'mg/kg');
  assert.equal(rat.doseText, '1500 mg/kg');
  assert.equal(rat.mgPerKg, 1500);

  const rabbit = parseLd50Text('LD50 RABBIT INTRAPERITONEAL 500 MG/KG');
  assert.equal(rabbit.species, 'Rabbit');
  assert.equal(rabbit.route, 'Intraperitoneal');
  assert.equal(rabbit.doseText, '500 mg/kg');

  const mouseIv = parseLd50Text('LD50 Mouse iv 2.0 g/L');
  assert.equal(mouseIv.species, 'Mouse');
  assert.equal(mouseIv.route, 'Intravenous');
  assert.equal(mouseIv.doseText, '2.0 g/L');
  assert.equal(mouseIv.mgPerKg, null);

  const glucose = parseLd50Text('LD50 Rat oral 25,800 mg/kg');
  assert.equal(glucose.dose, 25800);
  assert.equal(glucose.mgPerKg, 25800);

  const metformin = parseLd50Text('LD50 Rat oral 1 g/kg /Metformin hydrochloride/');
  assert.equal(metformin.species, 'Rat');
  assert.equal(metformin.route, 'Oral');
  assert.equal(metformin.doseText, '1 g/kg');
  assert.equal(metformin.mgPerKg, 1000);
  assert.equal(metformin.note, 'Metformin hydrochloride');

  const lowerBound = parseLd50Text('LD50 Rat oral > 5000 mg/kg');
  assert.equal(lowerBound.doseText, '>5000 mg/kg');
});

test('parseLd50Text returns null for non-LD50 or unparseable text', () => {
  assert.equal(parseLd50Text('TDLo Rat oral 500 mg/kg'), null);
  assert.equal(parseLd50Text(null), null);
  assert.equal(parseLd50Text('LD50 Rat oral'), null);
});

test('extractLd50Values walks PubChem PUG View data and deduplicates entries', () => {
  const view = {
    Record: {
      Section: [{
        Section: [{
          Information: [
            { Value: { StringWithMarkup: [{ String: 'LD50 Rat oral 1500 mg/kg' }] } },
            { Value: { StringWithMarkup: [{ String: 'LD50 Rat oral 1500 mg/kg' }] } },
            { Value: { StringWithMarkup: [{ String: 'LD50 Mouse oral 338 mg/kg' }] } },
            { Value: { StringWithMarkup: [{ String: 'TDLo Rat oral 100 mg/kg' }] } },
          ],
        }],
      }],
    },
  };
  const values = extractLd50Values(view);
  assert.equal(values.length, 2);
  assert.equal(values[0].species, 'Rat');
  assert.equal(values[0].dose, 1500);
  assert.equal(values[1].species, 'Mouse');
  assert.equal(values[1].dose, 338);
});

test('extractLd50Values respects the value cap', () => {
  const information = Array.from({ length: 20 }, (_, index) => ({
    Value: { StringWithMarkup: [{ String: `LD50 Rat oral ${index + 1} mg/kg` }] },
  }));
  const values = extractLd50Values({ Record: { Information: information } }, 5);
  assert.equal(values.length, 5);
});
