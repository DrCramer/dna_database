const runPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const disconnected = () => Error('Связь с сервером прервалась до получения номера поиска. Проверьте подключение и состояние сервера.');

function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}

// Never replay the POST: only the server-assigned run can confirm this search.
// A disconnected stream can race the transaction which saves the final result.
async function loadSearchResult(id, load, signal, onRetry = () => {}) {
  if (!runPattern.test(id) || !load) throw disconnected();
  const delays = [0, 500, 1500, 3000];
  let pending = false;
  for (const delay of delays) {
    if (signal?.aborted) throw signal.reason;
    if (delay) {
      onRetry();
      await pause(delay, signal);
    }
    let saved;
    try {
      saved = await load(id);
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (error.name === 'AbortError') throw error;
      if (!(error instanceof TypeError || error instanceof SyntaxError || [502, 503, 504].includes(error.status))) throw error;
      pending = false;
      continue;
    }
    if (signal?.aborted) throw signal.reason;
    if (saved?.id !== id) throw Error('Сервер вернул результат другого поиска. Данные не показаны.');
    if (saved.state === 'running') { pending = true; continue; }
    if (saved.state === 'cancelled') throw Error('Поиск отменён до сохранения результата. Выполните полный поиск заново.');
    if (saved.state === 'failed') {
      if (saved.errorCode === 'SEARCH_RESULT_TOO_LARGE') {
        throw Error('Слишком много совпадений для доступной памяти. Выберите меньше объектов и выполните поиск по частям.');
      }
      if (['ERR_WORKER_OUT_OF_MEMORY', 'SEARCH_MEMORY_PRESSURE'].includes(saved.errorCode)) {
        throw Error('Недостаточно памяти для сравнения профилей. Уменьшите выбор и повторите поиск.');
      }
      if (saved.errorCode === 'SEARCH_STALE') throw Error('Данные изменились во время проверки. Выполните полный поиск заново.');
      throw Error('Сервер не завершил поиск. Выполните полный поиск заново.');
    }
    if (saved.outdated) throw Error('Критерии поиска изменились. Выполните полный поиск заново.');
    if (saved.state !== 'complete' || !Array.isArray(saved.profiles) || !Array.isArray(saved.staff) ||
        !Array.isArray(saved.internal?.results) || !Array.isArray(saved.master?.results) ||
        !Array.isArray(saved.colleagues?.results)) throw Error('Сервер вернул неполные результаты поиска. Данные не показаны.');
    return saved;
  }
  throw Object.assign(Error(pending
    ? 'Сервер ещё не подтвердил завершение поиска. Проверьте результат через несколько секунд.'
    : 'Не удалось загрузить результаты с сервера. Проверьте соединение и повторите загрузку.'), { retryRunId: id });
}

async function readSearchStream(response, onProgress = () => {}, { loadResult, signal } = {}) {
  if (signal?.aborted) throw signal.reason;
  if (!response.ok) {
    const failure = await response.json().catch(() => ({}));
    throw Error(failure.message || 'Не удалось запустить поиск.');
  }
  if (!response.body?.getReader) throw Error('Браузер не поддерживает отображение прогресса поиска. Обновите браузер.');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '', result, runId, lastProgress, ready = false, finished = false;
  function frame(line) {
    if (!line.trim()) return;
    let data;
    try { data = JSON.parse(line); } catch { throw Error('Получен некорректный ответ поиска. Повторите поиск.'); }
    if (data.type === 'error') throw Error(data.message || 'Не удалось завершить поиск.');
    if (result || ready) throw Error('Нарушен порядок ответа поиска. Повторите поиск.');
    if (data.type === 'progress') {
      lastProgress = data.progress;
      onProgress(lastProgress);
    } else if (data.type === 'run' && !runId && runPattern.test(data.id)) runId = data.id;
    else if (data.type === 'ready' && runId && data.id === runId) ready = true;
    else if (data.type === 'result' && !runId && data.result?.id) result = data.result;
    else if (data.type !== 'heartbeat') throw Error('Нарушен порядок ответа поиска. Повторите поиск.');
  }
  try {
    for (;;) {
      let chunk;
      try { chunk = await reader.read(); }
      catch (error) {
        if (signal?.aborted) throw signal.reason;
        if (error.name === 'AbortError') throw error;
        // A missing HTTP terminator must not discard an already complete
        // legacy frame. Never parse an incomplete frame as a result.
        if (!runId && !result) throw disconnected();
        break;
      }
      const { value, done } = chunk;
      const text = done ? decoder.decode() : decoder.decode(value, { stream: true });
      let start = 0, end;
      while ((end = text.indexOf('\n', start)) !== -1) {
        frame(buffer + text.slice(start, end));
        buffer = '';
        start = end + 1;
      }
      buffer += text.slice(start);
      if (done) {
        finished = true;
        if (buffer.trim()) {
          // A clean EOF can also cut the last JSON line in the middle.
          // With a known run, let its stored state resolve that ambiguity.
          if (runId && !ready) {
            try { JSON.parse(buffer); } catch { break; }
          }
          frame(buffer);
        }
        break;
      }
    }
  } finally {
    if (!finished) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (signal?.aborted) throw signal.reason;
  if (result) return result;
  if (!runId) throw Error('Соединение прервалось до получения результата. Повторите поиск.');
  const reconnect = () => onProgress({ stage: lastProgress?.stage, status: 'reconnecting' });
  if (!ready) reconnect();
  return loadSearchResult(runId, loadResult, signal, reconnect);
}
module.exports = { readSearchStream, loadSearchResult };
