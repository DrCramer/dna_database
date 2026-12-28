const { Worker } = require('node:worker_threads');
const { deliverResult } = require('../../workers/searchResultParts');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

function cpuCapacity() {
  let count = os.availableParallelism?.() || os.cpus().length || 1;
  // availableParallelism учитывает affinity, но не всегда CPU quota Docker.
  for (const file of ['/sys/fs/cgroup/cpu.max', '/sys/fs/cgroup/cpu/cpu.cfs_quota_us', '/sys/fs/cgroup/cpu,cpuacct/cpu.cfs_quota_us']) {
    try {
      const value = fs.readFileSync(file, 'utf8').trim();
      const [quota, period] = file.endsWith('cpu.max')
        ? value.split(/\s+/).map(Number)
        : [Number(value), Number(fs.readFileSync(path.join(path.dirname(file), 'cpu.cfs_period_us'), 'utf8'))];
      if (quota > 0 && period > 0) count = Math.min(count, Math.max(1, Math.ceil(quota / period)));
    } catch { /* Хост без cgroup quota. */ }
  }
  return Math.max(1, count);
}

function workerLimit() {
  const configured = Number(process.env.GENOTYPE_SEARCH_WORKERS || 4);
  return Math.min(require('../infrastructure/memoryBudget').workerCapacity(require('../infrastructure/memoryBudget').readMemory()), cpuCapacity(), Number.isInteger(configured) && configured > 0 ? Math.min(configured, 16) : 4);
}

// Один тяжёлый поиск на процесс: параллельные HTTP-запросы не размножают
// наборы профилей и потоки сверх лимита. Ожидание не блокирует event loop.
let busy = false;
let activePriority, preempt, coordinator;
function setSearchCoordinator(value) { coordinator = value; }
const queue = [];
function acquire(signal, priority, onPreempt) {
  if (signal?.aborted) return Promise.reject(signal.reason || new Error('Поиск отменён.'));
  if (!busy) { busy = true; activePriority=priority; preempt=onPreempt; return Promise.resolve(release); }
  if (queue.length >= 8) return Promise.reject(Object.assign(new Error('Очередь поиска заполнена. Повторите позже.'), { status: 503 }));
  return new Promise((resolve, reject) => {
    const entry = { resolve, reject, signal, priority, onPreempt };
    entry.abort = () => {
      const index = queue.indexOf(entry);
      if (index !== -1) queue.splice(index, 1);
      reject(signal.reason || new Error('Поиск отменён.'));
    };
    signal?.addEventListener('abort', entry.abort, { once: true });
    queue.push(entry);
    if(priority==='manual'&&activePriority==='background')preempt?.();
  });
}
function release() {
  const index=queue.findIndex(x=>x.priority==='manual');
  const next = queue.splice(index<0?0:index,1)[0];
  if (next) { next.signal?.removeEventListener('abort', next.abort);activePriority=next.priority;preempt=next.onPreempt;next.resolve(release); }
  else {busy=false;activePriority=null;preempt=null;}
}

