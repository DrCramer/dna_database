const test = require('node:test');
const assert = require('node:assert/strict');
const plan = require('../src/services/infrastructure/genotypeCleanupPlan');

test('Cleanup categories require an explicit, nonempty allowlisted selection', () => {
  for (const input of [undefined, [], ['users'], ['personal', 'personal'], 'personal', ['results', 'invalid']]) {
    assert.throws(() => plan.categories(input), { status: 400 });
  }
  assert.deepEqual(plan.categories(['results', 'personal']), ['personal', 'results']);
});

test('Results-only cleanup never changes genotype tables or probability snapshots', () => {
  const spec = plan.operations(['results']);
  assert.equal(spec.ops.some(op => ['dna_profiles', 'master_array_profiles', 'staff_profiles', 'workspace_import_drafts', 'probability_calculations'].includes(op.table)), false);
  assert.ok(spec.ops.some(op => op.table === 'workspace_search_runs' && op.action === 'reset'));
});

test('Every profile selection clears dependent results and detaches unselected copies', () => {
  const personal = plan.operations(['personal']);
  assert.equal(personal.ops.filter(op => op.action === 'unlink').length, 2);
  assert.ok(personal.ops.some(op => op.table === 'dna_profiles' && op.where === "COALESCE(profile_type,'user') IN ('user')"));
  for (const selection of [['personal'], ['master'], ['staff']]) {
    const spec = plan.operations(selection);
    assert.ok(spec.ops.some(op => op.table === 'match_results'));
    assert.ok(spec.ops.some(op => op.table === 'workspace_search_jobs'));
    assert.equal(spec.ops.some(op => op.table === 'probability_calculations'), false);
    assert.ok(spec.ops.every(op => !op.sql.includes('CASCADE') && !op.sql.includes('TRUNCATE')));
  }
});


test('User scope is explicit, validated and cannot include shared arrays', () => {
  const userId = 'a1111111-1111-4111-8111-111111111111';
  assert.deepEqual(plan.personalScope(null, ['personal']), {mode:'all'});
  assert.deepEqual(plan.personalScope({mode:'user',userId}, ['personal']), {mode:'user',userId});
  for (const scope of [{mode:'user'}, {mode:'user',userId:'invalid'}, {mode:'all',userId}, {mode:'unknown'}, {mode:'user',userId,extra:true}]) {
    assert.throws(() => plan.personalScope(scope, ['personal']), {status:400});
  }
  assert.throws(() => plan.personalScope({mode:'user',userId}, ['personal','master']), {status:400});
  assert.throws(() => plan.personalScope({mode:'user',userId}, ['results']), {status:400});
  const spec = plan.operations(['personal'], {id:userId,organization_id:'a2222222-2222-4222-8222-222222222222'});
  assert.ok(spec.ops.find(op => op.table === 'dna_profiles').where.includes('user_id=$1'));
  assert.ok(spec.ops.find(op => op.table === 'workspace_search_runs').where.includes('owner_id=$1'));
  assert.ok(spec.ops.find(op => op.table === 'task_results').where.includes('user_id=$1'));
  assert.ok(spec.ops.every(op => !op.sql.includes(userId)));
  assert.deepEqual(plan.parameters('SELECT $1', ['a','b']), ['a']);
  assert.deepEqual(plan.parameters('SELECT 1', ['a','b']), []);
});


test('Year scope accepts only an explicit integer for one employee and narrows dependent operations', () => {
  const userId='a1111111-1111-4111-8111-111111111111', target={id:userId,organization_id:'a2222222-2222-4222-8222-222222222222'};
  assert.deepEqual(plan.personalScope({mode:'user',userId,year:2026},['personal']),{mode:'user',userId,year:2026});
  for(const year of [null,'2026','2026 OR 1=1',1899,2101,2026.5,NaN]) assert.throws(()=>plan.personalScope({mode:'user',userId,year},['personal']),{status:400});
  assert.throws(()=>plan.personalScope({mode:'all',year:2026},['personal']),{status:400});
  assert.throws(()=>plan.operations(['personal'],null,2026),{status:400});
  const spec=plan.operations(['personal'],target,2026);
  assert.deepEqual(spec.values,[userId,target.organization_id,2026]);
  assert.ok(spec.ops.find(op=>op.table==='dna_profiles').where.includes('year=$3'));
  assert.ok(spec.ops.find(op=>op.table==='workspace_search_profiles').where.includes('profile_id IN'));
  assert.ok(spec.ops.every(op=>!['workspace_import_drafts','task_results','duplicate_group_comments'].includes(op.table)));
  assert.ok(!spec.ops.find(op=>op.table==='match_results').where.includes('analyzed_by=$1'));
  assert.deepEqual(plan.parameters('SELECT $1,$2,$3',spec.values),spec.values);
});

test('Search chunks follow the selected run scope and nothing explicitly deletes rollback records', () => {
  const target = { id: 'a1111111-1111-4111-8111-111111111111', organization_id: 'a2222222-2222-4222-8222-222222222222' };
  for (const spec of [plan.operations(['results']), plan.operations(['personal'], target), plan.operations(['personal'], target, 2026)]) {
    const index = spec.ops.findIndex(op => op.table === 'workspace_search_result_chunks');
    assert(index >= 0 && index < spec.ops.findIndex(op => op.table === 'workspace_search_runs'));
    assert.equal(spec.ops[index].action, 'delete');
    assert.equal(spec.ops[index].where, spec.runs ? `(search_run_id IN (${spec.runs})) AND (true)` : 'true');
    assert(!spec.ops.some(op => ['workspace_master_rollbacks', 'workspace_master_publication_versions'].includes(op.table)));
  }
});
