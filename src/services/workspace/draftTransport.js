const { getAssignedNumber } = require('../../utils/emergencyAssignedNumber');

// Keep the same unambiguous fallbacks as getWorkspaceImportIssueContext.
// TXT line numbers may also be needed for issues returned later by /validate.
function issueOrigins(row, location) {
  const origins = row.provenance?.alleleOrigins;
  if (!Array.isArray(origins) || !origins.length || (location?.row && !row.sourceIssues?.length)) return;
  const needsRaw = new Set((row.sourceIssues || [])
    .filter(issue => issue.code === 'ALLELE_REVIEW' && issue.rawValue == null)
    .map(issue => issue.locus));
  if (location?.row && !needsRaw.size) return;
  const unique = new Map();
  for (const entry of origins) {
    if (!entry?.locus || (location?.row && !needsRaw.has(entry.locus))) continue;
    unique.set(entry.locus, unique.has(entry.locus) ? null : entry);
  }
  const result = [];
  for (const entry of unique.values()) {
    if (!entry) continue;
    const { locus, raw, sourceRow } = entry;
    const origin = { locus };
    if (!location?.row && sourceRow != null) origin.sourceRow = sourceRow;
    if (needsRaw.has(locus) && raw != null) origin.raw = raw;
    if (origin.sourceRow != null || origin.raw != null) result.push(origin);
  }
  if (result.length) return result;
}

function compactRow(row) {
  const location = row.sourceLocation || row.provenance?.location;
  const classification = row.provenance?.classification;
  const alleleOrigins = issueOrigins(row, location);
  return {
    draftRowId: row.draftRowId,
    included: row.included,
    objectNumber: row.objectNumber,
    assignedNumber: getAssignedNumber(row),
    year: row.year,
    expertiseType: row.expertiseType,
    fullName: row.fullName,
    registrationNumber: row.registrationNumber,
    comment: row.comment,
    strData: row.strData,
    sourceFilename: row.sourceFilename || row.provenance?.sourceFilename,
    sourceLocation: location && { sheet: location.sheet, row: location.row },
    sourceIssues: row.sourceIssues,
    provenance: {
      ...(classification && { classification: { included: classification.included } }),
      ...(alleleOrigins && { alleleOrigins })
    }
  };
}

function compactDraft(draft, patches) {
  if (!patches) return { ...draft, rows: draft.rows.map(compactRow) };
  const ids = new Set(patches.map(patch => patch.draftRowId));
  return {
    id: draft.id,
    revision: draft.revision,
    changedRows: draft.rows.filter(row => ids.has(row.draftRowId)).map(compactRow)
  };
}

module.exports = { compactDraft };
