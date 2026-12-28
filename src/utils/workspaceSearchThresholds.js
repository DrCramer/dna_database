// The standard/contamination count and the three v5 thresholds are independent.
function searchThresholds(parameters = {}) {
  const v5 = parameters?.duplicateSettings;
  return {
    comparisonAlgorithm: parameters?.comparisonAlgorithm || 'standard',
    minMatches: parameters?.minMatches ?? 15,
    duplicateSettings: {
      minLoci: v5?.minLoci ?? 15,
      minScore: v5?.minScore ?? 15,
      minPercentage: v5?.minPercentage ?? 80
    }
  };
}

function thresholdError(parameters) {
  const v5 = parameters.comparisonAlgorithm === 'duplicate_v5';
  const { minLoci, minScore, minPercentage } = parameters.duplicateSettings;
  const count = v5 ? minLoci : parameters.minMatches;
  if (!Number.isInteger(count) || count < 1 || count > 500) {
    return 'Укажите целое число локусов от 1 до 500.';
  }
  if (v5 && (!Number.isFinite(minScore) || minScore < 0)) return 'Укажите оценку не меньше 0.';
  if (v5 && (!Number.isFinite(minPercentage) || minPercentage < 0 || minPercentage > 100)) {
    return 'Укажите процент совпадения от 0 до 100.';
  }
  return '';
}

// Send only edited fields so a change of count cannot overwrite an administrator's weights.
function thresholdPatch(base, next) {
  const changes = {};
  if (next.comparisonAlgorithm !== base.comparisonAlgorithm) changes.comparisonAlgorithm = next.comparisonAlgorithm;
  if (next.comparisonAlgorithm === 'duplicate_v5') {
    const thresholds = Object.fromEntries(['minLoci', 'minScore', 'minPercentage']
      .filter(key => next.duplicateSettings[key] !== base.duplicateSettings[key])
      .map(key => [key, next.duplicateSettings[key]]));
    if (Object.keys(thresholds).length) changes.duplicateSettings = thresholds;
  } else if (next.minMatches !== base.minMatches) {
    changes.minMatches = next.minMatches;
  }
  return changes;
}

module.exports = { searchThresholds, thresholdError, thresholdPatch };
