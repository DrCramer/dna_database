const test = require('node:test'), assert = require('node:assert/strict');
const { runProfileSearch, createRangeProgress } = require('../src/services/profiles/searchWorkerExecutor');
const { runStaffSearch } = require('../src/services/contamination/staffSearchWorkerExecutor');
const { syntheticProfiles } = require('../scripts/benchmark-task-search');
const { readSearchStream } = require('../src/utils/searchProgressProtocol');

test('Worker telemetry reports completed ranges, not a premature final result; calculations stay identical', async () => {
  const profiles = syntheticProfiles(105);
  for (const one of [false,true]) {
    const input = { referenceProfiles: one ? [profiles[0]] : profiles, compareProfiles: profiles, minMatches: 15 };
    const expected = await runProfileSearch(input, { useWorkers:false });
    const events=[];
    const actual = await runProfileSearch(input, { minParallelComparisons:0, onProgress:p=>events.push(p) });
    assert.deepEqual(actual.results,expected.results);
    assert.equal(actual.comparisons,expected.comparisons);
    assert.equal(events[0].status,'queued');
    assert.equal(events.at(-1).completed,one?105:105);
    assert.equal(events.at(-1).unit,one?'candidates':'objects');
    assert(events.every((e,i)=>e.completed>=0&&e.completed<=e.total&&(!i||e.completed>=events[i-1].completed)));
    assert(events.every(e=>!Object.keys(e).some(k=>/id|profile|allele/i.test(k))));
  }
  const input={referenceProfiles:profiles.slice(0,6),staffProfiles:profiles.slice(0,30)};
  const events=[], expected=await runStaffSearch(input,{useWorkers:false});
  const actual=await runStaffSearch(input,{minParallelComparisons:0,onProgress:p=>events.push(p)});
  assert.deepEqual(actual.results,expected.results);
  assert.equal(events.at(-1).completed,6);
});

test('Unequal range sizes sum to actual objects and never move backwards', () => {
  const events=[],report=createRangeProgress({axis:'references',count:3,length:8},p=>events.push(p));
  report({status:'queued'});report({index:2,completed:1,total:3,status:'running'});
  assert.equal(events.at(-1).completed,1);
  report({index:2,completed:0,total:3,status:'running'});
  assert.equal(events.at(-1).completed,1);
  for(let i=0;i<3;i++)report({index:i,completed:1,total:1,status:'running'});
  assert.equal(events.at(-1).completed,8);
});

function response(frames, chunkSize=7) {
  const bytes=new TextEncoder().encode(frames),parts=[];
  for(let i=0;i<bytes.length;i+=chunkSize)parts.push(bytes.slice(i,i+chunkSize));
  return new Response(new ReadableStream({pull(c){const p=parts.shift();if(p)c.enqueue(p);else c.close();}}),{headers:{'Content-Type':'application/x-ndjson'}});
}
test('Client protocol decodes split UTF-8 frames and waits for a complete result', async () => {
  const progress=[], frames=[{type:'progress',progress:{stage:'staff',completed:3,total:8}}, {type:'heartbeat'}, {type:'result',result:{id:'SYN',title:'Синтетический результат'}}];
  const result=await readSearchStream(response(frames.map(f=>JSON.stringify(f)+'\n').join(''),1),p=>progress.push(p));
  assert.equal(result.title,'Синтетический результат');assert.equal(progress.length,1);
});
test('Error, truncated or duplicate terminal frames never become successful UI results', async () => {
  await assert.rejects(readSearchStream(response('{"type":"error","message":"SYN: повторите поиск"}\n')),/SYN: повторите/);
  await assert.rejects(readSearchStream(response('{"type":"progress","progress":{"stage":"staff"}}\n')),/Соединение прервалось/);
  await assert.rejects(readSearchStream(response('{"type":"result","result":')),/некорректный ответ/);
  const result=JSON.stringify({type:'result',result:{id:'SYN'}})+'\n';
  await assert.rejects(readSearchStream(response(result+result)),/порядок ответа/);
  await assert.rejects(readSearchStream(new Response('{"message":"Нет права поиска"}',{status:403})),/Нет права поиска/);
});

