const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { runProfileSearch } = require('../src/services/profiles/searchWorkerExecutor');
const { runStaffSearch } = require('../src/services/contamination/staffSearchWorkerExecutor');
const staff = require('./fixtures/staff-search-baseline.json').records[0].input;

function profiles(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: 'ref-' + i, internal_number: String(i), year: 2026, str_data: { TH01: '7,9.3' }
  }));
}
const input = { referenceProfiles: profiles(520), compareProfiles: profiles(2), minMatches: 1 };
const parallel = { minParallelComparisons: 0, maxWorkers: 2 };

async function checkParts(run, fixture, options) {
  const full = await run(fixture, options);
  const ranges = [], busy = new Set();
  let batches = 0;
  const stats = await run(fixture, {
    ...options,
    async onPart({ results }, index) {
      assert(!busy.has(index), 'Each worker must wait for its own previous write');
      busy.add(index);
      assert(results.length > 0 && results.length <= 128);
      await delay(index === 0 ? 5 : 1);
      (ranges[index] ||= []).push(...results);
      ++batches;
      busy.delete(index);
    }
  });
  assert.equal(busy.size, 0);
  assert.deepEqual(stats, { ...full, results: [] });
  assert.deepEqual(ranges.flat(), full.results);
  return batches;
}

test('Profile and staff batches preserve worker order, metrics, and backpressure', async () => {
  for (const useWorkers of [false, true]) {
    const options = { ...parallel, useWorkers };
    assert(await checkParts(runProfileSearch, input, options) >= 5);
    assert(await checkParts(runStaffSearch, {
      ...staff, referenceProfiles: Array.from({ length: 270 }, (_, i) => ({ ...staff.referenceProfiles[0], id: 'sample-' + i }))
    }, options) >= 3);
  }
  await checkParts(runProfileSearch, { ...input, searchMode: 'department_tasks' }, parallel);
});

test('Candidate partitions are combined before emitting one globally sorted reference', async () => {
  const fixture = { ...input, referenceProfiles: profiles(1), compareProfiles: profiles(210) };
  assert.equal(await checkParts(runProfileSearch, fixture, parallel), 1);
  assert.equal(await checkParts(runStaffSearch, { ...staff, referenceProfiles: [staff.referenceProfiles[0]] }, parallel), 1);
});

test('An aborted search waits for pending writes and releases workers awaiting acknowledgement', { timeout: 10000 }, async () => {
  const controller = new AbortController();
  const reason = new Error('SYN cancelled');
  let started = 0, finished = 0;
  await assert.rejects(runProfileSearch(input, {
    ...parallel, signal: controller.signal,
    async onPart() {
      ++started;
      controller.abort(reason);
      await delay(20);
      ++finished;
    }
  }), e => e === reason);
  assert(started > 0);
  assert.equal(finished, started);
  assert.equal((await runProfileSearch(input, parallel)).results.length, input.referenceProfiles.length);
});

test('A failed write stops the stage without returning partial results or holding the CPU queue', { timeout: 10000 }, async () => {
  for (const [run, fixture] of [[runProfileSearch, input], [runStaffSearch, staff]]) {
    for (const useWorkers of [false, true]) {
      const error = new Error('SYN write error');
      await assert.rejects(run(fixture, { ...parallel, useWorkers, onPart() { throw error; } }), e => e === error);
      assert((await run(fixture, parallel)).results.length > 0);
    }
  }
});

test('Large reference groups are flushed early and still consume one cumulative search budget', async () => {
  const marker = 'a'.repeat(16 * 1024);
  const fixture = { ...input, referenceProfiles: profiles(80), compareProfiles: [{ ...profiles(1)[0], id: 'outside', sample_name: marker }] };
  const opts = { ...parallel, maxWorkers: 1 };
  const budget = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  budget[0] = 4 * 1024 * 1024;
  const start = budget[0];
  const baseline = await runProfileSearch({ ...fixture, resultBudget: budget }, opts);
  const used = start - budget[0];
  let groups = 0, batches = 0;
  budget[0] = start;
  await runProfileSearch({ ...fixture, resultBudget: budget }, {
    ...opts,
    onPart(part) {
      ++batches;
      groups += part.results.length;
    }
  });
  assert.equal(groups, baseline.results.length);
  assert(batches > 1, 'fewer than 128 groups, split by bytes');
  assert.equal(start - budget[0], used);
  budget[0] = used - 1;
  let received = false;
  await assert.rejects(runProfileSearch({ ...fixture, resultBudget: budget }, {
    ...opts, onPart() { received = true; }
  }), { code: 'SEARCH_RESULT_TOO_LARGE', status: 422 });
  assert(received, 'budget exhaustion after a previously acknowledged batch');
});
