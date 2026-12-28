const { objectMetadataIssues } = require('./objectTypes');
const rowId = row => row.draftRowId || row.id;
const groupedMessages = new Map([
  ['DUPLICATE_OBJECT', 'Повтор типа, года и полного номера среди выбранных строк.'],
  ['OBJECT_ALREADY_IN_WORKSPACE', 'Объекты уже есть в «Моих генотипах».']
]);
function getWorkspaceImportIssueContext(row, issue) {
  const location = row.sourceLocation || row.provenance?.location;
  const origins = row.provenance?.alleleOrigins;
  const candidates = issue.locus && (issue.rawValue == null || !location?.row) && Array.isArray(origins)
    ? origins.filter(entry => entry?.locus === issue.locus) : [];
  const origin = candidates.length === 1 ? candidates[0] : undefined;
  const raw = issue.rawValue ?? (issue.code === 'ALLELE_REVIEW' ? origin?.raw : undefined);
  return {
    filename: row.sourceFilename || row.provenance?.sourceFilename,
    sheet: location?.sheet,
    row: location?.row ?? origin?.sourceRow,
    cell: issue.cell,
    rawValue: Array.isArray(raw) ? raw.join(', ') : typeof raw === 'string' ? raw : ''
  };
}

function formatImportIssueLocation(context, includeFile = false) {
  const position = context.cell || (context.row ? 'строка ' + context.row : '');
  if (!position && !includeFile) return '';
  return [includeFile && context.filename, context.sheet, position].filter(Boolean).join(' · ');
}

function rowIssues(row, serverIssues) {
  const issues = [...(row.sourceIssues || []), ...objectMetadataIssues(row, { requireAssignedNumber: true }), ...(serverIssues || [])];
  if (issues.length < 2) return issues;
  const seen = new Set();
  return issues.filter(issue => {
    const key = JSON.stringify([issue.code, issue.locus, issue.column, issue.cell, issue.message]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function collectWorkspaceImportIssues(rows, validation, rowCache) {
  const server = new Map(), globalIssues = [];
  for (const entry of validation?.errors || []) {
    if (!entry.draftRowId) { globalIssues.push(...(entry.issues || [])); continue; }
    server.set(entry.draftRowId, [...(server.get(entry.draftRowId) || []), ...(entry.issues || [])]);
  }
  const byRow = new Map(), groups = new Map(), existingRowIds = new Set();
  let rowCount = 0;
  for (const row of rows) {
    const id = rowId(row), serverIssues = server.get(id);
    // The editor replaces changed rows. Only reuse local checks by object
    // identity, never results of /validate or a previous duplicate check.
    let local = !serverIssues && rowCache?.get(row);
    if (!local) {
      const issues = rowIssues(row, serverIssues);
      const keys = issues.map(issue => JSON.stringify([issue.code, issue.locus, issue.column, groupedMessages.get(issue.code) ?? issue.message]));
      local = { issues, keys };
      if (!serverIssues) rowCache?.set(row, local);
    }
    const { issues, keys } = local;
    byRow.set(id, issues);
    if (!row.included || !issues.length) continue;
    rowCount++;
    // Only the server can identify an existing personal profile. Repeats
    // within the file (DUPLICATE_OBJECT) still need a user decision.
    if (serverIssues?.some(issue => issue.code === 'OBJECT_ALREADY_IN_WORKSPACE')) existingRowIds.add(id);
    for (let i = 0; i < issues.length; i++) {
      const issue = issues[i], key = keys[i];
      const message = groupedMessages.get(issue.code) ?? issue.message;
      if (!groups.has(key)) groups.set(key, { key, message, code: issue.code, locus: issue.locus, column: issue.column, rowIds: new Set(), examples: [] });
      const group = groups.get(key);
      if (group.rowIds.has(id)) continue;
      group.rowIds.add(id);
      if (group.examples.length < 3) {
        const { filename, sheet, row: sourceRow, cell } = getWorkspaceImportIssueContext(row, issue);
        group.examples.push({ id, objectNumber: issue.existingObjectNumber || row.objectNumber || row.fullName || 'Без номера', filename, sheet, row: sourceRow, cell });
      }
    }
  }
  return { byRow, rowCount, globalIssues, existingRowIds, groups: [...groups.values()].sort((a, b) => b.rowIds.size - a.rowIds.size) };
}

function deselectExistingObjects(rows, existingRowIds) {
  return rows.map(row => row.included && existingRowIds.has(rowId(row)) ? { ...row, included: false } : row);
}

module.exports = { collectWorkspaceImportIssues, deselectExistingObjects, getWorkspaceImportIssueContext, formatImportIssueLocation };
