const test = require('node:test');
const assert = require('node:assert/strict');
const { compactDraft } = require('../src/services/workspace/draftTransport');
const { collectWorkspaceImportIssues, getWorkspaceImportIssueContext } = require('../src/utils/workspaceImportIssues');

const row = {
  draftRowId: 'SYN-1', included: true, objectNumber: 'SYN-CHS', year: 2026,
  expertiseType: 'chs', fullName: '', registrationNumber: null, comment: '',
  strData: { TH01: ['9.3'], D21S11: ['30', '31', '?'], AMEL: ['X'] },
  sourceIssues: [
    { code: 'ALLELE_REVIEW', locus: 'TH01', message: 'Проверить значение' },
    { code: 'UNKNOWN_COLUMN', column: 'SYN', cell: 'G321', message: 'Проверить столбец' }
  ],
  provenance: {
    sourceFilename: 'SYN.xlsx', location: { sheet: 'Синтетика', row: 321 },
    legacyColumns: [{ header: 'Ростовский номер', value: '00023' }],
    alleleOrigins: [{ locus: 'TH01', raw: '9.30' }, { locus: 'D21S11', raw: '30,31,?' }],
    classification: { included: true, reason: 'SYN' }, manualGenotypes: { TH01: {} }
  }
};

test('Старый черновик сохраняет номера ЧС, генотипы, группы ошибок и исходные значения без служебной истории', () => {
  const original = structuredClone(row);
  const [view] = compactDraft({ rows: [row] }).rows;
  assert.deepEqual(row, original);
  assert.equal(view.assignedNumber, '00023');
  assert.deepEqual(view.strData, row.strData);
  assert.deepEqual(view.provenance, {
    classification: { included: true }, alleleOrigins: [{ locus: 'TH01', raw: '9.30' }]
  });
  assert.deepEqual(collectWorkspaceImportIssues([view]), collectWorkspaceImportIssues([row]));
  for (const issue of row.sourceIssues) {
    assert.deepEqual(getWorkspaceImportIssueContext(view, issue), getWorkspaceImportIssueContext(row, issue));
  }
});

test('У TXT остаются номера строк для проверки, неоднозначное происхождение не подменяется первым результатом', () => {
  const txt = { ...row, sourceFilename: 'SYN.txt', provenance: {
    location: { lines: [3, 5, 7] }, alleleOrigins: [
      { locus: 'TH01', sourceRow: 3, raw: ['9.3'] },
      { locus: 'TH01', sourceRow: 5, raw: ['9.30'] },
      { locus: 'AMEL', sourceRow: 7, raw: ['X'] }
    ]
  } };
  const [view] = compactDraft({ rows: [txt] }).rows;
  assert.deepEqual(view.provenance.alleleOrigins, [{ locus: 'AMEL', sourceRow: 7 }]);
  for (const issue of [...txt.sourceIssues, { code: 'ALLELES', locus: 'AMEL' }]) {
    assert.deepEqual(getWorkspaceImportIssueContext(view, issue), getWorkspaceImportIssueContext(txt, issue));
  }
});

test('PATCH передаёт один итог на идентификатор, включая серверные поля и запрет выбора контроля', () => {
  const control = {
    ...row, draftRowId: 'SYN-2', included: false,
    provenance: { classification: { included: false } }, comment: 'Сохранено'
  };
  const draft = { id: 'SYN', revision: 3, rows: [row, control] };
  const patch = { draftRowId: control.draftRowId, comment: 'До сохранения' };
  const response = compactDraft(draft, [patch, patch]);
  assert.deepEqual(response, { id: draft.id, revision: 3, changedRows: [compactDraft(draft).rows[1]] });
  assert.equal(response.changedRows[0].provenance.classification.included, false);
  assert.equal(response.changedRows[0].comment, 'Сохранено');
  assert.deepEqual(compactDraft(draft, []).changedRows, []);
});
