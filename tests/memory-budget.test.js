const test = require('node:test'), assert = require('node:assert/strict');
const {workerCapacity, backgroundAllowed, assertSearchMemory, searchResultBudget, accountSearchResult, MiB} = require('../src/services/infrastructure/memoryBudget');
test('Memory pressure bounds workers by both host and container and pauses night work', () => {
  const s = (host, container) => ({hostAvailable: host === null ? null : host * MiB, containerAvailable: container === null ? null : container * MiB});
  assert.equal(workerCapacity(s(4096,1024)),3);
  assert.equal(workerCapacity(s(512,2048)),1);
  assert.equal(workerCapacity(s(null,null)),16);
  assert.equal(backgroundAllowed(s(4096,1024)),true);
  assert.equal(backgroundAllowed(s(512,2048)),false);
  assert.equal(backgroundAllowed(s(4096,512)),false);
  assert.throws(()=>assertSearchMemory(s(128,2048)), e=>e.code==='SEARCH_MEMORY_PRESSURE'&&e.status===503);
  assert.throws(()=>assertSearchMemory(s(4096,128)), e=>e.status===503);
  assert.doesNotThrow(()=>assertSearchMemory(s(1024,1024)));
  assert.throws(()=>assertSearchMemory(s(4096,2048), 32*MiB), { code: 'SEARCH_MEMORY_PRESSURE' });
});
test('Бюджет совпадений общий для потоков и этапов, при исчерпании поиск не возвращает часть данных', async () => {
  const { runProfileSearch } = require('../src/services/profiles/searchWorkerExecutor');
  const { runStaffSearch } = require('../src/services/contamination/staffSearchWorkerExecutor');
  const [sample] = require('../scripts/benchmark-task-search').syntheticProfiles(1);
  const staffInput = { referenceProfiles: [sample], staffProfiles: [{ ...sample, id: 'SYN-staff', full_name: 'SYN', staff_id: 'SYN-1' }] };
  const available = { hostAvailable: 4096 * MiB, containerAvailable: 1024 * MiB };
  const candidates = Array.from({ length: 103 }, (_, id) => ({ id, str_data: { TH01: ['7', '9.3'] } }));
  const input = { referenceProfiles: candidates.slice(0, 32), compareProfiles: candidates, minMatches: 1 };
  const resultBudget = searchResultBudget(available, 512 * MiB);
  const initial = resultBudget[0];
  const { results } = await runProfileSearch({ ...input, resultBudget }, { maxWorkers: 2 });
  assert.equal(results.length, 32);
  assert(results.every(g => g.exportMatches.length === 102 && g.matches.length === 100));
  assert(resultBudget[0] < initial);
  const tooLarge = { code: 'SEARCH_RESULT_TOO_LARGE', status: 422 };
  for (const useWorkers of [false, true]) {
    resultBudget[0] = 100;
    await assert.rejects(runProfileSearch({ ...input, resultBudget }, { useWorkers, maxWorkers: 2 }), tooLarge);
    resultBudget[0] = 100;
    await assert.rejects(runStaffSearch({ ...staffInput, resultBudget },
      { useWorkers, minParallelComparisons: 0, maxWorkers: 2 }), tooLarge);
  }
  resultBudget[0] = 6;
  accountSearchResult(resultBudget, 'ЧС');
  assert.equal(resultBudget[0], 0);
  assert.throws(() => accountSearchResult(resultBudget, 'ЧС'), tooLarge);
});
test('Build memory guard refuses low memory without starting or stopping services', () => {
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dna-memory-'));
  try {
    const file=path.join(dir,'meminfo');
    for(const [mib,status] of [[512,1],[2048,0]]) {
      fs.writeFileSync(file,`MemTotal: 8000000 kB\nMemAvailable: ${mib*1024} kB\n`);
      const r=spawnSync('bash',[path.join(__dirname,'../scripts/check-build-memory.sh'),file],{encoding:'utf8'});
      assert.equal(r.status,status,r.stderr);assert.match(r.stdout+r.stderr,new RegExp(String(mib)));
    }
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
