import React from 'react';

export default function SearchThresholdFields({ parameters, onChange, onCommit, disabled }) {
  const v5 = parameters.comparisonAlgorithm === 'duplicate_v5';
  function field(key, label, min, max, step = 1) {
    return <label>{label}
      <input className="form-input" type="number" required min={min} max={max} step={step} disabled={disabled}
        value={v5 ? parameters.duplicateSettings[key] : parameters[key]}
        onChange={event => {
          const value = event.target.value === '' ? '' : event.target.valueAsNumber;
          onChange(v5
            ? { ...parameters, duplicateSettings: { ...parameters.duplicateSettings, [key]: value } }
            : { ...parameters, [key]: value });
        }}
        onBlur={onCommit && (() => onCommit(parameters))}
        onKeyDown={onCommit && (event => { if (event.key === 'Enter') event.currentTarget.blur(); })} />
    </label>;
  }
  if (v5) return <>
    {field('minLoci', 'Минимум сравнимых локусов', 1, 500)}
    {field('minScore', 'Минимальная оценка', 0, undefined, 'any')}
    {field('minPercentage', 'Минимальный процент совпадения', 0, 100, 'any')}
  </>;
  return field('minMatches', parameters.comparisonAlgorithm === 'standard'
    ? 'Минимум полностью совпавших локусов' : 'Минимум совпавших локусов', 1, 500);
}
