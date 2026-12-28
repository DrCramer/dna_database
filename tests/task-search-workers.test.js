const test = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('./fixtures/task-search-baseline.json');
const { runProfileSearch, workerLimit } = require('../src/services/profiles/searchWorkerExecutor');
const { compareTaskProfiles, compareDepartmentProfiles } = require('../src/services/profiles/taskComparisonService');
const { syntheticProfiles } = require('../scripts/benchmark-task-search');
const json = value => JSON.parse(JSON.stringify(value));

test('Поиск начинает сравнение, не разбирая заранее все эталоны', () => {
  for (const compare of [compareTaskProfiles, compareDepartmentProfiles]) {
    let lastRead = false;
    const referenceProfiles = [
      { id: 1, str_data: { TH01: '7' } },
      { id: 2, str_data: { get TH01() { lastRead = true; return '9.3'; } } }
    ];
    const compareProfiles = [{ id: 3, str_data: { TH01: '9.3' } }];
    const { results } = compare({ referenceProfiles, compareProfiles, minMatches: 1 }, {
      onProgress: ({ completed }) => { if (!completed) assert.equal(lastRead, false); }
    });
    assert.equal(lastRead, true);
    assert.deepEqual(results.map(group => group.reference.id), [2]);
  }
});

test('Повторяющиеся значения не смешивают неизвестные аллели, микроварианты и смеси при точном поиске', () => {
  const values = ['7', '7,*', ['7', '?'], ['7', 'F'], ['7', '7'], [7], '7,9.3', ['9.3', '7'],
    ['7', '7', '9.3'], { allele1: '7', allele2: '*' }, { allele1: '7', allele2: '9.3' }, '—'];
  const profile = (value, id) => ({ id, str_data: { TH01: value, FGA: '21,22' } });
  const compareProfiles = Array.from({ length: 60 }, (_, i) => profile(values[i % values.length], i));
  const referenceProfiles = ['7', ['7', '*'], ['7', '9.3'], ['9.3', '7', '7'], '—'].map((value, i) => profile(value, 100 + i));
  const input = { referenceProfiles, compareProfiles, minMatches: 1, ignoredLoci: ['FGA'] };
  const before = structuredClone(input);
  for (const compare of [compareTaskProfiles, compareDepartmentProfiles]) {
    for (const useCandidateIndex of [false, true]) {
      const progress = [];
      const { results } = compare({ ...input, useCandidateIndex }, { onProgress: event => progress.push(event.completed) });
      assert.deepEqual(progress, [0, 1, 2, 3, 4, 5]);
      assert.deepEqual(results.map(group => group.reference.id), [100, 102, 103]);
      for (const [index, slots] of [[0, [0, 4, 5]], [1, [6, 7, 10]], [2, [8]]]) {
        const expected = compareProfiles.filter(p => slots.includes(p.id % values.length));
        assert.deepEqual(results[index].matches.map(m => m.id), expected.map(p => p.id));
        assert.deepEqual(results[index].matches.map(m => m.loci), expected.map(p => p.str_data));
      }
    }
  }
  assert.deepEqual(input, before);
});

test('Кэш значений локусов ограничен одним поиском и различает исходные типы и специальные значения', () => {
  const { createCachedLocusParser } = require('../src/services/profiles/locusValueCache');
  const parse = raw => ({ raw });
  const read = createCachedLocusParser(parse);
  const first = read(['7']);
  assert.equal(first, read(['7']));
  for (const raw of ['7', [7], ['7', '7'], ['7', '*'], ['7', 'F'], ['7', '?'], ['7', '9.3']]) {
    assert.deepEqual(read(raw).raw, raw);
  }
  assert.notEqual(first, createCachedLocusParser(parse)(['7']));
  for (let i = 0; i < 8192; i++) read([i]);
  assert.notEqual(read(['8', '9']), read(['8', '9']));
  assert.equal(read(['7']), first);
});