// Shared budget for duplicate search and staff analysis: never multiply the CPU
// limit by the number of concurrent users or analysis stages.
async function withSearchBudget({ signal: parentSignal, onProgress, priority='manual' }, operation) {
  const controller=new AbortController(),signal=controller.signal;
  const abortParent=()=>controller.abort(parentSignal.reason);
  parentSignal?.addEventListener('abort',abortParent,{once:true});
  if(parentSignal?.aborted)abortParent();
  onProgress?.({status:'queued'});let unlock,globalUnlock;
  try {
    unlock=await acquire(signal,priority,()=>controller.abort(require('./searchCpuCoordinator').yieldError()));
    globalUnlock=await coordinator?.acquire({signal,priority,onLost:e=>controller.abort(e)});
    if(signal.aborted)throw signal.reason;
    require('../infrastructure/memoryBudget').assertSearchMemory();
    onProgress?.({status:'running'});
    return await operation(signal);
  }catch(error){throw signal.aborted?signal.reason:error;}
  finally{parentSignal?.removeEventListener('abort',abortParent);try{await globalUnlock?.();}finally{unlock?.();}}
}
async function executeWorkerRanges({ workerPath, count, createInput, signal, onProgress, onPart, priority = 'manual' }) {
  return withSearchBudget({ signal, onProgress, priority }, async activeSignal => {
    const workers = [], pending = [];
    let stopping = false;
    const abort = () => {
      stopping = true;
      for (const worker of workers) worker.terminate();
    };
    activeSignal.addEventListener('abort', abort, { once: true });
    try {
      const ranges = await Promise.all(Array.from({ length: count }, (_, index) => new Promise((resolve, reject) => {
        const partAck = onPart && new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
        const worker = new Worker(workerPath, {
          workerData: { ...createInput(index, count), reportProgress: !!onProgress, partAck },
          env: { NODE_ENV: process.env.NODE_ENV || 'production', LOG_LEVEL: process.env.LOG_LEVEL || 'info' },
          resourceLimits: { maxOldGenerationSizeMb: 256 }
        });
        workers.push(worker);
        worker.on('message', message => {
          if (stopping) return;
          if (message?.type === 'progress') {
            onProgress?.({ ...message.progress, index, status: 'running' });
          } else if (partAck && message?.type === 'part') {
            // Each worker awaits its own acknowledgement. Different ranges
            // may advance independently, in order within an individual range.
            pending[index] = Promise.resolve().then(() => onPart(message.part, index)).then(() => {
              Atomics.store(partAck, 0, 1);
              Atomics.notify(partAck, 0);
            }, reject);
          } else {
            onProgress?.({ index, completed: 1, total: 1, status: 'running' });
            resolve(message);
          }
        });
        worker.once('error', reject);
        worker.once('exit', code => reject(activeSignal.aborted ? activeSignal.reason : new Error(`Search worker exited before a result (${code})`)));
      })));
      activeSignal.throwIfAborted();
      return ranges;
    } finally {
      stopping = true;
      activeSignal.removeEventListener('abort', abort);
      // A caller can now safely remove staged rows after cancellation or error.
      await Promise.allSettled([...workers.map(worker => worker.terminate()), ...pending]);
    }
  });
}

function partitionPlan(referenceCount, comparisonCount) {
  // One reference against a large array must also use more than one CPU.
  const axis = referenceCount === 1 ? 'comparisons' : 'references';
  const length = axis === 'references' ? referenceCount : comparisonCount;
  return { axis, count: Math.min(workerLimit(), length), length };
}
function rangeBounds(index, count, length) {
  return [Math.floor(index * length / count), Math.floor((index + 1) * length / count)];
}
function createRangeProgress(plan, onProgress) {
  if (!onProgress) return undefined;
  const completed = Array(plan.count).fill(0);
  return progress => {
    if (Number.isInteger(progress.index) && progress.index >= 0 && progress.index < plan.count &&
        Number.isFinite(progress.completed) && Number.isFinite(progress.total) && progress.total > 0) {
      const [start, end] = rangeBounds(progress.index, plan.count, plan.length);
      const value = Math.floor(Math.max(0, Math.min(1, progress.completed / progress.total)) * (end - start));
      completed[progress.index] = Math.max(completed[progress.index], value);
    }
    onProgress({ status: progress.status, completed: completed.reduce((a,b) => a+b, 0), total: plan.length,
      unit: plan.axis === 'references' ? 'objects' : 'candidates' });
  };
}
function searchProfile(profile) {
  // No imported Excel provenance, ciphertext, user records or DB connections in workers.
  const keys = ['id', 'sample_name', 'internal_number', 'import_number', 'year', 'str_data',
    'source', 'task_id', 'task_name', 'task_owner', 'panel'];
  const result = Object.fromEntries(keys.map(key => [key, profile[key]]));
  if (profile.metadata?.panelLociOrder) result.metadata = { panelLociOrder: profile.metadata.panelLociOrder };
  return result;
}
function mergeComparisonRanges(ranges, operation, algorithm) {
  const groups = ranges.flatMap(range => range.results);
  if (!groups.length) return [];
  const matches = groups.flatMap(group => group.exportMatches || group.matches);
  matches.sort(operation === 'department'
    ? (a, b) => ['contamination', 'duplicate_v5'].includes(algorithm) ? b.score - a.score : b.matchingLoci - a.matchingLoci
    : (a, b) => b.matchCount - a.matchCount);
  return operation === 'department' ? [{ reference: groups[0].reference, matches }]
    : [{ reference: groups[0].reference, matches: matches.slice(0, 100), exportMatches: matches,
      matchCount: matches.length, displayedCount: Math.min(matches.length, 100) }];
}

