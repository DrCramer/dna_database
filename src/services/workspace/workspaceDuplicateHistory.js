const { createHmac } = require('node:crypto');
const { alleleTokens } = require('../../utils/alleleTokens');
const { profileLoci } = require('../../utils/analysisLoci');
const { unseal } = require('./workspaceCrypto');
const { checkArchive, readStage, isChunked } = require('./workspaceSearchArchive');

const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const LOOKUP_BATCH_SIZE = 4000;
const historyKey = () => require('../../config/security').securityConfig.encryptionKey;

function stagePairs(stage, groups, options) {
  return collectDuplicatePairs({ [stage]: { results: groups } }, { ...options, stages: [stage] });
}

function collectDuplicatePairs(result, {
  includeMatches = true, key = historyKey(), into = { keys: new Map(), complete: true },
  stages = ['internal', 'master'], fingerprintCache
} = {}) {
  const { keys } = into;
  let complete = into.complete;
  const digest = (kind, value) => createHmac('sha256', key)
    .update('workspace-duplicates:v1:' + kind + ':')
    .update(JSON.stringify(value)).digest('hex');

  for (const stage of stages) {
    const groups = result[stage]?.results;
    if (!Array.isArray(groups)) { complete = false; continue; }
    // All appearances of a profile within one side of a stage use the same snapshot.
    const fingerprints = fingerprintCache || new Map();
    const fingerprint = (profile, side) => {
      if (typeof profile?.id !== 'string' || !profile.id) return null;
      const cacheKey = JSON.stringify([stage, side, profile.id, profile.year ?? null]);
      if (fingerprints.has(cacheKey)) return fingerprints.get(cacheKey);
      const genotype = Object.entries(profileLoci(profile))
        .map(([locus, alleles]) => [locus, alleleTokens(alleles).sort()])
        .filter(([, alleles]) => alleles.length)
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
      const value = genotype.length ? digest('profile', [profile.id, profile.year ?? null, genotype]) : null;
      if (fingerprints.size < 40000) fingerprints.set(cacheKey, value);
      return value;
    };
    for (const group of groups) {
      const reference = fingerprint(group.reference, 'reference');
      const matches = group.exportMatches || group.matches;
      if (!Array.isArray(matches)) { complete = false; continue; }
      const trackedMatches = new WeakSet();
      const track = match => {
        if (!match || typeof match !== 'object') { complete = false; return; }
        if (trackedMatches.has(match)) return;
        trackedMatches.add(match);
        const matched = fingerprint(match, 'candidate');
        if (!reference || !matched) { complete = false; return; }
        const pair = [reference, matched];
        if (stage === 'internal') pair.sort();
        const key = digest(stage, pair);
        if (!keys.has(key)) keys.set(key, []);
        if (includeMatches) keys.get(key).push(match);
      };
      matches.forEach(track);
      if (includeMatches && matches !== group.matches && Array.isArray(group.matches)) group.matches.forEach(track);
    }
  }
  into.complete = complete;
  return into;
}

const earlierRuns = `workspace_id=$1 AND owner_id=$2 AND organization_id=$3 AND algorithm_version=$4
  AND state='complete' AND encrypted_result IS NOT NULL
  AND (completed_at,id)<($5::timestamptz,$6::uuid)`;

// A first search with a complete pair index has no prior matches. Avoid
// hashing every profile a second time and querying history for every page.
async function archiveHistoryAnnotator(client, history, complete) {
  const { scope, completedAt, runId } = history;
  const { rows: [coverage] } = await client.query(`SELECT count(*) = 0 AS first_run,
    min(completed_at) FILTER (WHERE duplicate_history_complete IS DISTINCT FROM true) AS gap_at
    FROM public.workspace_search_runs WHERE ${earlierRuns}`, [...scope, completedAt, runId]);
  if (complete && coverage.first_run) {
    const label = { status: 'new', firstFoundAt: new Date(completedAt).toISOString() };
    return (stage, groups) => {
      for (const group of groups) for (const match of group.matches) match.duplicateHistory = label;
    };
  }
  const fingerprintCache = new Map();
  return (stage, groups) => annotateDuplicateHistory(client,
    stagePairs(stage, groups, { fingerprintCache }), history, coverage);
}

