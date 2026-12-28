const { requireUser, err, MANUAL_SEARCH_TIMEOUT_MS } = require('./workspaceService');

// The UI reads the committed snapshot separately. The legacy protocol still
// delivers the entire result inline for clients which did not opt in.
async function streamWorkspaceSearch(req, res, service, value) {
  requireUser(req.user, true);
  const separateResult = req.get('X-Workspace-Search-View') === 'matches-v1';
  const controller = new AbortController();
  let lastStage, lastStatus, lastSent = 0;
  const cancel = () => {
    // Saving is already non-cancellable in the UI. Let the transaction finish
    // if the proxy closes the progress connection while it is committing.
    if (separateResult && (lastStage === 'saving' || lastStage === 'complete')) return;
    if (!res.writableEnded) controller.abort(err('Поиск отменён.', 409, 'CANCELLED'));
  };
  req.once('aborted', cancel);
  res.once('close', cancel);
  if (req.aborted || res.destroyed) cancel();
  res.set({ 'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'private, no-store, no-transform', 'X-Accel-Buffering': 'no' });
  function send(frame) {
    if (res.destroyed || res.writableEnded) return;
    res.write(JSON.stringify(frame) + '\n');
    res.flush?.();
  }
  const progress = data => {
    const now = Date.now();
    if (data.stage !== lastStage || data.status !== lastStatus || data.completed === data.total || now - lastSent >= 200) {
      send({ type: 'progress', progress: data });
      lastStage = data.stage; lastStatus = data.status; lastSent = now;
    }
  };
  const heartbeat = setInterval(() => send({ type: 'heartbeat' }), 15000);
  const timeout = setTimeout(() => controller.abort(err('Превышено время поиска (10 минут).', 408, 'SEARCH_TIMEOUT')), MANUAL_SEARCH_TIMEOUT_MS);
  heartbeat.unref(); timeout.unref();
  try {
    const { staffOptions, ...otherParameters } = value.parameters || {};
    const parameters = value.useStaffFallback ? otherParameters : value.parameters;
    const execution = {
      ...(value.useStaffFallback && { initialStaffOptions: staffOptions }),
      ...(separateResult && { returnIdOnly: true, created: id => send({ type: 'run', id }) })
    };
    const result = await service.fullSearch(req.user, value.ids, parameters, controller.signal, progress, execution);
    if (controller.signal.aborted) throw controller.signal.reason;
    send(separateResult ? { type: 'ready', id: result.id } : { type: 'result', result });
  } catch (e) {
    res.locals.workspaceOperationFailed = true;
    if (controller.signal.reason?.code === 'SEARCH_TIMEOUT') e = controller.signal.reason;
    if (e.code === 'ERR_WORKER_OUT_OF_MEMORY') {
      e = err('Недостаточно памяти для сравнения профилей. Поиск не завершён. Уменьшите выбор и повторите поиск.', 503, 'SEARCH_MEMORY_PRESSURE');
    }
    const status = e.status || 500;
    send({ type: 'error', status, code: e.status ? e.code || 'WORKSPACE_ERROR' : 'SEARCH_FAILED',
      message: status === 500 ? 'Не удалось завершить поиск. Повторите попытку.' : e.message });
  } finally {
    clearInterval(heartbeat); clearTimeout(timeout);
    req.removeListener('aborted', cancel); res.removeListener('close', cancel);
    if (!res.destroyed && !res.writableEnded) res.end();
  }
}
module.exports = { streamWorkspaceSearch };
