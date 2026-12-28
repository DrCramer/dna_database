import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import UiIcon from '../Common/UiIcon';
import { WorkspaceImportIssue } from './WorkspaceImportIssues';
import { getAnalysisLoci } from '../../../../src/utils/analysisLoci';
import { orderNormalizedLoci } from '../../../../src/utils/normalizedExcelLayout';
import { OBJECT_TYPES as types } from '../../../../src/utils/objectTypes';
import { ASSIGNED_HEADER } from '../../../../src/utils/emergencyAssignedNumber';

// Opening, typing and cancelling must not render the entire import table.
const WorkspaceGenotypeEditor = forwardRef(function WorkspaceGenotypeEditor({ canEdit, onApply }, ref) {
  const [selection, setSelection] = useState(null);
  useImperativeHandle(ref, () => ({
    open: (row, issues) => setSelection({ row, issues })
  }), []);
  if (!selection) return null;
  return <GenotypeDialog details={selection.row} detailIssues={selection.issues}
    canEdit={canEdit} onApply={onApply} onClose={() => setSelection(null)} />;
});

function GenotypeDialog({ details, detailIssues, canEdit, onApply, onClose }) {
  const editorDialog = useRef(null);
  const [genotypeText, setGenotypeText] = useState(() => JSON.stringify(details.strData, null, 2));
  const [editorError, setEditorError] = useState('');
  const [locusEdits, setLocusEdits] = useState({});
  useEffect(() => {
    const dialog = editorDialog.current;
    dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);
  let genotypePreview;
  try {
    genotypePreview = JSON.parse(genotypeText);
  } catch {
    genotypePreview = null;
  }
  const previewLoci = genotypePreview && !Array.isArray(genotypePreview) && typeof genotypePreview === 'object' ? orderNormalizedLoci(getAnalysisLoci([{
    strData: genotypePreview
  }])) : [];
  return (
    <dialog className="workspace-editor-dialog" ref={editorDialog} aria-label="Генотип и источник объекта" onCancel={() => onClose()} onClick={e => {
      if (e.target === e.currentTarget) onClose();
    }}>
      <div className="workspace-editor-header"><div><h2>Генотип объекта {details.objectNumber || 'Без номера'}<span className="workspace-type" data-type={details.expertiseType}>{types[details.expertiseType] || 'Тип не задан'}</span></h2></div><button className="workspace-icon-button" aria-label="Закрыть окно" onClick={() => onClose()}><UiIcon className="workspace-icon" name="close" /></button></div>
      <div className="workspace-editor-body"><div className="workspace-editor-summary"><span><strong>{details.year || '—'}</strong>Год</span><span><strong>{previewLoci.filter(locus => genotypePreview[locus]?.length).length}</strong>Локусов с данными</span><span className="workspace-editor-source" title={details.sourceFilename || details.provenance?.sourceFilename || ''}><UiIcon className="workspace-icon" name="file" />{details.sourceFilename || details.provenance?.sourceFilename || 'Профиль из личного массива'}</span></div>
        {details.expertiseType === 'chs' && <p className="workspace-assigned-detail"><strong>{ASSIGNED_HEADER}:</strong> {details.assignedNumber || 'Не указан в исходном Excel'}</p>}
        <div className="workspace-genotype-grid">{previewLoci.map(locus => <label key={locus}>{locus}<input className="form-input" aria-label={`Аллели ${locus}`} aria-invalid={detailIssues.some(issue => issue.locus === locus) || undefined} readOnly={!canEdit} value={Object.hasOwn(locusEdits, locus) ? locusEdits[locus] : Array.isArray(genotypePreview[locus]) ? genotypePreview[locus].join(',') : String(genotypePreview[locus] ?? '')} onChange={e => {
              const raw = e.target.value;
              setLocusEdits(current => ({
                ...current,
                [locus]: raw
              }));
              setGenotypeText(JSON.stringify({
                ...genotypePreview,
                [locus]: raw.split(',').map(value => value.trim()).filter(Boolean)
              }, null, 2));
              setEditorError('');
            }} placeholder="Нет данных" /></label>)}</div>
        {!previewLoci.length && <p className="workspace-no-matches">Локусы не заполнены. Добавьте данные в ручном редакторе.</p>}
        <details className="workspace-editor-advanced"><summary>Ручной редактор JSON<UiIcon className="workspace-icon" name="chevron" /></summary><label>Аллели по локусам (JSON)<textarea className="form-input workspace-genotype-editor" readOnly={!canEdit} value={genotypeText} onChange={e => {
              setGenotypeText(e.target.value);
              setLocusEdits({});
              setEditorError('');
            }} /></label></details>
        {!!detailIssues.length && <div className="workspace-editor-issues"><strong>Замечания к данным</strong>
          {detailIssues.map((issue, index) => <WorkspaceImportIssue key={index} row={details} issue={issue} includeFile />)}
        </div>}
        {editorError && <p className="workspace-row-error" role="alert">{editorError}</p>}
      </div>
      <div className="workspace-editor-footer"><span>Изменения применятся после подтверждения.</span><button className="btn btn-secondary" onClick={() => onClose()}>Закрыть</button><button className="btn btn-primary" disabled={!canEdit} onClick={() => {
          try {
            const value = JSON.parse(genotypeText);
            if (!value || Array.isArray(value) || typeof value !== 'object' || Object.entries(value).some(([locus, alleles]) => !locus.trim() || !Array.isArray(alleles) || alleles.some(allele => typeof allele !== 'string'))) throw Error();
            onApply(details, value);
            onClose();
          } catch {
            setEditorError('Для каждого локуса нужен массив строк, например: "TH01": ["7", "9.3"].');
          }
        }}>Применить генотип</button></div>
    </dialog>
  );
}

export default WorkspaceGenotypeEditor;
