import React from 'react';

// Older archives only contain the overall publication proof. A partial proof
// alone cannot tell us which of the two checks lacked usable loci.
export function searchCoverage(profiles) {
  const summary = { duplicates: 0, staff: 0, empty: 0, unknown: 0 };
  for (const profile of profiles) {
    if (profile.state === 'NO_GENOTYPE') summary.empty++;
    else if (profile.state === 'CHECKED') {
      summary.duplicates++;
      summary.staff++;
    } else if (profile.duplicateState && profile.staffState) {
      if (profile.duplicateState === 'CHECKED') summary.duplicates++;
      if (profile.staffState === 'CHECKED') summary.staff++;
    } else summary.unknown++;
  }
  return summary;
}

export function ProfileSearchStatus({ row }) {
  if (!row.duplicateState || !row.staffState) {
    return <span className="workspace-badge" data-state="INSUFFICIENT_DATA">Недостаточно локусов</span>;
  }
  function stage(name, state, available, minimum) {
    const checked = state === 'CHECKED';
    const reason = checked ? 'Проверка выполнена' : `Пригодных локусов ${available}, требуется не менее ${minimum}`;
    return <div><span className="workspace-badge" data-state={state} title={reason}
      aria-label={`${name}. ${reason}`}>{name} · {checked ? 'проверено' : `${available} из ${minimum} локусов`}</span></div>;
  }
  return <>
    {stage('Дубли', row.duplicateState, row.comparedLoci, row.duplicateMinimum)}
    {stage('Контаминация', row.staffState, row.staffLoci, row.staffMinimum)}
  </>;
}
