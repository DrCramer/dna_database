const {
  randomUUID
} = require('node:crypto');
const {
  WorkspaceService,
  MANUAL_SEARCH_TIMEOUT_MS,
  requireUser,
  objectFromDB,
  err
} = require('./workspaceService');
const {
  analysisHash,
  hash,
  hasGenotype
} = require('../../utils/objectImportV2');
const { searchEligibility, compactSearchState } = require('./workspaceSearchEligibility');
const {
  runProfileSearch, searchProfile
} = require('../profiles/searchWorkerExecutor');
const { runStaffSearch } = require('../contamination/staffSearchWorkerExecutor');
const { staffSearchOptions } = require('../../utils/staffSearchOptions');
const {
  decodeMasterRow
} = require('../converters/masterArrayExcelExportService');
const {
  seal,
  unseal
} = require('./workspaceCrypto');
const { createArchiveWriter, checkArchive, isChunked, materializeArchive, streamMatches } = require('./workspaceSearchArchive');
const { collectDuplicatePairs, annotateDuplicateHistory, stagePairs, archiveHistoryAnnotator } = require('./workspaceDuplicateHistory');
const { WORKSPACE_WRITE_ROLES } = require('../../utils/objectTypes');
const { assertSearchMemory, searchResultBudget, accountSearchResult } = require('../infrastructure/memoryBudget');
const ALGORITHM_VERSION = 'existing-task-comparison+staff-v5/workspace-3-certain-duplicates';
const MAX_SEARCH_PROFILES = 20000;
const searchSelectionLimitMessage = `Для одного поиска выберите не более ${MAX_SEARCH_PROFILES} объектов.`;
const profileUuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function visitResultProfiles(result, visit) {
  for (const stage of ['internal', 'master']) for (const group of result[stage]?.results || []) {
    if (group.reference) visit(group.reference, 'workspace');
    const scope = stage === 'master' ? 'master' : 'workspace';
    for (const matches of [group.matches, group.exportMatches]) {
      for (const match of matches || []) visit(match, scope);
    }
  }
  for (const group of result.staff || []) if (group.reference) visit(group.reference, 'workspace');
}

// Project a freshly decrypted snapshot for the results tabs, never the stored
// proof or the export. "matches" alone may contain only the first 100 hits.
function matchesView(result) {
  const stage = ({ results }) => ({
    results: results.map(({ reference, matches, exportMatches }) => ({
      reference, matches: exportMatches || matches
    }))
  });
  return {
    id: result.id, state: result.state, completedAt: result.completedAt,
    outdated: result.outdated,
    parameters: result.parameters, referenceCounts: result.referenceCounts,
    profiles: result.profiles.map(compactSearchState),
    internal: stage(result.internal), master: stage(result.master),
    colleagues: result.colleagues,
    staff: result.staff.filter(group => group.matches.length),
    staffProfiles: result.staffProfiles
  };
}

// For up to 100 matches the preview is already the complete export. Store
// it once. Existing archive consumers also accept matches without exportMatches.
function snapshotStage(stage) {
  return { ...stage, results: stage.results.map(group => {
    if (!group.exportMatches || group.matches.length !== group.exportMatches.length) return group;
    const { exportMatches, ...preview } = group;
    return preview;
  }) };
}

function decodeSearchMaster(row) {
  const profile = decodeMasterRow(row);
  return { ...searchProfile(profile), expertise_type: profile.expertise_type, full_name: profile.full_name };
}

function summarizeColleagueMatches(groups, sources, candidatesById) {
  return groups.map(group => {
    const source = sources.get(group.reference.id);
    return {
      reference: {
        id: source.id, internal_number: source.internal_number, year: source.year, expertise_type: source.expertise_type
      },
      matches: (group.exportMatches || group.matches).map(match => {
        const candidate = candidatesById.get(match.id);
        const matchedLoci = match.matchedLoci ?? Object.entries(match.details || {})
          .filter(([, detail]) => ['match', 'contamination', 'dropout'].includes(detail.status))
          .map(([locus]) => locus);
        // Peer comparisons expose identification and match evidence, not the underlying private genotype.
        return {
          ownerName: candidate.owner_name, internal_number: candidate.internal_number,
          year: candidate.year, expertise_type: candidate.expertise_type, matchedLoci
        };
      })
    };
  });
}
// Hash bounded pieces instead of building one giant string of every
// candidate and its alleles just to fingerprint a night checkpoint.
function snapshotHash(rows, project) {
  const parts = [];
  for (let i = 0; i < rows.length; i += 256) parts.push(hash(rows.slice(i, i + 256).map(project)));
  return hash(parts);
}

function effectiveSearchParameters(stored = {}, changes = {}, initialStaffOptions) {
  const parameters = {
    minMatches: 15,
    ignoredLoci: [],
    comparisonAlgorithm: 'standard',
    ...stored,
    ...changes
  };
  // Both the user and the administrator can edit one v5 threshold at a time.
  if (changes.duplicateSettings) {
    parameters.duplicateSettings = { ...stored?.duplicateSettings, ...changes.duplicateSettings };
  }
  parameters.staffOptions = staffSearchOptions(changes.staffOptions ?? stored?.staffOptions ?? initialStaffOptions);
  return parameters;
}

