const { partialSearchStates } = require('./workspaceSearchEligibility');
const {
  normalizeStoredImportFilename,
  decodeUploadFilename
} = require('../../utils/uploadFilename');
const {
  randomUUID
} = require('node:crypto');
const {
  pool
} = require('../../config/database');
const {
  validateObject,
  businessKey,
  analysisHash,
  hasGenotype,
  FORMAT
} = require('../../utils/objectImportV2');
const {
  createImportWorkbook
} = require('../../utils/importWorkbook');
const {
  parseFiles
} = require('./importSourceService');
const {
  seal,
  unseal
} = require('./workspaceCrypto');
const err = (message, status = 400, code = 'WORKSPACE_INVALID', details) => Object.assign(new Error(message), {
  status,
  code,
  details
});
function isMasterApprovalProof(state, stages, hasData) {
  const skipped = stages?.internal === false && stages?.master === false && stages?.staff === false;
  if (!hasData) return state === 'NO_GENOTYPE' && skipped;
  if (state === 'INSUFFICIENT_DATA') return skipped;
  return state === 'CHECKED' && stages?.internal === true && stages?.master === true && stages?.staff === true;
}
const { getAssignedNumber } = require('../../utils/emergencyAssignedNumber');
const { normalizeAmelogeninPair } = require('../../utils/alleleTokens');
const { restoreKnownImportMetadata, restoreImportAmelogenin } = require('../../utils/workspaceImportMetadata');
const {
  WORKSPACE_WRITE_ROLES: WRITE_ROLES,
  expertiseTypeLabel
} = require('../../utils/objectTypes');
const MAX_DELETE_PROFILES = 20000;
const MANUAL_SEARCH_TIMEOUT_MS = 10 * 60 * 1000;
const deleteSelectionLimitMessage = `За одно удаление можно выбрать не более ${MAX_DELETE_PROFILES} объектов.`;
function normalizeEditedAmelogenin(patch) {
  const alleles = normalizeAmelogeninPair(patch.strData?.AMEL);
  return alleles ? { ...patch, strData: { ...patch.strData, AMEL: alleles } } : patch;
}
function requireUser(user, write = false) {
  if (!user?.id || !user.organization_id || user.is_active === false || ![...WRITE_ROLES, 'viewer'].includes(user.role)) throw err('Нет организационного контекста.', 403);
  if (write && !WRITE_ROLES.includes(user.role)) throw err('Нет права изменения личного массива.', 403);
}
function requireUpload(user) {
  requireUser(user, true);
  if (!(user.can_upload_with_task !== false || user.can_upload_without_task === true)) throw err('Нет права загрузки в личный массив.', 403);
}
const objectFromDB = p => ({
  id: p.id,
  objectNumber: p.internal_number ?? '',
  assignedNumber: getAssignedNumber(p),
  year: p.year,
  expertiseType: p.expertise_type,
  fullName: p.full_name || '',
  registrationNumber: p.registration_number,
  comment: p.comment || '',
  strData: p.str_data,
  analysisRevision: p.analysis_revision,
  provenance: p.provenance || {}
});
function existingDraftObjectsError(matches) {
  const details = matches.map(({ draftRowId, objectNumber, year, expertiseType }) => ({
    draftRowId,
    issues: [{
      code: 'OBJECT_ALREADY_IN_WORKSPACE',
      existingObjectNumber: objectNumber,
      message: `В «Моих генотипах» уже есть объект «${objectNumber}» (${expertiseTypeLabel({ expertiseType })}, ${year}).`
    }]
  }));
  return err('В «Моих генотипах» уже есть объекты из выбранных строк.', 409, 'WORKSPACE_IMPORT_DUPLICATES', details);
}
class WorkspaceService {
  constructor(databasePool = pool) {
    this.pool = databasePool;
  }
  async transaction(fn, { readOnly = false } = {}) {
    const c = await this.pool.connect();
    try {
      await c.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
      const result = await fn(c);
      await c.query('COMMIT');
      return result;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }
  async workspace(user, c = this.pool, lock = false) {
    requireUser(user);
    const result = await c.query(`INSERT INTO personal_workspaces(organization_id,owner_id) VALUES($1,$2) ON CONFLICT(organization_id,owner_id) DO UPDATE SET owner_id=EXCLUDED.owner_id RETURNING *`, [user.organization_id, user.id]);
    const w = result.rows[0];
    await c.query('INSERT INTO workspace_reference_versions(organization_id) VALUES($1) ON CONFLICT DO NOTHING', [user.organization_id]);
    return w;
  }
  async list(user, { table = false, firstPage = false } = {}) {
    requireUser(user);
    const currentWorkspace = await this.pool.query(`SELECT w.* FROM personal_workspaces w
      JOIN workspace_reference_versions rv ON rv.organization_id=w.organization_id
      WHERE w.organization_id=$1 AND w.owner_id=$2`, [user.organization_id, user.id]);
    const w = currentWorkspace.rows[0] || await this.workspace(user);
    if(this.hasRunOrigin===undefined)this.hasRunOrigin=!!(await this.pool.query("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='workspace_search_runs' AND column_name='origin') present")).rows[0]?.present;
    // Never to_jsonb(x) here: x contains the potentially large encrypted result.
    const nightFilter=this.hasRunOrigin?"AND (x.origin<>'night' OR x.state='complete')":'';
    const pageSize = 50;
    const profileScope = 'p.workspace_id=$1 AND p.user_id=$2 AND p.organization_id=$3 AND p.is_active=true';
    const activePublication = `x.workspace_profile_id=p.id AND x.analysis_revision=p.analysis_revision
      AND ((x.destination='master' AND EXISTS(SELECT 1 FROM master_array_profiles target WHERE target.id=x.published_id AND target.source_workspace_profile_id=p.id AND target.is_active=true))
        OR (x.destination='staff' AND EXISTS(SELECT 1 FROM staff_profiles target WHERE target.id=x.published_id AND target.source_workspace_profile_id=p.id AND target.is_active=true)))`;
    // Resolve publications once for the table, and filter before taking the first 50 rows.
    const tablePublications = `profile_publications AS (
      SELECT DISTINCT ON (p.id) p.id AS profile_id,x.published_id,x.destination,undo.approval_id IS NOT NULL AS rolled_back
      FROM workspace_publications x
      JOIN dna_profiles p ON ${activePublication}
      LEFT JOIN workspace_master_rollbacks undo ON undo.approval_id=x.master_approval_id
      WHERE ${profileScope} AND x.organization_id=$3
      ORDER BY p.id,x.created_at DESC,x.id DESC
    )`;
    const publicationJoin = table
      ? 'LEFT JOIN profile_publications pub ON pub.profile_id=p.id'
      : `LEFT JOIN LATERAL(SELECT x.published_id,x.destination FROM workspace_publications x
        WHERE ${activePublication} ORDER BY x.created_at DESC,x.id DESC LIMIT 1) pub ON true`;
    const runScope = `x.workspace_id=$1 AND x.owner_id=$2 AND x.organization_id=$3 ${nightFilter}`;
    // A hard process exit cannot update the run. Only change the display
    // after the manual request deadline; never rewrite a run or fall back to
    // an older proof. Unfinished night jobs are already excluded above.
    const proofColumns = `sp.profile_id,sp.analysis_revision proof_revision,sp.state proof_state,sp.stages proof_stages,
      x.id,CASE WHEN x.state='running' AND x.started_at < now() - interval '${MANUAL_SEARCH_TIMEOUT_MS} milliseconds'
        THEN 'unconfirmed' ELSE x.state END AS state,
      x.algorithm_version,x.completed_at,x.workspace_revision,x.master_revision,x.staff_revision`;
    const latestProofForProfile = `SELECT ${proofColumns}
      FROM workspace_search_runs x JOIN workspace_search_profiles sp ON sp.search_run_id=x.id AND sp.profile_id=p.id
      WHERE ${runScope} ORDER BY x.started_at DESC,x.id DESC LIMIT 1`;
    const fullTable = table && !firstPage;
    // Recent runs usually cover the visible array. Resolve them first so that a
    // newer partial or failed comparison doesn't force a scan of all history.
    const tableProofs = `WITH visible_profiles AS MATERIALIZED (
      SELECT unnest($4::uuid[]) AS id
    ), recent_search_runs AS MATERIALIZED (
      SELECT x.id,x.state,x.algorithm_version,x.started_at,x.completed_at,x.workspace_revision,x.master_revision,x.staff_revision
      FROM workspace_search_runs x WHERE ${runScope} ORDER BY x.started_at DESC,x.id DESC LIMIT 4
    ), recent_proof_keys AS MATERIALIZED (
      SELECT DISTINCT ON (sp.profile_id) sp.profile_id,x.id AS search_run_id
      FROM recent_search_runs x CROSS JOIN LATERAL (
        SELECT sp.profile_id
        FROM workspace_search_profiles sp WHERE sp.search_run_id=x.id OFFSET 0
      ) sp
      JOIN visible_profiles p ON p.id=sp.profile_id
      ORDER BY sp.profile_id,x.started_at DESC,x.id DESC
    ), recent_search_proofs AS (
      SELECT ${proofColumns}
      FROM recent_proof_keys k JOIN recent_search_runs x ON x.id=k.search_run_id
      CROSS JOIN LATERAL (
        SELECT sp.profile_id,sp.analysis_revision,sp.state,sp.stages FROM workspace_search_profiles sp
        WHERE sp.search_run_id=k.search_run_id AND sp.profile_id=k.profile_id OFFSET 0
      ) sp
    ), profiles_without_latest_proof AS MATERIALIZED (
      SELECT p.id FROM visible_profiles p LEFT JOIN recent_proof_keys k ON k.profile_id=p.id WHERE k.profile_id IS NULL
    ), missing_proof_count AS (
      SELECT count(*) AS total FROM profiles_without_latest_proof
    ), older_search_proofs AS (
      SELECT DISTINCT ON (sp.profile_id) ${proofColumns}
      FROM workspace_search_runs x JOIN workspace_search_profiles sp ON sp.search_run_id=x.id
      JOIN profiles_without_latest_proof p ON p.id=sp.profile_id
      WHERE ${runScope} AND (SELECT total FROM missing_proof_count) > ${pageSize}
        AND x.id NOT IN (SELECT id FROM recent_search_runs)
      ORDER BY sp.profile_id,x.started_at DESC,x.id DESC
    )
    SELECT profile_id, proof_revision, proof_state, proof_stages, id AS search_id, state AS run_state,
      algorithm_version, completed_at AS search_completed_at, workspace_revision AS run_workspace_revision, master_revision, staff_revision
    FROM (
      SELECT * FROM recent_search_proofs
      UNION ALL SELECT s.* FROM profiles_without_latest_proof p CROSS JOIN LATERAL (${latestProofForProfile}) s
        WHERE (SELECT total FROM missing_proof_count) <= ${pageSize}
      UNION ALL SELECT * FROM older_search_proofs
    ) history`;
    const proof = firstPage ? `LATERAL (${latestProofForProfile}) s ON true` : `(
      SELECT DISTINCT ON (sp.profile_id) ${proofColumns}
      FROM workspace_search_runs x JOIN workspace_search_profiles sp ON sp.search_run_id=x.id
      WHERE ${runScope}
      ORDER BY sp.profile_id,x.started_at DESC,x.id DESC
    ) s ON s.profile_id=p.id`;
    // Reuse the same latest publication for visibility and display. A separate
    // NOT EXISTS can rescan the entire publication list for every hidden row.
    const profiles = `(SELECT p.*,pub.published_id,pub.destination
      FROM dna_profiles p
      ${publicationJoin}
      WHERE ${profileScope}
      ${table ? "AND (pub.destination IS DISTINCT FROM 'master' OR pub.rolled_back)" : ''}
      ${firstPage ? `ORDER BY p.upload_date,p.id LIMIT ${pageSize + 1}` : ''}
    )`;
    // Keep the legacy-number fallback, but avoid shipping source cell history to the table.
    const provenance = table ? `CASE WHEN p.provenance ? 'assignedNumber'
      THEN jsonb_build_object('assignedNumber',p.provenance->'assignedNumber') ELSE p.provenance END provenance,
      p.provenance->>'sourceFilename' source_filename` : 'p.provenance';
    const proofFields = `s.id search_id,s.state run_state,s.algorithm_version,
 CASE WHEN s.proof_revision=p.analysis_revision THEN s.proof_state END proof_state,
 CASE WHEN s.proof_revision=p.analysis_revision THEN s.proof_stages END proof_stages,s.completed_at search_completed_at,
 s.workspace_revision run_workspace_revision,s.master_revision,s.staff_revision,`;
    const profileQuery = `${table ? `WITH ${tablePublications}` : ''}
 SELECT p.id,p.internal_number,p.sample_name,p.import_format,p.year,p.expertise_type,p.full_name,p.registration_number,p.comment,p.str_data,p.analysis_revision,${provenance},p.published_id,p.destination,
 ${fullTable ? '' : proofFields}
 approval.id approval_id,approval.effective_state approval_state,approval.effective_comment decision_comment,approval.effective_decided_at decided_at,approval.submitted_at,approval.decider_name,
 rv.master_revision current_master_revision,rv.staff_revision current_staff_revision
 FROM ${profiles} p JOIN workspace_reference_versions rv ON rv.organization_id=p.organization_id
 ${fullTable ? '' : `LEFT JOIN ${proof}`}
 LEFT JOIN LATERAL(SELECT a.id,a.submitted_at,CASE WHEN undo.approval_id IS NULL THEN a.state ELSE 'rolled_back' END effective_state,
   COALESCE(undo.reason,a.decision_comment) effective_comment,COALESCE(undo.rolled_back_at,a.decided_at) effective_decided_at,
   COALESCE(NULLIF(u.display_name,''),u.username) decider_name
   FROM workspace_master_approval_items i JOIN workspace_master_approvals a ON a.id=i.approval_id
   LEFT JOIN workspace_master_rollbacks undo ON undo.approval_id=a.id LEFT JOIN users u ON u.id=COALESCE(undo.rolled_back_by,a.decided_by) WHERE i.profile_id=p.id ORDER BY a.submitted_at DESC,a.id DESC LIMIT 1) approval ON true
 ORDER BY p.upload_date,p.id`;
    const scope = [w.id, user.id, user.organization_id];
    const rows = fullTable ? await this.transaction(async c => {
      // Fetch both sets in one snapshot without sorting wide genotype rows together with search history.
      // The cost of the rarely used history branch can trigger compilation even when it has no rows to process.
      await c.query('SET LOCAL jit = off');
      const { rows: profiles } = await c.query(profileQuery, scope);
      if (!profiles.length) return profiles;
      const { rows: proofs } = await c.query(tableProofs, [...scope, profiles.map(p => p.id)]);
      const byProfile = new Map(proofs.map(proof => [proof.profile_id, proof]));
      for (const p of profiles) {
        const proof = byProfile.get(p.id);
        if (!proof) continue;
        Object.assign(p, proof);
        if (proof.proof_revision !== p.analysis_revision) p.proof_state = p.proof_stages = null;
      }
      return profiles;
    }, { readOnly: true }) : (await this.pool.query(profileQuery, scope)).rows;
    const { ALGORITHM_VERSION } = require('./workspaceSearchService');
    const currentSearch = p => p.run_state === 'complete' && p.search_completed_at &&
      p.algorithm_version === ALGORITHM_VERSION && p.run_workspace_revision === w.analysis_revision &&
      p.master_revision === p.current_master_revision && p.staff_revision === p.current_staff_revision;
    const readiness = p => {
      if (!hasGenotype(p.str_data)) return 'NO_GENOTYPE';
      if (!p.search_id) return 'NOT_CHECKED';
      if (p.run_state === 'running') return 'CHECKING';
      if (p.run_state === 'unconfirmed') return 'SEARCH_UNCONFIRMED';
      if (!currentSearch(p)) return 'STALE';
      if (p.proof_state === 'INSUFFICIENT_DATA') return 'INSUFFICIENT_DATA';
      const stages = p.proof_stages;
      return p.proof_state === 'CHECKED' && stages?.internal && stages?.master && stages?.staff ? 'CHECKED' : 'STALE';
    };
    return {
      workspace: w,
      canEdit: WRITE_ROLES.includes(user.role),
      canUpload: WRITE_ROLES.includes(user.role) && (user.can_upload_with_task !== false || user.can_upload_without_task === true),
      canSubmitMaster: WRITE_ROLES.includes(user.role),
      canApproveMaster: user.can_approve_master === true,
      canManageStaff: ['admin', 'system_administrator'].includes(user.role),
      ...(firstPage && { hasMore: rows.length > pageSize }),
      profiles: (firstPage ? rows.slice(0, pageSize) : rows).map(p => {
        const profile = objectFromDB(p);
        if (table) {
          delete profile.provenance;
          profile.sourceFilename = p.source_filename;
        }
        const searchState = readiness(p);
        return {
          ...profile,
          approvalId: p.approval_id, approvalState: p.approval_state, decisionComment: p.decision_comment, decidedAt: p.decided_at, submittedAt: p.submitted_at, deciderName: p.decider_name,
          publishedId: p.published_id,
          destination: p.destination,
          searchRunId: p.search_id ?? null,
          searchState,
          ...partialSearchStates(searchState, p.str_data, w.analysis_parameters),
          readyForMasterApproval: p.expertise_type !== 'staff' && !!currentSearch(p) &&
            isMasterApprovalProof(p.proof_state, p.proof_stages, searchState !== 'NO_GENOTYPE'),
          state: p.approval_state === 'pending' ? 'PENDING_APPROVAL' : p.approval_state === 'returned' ? 'RETURNED' : p.approval_state === 'rolled_back' ? 'ROLLED_BACK' : p.published_id ? 'PUBLISHED' : searchState
        };
      })
    };
  }
  async commentSuggestions(user, prefix) {
    requireUser(user, true);
    const { rows } = await this.pool.query(
      `SELECT btrim(comment) AS value
       FROM dna_profiles
       WHERE user_id=$1 AND organization_id=$2 AND workspace_id IS NOT NULL AND is_active=true
         AND starts_with(lower(btrim(comment)), lower($3))
         AND strpos(comment, chr(10))=0 AND strpos(comment, chr(13))=0
       GROUP BY btrim(comment)
       ORDER BY max(upload_date) DESC NULLS LAST, btrim(comment)
       LIMIT 25`,
      [user.id, user.organization_id, prefix]
    );
    return rows.map(row => row.value);
  }
  async ownProfiles(c, user, w, ids, lock = false) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 10000 || new Set(ids).size !== ids.length) throw err('Выберите от 1 до 10000 уникальных профилей.');
    const {
      rows
    } = await c.query(`SELECT * FROM dna_profiles WHERE workspace_id=$1 AND user_id=$2 AND organization_id=$3 AND is_active=true AND id=ANY($4::uuid[]) ORDER BY id ${lock ? 'FOR UPDATE' : ''}`, [w.id, user.id, user.organization_id, ids]);
    if (rows.length !== ids.length) throw err('Один из профилей недоступен.', 403);
    return rows;
  }
  async patch(user, id, patch) {
    requireUser(user, true);
    const allowed = ['objectNumber', 'year', 'expertiseType', 'fullName', 'registrationNumber', 'comment', 'strData'];
    if (Object.keys(patch).some(k => !allowed.includes(k))) throw err('Неизвестное поле изменения.');
    return this.transaction(async c => {
      const w = await this.workspace(user, c, true);
      const [p] = await this.ownProfiles(c, user, w, [id], true),
        row = {
          ...objectFromDB(p),
          ...normalizeEditedAmelogenin(patch)
        };
      if (row.expertiseType === 'staff') {
        if (Object.hasOwn(patch, 'objectNumber') && !Object.hasOwn(patch, 'registrationNumber')) row.registrationNumber = row.objectNumber || null;
        if (Object.hasOwn(patch, 'registrationNumber') && !Object.hasOwn(patch, 'objectNumber')) row.objectNumber = row.registrationNumber || '';
      }
      const issues = validateObject(row, { requireAssignedNumber: row.expertiseType === 'chs' && p.expertise_type !== 'chs' });
      if (issues.length) throw err('Исправьте поля объекта.', 400, 'VALIDATION_FAILED', issues);
      await c.query(`UPDATE dna_profiles SET internal_number=$1,sample_name=$2,year=$3,expertise_type=$4,full_name=$5,registration_number=$6,comment=$7,str_data=$8,str_data_encrypted=NULL,sample_name_encrypted=NULL,provenance=$10 WHERE id=$9`, [row.expertiseType === 'staff' && !row.objectNumber ? null : row.objectNumber, row.expertiseType === 'staff' ? row.objectNumber : row.expertiseType === 'chs' && row.assignedNumber ? row.assignedNumber : row.objectNumber.split('-')[0], row.year, row.expertiseType, row.fullName || null, row.expertiseType === 'staff' ? row.objectNumber || null : null, row.comment, JSON.stringify(row.strData), id, JSON.stringify({ ...p.provenance, assignedNumber: row.assignedNumber })]);
      return {
        id
      };
    });
  }
  async remove(user, ids) {
    requireUser(user, true);
    if (Array.isArray(ids) && ids.length > MAX_DELETE_PROFILES) throw err(deleteSelectionLimitMessage, 400, 'DELETE_SELECTION_LIMIT');
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) throw err('Выберите уникальные профили для удаления.');
    return this.transaction(async c => {
      const w = await this.workspace(user, c, true);
      const scope = [w.id, user.id, user.organization_id, ids];
      const selectedProfiles = 'workspace_id=$1 AND user_id=$2 AND organization_id=$3 AND is_active=true AND id=ANY($4::uuid[])';
      const { rows: [selection] } = await c.query(`SELECT count(*)::int AS count FROM dna_profiles WHERE ${selectedProfiles}`, scope);
      if (selection.count !== ids.length) throw err('Один из профилей недоступен.', 403);
      const { rowCount } = await c.query(`UPDATE dna_profiles SET is_active=false,deactivated_by=$2,deactivated_at=now(),deactivation_reason=$5
        WHERE ${selectedProfiles}`, [...scope, 'Удалено из личного массива']);
      if (rowCount !== ids.length) throw err('Один из профилей недоступен.', 403);
      return { deleted: rowCount };
    });
  }
  async pruneDrafts() {
    return (await this.pool.query('DELETE FROM workspace_import_drafts WHERE expires_at<now() AND committed_at IS NULL')).rowCount;
  }
  async deleteDraft(user, id) {
    requireUpload(user);
    return this.transaction(async c => {
      const { rows: [draft] } = await c.query(
        'SELECT committed_at FROM workspace_import_drafts WHERE id=$1 AND owner_id=$2 AND organization_id=$3 FOR UPDATE',
        [id, user.id, user.organization_id]
      );
      if (!draft) throw err('Черновик недоступен.', 404);
      if (draft.committed_at) throw err('Черновик уже добавлен в личный массив.', 409, 'DRAFT_ALREADY_COMMITTED');
      await c.query('DELETE FROM workspace_import_drafts WHERE id=$1', [id]);
      return { deleted: true };
    });
  }
  async createDraft(user, files) {
    requireUpload(user);
    const w = await this.workspace(user),
      data = parseFiles(files);
    if (!data.rows.length) throw err('Нет именованных объектов для импорта.');
    const id = randomUUID();
    await this.pool.query(`INSERT INTO workspace_import_drafts(id,workspace_id,owner_id,organization_id,source_checksums,encrypted_payload,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '24 hours')`, [id, w.id, user.id, user.organization_id, JSON.stringify(data.checksums), seal({
      rows: data.rows
    })]);
    return {
      id,
      revision: 1,
      rows: data.rows
    };
  }
  async draft(user, id, c = this.pool, lock = false) {
    requireUser(user);
    const {
      rows
    } = await c.query(`SELECT * FROM workspace_import_drafts WHERE id=$1 AND owner_id=$2 AND organization_id=$3 ${lock ? 'FOR UPDATE' : ''}`, [id, user.id, user.organization_id]);
    if (!rows.length) throw err('Черновик недоступен.', 404);
    const draft = rows[0];
    if (new Date(draft.expires_at) < new Date() && !draft.committed_at) throw err('Срок черновика истёк. Загрузите исходные файлы снова.', 410);
    const payload = unseal(draft.encrypted_payload);
    return {
      ...draft,
      ...payload,
      rows: payload.rows.map(row => {
        const normalizedRow = restoreKnownImportMetadata(normalizeStoredImportFilename(row));
        return { ...restoreImportAmelogenin(normalizedRow), assignedNumber: getAssignedNumber(row) };
      }),
      source_checksums: draft.source_checksums.map(source => source.filenameDecoded ? source : {
        ...source,
        filename: decodeUploadFilename(source.filename),
        filenameDecoded: true
      })
    };
  }
  async patchDraft(user, id, revision, patches) {
    requireUpload(user);
    return this.transaction(async c => {
      const d = await this.draft(user, id, c, true);
      if (d.committed_at) throw err('Черновик уже записан.', 409);
      if (d.revision !== revision) throw err('Черновик изменён в другой вкладке. Обновите данные.', 409);
      const map = new Map(d.rows.map(row => [row.draftRowId, row]));
      for (const input of patches) {
        const patch = normalizeEditedAmelogenin(input);
        const row = map.get(patch.draftRowId);
        if (!row) throw err('Неизвестная строка черновика.');
        const allowed = ['draftRowId', 'included', 'objectNumber', 'year', 'expertiseType', 'fullName', 'registrationNumber', 'comment', 'strData'];
        if (Object.keys(patch).some(k => !allowed.includes(k))) throw err('Неизвестное поле строки.');
        if (patch.included === true && row.provenance.classification && !row.provenance.classification.included) throw err('Служебный образец нельзя включить как обычный объект.');
        if (patch.strData) {
          for (const [locus, value] of Object.entries(patch.strData)) {
            row.provenance.manualGenotypes = {
              ...row.provenance.manualGenotypes,
              [locus]: {
                previous: row.strData[locus],
                value
              }
            };
            row.sourceIssues = row.sourceIssues.filter(issue => issue.locus !== locus);
          }
        }
        if ((patch.expertiseType || row.expertiseType) === 'staff' && patch.fullName && patch.fullName === row.objectNumber && Object.hasOwn(patch, 'objectNumber') && patch.objectNumber !== row.objectNumber) {
          row.provenance.staffNameTransfer = {
            sourceObjectNumber: row.objectNumber,
            fullName: patch.fullName,
            confirmedBy: user.id,
            confirmedAt: new Date().toISOString()
          };
        }
        Object.assign(row, Object.fromEntries(Object.entries(patch).filter(([key]) => key !== 'draftRowId')));
        if (row.expertiseType === 'staff') {
          if (Object.hasOwn(patch, 'objectNumber') && !Object.hasOwn(patch, 'registrationNumber')) row.registrationNumber = row.objectNumber || null;
          if (Object.hasOwn(patch, 'registrationNumber') && !Object.hasOwn(patch, 'objectNumber')) row.objectNumber = row.registrationNumber || '';
        }
      }
      await c.query('UPDATE workspace_import_drafts SET encrypted_payload=$1,revision=revision+1 WHERE id=$2', [seal({
        rows: d.rows
      }), id]);
      return {
        id,
        revision: d.revision + 1,
        rows: d.rows
      };
    });
  }
  validateRows(rows) {
    const chosen = rows.filter(row => row.included),
      seen = new Map(),
      errors = [];
    for (const row of chosen) {
      const issues = [...row.sourceIssues, ...validateObject(row, { requireAssignedNumber: true })];
      const key = businessKey(row);
      if (key !== null && seen.has(key)) {
        issues.push({
          code: 'DUPLICATE_OBJECT',
          message: 'Повтор типа, года и полного номера среди выбранных строк.'
        });
        errors.push({
          draftRowId: seen.get(key),
          issues: [{
            code: 'DUPLICATE_OBJECT',
            message: 'Повтор объекта в выбранных строках.'
          }]
        });
      }
      if (key !== null) seen.set(key, row.draftRowId);
      if (issues.length) errors.push({
        draftRowId: row.draftRowId,
        issues
      });
    }
    if (!chosen.length) errors.push({
      issues: [{
        code: 'EMPTY_SELECTION',
        message: 'Выберите строки для загрузки.'
      }]
    });
    return {
      selected: chosen.length,
      total: rows.length,
      empty: chosen.filter(row => !hasGenotype(row.strData)).length,
      errors,
      valid: !errors.length
    };
  }
  async validateDraft(user, id, revision) {
    const d = await this.draft(user, id);
    if (d.revision !== revision) throw err('Версия черновика изменилась.', 409);
    return this.validateRows(d.rows);
  }
  async exportDraft(user, id, revision) {
    requireUser(user, true);
    const d = await this.draft(user, id);
    if (d.revision !== revision) throw err('Версия черновика изменилась.', 409);
    const result = this.validateRows(d.rows);
    if (!result.valid) throw err('Исправьте выбранные строки.', 400, 'VALIDATION_FAILED', result.errors);
    const profiles = d.rows.filter(row => row.included);
    return createImportWorkbook({
      profiles,
      loci: [...new Set(profiles.flatMap(row => Object.keys(row.strData)))],
      sourceFormat: FORMAT,
      hideEmptyLoci: true
    });
  }
  async commitDraft(user, id, revision, key) {
    requireUpload(user);
    return this.transaction(async c => {
      const w = await this.workspace(user, c, true),
        d = await this.draft(user, id, c, true);
      if (d.workspace_id !== w.id) throw err('Чужой массив.', 403);
      if (d.committed_at) {
        if (d.commit_key !== key) throw err('Черновик уже записан с другим ключом.', 409);
        return {
          ids: d.result_ids,
          replayed: true
        };
      }
      if (d.revision !== revision) throw err('Версия черновика изменилась.', 409);
      const result = this.validateRows(d.rows);
      if (!result.valid) throw err('Исправьте выбранные строки.', 400, 'VALIDATION_FAILED', result.errors);
      const selected = d.rows.filter(row => row.included);
      const numbered = selected.filter(row => row.objectNumber);
      if (numbered.length) {
        const { rows: matches } = await c.query(`
SELECT incoming.draft_row_id AS "draftRowId", p.internal_number AS "objectNumber", p.year, p.expertise_type AS "expertiseType"
FROM unnest($4::uuid[], $5::text[], $6::int[], $7::text[]) AS incoming(draft_row_id, expertise_type, year, object_number)
JOIN dna_profiles p ON p.expertise_type=incoming.expertise_type AND p.year=incoming.year
  AND lower(btrim(p.internal_number))=lower(btrim(incoming.object_number))
WHERE p.workspace_id=$1 AND p.user_id=$2 AND p.organization_id=$3 AND p.is_active=true`,
        [w.id, user.id, user.organization_id, numbered.map(row => row.draftRowId), numbered.map(row => row.expertiseType),
          numbered.map(row => row.year), numbered.map(row => row.objectNumber)]);
        if (matches.length) throw existingDraftObjectsError(matches);
      }
      const ids = [];
      for (const row of selected) {
        const id = randomUUID();
        const { rowCount } = await c.query(`INSERT INTO dna_profiles(id,user_id,organization_id,workspace_id,year,internal_number,sample_name,str_data,import_format,expertise_type,full_name,registration_number,comment,provenance,file_source)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,'genetic',$9,$10,$11,$12,$13,$14)
 ON CONFLICT (workspace_id,expertise_type,year,lower(btrim(internal_number)))
 WHERE workspace_id IS NOT NULL AND is_active=true DO NOTHING`, [id, user.id, user.organization_id, w.id, row.year, row.expertiseType === 'staff' && !row.objectNumber ? null : row.objectNumber, row.expertiseType === 'staff' ? row.objectNumber : row.expertiseType === 'chs' && row.assignedNumber ? row.assignedNumber : row.objectNumber.split('-')[0], JSON.stringify(row.strData), row.expertiseType, row.fullName || null, row.expertiseType === 'staff' ? row.objectNumber || null : null, row.comment, JSON.stringify({
          ...row.provenance,
          assignedNumber: getAssignedNumber(row),
          sourceSampleName: row.sourceSampleName,
          importDraftId: d.id,
          draftRowId: row.draftRowId
        }), row.sourceFilename]);
        if (rowCount === 0) throw existingDraftObjectsError([row]);
        ids.push(id);
      }
      await c.query('UPDATE workspace_import_drafts SET committed_at=now(),commit_key=$1,result_ids=$2 WHERE id=$3', [key, ids, id]);
      return {
        ids
      };
    });
  }
  async exportProfiles(user, ids) {
    requireUser(user, true);
    const w = await this.workspace(user),
      rows = await this.ownProfiles(this.pool, user, w, ids);
    const profiles = rows.map(objectFromDB);
    return createImportWorkbook({
      profiles,
      loci: [...new Set(profiles.flatMap(p => Object.keys(p.strData)))],
      sourceFormat: FORMAT,
      hideEmptyLoci: true
    });
  }
}
module.exports = {
  WorkspaceService,
  MANUAL_SEARCH_TIMEOUT_MS,
  MAX_DELETE_PROFILES,
  deleteSelectionLimitMessage,
  requireUser,
  requireUpload,
  objectFromDB,
  isMasterApprovalProof,
  err
};
