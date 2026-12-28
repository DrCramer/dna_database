const { hasGenotype } = require('../../utils/objectImportV2');
const { informativeAlleles } = require('../../utils/alleleTokens');
const { prepareLocusData } = require('../../utils/exactLocusComparison');
const { countUsableStaffLoci } = require('../../utils/staffLoci');
const { staffSearchOptions } = require('../../utils/staffSearchOptions');

const defaultStaffMinimum = staffSearchOptions().minLociMatch;

// Eligibility describes available input, not a match with a particular candidate.
// The existing combined state is the publication proof used by PostgreSQL.
function searchEligibility(data, parameters = {}) {
  if (!hasGenotype(data)) return { state: 'NO_GENOTYPE', comparedLoci: 0 };
  const { comparisonAlgorithm, ignoredLoci = [], staffOptions } = parameters;
  const minimum = comparisonAlgorithm === 'duplicate_v5'
    ? parameters.duplicateSettings?.minLoci ?? 15 : parameters.minMatches ?? 15;
  const comparedLoci = Object.entries(data).filter(([locus, value]) => !ignoredLoci.includes(locus) &&
    (comparisonAlgorithm === 'contamination' ? informativeAlleles(value).length : prepareLocusData(value).exactComparable)).length;
  const staffLoci = countUsableStaffLoci(data, staffOptions);
  const duplicateState = comparedLoci >= minimum ? 'CHECKED' : 'INSUFFICIENT_DATA';
  const staffMinimum = staffOptions?.minLociMatch ?? defaultStaffMinimum;
  const staffState = staffLoci >= staffMinimum ? 'CHECKED' : 'INSUFFICIENT_DATA';
  if (duplicateState === 'CHECKED' && staffState === 'CHECKED') return { state: 'CHECKED', comparedLoci };
  return { state: 'INSUFFICIENT_DATA', duplicateState, staffState, comparedLoci, staffLoci,
    duplicateMinimum: minimum, staffMinimum };
}

// Keep the common case small and don't expose profile IDs or hashes in the matches view.
function compactSearchState({ state, duplicateState, staffState }) {
  return duplicateState && staffState ? { state, duplicateState, staffState } : { state };
}

// The SQL proof stores only the combined state. Recheck partial profiles only,
// using the parameters from the same revision as the proof.
function partialSearchStates(state, data, parameters) {
  if (state !== 'INSUFFICIENT_DATA' || !parameters) return;
  const { state: current, ...stages } = searchEligibility(data, parameters);
  if (current === state) return stages;
}

module.exports = { searchEligibility, compactSearchState, partialSearchStates };
