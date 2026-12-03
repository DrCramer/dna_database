const { geneticObjectKey } = require('./profileImportFormat');

function groupDuplicateNumberSources(profiles) {
  const groups = new Map();
  for (const profile of profiles) {
    const number = geneticObjectKey(profile.objectNumber);
    if (!number) continue;
    for (const source of profile.sources) {
      if (source.sourceFormat && !source.geneMapper?.reportRow) continue;
      if (!groups.has(number)) groups.set(number, []);
      groups.get(number).push({ profile, source });
    }
  }
  return [...groups.values()].filter(group => group.length > 1);
}

module.exports = { groupDuplicateNumberSources };