async function runProfileSearch(input, { signal, useWorkers = true, minParallelComparisons = 2000, onProgress, onPart, priority='manual', maxWorkers } = {}) {
  const { compareTaskProfiles, compareDepartmentProfiles } = require('./taskComparisonService');
  const operation = input.searchMode === 'department_tasks' ? 'department' : 'task';
  const referenceCount = input.referenceProfiles.length, comparisonCount = input.compareProfiles.length;
  if (!useWorkers || !referenceCount || !comparisonCount || referenceCount * comparisonCount < minParallelComparisons) {
    if (signal?.aborted) throw signal.reason;
    const single = (operation === 'department' ? compareDepartmentProfiles : compareTaskProfiles)(input, { onProgress });
    return deliverResult({ ...single, mode: 'single-threaded-optimized', workerCount: 0 }, onPart, signal);
  }
  const plan = partitionPlan(referenceCount, comparisonCount);
  if(maxWorkers)plan.count=Math.max(1,Math.min(plan.count,maxWorkers));
  const compact = { ...input, referenceProfiles: input.referenceProfiles.map(searchProfile), compareProfiles: input.compareProfiles.map(searchProfile) };
  const ranges = await executeWorkerRanges({
    workerPath: path.join(__dirname, '../../workers/profileSearchWorker.js'), count: plan.count, signal, priority, onProgress: createRangeProgress(plan, onProgress),
    onPart: plan.axis === 'references' ? onPart : undefined,
    createInput: (index, count) => {
      const [start, end] = rangeBounds(index, count, plan.length);
      const key = plan.axis === 'references' ? 'referenceProfiles' : 'compareProfiles';
      return { operation, input: { ...compact, [key]: compact[key].slice(start, end) } };
    }
  });
  return deliverResult({ results: plan.axis === 'references' ? ranges.flatMap(range => range.results) : mergeComparisonRanges(ranges, operation, input.comparisonAlgorithm),
    comparisons: ranges.reduce((sum, range) => sum + range.comparisons, 0),
    candidateComparisons: ranges.reduce((sum, range) => sum + range.candidateComparisons, 0), mode: 'multi-threaded', workerCount: plan.count }, onPart, signal);
}

async function runSearchForRequest(req, res, run) {
  const controller = new AbortController();
  const abort = () => { if (!res.writableEnded) controller.abort(new Error('Клиент отменил поиск.')); };
  req.once('aborted', abort);
  res.once('close', abort);
  if (req.aborted || res.destroyed) abort();
  const timeout = setTimeout(() => controller.abort(new Error('Превышено время поиска (10 минут).')), 10 * 60 * 1000);
  timeout.unref();
  try { return await run(controller.signal); }
  finally { clearTimeout(timeout); req.removeListener('aborted', abort); res.removeListener('close', abort); }
}

function runProfileSearchForRequest(req, res, input) {
  return runSearchForRequest(req, res, signal => runProfileSearch(input, { signal, useWorkers: req.body.useWorkers !== false }));
}

module.exports = { runSearchForRequest, runProfileSearch, runProfileSearchForRequest, workerLimit, executeWorkerRanges, withSearchBudget, partitionPlan, rangeBounds, searchProfile, createRangeProgress, setSearchCoordinator };
