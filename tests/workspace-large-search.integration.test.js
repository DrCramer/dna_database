const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { syntheticProfiles } = require('../scripts/benchmark-task-search');

const url = process.env.WORKSPACE_TEST_DATABASE_URL;

test('Полный поиск обрабатывает 13 000 выбранных профилей в пределах личного массива', { skip: !url }, async t => {
  assert.match(new URL(url).pathname, /^\/dna_workspace_test(?:_|$)/);
  Object.assign(process.env, { DATABASE_URL: url, NODE_ENV: 'test', UNIFIED_WORKSPACE_ENABLED: 'true', JWT_SECRET: 'synthetic-large-workspace-search' });
  // Use the server's query budget for this large fixture.
  process.env.DB_STATEMENT_TIMEOUT ||= '45000';
  process.env.DB_QUERY_TIMEOUT ||= '45000';
  const interval = global.setInterval;
  global.setInterval = (...args) => interval(...args).unref();
  const { pool } = require('../src/config/database');
  const User = require('../src/models/User');
  const auth = require('../src/services/security/authService');
  const { WorkspaceApprovalService } = require('../src/services/workspace/workspaceApprovalService');
  const { MAX_SEARCH_PROFILES } = require('../src/services/workspace/workspaceSearchService');
  const express = require('express');
  const service = new WorkspaceApprovalService(pool);
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/workspace', require('../src/routes/workspace')(service));
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    global.setInterval = interval;
    await pool.end();
  });
  await new Promise(resolve => server.once('listening', resolve));
  await pool.query('INSERT INTO workspace_configuration(id,enabled) VALUES(true,true) ON CONFLICT(id) DO UPDATE SET enabled=true');
  const { rows: [{ id: org }] } = await pool.query('INSERT INTO organizations(name) VALUES($1) RETURNING id', ['SYN-' + randomUUID()]);
  async function createWorkspace() {
    const id = randomUUID();
    await pool.query("INSERT INTO users(id,username,password_hash,role,organization_id) VALUES($1,$2,'synthetic','user_analyst',$3)", [id, 'SYN-' + id, org]);
    const actor = await User.findById(id);
    return { actor, workspace: await service.workspace(actor) };
  }
  const own = await createWorkspace();
  const other = await createWorkspace();
  const token = auth.generateToken(own.actor);
  await auth.createSession(own.actor.id, token, '127.0.0.1', 'synthetic-large-workspace-search');
  const profiles = syntheticProfiles(13000).map(({ internal_number, str_data }) => ({ id: randomUUID(), internal_number, str_data }));
  const foreign = { ...profiles[0], id: randomUUID() };
  async function insertProfiles({ actor, workspace }, rows) {
    for (let offset = 0; offset < rows.length; offset += 1000) {
      await pool.query(`INSERT INTO dna_profiles(id,user_id,organization_id,workspace_id,year,internal_number,sample_name,str_data,import_format,expertise_type)
        SELECT p.id,$1,$2,$3,2026,p.internal_number,'SYN',p.str_data,'genetic','ug'
        FROM jsonb_to_recordset($4::jsonb) AS p(id uuid,internal_number text,str_data jsonb)`, [actor.id, org, workspace.id, JSON.stringify(rows.slice(offset, offset + 1000))]);
    }
  }
  await insertProfiles(own, profiles);
  await insertProfiles(other, [foreign]);
  const base = `http://127.0.0.1:${server.address().port}/api/workspace`;
  const authorization = { Authorization: `Bearer ${token}` };
  const call = (path, ids, headers) => fetch(base + path, {
    method: 'POST', headers: { ...authorization, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ ids })
  });
  const ids = profiles.map(profile => profile.id);
  const before = performance.now();
  const search = await call('/full-search/stream', ids, { 'X-Workspace-Search-View': 'matches-v1' });
  assert.equal(search.status, 200);
  const stream = await search.text();
  const frames = stream.trim().split('\n').map(line => JSON.parse(line));
  assert(frames.every(frame => ['progress', 'heartbeat', 'run', 'ready'].includes(frame.type)));
  const run = frames.find(frame => frame.type === 'run');
  assert(run?.id);
  assert.deepEqual(frames.at(-1), { type: 'ready', id: run.id });
  const stages = new Set(frames.filter(frame => frame.type === 'progress').map(frame => frame.progress.stage));
  assert.deepEqual([...stages], ['preparing', 'internal', 'colleagues', 'master', 'staff', 'saving', 'complete']);
  const saved = await fetch(base + '/searches/' + run.id + '?view=matches', { headers: authorization });
  assert.equal(saved.status, 200);
  const result = await saved.json();
  t.diagnostic(`Потоковый поиск 13 000 синтетических объектов: ${Math.round(performance.now() - before)} мс, поток ${Buffer.byteLength(stream)} байт`);
  assert.equal(result.id, run.id);
  assert.equal(result.state, 'complete');
  assert.equal(result.referenceCounts.workspace, profiles.length);
  assert.equal(result.profiles.length, profiles.length);
  assert(result.profiles.every(proof => proof.state === 'CHECKED' && Object.keys(proof).length === 1));
  assert.deepEqual(result.staff, []);
  assert(result.internal.results.every(group => !Object.hasOwn(group, 'exportMatches')));
  assert(result.internal.results.some(group => group.reference.id === ids[99] && group.matches.some(match => match.id === ids[100])));
  assert(!result.internal.results.some(group => group.matches.some(match => match.id === foreign.id)));
  const { rows: [{ count }] } = await pool.query("SELECT count(*)::int AS count FROM workspace_search_profiles WHERE search_run_id=$1 AND state='CHECKED'", [result.id]);
  assert.equal(count, profiles.length);

  const foreignSearch = await call('/full-search', [...ids.slice(0, -1), foreign.id]);
  assert.equal(foreignSearch.status, 403);
  const legacy = await call('/full-search', [ids[0].toUpperCase()]);
  assert.equal(legacy.status, 200);
  assert.deepEqual((await legacy.json()).profiles.map(proof => proof.profileId), [ids[0]]);
  const extraIds = Array.from({ length: MAX_SEARCH_PROFILES - ids.length + 1 }, () => randomUUID());
  const oversized = await call('/full-search/stream', [...ids, ...extraIds]);
  assert.equal(oversized.status, 400);
  const error = await oversized.json();
  assert.equal(error.code, 'SEARCH_SELECTION_LIMIT');
  assert.match(error.message, new RegExp(String(MAX_SEARCH_PROFILES)));
  assert.equal((await call('/profiles/export', ids)).status, 400);

  await t.test('Массовое удаление деактивирует весь выбор атомарно и соблюдает границы владельца', async t => {
    const { MAX_DELETE_PROFILES } = require('../src/services/workspace/workspaceService');
    const path = '/profiles/delete';
    const tooMany = await call(path, Array.from({ length: MAX_DELETE_PROFILES + 1 }, () => randomUUID()));
    assert.equal(tooMany.status, 400);
    assert.equal((await tooMany.json()).code, 'DELETE_SELECTION_LIMIT');
    assert.equal((await call(path, [...ids.slice(0, -1), foreign.id])).status, 403);
    const counts = async () => (await pool.query(`SELECT count(*)::int AS total,
      count(*) FILTER(WHERE is_active)::int AS active,
      count(*) FILTER(WHERE is_active=false AND deactivated_by=$2 AND deactivated_at IS NOT NULL)::int AS deactivated
      FROM dna_profiles WHERE workspace_id=$1`, [own.workspace.id, own.actor.id])).rows[0];
    assert.deepEqual(await counts(), { total: ids.length, active: ids.length, deactivated: 0 });
    const revision = (await service.workspace(own.actor)).analysis_revision;
    const start = performance.now();
    const deleted = await call(path, ids);
    assert.equal(deleted.status, 200, await deleted.clone().text());
    assert.deepEqual(await deleted.json(), { deleted: ids.length });
    t.diagnostic(`Деактивация ${ids.length} синтетических объектов: ${Math.round(performance.now() - start)} мс`);
    assert.deepEqual(await counts(), { total: ids.length, active: 0, deactivated: ids.length });
    assert(BigInt((await service.workspace(own.actor)).analysis_revision) > BigInt(revision));
    assert.equal((await pool.query('SELECT is_active FROM dna_profiles WHERE id=$1', [foreign.id])).rows[0].is_active, true);
  });
});
