// Search/readiness flags are server state, not editable profile data. In
// particular, marking every row STALE must never cause thousands of PATCHes.
const WORKSPACE_PROFILE_FIELDS = Object.freeze(['objectNumber', 'year', 'expertiseType', 'fullName', 'registrationNumber', 'comment', 'strData']);

function profileChanges(row, original = {}) {
  return Object.fromEntries(WORKSPACE_PROFILE_FIELDS.filter(key => {
    const value = row[key], previous = original[key];
    return value !== undefined && value !== previous && JSON.stringify(value) !== JSON.stringify(previous);
  }).map(key => [key, row[key]]));
}

function changedWorkingProfiles(rows, originals = []) {
  const byId = originals instanceof Map ? originals : new Map(originals.map(row => [row.id, row]));
  return rows.flatMap(row => {
    const original = byId.get(row.id);
    if (row === original) return [];
    const patch = profileChanges(row, original);
    return Object.keys(patch).length ? [{ id: row.id, patch }] : [];
  });
}
function changedDraftRows(rows, originals) {
  if (rows === originals) return [];
  let byId;
  const patches = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    let original = originals[i];
    // Filtering and sorting normally affect only the visible rows.
    if (original?.draftRowId !== row.draftRowId) {
      byId ??= new Map(originals.map(item => [item.draftRowId, item]));
      original = byId.get(row.draftRowId);
    }
    if (original === row) continue;
    const patch = profileChanges(row, original);
    if (row.included !== original?.included) patch.included = row.included;
    // Explicit review can confirm unchanged alleles and clear a source issue.
    if (row._manualReview) patch.strData = row.strData;
    if (Object.keys(patch).length) patches.push({ draftRowId: row.draftRowId, ...patch });
  }
  return patches;
}

function mergeDraftResponse(draft, response, batch) {
  const invalid = () => Error('Не удалось подтвердить сохранение строк черновика. Обновите страницу для проверки.');
  if (response?.id !== draft.id || response.revision !== draft.revision + 1) throw invalid();
  // Previously deployed servers return the full draft even with the new header.
  if (Array.isArray(response.rows) && response.rows.length === draft.rows.length) return response;
  if (!Array.isArray(response.changedRows) || response.changedRows.length !== batch.length) throw invalid();
  const expected = new Set(batch.map(row => row.draftRowId));
  const changes = new Map();
  for (const row of response.changedRows) {
    if (!expected.delete(row?.draftRowId)) throw invalid();
    changes.set(row.draftRowId, row);
  }
  const rows = draft.rows.map(row => {
    const updated = changes.get(row.draftRowId);
    if (!updated) return row;
    changes.delete(row.draftRowId);
    return updated;
  });
  if (changes.size) throw invalid();
  return { ...draft, revision: response.revision, rows };
}

// Keep edits made while the server was saving. Only replace rows which
// still refer to the submitted snapshot, including confirmed source issues.
function reconcileDraftRows(live, snapshot, saved) {
  if (live === snapshot) return saved;
  return live.map((row, i) => row === snapshot[i] && row.draftRowId === saved[i]?.draftRowId ? saved[i] : row);
}

module.exports = { WORKSPACE_PROFILE_FIELDS, profileChanges, changedWorkingProfiles, changedDraftRows, mergeDraftResponse, reconcileDraftRows };