class WorkspaceSearchService extends WorkspaceService {
  async saveSearchParameters(client, workspace, parameters) {
    await client.query('UPDATE personal_workspaces SET analysis_parameters=$1,analysis_revision=analysis_revision+1 WHERE id=$2 AND analysis_parameters IS DISTINCT FROM $1::jsonb', [JSON.stringify(parameters), workspace.id]);
    return parameters;
  }

  async configureSearch(user, parameters, initialStaffOptions) {
    requireUser(user, true);
    return this.transaction(async client => {
      const workspace = await this.workspace(user, client, true);
      return this.saveSearchParameters(client, workspace, effectiveSearchParameters(workspace.analysis_parameters, parameters, initialStaffOptions));
    });
  }

  async manageUserSearchSettings(admin, userId, changes) {
    requireUser(admin);
    if (!['admin', 'system_administrator'].includes(admin.role)) throw err('Настройки доступны администратору организации.', 403);
    return this.transaction(async client => {
      const { rows: [target] } = await client.query(
        'SELECT id,organization_id,role,is_active FROM users WHERE id=$1 AND organization_id=$2 AND is_active=true FOR SHARE',
        [userId, admin.organization_id]
      );
      if (!target || !WORKSPACE_WRITE_ROLES.includes(target.role)) throw err('Пользователь недоступен для настройки поиска.', 404);
      if (!changes) {
        const { rows: [workspace] } = await client.query('SELECT analysis_parameters FROM personal_workspaces WHERE owner_id=$1 AND organization_id=$2', [target.id, target.organization_id]);
        return effectiveSearchParameters(workspace?.analysis_parameters);
      }
      const workspace = await this.workspace(target, client, true);
      return this.saveSearchParameters(client, workspace, effectiveSearchParameters(workspace.analysis_parameters, changes));
    });
  }
  async fullSearch(user, ids, parameters = {}, signal, onProgress, execution = {}) {
    const progressSink = onProgress;
    onProgress = progress => { try { progressSink?.(progress); } catch { /* Telemetry cannot invalidate a committed search. */ } };
    requireUser(user, true);
    if (!execution.allProfiles) {
      if (Array.isArray(ids) && ids.length > MAX_SEARCH_PROFILES) throw err(searchSelectionLimitMessage, 400, 'SEARCH_SELECTION_LIMIT');
      if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) {
        throw err('Выберите уникальные профили для поиска.');
      }
    }
    onProgress?.({ stage: 'preparing', status: 'running' });
    assertSearchMemory();
    if (!execution.readSavedParameters) await this.configureSearch(user, parameters, execution.initialStaffOptions);
    requireUser(user, true);
    const w = await this.workspace(user),
      id = randomUUID(),
      reader = await this.pool.connect();
    let run, profiles, working, colleagues, master, staff, staffLinks;
    try {
      await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const workspace = (await reader.query('SELECT * FROM personal_workspaces WHERE id=$1', [w.id])).rows[0];
      if (execution.readSavedParameters && !workspace.analysis_parameters?.staffOptions) {
        throw err('Сначала сохраните настройки поиска.', 409, 'SETTINGS_REQUIRED');
      }
      parameters = effectiveSearchParameters(workspace.analysis_parameters);
      // Reuse the comparison snapshot for the references and leave large import provenance in the DB.
      const scope = [w.id, user.id, user.organization_id];
      working = (await reader.query(`SELECT p.id,p.analysis_revision,p.internal_number,p.sample_name,p.import_number,p.year,
          p.str_data,p.expertise_type,p.full_name,p.task_id,selected.id IS NOT NULL AS selected
        FROM dna_profiles p LEFT JOIN (SELECT DISTINCT unnest($4::uuid[]) AS id) selected ON selected.id=p.id
        WHERE p.workspace_id=$1 AND p.user_id=$2 AND p.organization_id=$3 AND p.is_active=true`,
      [...scope, execution.allProfiles ? [] : ids])).rows;
      profiles = execution.allProfiles ? [...working] : working.filter(profile => profile.selected);
      if (!execution.allProfiles && profiles.length !== ids.length) throw err('Один из профилей недоступен.', 403);
      if (!profiles.length) throw err('Нет активных объектов.', 409, 'NO_PROFILES');
      profiles.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      colleagues = (await reader.query(`SELECT p.id,p.internal_number,p.year,p.expertise_type,p.str_data,
          COALESCE(NULLIF(u.display_name,''),u.username) AS owner_name
        FROM personal_workspaces w
        JOIN users u ON u.id=w.owner_id AND u.organization_id=w.organization_id AND u.is_active=true
        JOIN dna_profiles p ON p.workspace_id=w.id AND p.user_id=w.owner_id AND p.organization_id=w.organization_id
        WHERE w.organization_id=$1 AND w.owner_id<>$2 AND u.role::text=ANY($3::text[])
          AND p.is_active=true AND p.profile_type='user' AND p.expertise_type IN ('chs','ug','gr')
        ORDER BY p.id`, [user.organization_id, user.id, WORKSPACE_WRITE_ROLES])).rows
        .filter(profile => hasGenotype(profile.str_data));
      const refs = (await reader.query('SELECT * FROM workspace_reference_versions WHERE organization_id=$1', [user.organization_id])).rows[0];
      const masterColumns = 'p.id,p.internal_number,p.sample_name,p.import_number,p.year,p.expertise_type,p.str_data,p.str_data_encrypted,p.sample_name_encrypted';
      master = (await reader.query(`SELECT ${masterColumns},jsonb_build_object('panelLociOrder',p.metadata->'panelLociOrder') AS metadata,p.metadata_encrypted
        FROM master_array_profiles p JOIN master_arrays ma ON ma.id=p.master_array_id
        WHERE p.organization_id=$1 AND p.is_active=true AND ma.is_active=true`, [user.organization_id])).rows.map(decodeSearchMaster);
      const legacyMasters = (await reader.query(`SELECT ${masterColumns},p.full_name,p.task_id FROM dna_profiles p
        WHERE p.organization_id=$1 AND p.is_active=true AND p.profile_type='master'`, [user.organization_id])).rows.map(decodeSearchMaster);
      master.push(...legacyMasters);
      staff = (await reader.query(`SELECT id,staff_id,full_name,registration_number,year,str_data,source_workspace_profile_id
        FROM staff_profiles WHERE organization_id=$1 AND is_active=true ORDER BY full_name,id`, [user.organization_id])).rows;
      // Only the exact current published revision can exclude a self-reference.
      // Read all links once, in the same scoped snapshot as the reference arrays.
      staffLinks = (await reader.query(`SELECT pub.workspace_profile_id,pub.published_id
        FROM workspace_publications pub
        JOIN staff_profiles target ON target.id=pub.published_id
        JOIN dna_profiles source ON source.id=pub.workspace_profile_id
        WHERE source.id=ANY($1::uuid[]) AND source.workspace_id=$2 AND source.user_id=$3
          AND source.organization_id=$4 AND pub.organization_id=$4 AND target.organization_id=$4
          AND pub.analysis_revision=source.analysis_revision AND pub.destination='staff'
          AND target.source_workspace_profile_id=source.id AND target.str_data=source.str_data
          AND target.year=source.year AND target.registration_number IS NOT DISTINCT FROM source.internal_number`,
      [profiles.map(profile => profile.id), w.id, user.id, user.organization_id])).rows;
      run = {
        id,
        workspace_id: w.id,
        workspace_revision: workspace.analysis_revision,
        master_revision: refs.master_revision,
        staff_revision: refs.staff_revision
      };
      await reader.query('COMMIT');
    } catch (e) {
      await reader.query('ROLLBACK');
      throw e;
    } finally {
      reader.release();
    }
    await this.pool.query(`INSERT INTO workspace_search_runs(id,workspace_id,owner_id,organization_id,algorithm_version,state,parameters,workspace_revision,master_revision,staff_revision)
   VALUES($1,$2,$3,$4,$5,'running',$6,$7,$8,$9)`, [id, w.id, user.id, user.organization_id, ALGORITHM_VERSION, JSON.stringify(parameters), run.workspace_revision, run.master_revision, run.staff_revision]);
    try {
      if(execution.readSavedParameters)await this.pool.query("UPDATE workspace_search_runs SET origin='night' WHERE id=$1",[id]);
      const hashes = new Map(profiles.map(profile => [profile.id, analysisHash(objectFromDB(profile))]));
      await execution.prepare?.({run,parameters,algorithmVersion:ALGORITHM_VERSION,profiles:profiles.map(p=>[p.id,p.analysis_revision,hashes.get(p.id)]),snapshot:hash({
        working:snapshotHash(working, searchProfile), master:snapshotHash(master, searchProfile),
        staff:snapshotHash(staff, p=>({...searchProfile(p),full_name:p.full_name,staff_id:p.staff_id,registration_number:p.registration_number})),staffLinks
      })});
      await execution.created?.(id);
      await this.pool.query(`INSERT INTO workspace_search_profiles(search_run_id,profile_id,analysis_revision,analysis_hash,state,stages)
        SELECT $1,p.id,p.revision,p.hash,'PENDING','{}'::jsonb
        FROM jsonb_to_recordset($2::jsonb) AS p(id uuid,revision bigint,hash text)`,
      [id, JSON.stringify(profiles.map(profile => ({ id: profile.id, revision: profile.analysis_revision, hash: hashes.get(profile.id) })))]);
      if (signal?.aborted) throw err('Поиск отменён.', 409, 'CANCELLED');
      const eligible = profiles.filter(p => hasGenotype(p.str_data));
      const resultBudget = searchResultBudget();
      const input = {
        resultBudget,
        referenceProfiles: eligible,
        minMatches: parameters.minMatches ?? 15,
        ignoredLoci: parameters.ignoredLoci || [],
        comparisonAlgorithm: parameters.comparisonAlgorithm || 'standard',
        useV5Algorithm: true,
        duplicateSettings: parameters.duplicateSettings || {}
      };
      const stageProgress = stage => progressSink ? progress => onProgress({ stage, ...progress }) : undefined;
      const archive = execution.returnIdOnly ? createArchiveWriter(this.pool, id, signal) : null;
      const pairs = { keys: new Map(), complete: true };
      const sourceById = new Map(profiles.map(profile => [profile.id, profile]));
      const referenceCounts = { colleagues: colleagues.length, master: master.length, staff: staff.length, workspace: working.length };
      const matchedStaff = new Set();
      const exclusions = new Map();
      for (const link of staffLinks) {
        if (!exclusions.has(link.workspace_profile_id)) exclusions.set(link.workspace_profile_id, []);
        exclusions.get(link.workspace_profile_id).push(link.published_id);
      }

      // Streaming searches retain only history keys and proof data. Legacy
      // callers requesting the result inline still get the original object.
      const runStage = async (stage, candidates) => {
        onProgress({ stage, status: 'running', completed: 0, total: eligible.length, unit: 'objects' });
        const fingerprintCache = new Map();
        const byId = stage !== 'staff' && new Map(candidates.map(p => [p.id, p]));
        const enrich = (profile, source) => {
          profile.expertise_type = source?.expertise_type ?? null;
          if (profile.expertise_type === 'staff' && !source.internal_number) profile.full_name = source.full_name;
        };
        const prepare = groups => {
          if (stage === 'colleagues') return summarizeColleagueMatches(groups, sourceById, byId);
          if (stage === 'staff') {
            for (const group of groups) {
              // Preserve the main analyze-task route's fallback for a zero threshold.
              group.matches = group.matches.filter(match => match.finalScore >= (parameters.staffOptions.threshold || 5.5));
              if (!group.matches.length) continue;
              for (const match of group.matches) matchedStaff.add(match.staffId);
              const p = sourceById.get(group.profileId);
              group.reference = { id: p.id, internal_number: p.internal_number, year: p.year, str_data: p.str_data };
              enrich(group.reference, p);
              accountSearchResult(resultBudget, group.reference);
            }
            return groups;
          }
          for (const group of groups) {
            const source = sourceById.get(group.reference.id);
            group.reference.str_data = source.str_data;
            enrich(group.reference, source);
            accountSearchResult(resultBudget, group.reference);
            // After a checkpoint round trip preview and full matches no longer alias.
            for (const matches of [group.matches, group.exportMatches]) {
              for (const match of matches || []) enrich(match, byId.get(match.id));
            }
          }
          if (archive) {
            stagePairs(stage, groups, { includeMatches: false, into: pairs, fingerprintCache });
            return snapshotStage({ results: groups }).results;
          }
          return groups;
        };
        const options = { signal, onProgress: stageProgress(stage) };
        if (archive) options.onPart = (part, workerIndex) => archive.write(stage, prepare(part.results), workerIndex);
        let part;
        if (stage === 'colleagues' && (!eligible.length || !candidates.length)) return { results: [] };
        if (stage === 'staff') {
          part = await (execution.staff || runStaffSearch)({ referenceProfiles: eligible, staffProfiles: candidates, resultBudget,
            excludedStaffIds: [...exclusions], options: parameters.staffOptions }, options);
        } else {
          const stageInput = { ...input, compareProfiles: candidates, searchMode: stage === 'master' ? 'workspace_master' : 'task' };
          part = execution.profiles ? await execution.profiles(stage, stageInput, options) : await runProfileSearch(stageInput, options);
        }
        if (!archive) part.results = prepare(part.results);
        else if (part.results.length) {
          await options.onPart(part);
          part.results = [];
        }
        return part;
      };

      const internal = await runStage('internal', working);
      working = null;
      const peerGroups = (await runStage('colleagues', colleagues)).results;
      colleagues = null;
      const shared = await runStage('master', master.filter(profile => hasGenotype(profile.str_data)));
      master = null;
      const staffResult = await runStage('staff', staff);
      const proofs = profiles.map(p => ({
        profileId: p.id,
        analysisRevision: p.analysis_revision,
        hash: hashes.get(p.id),
        ...searchEligibility(p.str_data, parameters)
      }));
      const staffProfiles = staff.filter(profile => matchedStaff.has(profile.id)).map(p => ({
        id: p.id, internal_number: p.registration_number || (p.source_workspace_profile_id ? '' : p.staff_id),
        full_name: p.full_name, year: p.year, str_data: p.str_data
      }));
      if (archive) {
        await archive.write('staffProfiles', staffProfiles);
        await archive.write('profiles', proofs);
      }
      const result = {
        id,
        algorithmVersion: ALGORITHM_VERSION,
        parameters,
        internal,
        colleagues: { results: peerGroups },
        master: shared,
        staff: staffResult.results,
        staffProfiles: archive ? [] : staffProfiles,
        staffExecution: { mode: staffResult.mode, workerCount: staffResult.workerCount, comparisons: staffResult.comparisons },
        profiles: archive ? [] : proofs,
        referenceCounts
      };
      assertSearchMemory();
      if (!archive) collectDuplicatePairs(result, { into: pairs });
      const snapshot = archive ? archive.manifest(result) : { ...result, internal: snapshotStage(internal), master: snapshotStage(shared) };
      const historyScope = [w.id, user.id, user.organization_id, ALGORITHM_VERSION];
      onProgress?.({ stage: 'saving', status: 'running' });
      await this.transaction(async c => {
        const current = await this.workspace(user, c, true);
        const refs = (await c.query('SELECT * FROM workspace_reference_versions WHERE organization_id=$1 FOR UPDATE', [user.organization_id])).rows[0];
        if (current.analysis_revision !== run.workspace_revision || refs.master_revision !== run.master_revision || refs.staff_revision !== run.staff_revision) throw err('Данные изменились во время поиска. Повторите полный поиск.', 409, 'SEARCH_STALE');
        if (signal?.aborted) throw err('Поиск отменён.', 409, 'CANCELLED');
        await execution.beforeCommit?.(c);
        if (archive) await checkArchive(c, id, snapshot);
        const finalProofs = proofs.map(proof => ({ profile_id: proof.profileId, revision: proof.analysisRevision, hash: proof.hash, state: proof.state, stages: proof.state === 'CHECKED' ? {
          internal: true,
          master: true,
          staff: true
        } : {
          internal: false,
          master: false,
          staff: false
        } }));
        await c.query(`INSERT INTO workspace_search_profiles(search_run_id,profile_id,analysis_revision,analysis_hash,state,stages)
          SELECT $1,p.profile_id,p.revision,p.hash,p.state,p.stages
          FROM jsonb_to_recordset($2::jsonb) AS p(profile_id uuid,revision bigint,hash text,state text,stages jsonb)
          ON CONFLICT(search_run_id,profile_id) DO UPDATE SET state=EXCLUDED.state,stages=EXCLUDED.stages`, [id, JSON.stringify(finalProofs)]);
        const { rows: [saved] } = await c.query(`UPDATE workspace_search_runs
          SET state='complete',completed_at=clock_timestamp(),encrypted_result=$1,duplicate_pair_keys=$2,duplicate_history_complete=$3
          WHERE id=$4 AND state='running' RETURNING completed_at::text AS completed_at`,
        [seal(snapshot), [...pairs.keys.keys()], pairs.complete, id]);
        if (!saved) throw err('Поиск остановлен до сохранения результата.', 409, 'SEARCH_INCOMPLETE');
        if (!execution.returnIdOnly) await annotateDuplicateHistory(c, pairs, { scope: historyScope, completedAt: saved.completed_at, runId: id });
        await execution.complete?.(c,id);
      });
      onProgress?.({ stage: 'complete', status: 'running' });
      return execution.returnIdOnly ? { id } : result;
    } catch (e) {
      await this.pool.query("UPDATE workspace_search_runs SET state=$1,error_code=$2,completed_at=now() WHERE id=$3 AND state='running'", [signal?.aborted ? 'cancelled' : 'failed', e.code || 'SEARCH_FAILED', id]);
      throw e;
    }
  }
  async restoreResultTypes(result, run, user) {
    const missing = { workspace: new Map(), master: new Map() };
    visitResultProfiles(result, (profile, scope) => {
      if (Object.hasOwn(profile, 'expertise_type') || Object.hasOwn(profile, 'expertiseType') || !profileUuid.test(profile.id)) return;
      const targets = missing[scope];
      if (!targets.has(profile.id)) targets.set(profile.id, []);
      targets.get(profile.id).push(profile);
    });
    if (!missing.workspace.size && !missing.master.size) return;

    // Older runs have no type in their encrypted snapshot. Read it only while
    // the relevant array is at the same revision and the profile is in scope.
    const { rows } = await this.pool.query(`SELECT 'workspace' AS scope, p.id, p.expertise_type
      FROM dna_profiles p JOIN personal_workspaces w ON w.id=p.workspace_id
      WHERE w.id=$1 AND w.owner_id=$2 AND w.organization_id=$3 AND w.analysis_revision=$4
        AND p.user_id=$2 AND p.organization_id=$3 AND p.is_active=true AND p.id=ANY($6::uuid[])
      UNION ALL
      SELECT 'master', p.id, p.expertise_type
      FROM master_array_profiles p JOIN master_arrays a ON a.id=p.master_array_id
      JOIN workspace_reference_versions v ON v.organization_id=p.organization_id
      WHERE p.organization_id=$3 AND p.is_active=true AND a.is_active=true AND v.master_revision=$5 AND p.id=ANY($7::uuid[])
      UNION ALL
      SELECT 'master', p.id, p.expertise_type
      FROM dna_profiles p JOIN workspace_reference_versions v ON v.organization_id=p.organization_id
      WHERE p.organization_id=$3 AND p.profile_type='master' AND p.is_active=true AND v.master_revision=$5 AND p.id=ANY($7::uuid[])`,
    [run.workspace_id, user.id, user.organization_id, run.workspace_revision, run.master_revision, [...missing.workspace.keys()], [...missing.master.keys()]]);
    for (const row of rows) for (const profile of missing[row.scope].get(row.id) || []) profile.expertise_type = row.expertise_type;
  }
  async search(user, id, { duplicateHistory = false, matchesOnly = false, archiveView = false, streamView = false, stages } = {}) {
    requireUser(user, matchesOnly);
    const {
      rows
    } = await this.pool.query(`SELECT id, workspace_id, workspace_revision, master_revision, state, error_code, encrypted_result, algorithm_version, duplicate_history_complete,
      completed_at::text AS completed_at,started_at < now() - interval '${MANUAL_SEARCH_TIMEOUT_MS} milliseconds' AS past_deadline,
      NOT $4::boolean OR EXISTS (
        SELECT 1 FROM personal_workspaces w JOIN workspace_reference_versions v ON v.organization_id=w.organization_id
        WHERE w.id=r.workspace_id AND w.owner_id=$2 AND w.organization_id=$3
          AND w.analysis_revision=r.workspace_revision AND v.master_revision=r.master_revision AND v.staff_revision=r.staff_revision
      ) AS current_snapshot
      FROM workspace_search_runs r WHERE id=$1 AND owner_id=$2 AND organization_id=$3`, [id, user.id, user.organization_id, matchesOnly]);
    if (!rows.length) throw err('Поиск недоступен.', 404);
    const run = rows[0];
    if (matchesOnly || archiveView) {
      if (matchesOnly && run.state === 'running' && run.past_deadline) {
        throw err('За 10 минут сервер не подтвердил завершение поиска. Результат не сохранён. Повторите полный поиск.', 409, 'SEARCH_UNCONFIRMED');
      }
      if (run.state !== 'complete') return { id: run.id, state: run.state, errorCode: run.error_code };
      if (matchesOnly && (!run.current_snapshot || run.algorithm_version !== ALGORITHM_VERSION)) {
        throw err('После проверки изменились данные или настройки. Выполните полный поиск заново.', 409, 'SEARCH_STALE');
      }
      if (!run.encrypted_result || !run.completed_at) throw err('Результат поиска не сохранён. Повторите поиск.', 409, 'SEARCH_INCOMPLETE');
    }
    const metadata = { id: run.id, state: run.state, completedAt: run.completed_at, outdated: run.algorithm_version !== ALGORITHM_VERSION };
    const history = {
      scope: [run.workspace_id, user.id, user.organization_id, run.algorithm_version],
      completedAt: run.completed_at, runId: run.id
    };
    let snapshot = run.encrypted_result && run.state === 'complete' ? unseal(run.encrypted_result) : {};
    if (isChunked(snapshot)) {
      await checkArchive(this.pool, run.id, snapshot);
      if (streamView && (matchesOnly || archiveView)) {
        const annotate = duplicateHistory && !metadata.outdated
          ? await archiveHistoryAnnotator(this.pool, history, run.duplicate_history_complete)
          : undefined;
        return streamMatches(this.pool, snapshot, {
          ...metadata, parameters: snapshot.parameters, referenceCounts: snapshot.referenceCounts
        }, annotate);
      }
      snapshot = await materializeArchive(this.pool, snapshot, stages);
    }
    let result = { ...snapshot, ...metadata, errorCode: run.error_code };
    if (matchesOnly || archiveView) result = matchesView(result);
    else for (const stage of [result.internal, result.master]) for (const group of stage?.results || []) {
      if (!group.exportMatches && group.matches?.length === group.matchCount) group.exportMatches = group.matches;
    }
    if (run.state === 'complete' && run.encrypted_result) await this.restoreResultTypes(result, run, user);
    if (duplicateHistory && !result.outdated && run.state === 'complete' && run.encrypted_result && run.completed_at) {
      await annotateDuplicateHistory(this.pool, collectDuplicatePairs(result), history);
    }
    return result;
  }
  async publicationPreview(user, ids) {
    requireUser(user);
    const w = await this.workspace(user),
      profiles = await this.ownProfiles(this.pool, user, w, ids),
      conflicts = [];
    for (const p of profiles) {
      const destination = p.expertise_type === 'staff' ? 'staff' : 'master';
      const targets = destination === 'staff' ? await this.pool.query('SELECT id FROM staff_profiles WHERE organization_id=$1 AND year=$2 AND lower(registration_number)=lower($3) AND is_active=true', [user.organization_id, p.year, p.internal_number]) : await this.pool.query('SELECT id FROM master_array_profiles WHERE organization_id=$1 AND year=$2 AND expertise_type=$3 AND lower(btrim(internal_number))=lower(btrim($4)) AND is_active=true', [user.organization_id, p.year, p.expertise_type, p.internal_number]);
      const linked = (await this.pool.query(`SELECT pub.published_id FROM workspace_publications pub WHERE pub.workspace_profile_id=$1 AND ((pub.destination='master' AND EXISTS(SELECT 1 FROM master_array_profiles target WHERE target.id=pub.published_id AND target.source_workspace_profile_id=$1 AND target.is_active=true)) OR (pub.destination='staff' AND EXISTS(SELECT 1 FROM staff_profiles target WHERE target.id=pub.published_id AND target.source_workspace_profile_id=$1 AND target.is_active=true))) ORDER BY created_at DESC LIMIT 1`, [p.id])).rows[0]?.published_id;
      for (const target of targets.rows) if (target.id !== linked) conflicts.push({
        profileId: p.id,
        objectNumber: p.internal_number,
        year: p.year,
        expertiseType: p.expertise_type,
        destination,
        publishedId: target.id
      });
    }
    return {
      conflicts
    };
  }
  async publish(user, ids, searchRunId, existingTargets = {}) {
    requireUser(user, true);
    if (!['admin', 'system_administrator', 'department_head'].includes(user.role)) throw err('Нет права публикации в общий массив.', 403);
    return this.transaction(async c => {
      const w = await this.workspace(user, c, true),
        profiles = await this.ownProfiles(c, user, w, ids, true);
      if (profiles.some(p => p.expertise_type !== 'staff')) throw err('Для мастер-массива требуется отправка заявки и подтверждение другого пользователя.', 409, 'MASTER_APPROVAL_REQUIRED');
      const refs = (await c.query('SELECT * FROM workspace_reference_versions WHERE organization_id=$1 FOR UPDATE', [user.organization_id])).rows[0];
      const history = (await c.query("SELECT pub.* FROM workspace_publications pub WHERE pub.workspace_profile_id=ANY($1::uuid[]) AND ((pub.destination='master' AND EXISTS(SELECT 1 FROM master_array_profiles target WHERE target.id=pub.published_id AND target.source_workspace_profile_id=pub.workspace_profile_id AND target.is_active=true)) OR (pub.destination='staff' AND EXISTS(SELECT 1 FROM staff_profiles target WHERE target.id=pub.published_id AND target.source_workspace_profile_id=pub.workspace_profile_id AND target.is_active=true))) ORDER BY pub.created_at DESC", [ids])).rows;
      const existing = [...new Map(history.map(pub => [pub.workspace_profile_id + ':' + pub.analysis_revision, pub]).reverse()).values()];
      const pending = profiles.filter(p => !existing.some(pub => pub.workspace_profile_id === p.id && pub.analysis_revision === p.analysis_revision));
      for (const p of profiles) {
        if (p.expertise_type === 'staff' && !['admin', 'system_administrator'].includes(user.role)) throw err('Массив сотрудников изменяет только администратор.', 403);
        const linked = existing.find(pub => pub.workspace_profile_id === p.id && pub.analysis_revision === p.analysis_revision);
        if (linked) {
          if (linked.destination === 'staff') await c.query('UPDATE staff_profiles SET full_name=$1,comment=$2 WHERE id=$3 AND organization_id=$4', [p.full_name, p.comment, linked.published_id, user.organization_id]);else await c.query('UPDATE master_array_profiles SET comment=$1 WHERE id=$2 AND organization_id=$3', [p.comment, linked.published_id, user.organization_id]);
        }
      }
      if (!pending.length) return {
        published: existing.filter(pub => profiles.some(p => p.id === pub.workspace_profile_id && p.analysis_revision === pub.analysis_revision)),
        replayed: true
      };
      const run = (await c.query("SELECT id,algorithm_version,workspace_revision,master_revision,staff_revision FROM workspace_search_runs WHERE id=$1 AND workspace_id=$2 AND owner_id=$3 AND organization_id=$4 AND state='complete'", [searchRunId, w.id, user.id, user.organization_id])).rows[0];
      if (!run || run.algorithm_version !== ALGORITHM_VERSION || run.workspace_revision !== w.analysis_revision || run.master_revision !== refs.master_revision || run.staff_revision !== refs.staff_revision) throw err('Нужен актуальный полный поиск выбранных объектов.', 409, 'FULL_SEARCH_REQUIRED');
      const proofs = (await c.query('SELECT * FROM workspace_search_profiles WHERE search_run_id=$1', [run.id])).rows;
      for (const p of pending) {
        const proof = proofs.find(x => x.profile_id === p.id);
        if (!proof || proof.state !== 'CHECKED' || proof.analysis_revision !== p.analysis_revision || proof.analysis_hash !== analysisHash(objectFromDB(p))) throw err('Не все выбранные профили проверены для текущей версии.', 409, 'FULL_SEARCH_REQUIRED');
        if (validateMetadata(p).length) throw err('Некорректные метаданные публикации.');
        if (p.expertise_type === 'staff' && !['admin', 'system_administrator'].includes(user.role)) throw err('Массив сотрудников изменяет только администратор.', 403);
      }
      const published = [];
      for (const p of pending) {
        const prior = existing.find(pub => pub.workspace_profile_id === p.id),
          destination = p.expertise_type === 'staff' ? 'staff' : 'master',
          target = existingTargets[p.id] || (prior?.destination === destination ? prior.published_id : randomUUID()),
          publication = randomUUID();
        if (prior && prior.destination !== destination) throw err('Изменено назначение опубликованного объекта. Сначала требуется явное решение по прежней опубликованной записи.', 409, 'PUBLICATION_DESTINATION_CONFLICT');
        // Resolve all business conflicts explicitly; different owners never create a second shared identity.
        const conflict = destination === 'staff' ? await c.query('SELECT id FROM staff_profiles WHERE organization_id=$1 AND year=$2 AND lower(registration_number)=lower($3) AND is_active=true AND id<>$4', [user.organization_id, p.year, p.internal_number, target]) : await c.query('SELECT id FROM master_array_profiles WHERE organization_id=$1 AND year=$2 AND expertise_type=$3 AND lower(btrim(internal_number))=lower(btrim($4)) AND is_active=true AND id<>$5', [user.organization_id, p.year, p.expertise_type, p.internal_number, target]);
        if (conflict.rows.length) throw err('В общем массиве уже есть объект с таким типом, годом и номером. Требуется явное сопоставление.', 409, 'BUSINESS_CONFLICT');
        const replacement = !!existingTargets[p.id];
        if (replacement) {
          const allowed = destination === 'staff' ? await c.query('SELECT id FROM staff_profiles WHERE id=$1 AND organization_id=$2 AND year=$3 AND lower(registration_number)=lower($4) AND is_active=true', [target, user.organization_id, p.year, p.internal_number]) : await c.query('SELECT id FROM master_array_profiles WHERE id=$1 AND organization_id=$2 AND year=$3 AND expertise_type=$4 AND lower(btrim(internal_number))=lower(btrim($5)) AND is_active=true', [target, user.organization_id, p.year, p.expertise_type, p.internal_number]);
          if (!allowed.rows.length) throw err('Выбранная опубликованная запись не соответствует объекту.', 403);
        }
        await c.query(`INSERT INTO workspace_publications(id,workspace_profile_id,analysis_revision,organization_id,search_run_id,destination,published_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [publication, p.id, p.analysis_revision, user.organization_id, run.id, destination, target, user.id]);
        await c.query("SELECT set_config('app.workspace_publication_id',$1,true)", [publication]);
        if (destination === 'staff') {
          if (prior?.destination === 'staff' || replacement) await c.query('UPDATE staff_profiles SET source_workspace_profile_id=$9,registration_number=$1,staff_id=COALESCE(staff_id,$2),year=$3,full_name=$4,comment=$5,str_data=$6,last_updated=now() WHERE id=$7 AND organization_id=$8', [p.internal_number, `workspace-${target}`, p.year, p.full_name, p.comment, JSON.stringify(p.str_data), target, user.organization_id, p.id]);else await c.query(`INSERT INTO staff_profiles(id,staff_id,registration_number,year,full_name,comment,str_data,organization_id,created_by,source_workspace_profile_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [target, `workspace-${target}`, p.internal_number, p.year, p.full_name, p.comment, JSON.stringify(p.str_data), user.organization_id, user.id, p.id]);
        } else {
          const array = (await c.query(`INSERT INTO master_arrays(organization_id,organization_default,name,description) VALUES($1,true,'Общий мастер-массив','Опубликованные профили организации') ON CONFLICT(organization_id) WHERE organization_default=true DO UPDATE SET organization_default=true RETURNING id`, [user.organization_id])).rows[0].id;
          if (prior?.destination === 'master' || replacement) await c.query('UPDATE master_array_profiles SET source_workspace_profile_id=$10,internal_number=$1,sample_name=$2,year=$3,expertise_type=$4,comment=$5,str_data=$6,metadata=$7,str_data_encrypted=NULL,sample_name_encrypted=NULL,metadata_encrypted=NULL WHERE id=$8 AND organization_id=$9', [p.internal_number, p.sample_name, p.year, p.expertise_type, p.comment, JSON.stringify(p.str_data), JSON.stringify({
            importFormat: 'genetic',
            provenance: p.provenance
          }), target, user.organization_id, p.id]);else await c.query(`INSERT INTO master_array_profiles(id,master_array_id,year,sample_name,internal_number,str_data,metadata,created_by,organization_id,expertise_type,comment,source_workspace_profile_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [target, array, p.year, p.sample_name, p.internal_number, JSON.stringify(p.str_data), JSON.stringify({
            importFormat: 'genetic',
            provenance: p.provenance
          }), user.id, user.organization_id, p.expertise_type, p.comment, p.id]);
        }
        published.push({
          profileId: p.id,
          publishedId: target,
          destination,
          searchRunId: run.id
        });
      }
      return {
        published: [...published, ...existing.filter(pub => profiles.some(p => p.id === pub.workspace_profile_id && p.analysis_revision === pub.analysis_revision))]
      };
    });
  }
}
function validateMetadata(p) {
  return require('../../utils/objectImportV2').validateObject(objectFromDB(p));
}
module.exports = {
  WorkspaceSearchService,
  ALGORITHM_VERSION,
  MAX_SEARCH_PROFILES,
  searchSelectionLimitMessage
};
