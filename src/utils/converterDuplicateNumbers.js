const { geneticObjectKey } = require('./profileImportFormat');
const { legacyConverterResult } = require('./converterSelection');

function groupDuplicateNumberSources(profiles, fileId) {
  const groups = new Map();
  for (const profile of profiles) {
    const number = geneticObjectKey(profile.objectNumber);
    if (!number) continue;
    for (const source of profile.sources) {
      if ((fileId && source.fileId !== fileId) || (source.sourceFormat && !source.geneMapper?.reportRow)) continue;
      if (!groups.has(number)) groups.set(number, []);
      groups.get(number).push({ profile, source });
    }
  }
  return [...groups.values()].filter(group => group.length > 1);
}

function duplicateNumberExportPlan(result, fileId) {
  const legacy = fileId ? null : legacyConverterResult(result);
  const matchesFile = source => source.fileId === fileId;
  const profiles = fileId ? result.profiles.filter(profile => profile.sources.some(matchesFile)) : legacy.profiles;
  // Only expand a profile when every source in this output can be represented.
  const expandable = profiles.filter(profile => profile.sources.filter(source => !fileId || matchesFile(source))
    .every(source => !source.sourceFormat || source.geneMapper?.reportRow));
  const groups = groupDuplicateNumberSources(expandable, fileId);
  const duplicateKeys = new Set(groups.flatMap(group => group.map(({ profile }) => profile.key)));
  const file = result.files.find(source => source.id === fileId && source.geneMapper);
  const issues = result.issues.filter(issue => !duplicateKeys.has(issue.profileKey) ||
    issue.code === 'ASSIGNED_NUMBER_CONFLICT');
  const ready = fileId
    ? Boolean(file && !issues.some(issue => issue.hard && issue.fileId === fileId && !issue.objectNumber && !issue.geneMapperSampleName))
    : legacyConverterResult({ ...result, issues }).canImport;
  return {
    groups, duplicateKeys, file,
    profiles: fileId ? profiles.filter(profile => profile.exportable || duplicateKeys.has(profile.key)) : profiles,
    ready: groups.length > 0 && ready
  };
}

module.exports = { groupDuplicateNumberSources, duplicateNumberExportPlan };