const runId = '104ac163-85ad-4103-b823-76f6bf401da4';
const runFrame = JSON.stringify({ type: 'run', id: runId }) + '\n';
const readyFrame = JSON.stringify({ type: 'ready', id: runId }) + '\n';
function savedResult() {
  return { id: runId, state: 'complete', profiles: [{ state: 'CHECKED' }], staff: [],
    internal: { results: [] }, master: { results: [] }, colleagues: { results: [] } };
}
function disconnectedResponse(text) {
  let sent = false;
  return new Response(new ReadableStream({ pull(c) {
    if (sent) c.error(new TypeError('network error'));
    else { sent = true; c.enqueue(new TextEncoder().encode(text)); }
  } }));
}

test('Прогресс и обрыв HTTP при сохранении загружают только конкретный запуск, без повторного расчёта', async () => {
  for (const stream of [response(runFrame + readyFrame, 1), disconnectedResponse(runFrame + readyFrame),
    disconnectedResponse(runFrame + '{"type":"ready"'), response(runFrame), response(runFrame + '{"type":"progr')]) {
    const ids = [], expected = savedResult();
    const result = await readSearchStream(stream, undefined, { loadResult: async id => { ids.push(id); return expected; } });
    assert.equal(result, expected);
    assert.deepEqual(ids, [runId]);
  }
  const legacy = JSON.stringify({ type: 'result', result: { id: runId } }) + '\n';
  assert.equal((await readSearchStream(disconnectedResponse(legacy))).id, runId);
  await assert.rejects(readSearchStream(disconnectedResponse(legacy.slice(0, -4))), /Связь с сервером прервалась/);
});

test('Ошибка сервера и отмена не запускают восстановление, чужой и неполный результат не отображаются', async () => {
  const never = () => assert.fail('Unexpected GET');
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(readSearchStream(disconnectedResponse(runFrame), undefined,
    { loadResult: never, signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(readSearchStream(response(runFrame + '{"type":"error","message":"Ошибка сервера"}\n'), undefined,
    { loadResult: never }), /Ошибка сервера/);
  await assert.rejects(readSearchStream(response(runFrame + readyFrame.replace(runId, 'SYN')), undefined, { loadResult: never }), /порядок/);
  for (const [invalid, reason] of [[{ id: 'foreign' }, /другого поиска/], [{ state: 'cancelled' }, /отменён/],
    [{ state: 'failed', errorCode: 'ERR_WORKER_OUT_OF_MEMORY' }, /памяти/],
    [{ state: 'failed', errorCode: 'SEARCH_RESULT_TOO_LARGE' }, /по частям/],
    [{ outdated: true }, /изменились/], [{ master: undefined }, /неполные/]]) {
    await assert.rejects(readSearchStream(response(runFrame + readyFrame), undefined,
      { loadResult: async () => ({ ...savedResult(), ...invalid }) }), reason);
  }
  let reads = 0;
  await assert.rejects(readSearchStream(response(runFrame), undefined, {
    loadResult: async () => { reads++; throw Object.assign(Error('Недоступно'), { status: 403 }); }
  }), /Недоступно/);
  assert.equal(reads, 1);
});

test('После обрыва клиент дожидается подтверждения транзакции и учитывает отмену при повторном чтении', async () => {
  const ids = [], statuses = [];
  const found = await readSearchStream(disconnectedResponse(runFrame), progress => statuses.push(progress.status), {
    loadResult: async id => {
      ids.push(id);
      return ids.length === 1 ? { id, state: 'running' } : savedResult();
    }
  });
  assert.equal(found.state, 'complete');
  assert.deepEqual(ids, [runId, runId]);
  assert(statuses.includes('reconnecting'));
  const controller = new AbortController();
  let attempts = 0;
  await assert.rejects(readSearchStream(response(runFrame + readyFrame), () => controller.abort(), {
    signal: controller.signal,
    loadResult: async () => { attempts++; throw new TypeError('network error'); }
  }), { name: 'AbortError' });
  assert.equal(attempts, 1);
});
