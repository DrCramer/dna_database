const test = require('node:test');
const assert = require('node:assert/strict');
const duplicate = require('../src/services/profiles/duplicateDetectionService');
const { runProfileSearch } = require('../src/services/profiles/searchWorkerExecutor');

const reference = { TH01: ['9.3'], FGA: ['20', '21'] };
const candidate = { TH01: ['9.3', '9.3'], FGA: ['22', '23'] };
const thresholds = { minScore: 1, minPercentage: 100, minLoci: 2 };

function compareAll(a, b, options) {
  const before = structuredClone([a, b, options]);
  const results = [
    duplicate.calculateDuplicateSimilarity(a, b, options),
    duplicate.calculateDuplicateSimilarityOptimized(a, b, options),
    duplicate.createDuplicateSimilarityComparator(options)(a, b)
  ];
  assert.deepEqual([a, b, options], before);
  return results;
}

test('v5: вес 0 исключает штраф и вклад в максимум, сохраняя статус и число сравнений', () => {
  const options = { locusWeights: { FGA: 0 }, thresholds };
  for (const result of compareAll(reference, candidate, options)) {
    assert.equal(result.comparedLociCount, 2);
    assert.equal(result.totalScore, 1);
    assert.equal(result.maxPossibleScore, 1);
    assert.equal(Number(result.matchPercentage), 100);
    assert.equal(result.details.FGA.status, 'mismatch');
    assert.equal(result.details.FGA.weightedScore, 0);
    assert.equal(result.details.TH01.weightedScore, 1);
    for (const passes of [duplicate.isDuplicate, duplicate.isDuplicateOptimized]) {
      assert.equal(passes(result, thresholds), true);
      assert.equal(passes(result, { ...thresholds, minLoci: 3 }), false);
      assert.equal(passes(result, { ...thresholds, minScore: 1.01 }), false);
    }
  }
});

test('v5: совпадение с весом 0 не добавляет балл, при нулевой сумме весов нет дубликата', () => {
  const minimum = { minLoci: 1, minScore: 0, minPercentage: 0 };
  const options = { locusWeights: { TH01: 0 }, thresholds: minimum };
  for (const result of compareAll(reference, candidate, options)) {
    assert.equal(result.totalScore, -1);
    assert.equal(result.maxPossibleScore, 1);
  }
  const unknown = { ...candidate, FGA: ['20', '*'] };
  for (const result of compareAll(reference, unknown, options)) {
    assert.equal(result.comparedLociCount, 1);
    assert.equal(result.totalScore, 0);
    assert.equal(result.maxPossibleScore, 0);
    assert.equal(Number(result.matchPercentage), 0);
    assert.equal(duplicate.isDuplicate(result, minimum), false);
    assert.equal(duplicate.isDuplicateOptimized(result, minimum), false);
  }
});

test('v5: малый положительный вес остаётся значимым при округлении максимума', () => {
  const minimum = { minLoci: 1, minScore: 0, minPercentage: 100 };
  const options = { locusWeights: { TH01: 0.001, FGA: 0 }, thresholds: minimum };
  for (const result of compareAll(reference, candidate, options)) {
    assert.equal(Number(result.matchPercentage), 100);
    assert.equal(duplicate.isDuplicate(result, minimum), true);
    assert.equal(duplicate.isDuplicateOptimized(result, minimum), true);
  }
});

test('v5: последовательный и worker-поиск одинаково применяют нулевой вес', async () => {
  const input = {
    referenceProfiles: [{ id: 'ref', str_data: reference }],
    compareProfiles: [
      { id: 'hit', str_data: candidate },
      { id: 'miss', str_data: { ...reference, TH01: ['8'] } }
    ],
    comparisonAlgorithm: 'duplicate_v5',
    duplicateSettings: { ...thresholds, locusWeights: { FGA: 0 } }
  };
  for (const useWorkers of [false, true]) {
    const { results } = await runProfileSearch(input, { useWorkers, minParallelComparisons: 0, maxWorkers: 2 });
    assert.deepEqual(results.flatMap(group => group.matches.map(match => match.id)), ['hit']);
  }
});
