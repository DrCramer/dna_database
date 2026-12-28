const test = require('node:test'), assert = require('node:assert/strict');
const { changedWorkingProfiles, changedDraftRows, profileChanges, mergeDraftResponse, reconcileDraftRows } = require('../src/utils/workspaceProfileChanges');

test('Правка одной строки из 9600 сохраняет соседние объекты и новую правку во время автосохранения', () => {
  const rows = Array.from({ length: 9600 }, (_, i) => ({
    draftRowId: 'd' + i, included: true, strData: { TH01: ['7', '?'] }, comment: ''
  }));
  const draft = { id: 'test', revision: 1, rows };
  const snapshot = rows.slice();
  snapshot[9520] = { ...rows[9520], _manualReview: true, strData: { TH01: ['9.3'] } };
  const patches = changedDraftRows(snapshot, rows);
  assert.deepEqual(patches, [{ draftRowId: 'd9520', strData: { TH01: ['9.3'] } }]);
  const confirmed = { ...rows[9520], strData: { TH01: ['9.3'] }, sourceIssues: [] };
  const saved = mergeDraftResponse(draft, { id: draft.id, revision: 2, changedRows: [confirmed] }, patches);
  assert.equal(saved.rows[9520], confirmed);
  assert.equal(saved.rows[9519], rows[9519]);
  assert.equal(saved.rows[9521], rows[9521]);
  assert.equal(reconcileDraftRows(snapshot, snapshot, saved.rows), saved.rows);
  const live = snapshot.slice();
  live[9599] = { ...live[9599], included: false };
  const next = reconcileDraftRows(live, snapshot, saved.rows);
  assert.equal(next[9520], confirmed);
  assert.deepEqual(changedDraftRows(next, saved.rows), [{ draftRowId: 'd9599', included: false }]);
  live[9520] = { ...snapshot[9520], strData: { TH01: ['10'] } };
  assert.equal(reconcileDraftRows(live, snapshot, saved.rows)[9520], live[9520]);
  assert.deepEqual(rows[9520].strData, { TH01: ['7', '?'] });
});

test('Черновик принимает полный ответ и сверяет номер версии и строки частичного ответа', () => {
  const rows = ['a', 'b', 'c'].map(draftRowId => ({ draftRowId, included: true }));
  const draft = { id: 'test', revision: 1, rows };
  const changedRows = [rows[1], rows[0]].map(row => ({ ...row, included: false }));
  const response = { id: draft.id, revision: 2, changedRows };
  const merged = mergeDraftResponse(draft, response, changedRows);
  assert.deepEqual(merged.rows, [changedRows[1], changedRows[0], rows[2]]);
  assert.equal(mergeDraftResponse(draft, merged, changedRows), merged);
  assert.deepEqual(changedDraftRows([...merged.rows].reverse(), rows), changedRows);
  for (const wrong of [{ id: 'other' }, { revision: 1 }, { changedRows: [] },
    { changedRows: [rows[0], rows[0]] }, { changedRows: [rows[0], rows[2]] }]) {
    assert.throws(() => mergeDraftResponse(draft, { ...response, ...wrong }, changedRows), /сохранение строк/);
  }
});

test('Сохранение выделения не пересылает генотипы, но сохраняет правки и явную проверку аллелей', () => {
  const originals = ['a', 'b', 'c'].map(draftRowId => ({
    draftRowId, included: true, strData: { TH01: ['7', '?'] }, comment: 'Исходный'
  }));
  const rows = structuredClone(originals);
  rows[0].included = false;
  rows[1].comment = 'Исправлено';
  rows[2]._manualReview = true;
  assert.deepEqual(changedDraftRows(rows, originals), [
    { draftRowId: 'a', included: false },
    { draftRowId: 'b', comment: 'Исправлено' },
    { draftRowId: 'c', strData: originals[2].strData }
  ]);
});

test('Смена настроек и состояния поиска у 5700 профилей не создаёт ни одного сохранения', () => {
  const original = Array.from({ length: 5700 }, (_, i) => ({ id: 'SYN-' + i, objectNumber: String(i), year: 2026, expertiseType: 'ug', fullName: '', registrationNumber: null, comment: '', strData: { TH01: ['7','9.3'], D21S11: ['30','*','?'] }, state: 'CHECKED', searchState: 'CHECKED' }));
  const rows = structuredClone(original).map(row => ({ ...row, state: 'STALE', searchState: 'STALE', searchRunId: 'new-run', approvalState: 'pending', provenance: { updated: true } }));
  assert.deepEqual(changedWorkingProfiles(rows, original), []);
  assert.equal(original[0].state, 'CHECKED');
});

test('Отправляются только изменённые поля; одиночные аллели, пары и спецзначения сохраняются как введены', () => {
  const original = { id: 'SYN', objectNumber: '001-G', registrationNumber: '001-G', year: 2026, expertiseType: 'staff', fullName: 'Тестовый А. А.', comment: 'before', strData: { TH01: ['7'], D21S11: ['30','*','?'] } };
  const row = { ...original, comment: 'after', state: 'STALE' };
  assert.deepEqual(changedWorkingProfiles([row], [original]), [{ id: 'SYN', patch: { comment: 'after' } }]);
  assert.deepEqual(profileChanges({ ...original, objectNumber: '', registrationNumber: null }, original), { objectNumber: '', registrationNumber: null });
  const data = { TH01: ['7','7'], D21S11: ['30','*','?'], SRY: ['SRY'] };
  assert.deepEqual(profileChanges({ ...original, strData: data }, original), { strData: data });
  assert.deepEqual(original.strData.TH01, ['7']);
  assert.deepEqual(profileChanges({ ...original, comment: undefined }, original), {});
});
