const { parentPort, workerData } = require('node:worker_threads');
const { createWorkerProgress } = require('./reportSearchProgress');

const MAX_GROUPS = 128;
const TARGET_BYTES = 1024 * 1024;

// A reference and its sorted matches are indivisible. A single large group
// can exceed the target but still counts against the shared search budget.
function groupBuffer() {
  let results = [], bytes = 0;
  function take() {
    if (!results.length) return;
    const part = { results };
    results = [];
    bytes = 0;
    return part;
  }
  function add(group) {
    const size = Buffer.byteLength(JSON.stringify(group));
    const previous = bytes + size > TARGET_BYTES ? take() : undefined;
    results.push(group);
    bytes += size;
    return previous || (results.length >= MAX_GROUPS || bytes >= TARGET_BYTES ? take() : undefined);
  }
  return { add, take };
}

// Only a dedicated worker can wait synchronously. Do not retain a second
// batch or the whole range while the parent is persisting the previous one.
function workerOutput() {
  const onProgress = workerData.reportProgress ? createWorkerProgress(parentPort) : undefined;
  const ack = workerData.partAck;
  const buffer = ack && groupBuffer();
  function send(part) {
    if (!part) return;
    Atomics.store(ack, 0, 0);
    parentPort.postMessage({ type: 'part', part });
    Atomics.wait(ack, 0, 0);
  }
  return {
    onProgress,
    onGroup: buffer && (group => send(buffer.add(group))),
    finish(result) {
      if (buffer) send(buffer.take());
      parentPort.postMessage(result);
    }
  };
}

// Small single-threaded searches and ranges split across candidates have
// already merged and sorted their results before they reach the consumer.
async function deliverResult(result, onPart, signal) {
  if (!onPart || !result.results.length) return result;
  const buffer = groupBuffer();
  for (const group of result.results) {
    signal?.throwIfAborted();
    const part = buffer.add(group);
    if (part) await onPart(part, 0);
  }
  signal?.throwIfAborted();
  const last = buffer.take();
  if (last) await onPart(last, 0);
  signal?.throwIfAborted();
  return { ...result, results: [] };
}

module.exports = { workerOutput, deliverResult };
