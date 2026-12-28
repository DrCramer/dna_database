const { compactSearchState } = require('./workspaceSearchEligibility');
const { seal, unseal } = require('./workspaceCrypto');
const { assertSearchMemory } = require('../infrastructure/memoryBudget');

const FORMAT = 'workspace-search-chunks-v1';
const STAGES = ['internal', 'colleagues', 'master', 'staff', 'profiles', 'staffProfiles'];
const isChunked = snapshot => snapshot?.archiveFormat === FORMAT;
const incomplete = () => Object.assign(new Error('Архив поиска неполный или повреждён. Выполните полный поиск заново.'), {
  status: 409, code: 'SEARCH_INCOMPLETE'
});

// A hard process exit skips the search catch block. Reclaim only incomplete
// staged data, never a published archive, a live night job or its checkpoints.
// Give manual searches considerably more than their ten-minute deadline.
async function pruneAbandonedArchives(client) {
  return client.query(`UPDATE workspace_search_runs r
    SET state='failed', error_code='SEARCH_UNCONFIRMED', completed_at=now()
    WHERE r.state='running' AND r.encrypted_result IS NULL AND r.started_at < now() - interval '1 hour'
      AND EXISTS (SELECT 1 FROM workspace_search_result_chunks c WHERE c.search_run_id=r.id)
      AND NOT EXISTS (SELECT 1 FROM workspace_search_jobs j
        WHERE j.search_run_id=r.id AND j.state='running' AND j.lease_until>now())`);
}

// Worker ranges finish out of order. Only the small, authenticated manifest
// needs to remember that order, so no worker waits for the slowest range.
function createArchiveWriter(pool, id, signal) {
  const ranges = Object.fromEntries(STAGES.map(stage => [stage, []]));
  const next = Object.fromEntries(STAGES.map(stage => [stage, 0]));
  async function write(stage, rows, workerIndex = 0) {
    for (let start = 0; start < rows.length; start += 128) {
      if (signal?.aborted) throw signal.reason;
      assertSearchMemory();
      const index = next[stage]++;
      const payload = seal({ id, stage, index, rows: rows.slice(start, start + 128) });
      // Serialize against cancellation/cleanup without holding a transaction
      // or a pool connection open during comparison.
      const { rowCount } = await pool.query(`INSERT INTO workspace_search_result_chunks
          (search_run_id,stage,chunk_index,encrypted_result)
        SELECT id,$2,$3,$4 FROM workspace_search_runs WHERE id=$1 AND state='running' FOR SHARE`,
      [id, stage, index, payload]);
      if (rowCount !== 1) throw incomplete();
      (ranges[stage][workerIndex] ||= []).push(index);
    }
  }
  function manifest(metadata) {
    const chunks = Object.fromEntries(STAGES.map(stage => [stage, ranges[stage].flat()]));
    return { ...metadata, id, archiveFormat: FORMAT, chunks };
  }
  return { write, manifest };
}

// Check for missing or unexpected pages before committing a run or sending
// any response bytes. The primary key guarantees distinct indices per stage.
async function checkArchive(client, id, snapshot) {
  if (snapshot.id !== id || !isChunked(snapshot)) throw incomplete();
  const { rows } = await client.query(`SELECT stage, count(*)::int AS n, max(chunk_index) AS last
    FROM workspace_search_result_chunks WHERE search_run_id=$1 GROUP BY stage`, [id]);
  const counts = new Map(rows.map(row => [row.stage, row]));
  for (const stage of STAGES) {
    const list = snapshot.chunks?.[stage];
    const count = counts.get(stage);
    if (!Array.isArray(list) || list.length !== (count?.n ?? 0) || (count && count.last !== count.n - 1) ||
        new Set(list).size !== list.length || list.some(i => !Number.isInteger(i) || i < 0 || i >= list.length)) throw incomplete();
  }
}

// Callers must authorize the parent run first. A page is bound to the exact
// run, stage and position inside its authenticated encrypted payload.
async function* readStage(client, snapshot, stage) {
  for (const index of snapshot.chunks[stage]) {
    const { rows: [part] } = await client.query(`SELECT encrypted_result FROM workspace_search_result_chunks
      WHERE search_run_id=$1 AND stage=$2 AND chunk_index=$3`, [snapshot.id, stage, index]);
    if (!part) throw incomplete();
    let data;
    try { data = unseal(part.encrypted_result); } catch { throw incomplete(); }
    if (data.id !== snapshot.id || data.index !== index || data.stage !== stage ||
        !Array.isArray(data.rows) || !data.rows.length) throw incomplete();
    yield data.rows;
  }
}

async function materializeArchive(client, snapshot, stages = STAGES) {
  const { archiveFormat, chunks, ...result } = snapshot;
  for (const stage of stages) {
    const items = ['internal', 'master', 'colleagues'].includes(stage) ? result[stage].results : result[stage];
    for await (const rows of readStage(client, snapshot, stage)) items.push(...rows);
  }
  return result;
}

// Keep the JSON contract of both UI views. Request backpressure limits the
// number of decrypted pages in flight even on a slow client connection.
async function* streamMatches(client, snapshot, metadata, annotate) {
  yield JSON.stringify(metadata).slice(0, -1);
  for (const stage of STAGES) {
    const nested = ['internal', 'master', 'colleagues'].includes(stage);
    yield `,"${stage}":${nested ? '{"results":' : ''}[`;
    let separator = '';
    for await (let rows of readStage(client, snapshot, stage)) {
      if (stage === 'internal' || stage === 'master') {
        rows = rows.map(({ reference, matches, exportMatches }) => ({ reference, matches: exportMatches || matches }));
        if (annotate) await annotate(stage, rows);
      } else if (stage === 'profiles') rows = rows.map(compactSearchState);
      else if (stage === 'staff') rows = rows.filter(group => group.matches.length);
      if (!rows.length) continue;
      yield separator + JSON.stringify(rows).slice(1, -1);
      separator = ',';
    }
    yield nested ? ']}' : ']';
  }
  yield '}';
}

module.exports = { pruneAbandonedArchives, createArchiveWriter, isChunked, checkArchive, readStage, materializeArchive, streamMatches };
