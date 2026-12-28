import UiIcon from '../Common/UiIcon';
import PageHeader from '../Layout/PageHeader';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { resolveProfileImportFormat } from '../../../../src/utils/profileImportFormat';
import { normalizedExcelFilename } from '../../../../src/utils/normalizedExcelLayout';
import ConverterSources from './ConverterSources';
import SourceYear from './SourceYear';
import SourceObjectNumber from './SourceObjectNumber';
import { SPARSE_FORMAT as PREVIEW_FORMAT, unpackConverterPreview } from '../../../../src/utils/converterPreviewTransport';
import { applyConverterObjectPreview, applyConverterObjectsPreview } from '../../../../src/utils/converterObjectPreview';
import { converterFileSummary } from '../../../../src/utils/converterPresentation';
import ConverterIssues from './ConverterIssues';
import ConverterGrid from './ConverterGrid';
import { updateConverterYear } from '../../../../src/utils/converterYearMetadata';
import { applyConverterIssueDecision } from '../../../../src/utils/converterIssueGroups';
import { prepareConverterBulkUndo, undoConverterBulkDecision } from '../../../../src/utils/converterBulkUndo';
import { converterDecisionFeedback } from '../../../../src/utils/converterDecisionFeedback';
import { profileSources, selectConverterProfiles, legacyConverterResult } from '../../../../src/utils/converterSelection';
import { duplicateNumberExportPlan } from '../../../../src/utils/converterDuplicateNumbers';
const counters = { files: 'Файлов', sheets: 'Листов', originalRows: 'Исходных строк', uniqueObjects: 'Объектов', sourceLoci: 'Локусов источника', unchanged: 'Без изменений', autoFixed: 'Исправлено автоматически', warnings: 'Предупреждений', unresolved: 'Нерешённых', conflicts: 'Конфликтов' };
const processingLabels = { export: 'Готовим файл для скачивания…', 'preview-object': 'Пересчитываем объект…',
  'preview-objects': 'Пересчитываем затронутые объекты…' };
