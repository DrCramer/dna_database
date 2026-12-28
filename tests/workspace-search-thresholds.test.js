const test = require('node:test');
const assert = require('node:assert/strict');
const { searchThresholds, thresholdError, thresholdPatch } = require('../src/utils/workspaceSearchThresholds');

test('Порог совпадений валидируется до отправки и не меняет неактивный алгоритм', () => {
  const initial = searchThresholds();
  assert.equal(initial.minMatches, 15);
  assert.deepEqual(initial.duplicateSettings, { minLoci: 15, minScore: 15, minPercentage: 80 });
  assert.deepEqual(thresholdPatch(initial, initial), {});
  for (const comparisonAlgorithm of ['standard', 'contamination', 'duplicate_v5']) {
    const base = { ...initial, comparisonAlgorithm };
    const withCount = value => comparisonAlgorithm === 'duplicate_v5'
      ? { ...base, duplicateSettings: { ...base.duplicateSettings, minLoci: value } }
      : { ...base, minMatches: value };
    for (const count of ['', null, 0, 1.5, 501, NaN]) assert.match(thresholdError(withCount(count)), /целое число/);
    for (const count of [1, 14, 500]) {
      const next = withCount(count);
      assert.equal(thresholdError(next), '');
      assert.deepEqual(thresholdPatch(base, next), comparisonAlgorithm === 'duplicate_v5'
        ? { duplicateSettings: { minLoci: count } } : { minMatches: count });
    }
  }
});

test('v5 сохраняет нулевые пороги и отправляет только изменённые параметры', () => {
  const saved = searchThresholds({ minMatches: 12, duplicateSettings: { minLoci: 19, minScore: 0, minPercentage: 0, locusWeights: { TH01: 2 } } });
  const v5 = { ...saved, comparisonAlgorithm: 'duplicate_v5', minMatches: '' };
  assert.equal(thresholdError(v5), '');
  assert.deepEqual(thresholdPatch(saved, v5), { comparisonAlgorithm: 'duplicate_v5' });
  assert.deepEqual(v5.duplicateSettings, { minLoci: 19, minScore: 0, minPercentage: 0 });
  const change = patch => ({ ...v5, duplicateSettings: { ...v5.duplicateSettings, ...patch } });
  for (const invalid of [{ minScore: '' }, { minScore: -0.5 }, { minPercentage: '' }, { minPercentage: 100.1 }]) {
    assert.ok(thresholdError(change(invalid)));
  }
  const scores = { minScore: 13.5, minPercentage: 90.5 };
  assert.equal(thresholdError(change(scores)), '');
  assert.deepEqual(thresholdPatch(v5, change(scores)), { duplicateSettings: scores });
  const back = { ...saved, duplicateSettings: { ...saved.duplicateSettings, minLoci: '' } };
  assert.equal(thresholdError(back), '');
  assert.deepEqual(thresholdPatch({ ...saved, comparisonAlgorithm: 'duplicate_v5' }, back), { comparisonAlgorithm: 'standard' });
});
