const { pipeline } = require('node:stream/promises');
const { formatDateOnlyRu } = require('../utils/dateFormatter');
const express = require('express');
const multer = require('multer');
const Joi = require('joi');
const {
  authenticate
} = require('../middleware/auth');
const {
  WorkspaceMasterRollbackService
} = require('../services/workspace/workspaceMasterRollbackService');
const { MAX_SEARCH_PROFILES, searchSelectionLimitMessage } = require('../services/workspace/workspaceSearchService');
const { MAX_DELETE_PROFILES, deleteSelectionLimitMessage, MANUAL_SEARCH_TIMEOUT_MS } = require('../services/workspace/workspaceService');
const {
  workspaceModeEnabled
} = require('../services/workspace/workspaceMode');
const { getImportExamplesArchive } = require('../services/workspace/importExamples');
const { compactDraft } = require('../services/workspace/draftTransport');
function draftResponse(req, draft, patches) {
  return req.get('X-Workspace-Draft-View') === 'compact-v1' ? compactDraft(draft, patches) : draft;
}
function workbookDownload(res, filename) {
  res.set({
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="genotypes.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`
  });
  return res;
}
const ids = Joi.array().min(1).max(10000).unique().items(Joi.string().guid()).required();
const searchSchema = Joi.object({
  ids: ids.max(MAX_SEARCH_PROFILES),
  parameters: Joi.object({
    minMatches: Joi.number().integer().min(1).max(500),
    ignoredLoci: Joi.array().max(510).items(Joi.string().max(100)),
    comparisonAlgorithm: Joi.string().valid('standard', 'duplicate_v5', 'contamination'),
    duplicateSettings: Joi.object({
      minScore: Joi.number().min(0),
      minPercentage: Joi.number().min(0).max(100),
      minLoci: Joi.number().integer().min(1).max(500),
      locusWeights: Joi.object().pattern(/^.{1,100}$/, Joi.number().min(0).max(100))
    }),
    staffOptions: Joi.object({
      minLociMatch: Joi.number().integer().min(1).max(500),
      criticalAlleleCount: Joi.number().integer().min(1).max(100),
      weightCriticalLocus: Joi.number().min(0).max(100),
      stutterThreshold: Joi.number().min(0).max(1),
      threshold: Joi.number().min(0).max(100),
      useV4Algorithm: Joi.boolean(),
      useV5Algorithm: Joi.boolean(),
      ignoredLoci: Joi.array().max(510).unique().items(Joi.string().min(1).max(100)),
      locusWeights: Joi.object().max(510).pattern(/^(?!__proto__$|constructor$|prototype$).{1,100}$/, Joi.number().min(0).max(100)),
      matchCoefficients: Joi.object({
        fullMatch: Joi.number().min(0).max(100), partialMatch: Joi.number().min(0).max(100),
        penalty: Joi.number().min(-100).max(100), inclusiveDropout: Joi.number().min(0).max(100), overInclusiveMix: Joi.number().min(0).max(100)
      })
    })
  }).default({})
}).options({
  convert: false
});
const searchWithStaffFallback = searchSchema.keys({ useStaffFallback: Joi.boolean() });
const revision = Joi.number().integer().min(1).required();
const patch = Joi.object({
  draftRowId: Joi.string().guid().required(),
  included: Joi.boolean(),
  objectNumber: Joi.string().max(100).allow(''),
  year: Joi.number().integer().allow(null),
  expertiseType: Joi.string().valid('chs', 'ug', 'gr', 'staff').allow(null),
  fullName: Joi.string().max(200).allow(''),
  registrationNumber: Joi.string().max(100).allow('', null),
  comment: Joi.string().max(20000).allow(''),
  strData: Joi.object().max(510).pattern(/^.{1,100}$/, Joi.array().max(100).items(Joi.string().max(500)))
});
module.exports = function workspaceRouter(service = new WorkspaceMasterRollbackService()) {
  const router = express.Router(),
    upload = multer({
      storage: require('../services/infrastructure/boundedUploadStorage').boundedUploadStorage(),
      limits: {
        files: 100,
        fileSize: 10 * 1024 * 1024,
        fields: 0,
        parts: 101
      },
      fileFilter: (req, file, done) => /\.(xlsx|xls|txt)$/i.test(file.originalname) ? done(null, true) : done(Object.assign(new Error('Допускаются только XLSX, XLS и TXT.'), {
        status: 400
      }))
    }).array('files', 100);
  // The examples are generated from synthetic values and are independent of user data.
  router.get('/import-examples.zip', async (_req, res, next) => {
    try {
      const archive = await getImportExamplesArchive();
      res.set('Cache-Control', 'public, no-cache').attachment('dna-import-examples.zip').send(archive);
    } catch (error) {
      next(error);
    }
  });
  router.use(authenticate);
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  router.use((req, res, next) => {
    const readOnly = ['GET', 'HEAD'].includes(req.method) || (req.method === 'POST' && req.path === '/comment-suggestions');
    if (!readOnly) res.once('finish', () => {
      require('../models/OperationHistory').logOperation({
        userId: req.user.id,
        operationType: 'WORKSPACE_OPERATION',
        operationDetails: {
          organizationId: req.user.organization_id,
          method: req.method,
          route: req.route?.path || 'unknown',
          selectedCount: Array.isArray(req.body?.ids) ? req.body.ids.length : null
        },
        success: res.statusCode < 400 && !res.locals.workspaceOperationFailed,
        affectedResources: {},
        ipAddress: req.ip,
        userAgent: req.get('User-Agent')
      }).catch(() => require('../utils/logger').logger.error('WORKSPACE_AUDIT_FAILED', {
        requestId: req.requestId
      }));
    });
    next();
  });
  router.get('/config', async (req, res, next) => {
    try {
      const enabled = workspaceModeEnabled() && (await service.pool.query('SELECT enabled FROM workspace_configuration WHERE id=true')).rows[0]?.enabled;
      res.json({
        enabled: !!enabled
      });
    } catch (e) {
      if (e.code === '42P01') return res.json({
        enabled: false
      });
      next(e);
    }
  });
  router.use(async (req, res, next) => {
    try {
      if (!workspaceModeEnabled() || !(await service.pool.query('SELECT enabled FROM workspace_configuration WHERE id=true')).rows[0]?.enabled) return res.status(503).json({
        message: 'Новый рабочий процесс ещё не включён. Требуется согласованное переключение.'
      });
      next();
    } catch (e) {
      next(e);
    }
  });
  const handle = fn => async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (e) {
      next(e);
    }
  };
  const check = (schema, value) => {
    const result = schema.validate(value, {
      convert: false
    });
    if (result.error) throw Object.assign(new Error('Проверьте поля запроса.'), {
      status: 400
    });
    return result.value;
  };
  function checkSearch(schema, value) {
    if (Array.isArray(value?.ids) && value.ids.length > MAX_SEARCH_PROFILES) {
      throw Object.assign(new Error(searchSelectionLimitMessage), { status: 400, code: 'SEARCH_SELECTION_LIMIT' });
    }
    return check(schema, value);
  }
  const uuid = value => check(Joi.string().guid().required(), value);
  const {NightSearchService}=require('../services/workspace/nightSearchService');
  const localNight=new NightSearchService(service.pool);
  const night=req=>req.app.locals.nightSearch||localNight;
  router.get('/night-policy',handle(async(req,res)=>res.json(await night(req).getPolicy(req.user))));
  router.put('/night-policy',handle(async(req,res)=>res.json(await night(req).savePolicy(req.user,req.body))));
  router.post('/night-runs/preview',handle(async(req,res)=>{check(Joi.object({}),req.body);res.json(await night(req).preview(req.user));}));
  router.post('/night-runs',handle(async(req,res)=>{const p=check(Joi.object({idempotencyKey:Joi.string().guid().required()}),req.body);res.json(await night(req).trial(req.user,p.idempotencyKey));}));
  router.get('/search-jobs',handle(async(req,res)=>{
    const q=check(Joi.object({scope:Joi.string().valid('own','organization').default('own')}),req.query);
    res.json(await night(req).jobs(req.user,q.scope==='organization'));
  }));
  router.get('/search-jobs/:id/progress',handle(async(req,res)=>{
    const n=night(req),id=uuid(req.params.id),{canManage}=require('../services/workspace/nightSearchService');
    const job=(await n.jobs(req.user,canManage(req.user),id)).jobs[0];
    if(!job)throw Object.assign(Error('Задание недоступно.'),{status:404});
    res.json(job);
  }));
  router.post('/search-jobs/:id/:action',handle(async(req,res)=>{check(Joi.object({}),req.body);res.json(await night(req).control(req.user,uuid(req.params.id),req.params.action));}));
  router.get('/', handle(async (req, res) => res.json(await service.list(req.user))));
  router.get('/profiles', handle(async (req, res) => res.json(await service.list(req.user))));
  router.get('/profile-table/first-page', handle(async (req, res) => res.json(await service.list(req.user, { table: true, firstPage: true }))));
  router.get('/profile-table', handle(async (req, res) => res.json(await service.list(req.user, { table: true }))));
  router.post('/comment-suggestions', handle(async (req, res) => {
    const { prefix } = check(Joi.object({ prefix: Joi.string().trim().min(1).max(20000).required() }), req.body);
    res.json({ comments: await service.commentSuggestions(req.user, prefix) });
  }));
  router.patch('/profiles/:id', handle(async (req, res) => {
    const value = check(patch.fork('draftRowId', s => s.forbidden()), req.body);
    res.json(await service.patch(req.user, uuid(req.params.id), value));
  }));
  router.post('/profiles/delete', handle(async (req, res) => {
    if (Array.isArray(req.body?.ids) && req.body.ids.length > MAX_DELETE_PROFILES) {
      throw Object.assign(new Error(deleteSelectionLimitMessage), { status: 400, code: 'DELETE_SELECTION_LIMIT' });
    }
    const value = check(Joi.object({
      ids: ids.max(MAX_DELETE_PROFILES)
    }), req.body);
    res.json(await service.remove(req.user, value.ids));
  }));
  router.post('/profiles/export', handle(async (req, res) => {
    const value = check(Joi.object({
      ids
    }), req.body);
    workbookDownload(res, 'Генотипы_' + formatDateOnlyRu(new Date()) + '.xlsx').send(await service.exportProfiles(req.user, value.ids));
  }));
  router.patch('/search-settings', handle(async (req, res) => {
    const value = check(searchWithStaffFallback.fork('ids', s => s.forbidden()), req.body);
    const { staffOptions, ...remaining } = value.parameters;
    res.json({
      parameters: value.useStaffFallback
        ? await service.configureSearch(req.user, remaining, staffOptions)
        : await service.configureSearch(req.user, value.parameters)
    });
  }));
  router.get('/users/:id/search-settings', handle(async (req, res) => {
    res.json({ parameters: await service.manageUserSearchSettings(req.user, uuid(req.params.id)) });
  }));
  router.patch('/users/:id/search-settings', handle(async (req, res) => {
    const { parameters } = check(searchSchema.fork('ids', field => field.forbidden()), req.body);
    res.json({ parameters: await service.manageUserSearchSettings(req.user, uuid(req.params.id), parameters) });
  }));
  router.post('/full-search/stream', handle(async (req, res) => {
    const value = checkSearch(searchWithStaffFallback, req.body);
    await require('../services/workspace/workspaceSearchStream').streamWorkspaceSearch(req, res, service, value);
  }));
  router.post('/full-search', handle(async (req, res) => {
    const value = checkSearch(searchSchema, req.body),
      controller = new AbortController();
    const cancel = () => {
      if (!res.writableEnded) controller.abort();
    };
    req.once('aborted', cancel);
    res.once('close', cancel);
    const timeout = setTimeout(() => controller.abort(), MANUAL_SEARCH_TIMEOUT_MS);
    try {
      res.json(await service.fullSearch(req.user, value.ids, value.parameters, controller.signal));
    } finally {
      clearTimeout(timeout);
      req.removeListener('aborted', cancel);
      res.removeListener('close', cancel);
    }
  }));
  router.post('/searches/:id/duplicates-xlsx', handle(async (req, res) => {
    const { stage, historyFilter } = check(Joi.object({
      stage: Joi.string().valid('internal', 'master'),
      historyFilter: Joi.string().valid('all', 'new', 'known').default('all')
    }).default({}), req.body);
    const result = await service.search(req.user, uuid(req.params.id), { duplicateHistory: true, stages: stage ? [stage] : ['internal', 'master'] });
    if (result.outdated) throw Object.assign(new Error('Критерии поиска обновлены. Выполните повторный полный поиск перед экспортом дубликатов.'), { status: 409, code: 'SEARCH_CRITERIA_CHANGED' });
    if (result.state !== 'complete') throw Object.assign(new Error('Поиск ещё не завершён.'), {
      status: 409
    });
    const groups = stage ? result[stage].results : [...result.internal.results, ...result.master.results];
    const comparisons = groups.flatMap(group => (group.exportMatches || group.matches)
      .filter(match => historyFilter === 'all' || match.duplicateHistory?.status === historyFilter)
      .map(match => ({
        reference: group.reference,
        matched: match,
        algorithm: match.algorithm || result.parameters.comparisonAlgorithm || 'standard',
        matchedLoci: match.matchedLoci,
        details: match.details
      })));
    if (!comparisons.length) throw Object.assign(new Error('Нет дубликатов для выгрузки с выбранными параметрами.'), {
      status: 400
    });
    const {
      DuplicateExcelExportService
    } = require('../services/audit/duplicateExcelExportService');
    res.type('xlsx').attachment('Duplicates.xlsx').send(await new DuplicateExcelExportService().createWorkbookBuffer({
      comparisons,
      options: { includeFirstDetectionDate: true },
      metadata: {
        importFormat: 'genetic',
        searchedAt: result.completedAt,
        ignoredLoci: result.parameters.ignoredLoci || []
      }
    }));
  }));
  router.post('/searches/:id/staff-contaminations-xlsx', handle(async (req, res) => {
    const hex = Joi.string().pattern(/^#[0-9a-fA-F]{6}$/);
    const options = check(Joi.object({ colors: Joi.object({ fullMatch: hex, partialMatch: hex, partialMatchAllele: hex, noMatch: hex }) }).default({}), req.body);
    const result = await service.search(req.user, uuid(req.params.id), { stages: ['staff', 'staffProfiles'] });
    if (result.state !== 'complete') throw Object.assign(new Error('Поиск ещё не завершён.'), { status: 409 });
    const { StaffContaminationExcelExportService } = require('../services/audit/staffContaminationExcelExportService');
    workbookDownload(res, 'Контаминации_сотрудников.xlsx').send(await new StaffContaminationExcelExportService().createWorkbookBuffer({ result, colors: options.colors }));
  }));
  router.get('/searches/:id', handle(async (req, res) => {
    const result = await service.search(req.user, uuid(req.params.id), {
      duplicateHistory: true, matchesOnly: req.query.view === 'matches', archiveView: req.query.view === 'archive', streamView: true
    });
    if (!result[Symbol.asyncIterator]) return res.json(result);
    res.type('json');
    try { await pipeline(result, res); }
    catch (error) {
      // A broken stream must never be terminated with a successful partial JSON response.
      if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw error;
    }
  }));
  const targets = Joi.object().pattern(/^[0-9a-f-]{36}$/i, Joi.string().guid()).default({});
  router.post('/approval-preview', handle(async (req,res) => {
    const v=check(Joi.object({ids,existingTargets:targets}),req.body);
    res.json(await service.approvalPreview(req.user,v.ids,v.existingTargets));
  }));
  router.post('/approvals', handle(async (req,res) => {
    const v=check(Joi.object({ids,searchRunId:Joi.string().guid().required(),existingTargets:targets,idempotencyKey:Joi.string().guid().required()}),req.body);
    res.json(await service.submitApproval(req.user,v.ids,v.searchRunId,v.existingTargets,v.idempotencyKey));
  }));
  router.get('/approval-history', handle(async (req,res) => res.json(await service.ownApprovalHistory(req.user))));
  router.get('/approvals', handle(async (req,res) => res.json(await service.approvalList(req.user))));
  router.get('/master-publications', handle(async (req, res) => {
    const { page } = check(Joi.object({ page: Joi.string().pattern(/^[1-9]\d{0,4}$/).default('1') }), req.query);
    res.json(await service.masterPublicationList(req.user, Number(page)));
  }));
  router.get('/approvals/:id/rollback-preview', handle(async (req, res) =>
    res.json(await service.masterRollbackPreview(req.user, uuid(req.params.id)))));
  router.post('/approvals/:id/rollback', handle(async (req, res) => {
    const v = check(Joi.object({ reviewToken: Joi.string().hex().length(64).required(), reason: Joi.string().trim().min(1).max(2000).required() }), req.body);
    res.json(await service.rollbackMasterApproval(req.user, uuid(req.params.id), v.reviewToken, v.reason));
  }));
  router.get('/approvals/:id', handle(async (req,res) => res.json(await service.approvalDetail(req.user,uuid(req.params.id)))));
  router.post('/approvals/:id/decision', handle(async (req,res) => {
    const v=check(Joi.object({decision:Joi.string().valid('approve','return').required(),reviewToken:Joi.string().hex().length(64).required(),comment:Joi.string().max(20000).allow('').default('')}),req.body);
    res.json(await service.decideApproval(req.user,uuid(req.params.id),v.decision,v.reviewToken,v.comment));
  }));
  router.post('/publication-preview', handle(async (req, res) => {
    const value = check(Joi.object({
      ids
    }), req.body);
    res.json(await service.publicationPreview(req.user, value.ids));
  }));
  router.post('/publish', handle(async (req, res) => {
    const value = check(Joi.object({
      ids,
      searchRunId: Joi.string().guid().required(),
      existingTargets: Joi.object().pattern(/^[0-9a-f-]{36}$/i, Joi.string().guid())
    }), req.body);
    res.json(await service.publish(req.user, value.ids, value.searchRunId, value.existingTargets));
  }));
  router.post('/import-drafts', (req, res, next) => {
    try {
      require('../services/workspace/workspaceService').requireUpload(req.user);
      next();
    } catch (e) {
      next(e);
    }
  }, upload, handle(async (req, res) => {
    if (!req.files?.length || req.files.reduce((s, f) => s + f.size, 0) > 50 * 1024 * 1024) throw Object.assign(new Error('Выберите до 100 файлов, суммарно до 50 МиБ.'), {
      status: 400
    });
    res.json(draftResponse(req, await service.createDraft(req.user, req.files)));
  }));
  router.get('/import-drafts/:id', handle(async (req, res) => {
    const d = await service.draft(req.user, uuid(req.params.id));
    res.json(draftResponse(req, {
      id: d.id,
      revision: d.revision,
      rows: d.rows,
      committedAt: d.committed_at,
      resultIds: d.result_ids
    }));
  }));
  router.delete('/import-drafts/:id', handle(async (req, res) => {
    res.json(await service.deleteDraft(req.user, uuid(req.params.id)));
  }));
  router.patch('/import-drafts/:id/rows', handle(async (req, res) => {
    const value = check(Joi.object({
      revision,
      rows: Joi.array().max(10000).items(patch).required()
    }), req.body);
    const draft = await service.patchDraft(req.user, uuid(req.params.id), value.revision, value.rows);
    res.json(draftResponse(req, draft, value.rows));
  }));
  for (const op of ['validate', 'export', 'commit']) router.post('/import-drafts/:id/' + op, handle(async (req, res) => {
    const value = check(Joi.object({
        revision,
        ...(op === 'commit' ? {
          idempotencyKey: Joi.string().guid().required()
        } : {})
      }), req.body),
      id = uuid(req.params.id);
    if (op === 'validate') res.json(await service.validateDraft(req.user, id, value.revision));else if (op === 'export') {
      const draft = await service.draft(req.user, id);
      const names = [...new Set(draft.rows.filter(row => row.included).map(row => row.sourceFilename))];
      const filename = names.length === 1 && /\.txt$/i.test(names[0]) ? require('../utils/normalizedExcelLayout').geneMapperExportFilename(names[0]) : 'Генотипы.xlsx';
      workbookDownload(res, filename).send(await service.exportDraft(req.user, id, value.revision));
    } else res.json(await service.commitDraft(req.user, id, value.revision, value.idempotencyKey));
  }));
  router.use((e, req, res, next) => {
    const status = e.status || (String(e.code || '').startsWith('LIMIT_') ? 413 : ['23505', '42501'].includes(e.code) ? 409 : 500);
    res.status(status).json({
      message: status === 500 ? 'Не удалось выполнить операцию. Изменения не были записаны.' : e.status ? e.message : e.code === '23505' ? 'Объект с таким типом, годом и номером уже существует.' : 'Нужен актуальный полный поиск.',
      code: e.code || 'WORKSPACE_ERROR',
      ...(e.details ? {
        details: e.details
      } : {})
    });
  });
  return router;
};