test('duplicate_v5 сохраняет порядок локусов, пропуски и детали при заполнении кэша схем', () => {
  const { createDuplicateSimilarityComparator, calculateDuplicateSimilarityOptimized } = require('../src/services/profiles/duplicateDetectionService');
  const options = { ignoredLoci: ['FGA'], thresholds: { minScore: 1, minLoci: 1, minPercentage: 1 } };
  const compare = createDuplicateSimilarityComparator(options);
  const candidate = { TH01: ['7', '9.3'], FGA: ['13'], D7S820: ['7'], vWA: ['8', '8'], D5S818: ['8'] };
  for (let i = 0; i < 270; i++) {
    const ref = { ['marker' + i]: ['7'], TH01: ['9.3', '7'], FGA: ['12'], D7S820: ['7', '*'],
      vWA: '8,8', D5S818: { allele1: '8' }, year: 2026 };
    assert.deepEqual(compare(ref, candidate), calculateDuplicateSimilarityOptimized(ref, candidate, options));
    assert.deepEqual(compare(candidate, ref), calculateDuplicateSimilarityOptimized(candidate, ref, options));
  }
});

test('Предобработка duplicate_v5 сохраняет скор, ранние выходы и детали на разных типах аллелей и весах', () => {
  const { createDuplicateSimilarityComparator, calculateDuplicateSimilarityOptimized, isDuplicateOptimized } = require('../src/services/profiles/duplicateDetectionService');
  const profiles = syntheticProfiles(25).map(profile => profile.str_data);
  profiles.push({ TH01: ['?', 'F'], FGA: [], DYS391: ['10'] }, { TH01: ['7'], FGA: ['20', '22', '23'] }, { TH01: '7,9', FGA: ['20', '22'] });
  for (const thresholds of [{ minScore: 1, minPercentage: 10, minLoci: 1 }, { minScore: 15, minPercentage: 80, minLoci: 15 }]) {
    const options = { ignoredLoci: ['AMEL'], locusWeights: { TH01: 2.3, FGA: 0.5, DYS391: 0 }, thresholds };
    const compare = createDuplicateSimilarityComparator(options);
    for (const a of profiles) for (const b of profiles) {
      const expected = calculateDuplicateSimilarityOptimized(a, b, options);
      const actual = compare(a, b);
      assert.deepEqual({ ...actual, details: null }, { ...expected, details: null });
      if (!expected.earlyExit && isDuplicateOptimized(expected, thresholds)) assert.deepEqual(actual.details, expected.details);
    }
  }
});

test('Поиск задач: эталонные критерии, порядок, детали и экспорт одинаковы с workers и без них', async () => {
  for (const { input, expected } of fixtures) {
    const original = structuredClone(input);
    let serial;
    for (const useWorkers of [false, true]) {
      const result = await runProfileSearch(input, { useWorkers, minParallelComparisons: 0 });
      const actual = json({ results: result.results, comparisons: result.comparisons });
      if (!useWorkers) serial = actual; else assert.deepEqual(actual, serial);
      // Совместимость прежней математики проверяется на определённых профилях.
      // Старые фикстуры с ?, * сохраняются; исправленное поведение проверяет
      // duplicate-unknowns.test.js, а не прежние ошибочные ожидания.
      const certain = new Set([...input.referenceProfiles, ...input.compareProfiles]
        .filter(p => !Object.values(p.str_data || {}).some(require('../src/utils/alleleTokens').hasUnknownAlleles)).map(p => p.id));
      const known = value => input.comparisonAlgorithm !== 'duplicate_v5' ? value : {
        ...value, results: value.results.filter(group => certain.has(group.reference.id)).map(group => {
          const matches = group.matches.filter(match => certain.has(match.id));
          return { ...group, matches,
            ...(group.exportMatches ? { exportMatches: group.exportMatches.filter(match => certain.has(match.id)) } : {}),
            ...(Object.hasOwn(group,'matchCount') ? { matchCount: matches.length } : {}),
            ...(Object.hasOwn(group,'displayedCount') ? { displayedCount: matches.length } : {}) };
        }).filter(group => group.matches.length)
      };
      assert.deepEqual(known(actual), known(expected),
        `${input.searchMode}, ${input.comparisonAlgorithm}, v5=${input.useV5Algorithm}, workers=${useWorkers}`);
      assert.equal(result.workerCount, useWorkers ? Math.min(workerLimit(), input.referenceProfiles.length) : 0);
    }
    assert.deepEqual(input, original, 'исходные генотипы не меняются');
  }
});