async function annotateDuplicateHistory(client, pairs, { scope, completedAt, runId }, coverage) {
  if (!pairs.keys.size) return;
  const params = [...scope, completedAt, runId];
  if (!coverage) {
    ({ rows: [coverage] } = await client.query(`SELECT min(completed_at) AS gap_at
      FROM public.workspace_search_runs WHERE ${earlierRuns} AND duplicate_history_complete IS DISTINCT FROM true`, params));
  }
  const gap = coverage.gap_at?.getTime();
  const keys = [...pairs.keys.keys()];
  for (let i = 0; i < keys.length; i += LOOKUP_BATCH_SIZE) {
    const batch = keys.slice(i, i + LOOKUP_BATCH_SIZE);
    const { rows } = await client.query(`WITH candidates AS MATERIALIZED (
      SELECT completed_at, duplicate_pair_keys FROM public.workspace_search_runs
      WHERE ${earlierRuns} AND duplicate_pair_keys && $7::text[]
    )
    SELECT observed.pair_key, min(candidates.completed_at) AS first_at
    FROM candidates CROSS JOIN LATERAL unnest(candidates.duplicate_pair_keys) observed(pair_key)
    JOIN unnest($7::text[]) wanted(pair_key) ON wanted.pair_key=observed.pair_key
    GROUP BY observed.pair_key`, [...params, batch]);
    const detections = new Map(rows.map(row => [row.pair_key, row.first_at]));
    for (const key of batch) {
      const first = detections.get(key);
      const history = first ? { status: 'known', firstFoundAt: gap == null || gap >= first.getTime() ? first.toISOString() : null }
        : gap == null ? { status: 'new', firstFoundAt: new Date(completedAt).toISOString() }
          : { status: 'unknown', firstFoundAt: null };
      for (const match of pairs.keys.get(key)) match.duplicateHistory = history;
    }
  }
}

// The original encrypted result stays untouched. Index one saved search at a time.
async function indexSavedDuplicateHistory(client, algorithmVersion, { canContinue = () => true } = {}) {
  let indexed = 0, incomplete = 0;
  while (canContinue()) {
    const { rows: [run] } = await client.query(`SELECT id,
        CASE WHEN octet_length(encrypted_result)<=$2 THEN encrypted_result END AS payload
      FROM public.workspace_search_runs
      WHERE state='complete' AND encrypted_result IS NOT NULL AND algorithm_version=$1 AND duplicate_pair_keys IS NULL
      ORDER BY completed_at,id LIMIT 1`, [algorithmVersion, MAX_ARCHIVE_BYTES]);
    if (!run) return { indexed, incomplete, paused: false };
    let history = { keys: new Map(), complete: false };
    if (run.payload) {
      try {
        const snapshot = unseal(run.payload);
        if (isChunked(snapshot)) {
          await checkArchive(client, run.id, snapshot);
          const collected = { keys: new Map(), complete: true };
          for (const stage of ['internal', 'master']) {
            for await (const rows of readStage(client, snapshot, stage)) {
              stagePairs(stage, rows, { includeMatches: false, into: collected });
            }
          }
          history = collected;
        } else history = collectDuplicatePairs(snapshot, { includeMatches: false });
      } catch (error) {
        // A DB error must remain retryable. Corrupt archives leave a coverage gap.
        if (error.code && error.code !== 'SEARCH_INCOMPLETE' && !error.code.startsWith('ERR_')) throw error;
      }
    }
    const { rowCount } = await client.query(`UPDATE public.workspace_search_runs
      SET duplicate_pair_keys=$1,duplicate_history_complete=$2
      WHERE id=$3 AND state='complete' AND encrypted_result IS NOT NULL AND duplicate_pair_keys IS NULL`,
    [[...history.keys.keys()], history.complete, run.id]);
    indexed += rowCount;
    if (!history.complete) incomplete += rowCount;
  }
  return { indexed, incomplete, paused: true };
}

module.exports = { collectDuplicatePairs, stagePairs, archiveHistoryAnnotator, annotateDuplicateHistory, indexSavedDuplicateHistory };
