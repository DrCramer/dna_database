const { informativeAlleles } = require('./alleleTokens');
const { LociTypeDetector } = require('./lociTypeDetector');

const detector = new LociTypeDetector();
const staffLocusKey = locus => detector.getCanonicalLocusName(locus) || locus;

// Для проверки сотрудников достаточно одной известной аллели. Это число
// доступных локусов образца, ещё не число совпадений с конкретным сотрудником.
function countUsableStaffLoci(strData, options, loci, parse = informativeAlleles) {
  if (!strData) return 0;
  const ignored = Array.isArray(options?.ignoredLoci) ? options.ignoredLoci : [];
  const usable = new Set();
  for (const locus of loci ?? Object.keys(strData)) {
    if (locus === 'gender' || ignored.includes(locus)) continue;
    if (parse(strData[locus]).length) usable.add(staffLocusKey(locus));
  }
  return usable.size;
}

module.exports = { countUsableStaffLoci, staffLocusKey };