test('Поиск задач: top-100 не ограничивает экспорт, рабочие потоки сохраняют все совпадения', async () => {
  const profiles = syntheticProfiles(103);
  profiles.forEach(profile => { profile.str_data = structuredClone(profiles[0].str_data); });
  const input = { referenceProfiles: profiles, compareProfiles: profiles, searchMode: 'task' };
  const single = await runProfileSearch(input, { useWorkers: false });
  const parallel = await runProfileSearch(input);
  assert.deepEqual(parallel.results, single.results);
  assert.equal(parallel.results[0].matches.length, 100);
  assert.equal(parallel.results[0].exportMatches.length, 102);
  assert.equal(parallel.comparisons, 103 * 102);
  assert.equal(parallel.mode, 'multi-threaded');
});

test('Ошибка worker и отмена ожидающего запроса освобождают очередь поиска', async () => {
  const options = { minParallelComparisons: 0 };
  await assert.rejects(runProfileSearch({ referenceProfiles: [null], compareProfiles: [null] }, options));
  const profiles = syntheticProfiles(5);
  const input = { referenceProfiles: profiles, compareProfiles: profiles, searchMode: 'task' };
  const running = runProfileSearch(input, options);
  const controller = new AbortController();
  const waiting = runProfileSearch(input, { ...options, signal: controller.signal });
  controller.abort(new Error('fixture cancellation'));
  await assert.rejects(waiting, /fixture cancellation/);
  await running;
  const activeController = new AbortController();
  const active = runProfileSearch(input, { ...options, signal: activeController.signal });
  await new Promise(resolve => setTimeout(resolve, 5));
  activeController.abort(new Error('active cancellation'));
  await assert.rejects(active, /active cancellation/);
  const result = await runProfileSearch(input, options);
  assert.equal(result.comparisons, 20);
  const { EventEmitter } = require('node:events');
  const { runProfileSearchForRequest } = require('../src/services/profiles/searchWorkerExecutor');
  const req = Object.assign(new EventEmitter(), { aborted: true, body: {} });
  const res = Object.assign(new EventEmitter(), { destroyed: true });
  await assert.rejects(runProfileSearchForRequest(req, res, input), /Клиент отменил поиск/);
  assert.equal(res.listenerCount('close'), 0);
});

test('Параллельный расчёт оставляет основной event loop доступным и соблюдает CPU лимит', async () => {
  const profiles = syntheticProfiles(300);
  let ticks = 0;
  const timer = setInterval(() => ticks++, 5);
  try {
    const result = await runProfileSearch({ referenceProfiles: profiles, compareProfiles: profiles, comparisonAlgorithm: 'duplicate_v5' });
    assert(ticks > 0, 'основной поток продолжает обрабатывать события');
    assert(result.workerCount > 0 && result.workerCount <= workerLimit());
    assert.equal(result.comparisons, 300 * 299);
  } finally { clearInterval(timer); }
});

test('Один эталон: распределение массива сравнения сохраняет глобальный top-100, экспорт и порядок равных баллов', async () => {
  const profiles = syntheticProfiles(205);
  profiles.forEach(profile => { profile.str_data = structuredClone(profiles[0].str_data); });
  profiles[10].str_data.TH01 = ['99'];
  for (const searchMode of ['workspace_master', 'department_tasks', 'master_array']) {
    for (const comparisonAlgorithm of ['standard', 'duplicate_v5', 'contamination']) {
      const input = { referenceProfiles: [profiles[0]], compareProfiles: profiles, searchMode, comparisonAlgorithm };
      const single = await runProfileSearch(input, { useWorkers: false });
      const parallel = await runProfileSearch(input, { minParallelComparisons: 0 });
      assert.deepEqual(parallel.results, single.results, searchMode + ':' + comparisonAlgorithm);
      assert.equal(parallel.comparisons, single.comparisons);
      assert.equal(parallel.workerCount, Math.min(workerLimit(), profiles.length));
    }
  }
});