export default function GeneticExcelConverterPage({ onPreparedFile, initialFiles, embedded = false }) {
  const { activeDepartment, activeDepartmentId, user, workspaceMode, workspaceModeReady } = useAuth();
  const [files, setFiles] = useState([]), [options, setOptions] = useState({}), [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [hideEmptyLoci, setHideEmptyLoci] = useState(true);
  const [excludedSources, setExcludedSources] = useState(() => new Set());
  const [draftYears, setDraftYears] = useState({}), [draftObjects, setDraftObjects] = useState({});
  const [previewStale, setPreviewStale] = useState(false);
  const previewAttempt = useRef(null), pendingBulkCommit = useRef(null), bulkSequence = useRef(0);
  const [bulkUndo, setBulkUndo] = useState(null), [decisionNotice, setDecisionNotice] = useState(null);
  const sourceIds = useMemo(() => (result?.profiles || []).map(profileSources), [result?.profiles]);
  const excludedIndices = useMemo(() => sourceIds.flatMap((ids, index) =>
    ids.some(id => excludedSources.has(id)) ? [index] : []), [sourceIds, excludedSources]);
  const excluded = useMemo(() => new Set(excludedIndices), [excludedIndices]);
  const selectedResult = useMemo(() => result && selectConverterProfiles(result, excludedIndices), [result, excludedIndices]);
  const legacy = useMemo(() => selectedResult && legacyConverterResult(selectedResult), [selectedResult]);
  const fileSummary = useMemo(() => converterFileSummary(selectedResult), [selectedResult]);
  const [reviewFile, setReviewFile] = useState(null);
  const [reviewTab, setReviewTab] = useState(null), [advanced, setAdvanced] = useState(false);
  const [output, setOutput] = useState(''), [bulkYear, setBulkYear] = useState('');
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0), reviewArea = useRef(null), saveHeading = useRef(null);
  const request = useRef(null), requestOperation = useRef(null), input = useRef(null), uploadId = useRef(null);
  const importFormat = (workspaceMode ? 'genetic' : resolveProfileImportFormat(activeDepartment));
  const allowed = ['genetic', 'emergency'].includes(importFormat);
  useEffect(() => { request.current?.abort(); uploadId.current = null; setFiles([]); setOptions({}); setResult(null); setExcludedSources(new Set()); setError(''); setBusy(false); setPreviewStale(false); setBulkUndo(null); setDecisionNotice(null); pendingBulkCommit.current = null; previewAttempt.current = null; if (input.current) input.current.value = ''; return () => request.current?.abort(); }, [user?.id, workspaceMode ? user?.organization_id : activeDepartmentId]);
  const select = incoming => {
    if (!incoming.length) return;
    if (incoming.length > 100 || incoming.some(file => !/\.(xlsx|xls|txt)$/i.test(file.name) || file.size > 10 * 1024 * 1024) || incoming.reduce((sum, file) => sum + file.size, 0) > 50 * 1024 * 1024) { setError('Выберите до 100 файлов .xlsx/.xls/.txt: до 10 МиБ каждый и 50 МиБ всего.'); return; }
    request.current?.abort(); uploadId.current = null; setBusy(false); setFiles(incoming); setOptions(previous => ({ txtEncoding: previous.txtEncoding })); setResult(null); setExcludedSources(new Set()); setError(''); setReviewTab(null); setOutput(''); setDraftYears({}); setDraftObjects({}); setPreviewStale(false); setBulkUndo(null); setDecisionNotice(null); pendingBulkCommit.current = null; previewAttempt.current = null;
  };
  useEffect(() => { if (workspaceModeReady && initialFiles?.length) select(initialFiles); }, [initialFiles, workspaceModeReady]);
  useEffect(() => { if (files.length) perform('preview', { ...options, export: { hideEmptyLoci } }); }, [files]);
  const perform = async (operation, settings = options, target = null) => {
    let endpoint = operation;
    if (operation === 'preview' && target && !previewStale &&
        result?.files.every(file => file.sourceFormat === 'LEGACY_TABLE')) {
      if (Array.isArray(target)) {
        if (target.length && target.length < result.profiles.length) endpoint = 'preview-objects';
      } else if (result.profiles.some(profile => profile.key === target && profile.conversionCounts)) {
        endpoint = 'preview-object';
      }
    }
    request.current?.abort(); const controller = new AbortController(); request.current = controller; requestOperation.current = endpoint;
    setBusy(true); setError('');
    if (operation === 'preview') { setDecisionNotice(null); if (pendingBulkCommit.current?.settings !== settings) pendingBulkCommit.current = null; previewAttempt.current = settings; setPreviewStale(true); }
    try {
      const requestOptions = {
        ...settings, usePanels: false, summarizeMissingCells: true,
        ...(operation === 'preview' ? { previewFormat: PREVIEW_FORMAT, lazyFiles: true } : {})
      };
      if (endpoint === 'preview-objects' &&
          new Blob([JSON.stringify({ ...requestOptions, objectPreviewKeys: target, uploadId: uploadId.current })]).size > 2 * 1024 * 1024) {
        endpoint = operation;
        requestOperation.current = operation;
      }
      const send = async (path, cachedId) => {
        const body = new FormData();
        if (!cachedId) files.forEach(file => body.append('files', file));
        body.append('options', JSON.stringify({
          ...requestOptions,
          ...(path === 'preview-object' ? { objectPreviewKey: target } : {}),
          ...(path === 'preview-objects' ? { objectPreviewKeys: target } : {}),
          ...(cachedId ? { uploadId: cachedId } : { rememberFiles: true })
        }));
        const response = await fetch(`/api/genetic-excel-converter/${path}`, {
          method: 'POST', body, signal: controller.signal,
          headers: { Authorization: `Bearer ${user?.accessToken || localStorage.getItem('token')}`, 'X-Active-Department-Id': activeDepartmentId }
        });
        return { response, failure: response.ok ? null : await response.json().catch(() => ({})) };
      };
      const sendWithSourceRetry = async path => {
        const cachedId = uploadId.current;
        const response = await send(path, cachedId);
        if (cachedId && response.failure?.code === 'CONVERTER_UPLOAD_EXPIRED' && !controller.signal.aborted) {
          uploadId.current = null;
          return send(path, null);
        }
        return response;
      };
      let { response, failure } = await sendWithSourceRetry(endpoint);
      if (endpoint !== operation && !controller.signal.aborted &&
          (response.status === 404 || failure?.code === 'CONVERTER_OBJECT_PREVIEW_UNAVAILABLE')) {
        endpoint = operation;
        requestOperation.current = operation;
        ({ response, failure } = await sendWithSourceRetry(endpoint));
      }
      if (!response.ok) throw new Error(failure?.message || `Сервер не смог обработать файл (HTTP ${response.status}). Повторите проверку.`);
      if (controller.signal.aborted) return;
      const storedId = response.headers.get('X-Converter-Upload-Id');
      if (storedId) uploadId.current = storedId;
      if (operation === 'preview') {
        const payload = await response.json();
        if (!controller.signal.aborted) {
          const batch = endpoint === 'preview-objects' ? unpackConverterPreview(payload.objectsPreview) : null;
          let next;
          if (batch) next = applyConverterObjectsPreview(result, batch);
          else if (endpoint === 'preview-object') next = applyConverterObjectPreview(result, payload.objectPreview);
          else next = unpackConverterPreview(payload);
          const pending = pendingBulkCommit.current?.settings === settings ? pendingBulkCommit.current : null;
          const feedback = pending?.undo ? converterDecisionFeedback(batch || next, pending.undo) : null;
          setOptions(settings); setResult(next); setPreviewStale(false);
          if (pending) {
            setBulkUndo(pending.undo);
            setDecisionNotice(feedback || { text: 'Последнее массовое решение отменено. Последующие индивидуальные исправления сохранены.', needsReview: false });
            pendingBulkCommit.current = null;
          }
        }
        return;
      }
      const blob = await response.blob();
      if (!controller.signal.aborted) {
        let filename = normalizedExcelFilename(selectedResult?.profiles);
        const encoded = (response.headers.get('Content-Disposition') || '').match(/filename\*=UTF-8''([^;]+)/i)?.[1];
        if (encoded) { try { filename = decodeURIComponent(encoded); } catch { /* Используем имя, рассчитанное по объектам. */ } }
        return { blob, filename };
      }
    } catch (caught) { if (!controller.signal.aborted && request.current === controller) setError(caught.message); }
    finally { if (request.current === controller) setBusy(false); }
  };
  const update = (settings, objectKey) => perform('preview', { ...settings, export: { hideEmptyLoci } }, objectKey);
  const applyIssueDecision = (members, decision) => {
    const next = applyConverterIssueDecision(options, members, decision);
    if (members.length < 2) {
      const issue = members[0];
      update(next, issue?.locus ? issue.profileKey : null);
      return;
    }
    const prepared = prepareConverterBulkUndo(options, next, members, `bulk-${++bulkSequence.current}`);
    const settings = { ...prepared.options, export: { hideEmptyLoci } };
    pendingBulkCommit.current = { settings, undo: prepared.undo };
    const targets = [...new Set(members.map(issue => issue.profileKey))];
    perform('preview', settings, targets.every(Boolean) ? targets : null);
  };
  const undoBulkDecision = () => {
    try {
      const settings = { ...undoConverterBulkDecision(options, bulkUndo), export: { hideEmptyLoci } };
      pendingBulkCommit.current = { settings, undo: null };
      perform('preview', settings);
    } catch (caught) { setError(caught.message); }
  };
  const download = (blob, filename) => { const url = URL.createObjectURL(blob), anchor = document.createElement('a'); anchor.href = url; anchor.download = filename; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
  const exportOptions = extra => ({
    ...options,
    export: { hideEmptyLoci, ...extra, ...(excludedIndices.length ? {
      profileSelection: { fingerprint: result.selectionFingerprint, excludedIndices }
    } : {}) }
  });
  const preparedFile = async (prepared, direct) => {
    const exported = await perform('export', exportOptions({ fileId: prepared.fileId,
      highlightDuplicates: !direct, preserveErrors: !direct, forImport: direct }));
    if (!exported) return;
    const file = new File([exported.blob], exported.filename, { type: exported.blob.type });
    if (direct) onPreparedFile({ file, departmentId: activeDepartmentId, ownerId: user.id, organizationId: user.organization_id }); else download(file, exported.filename);
  };
  const downloadZip = async () => { const exported = await perform('export', exportOptions()); if (exported) download(exported.blob, 'GeneMapper_Export.zip'); };
  const exportFile = async direct => {
    const exported = await perform('export', exportOptions({ legacyOnly: Boolean(result?.preparedFiles?.length),
      highlightDuplicates: !direct, preserveErrors: !direct, forImport: direct })); if (!exported) return;
    const { blob, filename } = exported;
    if (direct) onPreparedFile({ file: new File([blob], filename, { type: blob.type }), departmentId: activeDepartmentId, ownerId: user.id, organizationId: user.organization_id });
    else { const url = URL.createObjectURL(blob), anchor = document.createElement('a'); anchor.href = url; anchor.download = filename; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
  };
  const unresolved = selectedResult?.issues.filter(issue => issue.hard).length || 0;
  const emptyProfiles = useMemo(() => selectedResult?.profiles.filter(profile => !profile.populatedLoci.length).length || 0,
    [selectedResult]);
  const sourceNeedsAttention = Boolean(selectedResult?.issues.some(issue => issue.hard && !issue.locus));
  const chooseProfiles = (indices, checked) => {
    setExcludedSources(previous => {
      const next = new Set(previous);
      for (const index of indices) for (const source of sourceIds[index]) {
        if (checked) next.delete(source);
        else next.add(source);
      }
      return next;
    });
  };

  const setFileOptions = (id, patch) => {
    const local = !busy && !previewStale && Object.keys(patch).length === 1 && Object.hasOwn(patch, 'year') ? updateConverterYear(result, options, id, patch.year) : null;
    if (local) { setOptions(local.options); setResult(local.result); previewAttempt.current = local.options; setError(''); }
    else update({ ...options, files: { ...options.files, [id]: { ...options.files?.[id], ...patch } } });
  };
  const review = (tab, fileId = null) => {
    setReviewFile(fileId);
    setReviewTab(tab || (sourceNeedsAttention ? 'sources' : 'issues'));
    requestAnimationFrame(() => reviewArea.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' }));
  };
  const hasLegacy = Boolean(result?.files.some(file => !file.geneMapper));
  const pendingYear = file => draftYears[file.id] !== undefined && draftYears[file.id] !== String(file.year ?? '');
  const pendingObject = file => Boolean(file.ngs && draftObjects[file.id] !== undefined && draftObjects[file.id].trim() !== file.ngs.objectNumber);
  const legacySources = new Set(legacy?.profiles.flatMap(profile => profile.sources.map(source => source.fileId)));
  const pendingLegacyYear = Boolean(result?.files.some(file => legacySources.has(file.id) && (pendingYear(file) || pendingObject(file))));
  const outputs = result ? [
    ...(hasLegacy ? [{ id: 'legacy', name: result.files.filter(file => !file.geneMapper).length > 1 ? 'Общий Excel из файлов' : result.files.find(file => !file.geneMapper)?.name, ready: legacy.canDownload, upload: legacy.canUpload, pending: pendingLegacyYear }] : []),
    ...(selectedResult.preparedFiles || []).map(file => ({ id: file.fileId, name: file.filename, ready: file.ready, upload: file.canUpload, pending: pendingYear(result.files.find(source => source.id === file.fileId)), prepared: file }))
  ] : [];
  const selectedOutput = outputs.find(item => item.id === output) || outputs.find(item => item.ready) || outputs[0];
  const outputFileId = selectedOutput?.prepared?.fileId;
  const duplicatePlan = useMemo(() => selectedResult && duplicateNumberExportPlan(selectedResult, outputFileId, { preserveErrors: true }),
    [selectedResult, outputFileId]);
  const canDownload = duplicatePlan?.ready;
  const downloadReady = canDownload && !previewStale && !selectedOutput?.pending;
  const step = !result ? 0 : downloadReady && !unresolved ? 2 : 1;
  const saveOutput = direct => selectedOutput?.prepared ? preparedFile(selectedOutput.prepared, direct) : exportFile(direct);
  const changeEncoding = value => { const next = { ...options, txtEncoding: value }; if (files.length) update(next); else setOptions(next); };
  const applyBulkYear = () => {
    if (!/^\d{4}$/.test(bulkYear) || Number(bulkYear) < 1900 || Number(bulkYear) > 2100) return;
    const fileOptions = { ...options.files };
    result.files.forEach(file => { fileOptions[file.id] = { ...fileOptions[file.id], year: bulkYear }; });
    setDraftYears({}); update({ ...options, files: fileOptions });
  };
  if (!workspaceModeReady) return <div className="workspace-entry-loading" role="status"><span className="workspace-loading-spinner" aria-hidden="true" />Открываем конвертер…</div>;
  if (!allowed) return <div className="alert alert-info">Выберите отделение «Генетические экспертизы» или «ЧС».</div>;
  return <div className="converter-page" aria-busy={busy}>
    {!embedded && <PageHeader title="Конвертер профилей" description="Подготовьте файлы к загрузке или сохраните нормализованный Excel." />}
    <ol className="converter-steps" aria-label="Этапы конвертации">
      {['Выберите файлы', 'Проверьте данные', 'Сохраните результат'].map((label, index) => <li key={label} aria-current={step === index ? 'step' : undefined} data-complete={step > index}><span>{step > index ? <UiIcon name="check" /> : index + 1}</span>{label}</li>)}
    </ol>
    <section className={`converter-card converter-drop ${dragging ? 'is-dragging' : ''} ${files.length ? 'has-files' : ''}`} aria-label="Файлы для конвертации"
      onDragEnter={event => { event.preventDefault(); dragDepth.current++; setDragging(true); }}
      onDragLeave={event => { event.preventDefault(); if (--dragDepth.current <= 0) { dragDepth.current = 0; setDragging(false); } }}
      onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; }}
      onDrop={event => { event.preventDefault(); dragDepth.current = 0; setDragging(false); if (!busy) select(Array.from(event.dataTransfer.files)); }}>
      <div className="converter-file-picker"><span className="converter-upload-icon" aria-hidden="true"><UiIcon name="upload" /></span>
        <div><h2>{files.length ? `Файлов выбрано: ${files.length}` : 'Перетащите файлы сюда'}</h2><p>{files.length ? 'Формат определяется автоматически' : importFormat === 'genetic' ? 'Excel, GeneMapper TXT или NGS ASTR+' : 'GeneMapper TXT'} · до 100 файлов</p><small>До 10 МиБ на файл, 50 МиБ всего</small></div>
        <input ref={input} id="converter-files" type="file" hidden multiple accept={importFormat === 'genetic' ? '.xlsx,.xls,.txt' : '.txt'} disabled={busy} onChange={event => { select(Array.from(event.target.files)); event.target.value = ''; }} />
        <button className={result ? 'btn btn-secondary' : 'btn btn-primary'} disabled={busy} onClick={() => input.current?.click()}>{files.length ? 'Заменить файлы' : 'Выбрать файлы'}</button>
      </div>
    </section>
    {error && <div className="alert alert-danger converter-error" role="alert"><span>{error}</span>{!!files.length && <button className="btn btn-secondary" disabled={busy} onClick={() => perform('preview', previewAttempt.current || { ...options, export: { hideEmptyLoci } })}>Повторить проверку</button>}</div>}
    {busy && <div className="converter-processing" role="status"><span className="workspace-loading-spinner" aria-hidden="true" />{processingLabels[requestOperation.current] || (result ? 'Обновляем результат проверки…' : 'Распознаём файлы и проверяем профили…')}<button className="btn btn-secondary btn-sm" onClick={() => { request.current?.abort(); setBusy(false); setError('Ожидание операции отменено. Можно повторить проверку или выбрать другие файлы.'); }}>Отменить ожидание</button></div>}
    {result && <>
      <section className="converter-card converter-files-review" aria-label="Проверка файлов">
        <div className="converter-section-heading"><div><h2>Проверка файлов</h2><p>Выбрано объектов: <strong>{selectedResult.profiles.length} из {result.profiles.length}</strong>{emptyProfiles > 0 && ` · Без генотипа: ${emptyProfiles}`}{unresolved > 0 && ` · Требуют решения: ${unresolved}`}</p></div><button className="btn btn-secondary" disabled={busy} onClick={() => review(result.profiles.length ? 'genotypes' : undefined)}>{result.profiles.length ? 'Выбрать объекты' : 'Исправить замечания'}</button></div>
        {result.files.length > 1 && result.files.some(file => !file.hasYearColumn || file.missingSourceYears > 0) && <div className="converter-bulk-year"><label>Год для строк без года<input className="form-input" type="number" min="1900" max="2100" placeholder="2026" value={bulkYear} disabled={busy} onChange={event => setBulkYear(event.target.value)} /></label><button className="btn btn-secondary btn-sm" disabled={busy || !/^\d{4}$/.test(bulkYear) || +bulkYear < 1900 || +bulkYear > 2100} onClick={applyBulkYear}>Применить ко всем</button><span>Или укажите год отдельно для каждого файла ниже.</span></div>}
        <div className="converter-file-list">{result.files.map(file => {
          const { prepared, count, hard, reason } = fileSummary.get(file.id);
          return <article className="converter-file-row" key={file.id}><div className="converter-file-info"><span className="converter-format-label">{file.geneMapper ? 'TXT' : file.ngs ? 'ASTR+' : 'Excel'}</span><div><h3>{file.name}</h3><p>{prepared ? 'Готовых объектов' : 'Выбрано объектов'}: {count}{prepared?.excluded > 0 && ` · вне выгрузки: ${prepared.excluded}`}</p>{hard > 0 && reason && <p className="converter-file-problem">{reason}</p>}<button className="converter-text-button" disabled={busy} onClick={() => review('sources', file.id)}>{hard ? `Замечания: ${hard}` : 'Параметры файла'}</button></div></div><div className="converter-file-controls">{file.ngs && <SourceObjectNumber key={`${file.id}:${file.ngs.objectNumber || ''}:${file.ngs.objectConfirmed}`} file={file} disabled={busy} apply={objectNumber => { setDraftObjects(current => ({ ...current, [file.id]: objectNumber })); setFileOptions(file.id, { objectNumber, objectConfirmed: true }); }} onDraftChange={value => setDraftObjects(current => ({ ...current, [file.id]: value }))} />}<SourceYear key={`${file.id}:${file.year ?? ''}`} file={file} disabled={busy} apply={year => setFileOptions(file.id, { year })} onDraftChange={year => setDraftYears(previous => ({ ...previous, [file.id]: year }))} /></div></article>;
        })}</div>
      </section>
      {unresolved > 0 && <div className="converter-review-notice" role="status"><span>{canDownload ? 'Excel можно скачать с замечаниями. Спорные значения сохранятся. Проверьте их перед загрузкой профилей.' : 'Проверьте распознавание файла и замечания перед выгрузкой.'}</span><button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => review()}>Перейти к замечаниям</button></div>}
      <section className="converter-card converter-save" aria-label="Сохранение результата"><div className="converter-section-heading"><div><h2 ref={saveHeading} tabIndex={-1}>Сохранить результат</h2><p>Скачайте Excel или передайте его на экран загрузки профилей.</p></div></div>
        {outputs.length > 1 && <label className="converter-output-select">Результат для сохранения<select className="form-input" disabled={busy} value={selectedOutput?.id || ''} onChange={event => setOutput(event.target.value)}>{outputs.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
        <label className="converter-export-toggle"><input type="checkbox" checked={hideEmptyLoci} disabled={busy} onChange={event => setHideEmptyLoci(event.target.checked)} />Скрывать пустые локусы в Excel</label>
        <div className="converter-save-actions"><button className="btn btn-primary" disabled={busy || !downloadReady} onClick={() => saveOutput(false)}><UiIcon name="download" />Скачать Excel</button>{onPreparedFile && <button className="btn btn-secondary" disabled={busy || previewStale || !selectedOutput?.upload || selectedOutput.pending} onClick={() => saveOutput(true)}>Перейти к загрузке</button>}{result.preparedFiles?.length > 1 && <button className="btn btn-secondary" disabled={busy || previewStale || !outputs.some(item => item.prepared && item.ready) || outputs.some(item => item.prepared && item.ready && item.pending)} onClick={downloadZip}>Скачать готовые Excel (ZIP)</button>}</div>
        {duplicatePlan?.ready && duplicatePlan.groups.length > 0 && <p className="converter-hint">Повторяющихся номеров: {duplicatePlan.groups.length}. Строки с одинаковыми номерами будут рядом и с подсветкой в Excel.</p>}
        {previewStale && !busy && <p className="converter-hint" role="status">Результат не обновлён. Повторите проверку перед сохранением.</p>}
        {selectedOutput && (!selectedOutput.upload || selectedOutput.pending) && <p className="converter-hint">{selectedOutput.pending ? 'Подтвердите изменённые номер объекта и год перед сохранением.' : !selectedResult.profiles.length ? 'Отметьте хотя бы один объект в таблице генотипов.' : !selectedOutput.ready ? 'Проверьте выбор объектов и замечания для этого файла.' : selectedOutput.prepared?.uploadProfiles === 0 ? 'Профили без генотипа можно сохранить в Excel.' : 'Для загрузки в базу подтвердите год исследования в каждом выбранном файле.'}</p>}
        <p className="converter-hint">В Excel попадут только отмеченные объекты.</p>
      </section>
      <section className="converter-review" ref={reviewArea} aria-label="Просмотр и проверка данных">
        <div className="converter-review-toolbar"><strong>Данные файлов</strong><div className="converter-review-links">
          {reviewTab && <button className="converter-text-button" onClick={() => saveHeading.current?.focus()}>К сохранению</button>}
          <button className="converter-text-button" aria-expanded={!!reviewTab} onClick={() => setReviewTab(reviewTab ? null : 'genotypes')}>{reviewTab ? 'Свернуть просмотр' : 'Открыть просмотр'}</button>
        </div></div>
        {decisionNotice && <div className={`alert ${decisionNotice.needsReview ? 'alert-warning' : 'alert-success'}`} role="status">{decisionNotice.text}</div>}
        {bulkUndo && <div className="converter-bulk-undo" role="status"><span>Последнее массовое решение: <strong>{bulkUndo.locus}</strong> · случаев: {bulkUndo.count}</span><button className="btn btn-secondary btn-sm" disabled={busy} onClick={undoBulkDecision}>Отменить последнее массовое решение</button></div>}
        {reviewTab && <><div className="converter-review-tabs" role="tablist" aria-label="Данные конвертера">{[['genotypes', 'Генотипы'], ['issues', `Замечания${unresolved ? ` (${unresolved})` : ''}`], ['sources', 'Образцы и распознавание']].map(([id, label]) => <button key={id} id={`converter-tab-${id}`} role="tab" aria-selected={reviewTab === id} aria-controls="converter-review-panel" tabIndex={reviewTab === id ? 0 : -1} onKeyDown={event => { const ids = ['genotypes', 'issues', 'sources']; const offset = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0; if (offset) { event.preventDefault(); const next = ids[(ids.indexOf(id) + offset + ids.length) % ids.length]; setReviewTab(next); document.getElementById(`converter-tab-${next}`)?.focus(); } }} onClick={() => setReviewTab(id)}>{label}</button>)}</div><div id="converter-review-panel" role="tabpanel" aria-labelledby={`converter-tab-${reviewTab}`}>
          {reviewTab === 'genotypes' && <ConverterGrid result={result} options={options} update={update} disabled={busy} excluded={excluded} chooseProfiles={chooseProfiles} />}
          {reviewTab === 'issues' && <ConverterIssues result={selectedResult} onDecision={applyIssueDecision} disabled={busy} />}
          {reviewTab === 'sources' && <ConverterSources key={reviewFile || 'default'} initialFileId={reviewFile} result={result} options={options} update={update} disabled={busy} />}
        </div></>}
      </section>
    </>}
    <details className="converter-disclosure converter-advanced" open={advanced} onToggle={event => setAdvanced(event.currentTarget.open)}><summary>Настройки конвертации<span>Кодировка TXT и сводка обработки</span></summary>
      {advanced && <><div className="converter-card"><div className="converter-source-controls"><label>Кодировка TXT<select className="form-input" value={options.txtEncoding || 'auto'} disabled={busy} onChange={event => changeEncoding(event.target.value)}><option value="auto">Автоматически</option><option value="utf-8">UTF-8</option><option value="windows-1251">Windows-1251</option><option value="utf-16le">UTF-16 LE</option><option value="utf-16be">UTF-16 BE</option></select></label></div><p className="converter-hint">Обычно менять настройки не требуется. При смене параметров файлы проверяются заново.</p></div>
      {result && <details><summary>Сводка обработки</summary><dl className="converter-technical-summary">{Object.entries(counters).map(([key, label]) => <React.Fragment key={key}><dt>{label}</dt><dd>{result.summary[key]}</dd></React.Fragment>)}</dl></details>}</>}
    </details>
  </div>;
}
