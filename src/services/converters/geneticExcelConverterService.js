const { createImportWorkbook } = require('../../utils/importWorkbook');
const { sortProfilesByObjectNumber } = require('../../utils/normalizedExcelLayout');
const { isAssignedNumberHeader } = require('../../utils/emergencyAssignedNumber');
const { FORMAT: IMPORT_V2, validateObject } = require('../../utils/objectImportV2');
const { parseProfileTable } = require('../workspace/importSourceService');
const XLSX = require('xlsx');
const { createHash } = require('node:crypto');
const { createConverterRuleMatcher } = require('../../utils/converterRuleScope');
const { groupDuplicateNumberSources } = require('../../utils/converterDuplicateNumbers');
const { LociTypeDetector } = require("../../utils/lociTypeDetector");
const { normalizeObjectName, geneticObjectKey, geneticProfileKey } = require("../../utils/profileImportFormat");
const { normalizeAlleleValue } = require("../../utils/alleleNormalizer");
const { informativeAlleles, isMissingAllele } = require("../../utils/alleleTokens");
const sourceDetector = require('./geneticSourceDetector');
const { parseGeneMapperTxt } = require('./geneMapperTxtParser');
const { adaptGeneMapper, applyGeneMapperCell, finalizeGeneMapper } = require('./geneMapperSourceAdapter');
const { parseNgsAstrWorkbook, suggestObjectNumber, applyNgsDecision } = require('./ngsAstrExcelParser');

class ConversionError extends Error {
  constructor(message, code = 'CONVERSION_ERROR', status = 400) { super(message); this.code = code; this.status = status; }
}

const hard = status => ['ERROR', 'NEEDS_REVIEW', 'CONFLICT'].includes(status);
const sameAlleles = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const validYear = year => Number.isInteger(year) && year >= 1900 && year <= 2100;

// Transfer workbooks already carry individual objects, including distinct
// profiles that may share an object number across years or expertise types.
function appendTransferWorkbook(result, workbook, file, checksum, info, defaultYear, issue) {
  const rows = parseProfileTable(file, checksum, workbook);
  info.sheet = rows[0]?.sourceLocation.sheet || workbook.SheetNames[0];
  info.headerRow = 1;
  info.objectColumn = 0;
  info.hasYearColumn = true;
  info.sourceFormat = IMPORT_V2;
  info.rowCount = rows.length;
  info.missingSourceYears = rows.filter(row => row.year == null).length;
  info.sourceLoci = [...new Set(rows.flatMap(row => Object.keys(row.strData)))];
  for (const row of rows) {
    const { sheet, row: rowNumber } = row.sourceLocation;
    const key = `${info.id}:transfer:${rowNumber}`;
    const year = row.year ?? defaultYear;
    const sourceLoci = Object.keys(row.strData);
    const profile = {
      ...row, key, year, transfer: true, sourceLoci,
      populatedLoci: sourceLoci.filter(locus => row.strData[locus].length),
      sources: [{ fileId: info.id, file: info.name, sheet, row: rowNumber, sourceLoci }],
      audit: []
    };
    const diagnostics = [
      ...row.sourceIssues.filter(entry => entry.code !== 'CONTROL'),
      ...validateObject(profile).filter(entry => entry.code !== 'TYPE' && !(entry.code === 'YEAR' && year == null))
    ];
    diagnostics.forEach((entry, index) => issue({
      id: `${key}:${index}`, profileKey: key, fileId: info.id, sourceFile: info.name, sourceSheet: sheet, sourceRow: rowNumber,
      objectNumber: row.objectNumber, locus: entry.locus || '', status: 'ERROR', code: entry.code, reason: entry.message,
      sourceCorrectionRequired: true
    }));
    result.profiles.push(profile);
  }
  result.catalogLoci = [...new Set([...result.catalogLoci, ...info.sourceLoci])];
  return rows.length;
}

// Plain Excel profiles can be metadata-only in a personal workspace.
function isProfileTable(sources) {
  return sources.every(source => !source.sourceFormat);
}

function originalCallText(cell) {
  return cell.hard ? (cell.unresolvedFormula ?? cell.rawValue) : cell.alleles.join(',');
}

function captureUnresolvedCalls(result, objects) {
  const callsByProfile = new Map();
  const conflicts = new Set(result.conflicts.filter(issue => issue.hard).map(issue => issue.id));
  for (const [key, object] of objects) for (const [locus, variants] of object.variants) {
    if (!variants.some(cell => cell.hard) && !conflicts.has(`merge:${key}:${locus}`)) continue;
    if (!callsByProfile.has(key)) callsByProfile.set(key, new Map());
    const text = [...new Set(variants.map(originalCallText).filter(Boolean))].join(' / ');
    callsByProfile.get(key).set(locus, { alleles: [], text, needsReview: true });
  }
  return callsByProfile;
}

function captureDuplicateRows(result, objects) {
  const rowsBySource = new Map(), invalidTransferLoci = new Map();
  for (const issue of result.issues) {
    if (!issue.hard || !issue.sourceCorrectionRequired || !issue.locus) continue;
    if (!invalidTransferLoci.has(issue.profileKey)) invalidTransferLoci.set(issue.profileKey, new Set());
    invalidTransferLoci.get(issue.profileKey).add(issue.locus);
  }
  const groups = groupDuplicateNumberSources(result.profiles).map(group => group.map(({ profile, source }) => {
    const row = { profileKey: profile.key, objectNumber: profile.objectNumber, year: profile.year,
      source, calls: new Map() };
    if (profile.transfer) {
      for (const locus of source.sourceLoci) {
        const alleles = profile.strData[locus] || [];
        const needsReview = invalidTransferLoci.get(profile.key)?.has(locus) === true;
        row.calls.set(locus, { alleles: needsReview ? [] : alleles, text: alleles.join(','), needsReview });
      }
    } else {
      rowsBySource.set(`${source.fileId}:${source.sheet}:${source.row}`, row);
    }
    return row;
  }));
  for (const object of objects.values()) {
    if (!object.sources.some(source => rowsBySource.has(`${source.fileId}:${source.sheet}:${source.row}`))) continue;
    for (const [locus, variants] of object.variants) for (const cell of variants) {
      // The variant ID points to the tabular row, even when GeneMapper reports
      // a different physical TXT line for each locus in that row.
      const row = rowsBySource.get(cell.id.slice(0, cell.id.lastIndexOf(':')));
      if (!row) continue;
      const text = originalCallText(cell);
      const previous = row.calls.get(locus);
      if (!previous?.text) row.calls.set(locus, { alleles: cell.hard ? [] : cell.alleles, text, needsReview: cell.hard });
      else if (text && text !== previous.text) row.calls.set(locus, { alleles: [], text: `${previous.text} / ${text}`, needsReview: true });
      else if (cell.hard) Object.assign(previous, { alleles: [], needsReview: true });
    }
  }
  return groups;
}

class GeneticExcelConverterService {
  constructor() {
    this.detector = new LociTypeDetector();
    this.sourceCache = new Map();
    this.workbookCache = new Map();
    this.normalizationCache = new Map();
    this.sheetRows = new WeakMap();
  }

  readSource(buffer, settings, filename, checksum) {
    if (/\.txt$/i.test(filename || '')) {
      const geneMapper = parseGeneMapperTxt(buffer, { filename, encoding: settings.encoding, allowHeaderless: true });
      return { detection: { format: sourceDetector.GENEMAPPER_FORMAT, confidence: 'HIGH' }, geneMapper };
    }
    const workbookKey = checksum ?? createHash('sha256').update(buffer).digest('hex');
    const cacheKey = workbookKey + JSON.stringify([settings.format, settings.sheetName, settings.detailSheetName, settings.resultHeaderRow, settings.detailHeaderRow]);
    for (const [key, entry] of this.sourceCache) if (Date.now() - entry.createdAt > 300000) this.sourceCache.delete(key);
    if (this.sourceCache.has(cacheKey)) return this.sourceCache.get(cacheKey).source;
    for(const [key,item] of this.workbookCache)if(Date.now()-item.createdAt>300000)this.workbookCache.delete(key);
    let workbook=this.workbookCache.get(workbookKey)?.workbook;
    if(!workbook){
      workbook=XLSX.read(Buffer.from(buffer),{type:'buffer',cellDates:false,sheetRows:20001});
      const size=Buffer.byteLength(JSON.stringify(workbook)),limit=64*1024*1024;
      if(size<=limit){while(this.workbookCache.size>=16||[...this.workbookCache.values()].reduce((n,item)=>n+item.size,0)+size>limit)this.workbookCache.delete(this.workbookCache.keys().next().value);this.workbookCache.set(workbookKey,{workbook,size,createdAt:Date.now()});}
    }
    const detection = sourceDetector.detectSourceFormat(workbook, settings);
    const ngs = detection.format === sourceDetector.NGS_FORMAT ? parseNgsAstrWorkbook(workbook, detection) : null;
    const source = { workbook, detection, ngs };
    // Кэш только неизменяемого разбора. Решения и данные отделения сюда не попадают.
    if (ngs) {
      const size = Buffer.byteLength(JSON.stringify(source));
      const limit = 64 * 1024 * 1024;
      if (size <= limit) {
        while (this.sourceCache.size >= 100 || [...this.sourceCache.values()].reduce((sum, item) => sum + item.size, 0) + size > limit) this.sourceCache.delete(this.sourceCache.keys().next().value);
        this.sourceCache.set(cacheKey, { source, size, createdAt: Date.now() });
      }
    }
    return source;
  }

  readSheetRows(sheet, reusable) {
    if (!reusable) return sourceDetector.readRows(sheet);
    const cached = this.sheetRows.get(sheet);
    if (cached) return cached;
    const rows = sourceDetector.readRows(sheet);
    // Keep only the most recently read table, tied to the source sheet lifetime.
    this.sheetRows = new WeakMap([[sheet, rows]]);
    return rows;
  }

  normalize(raw,locus,decision) {
    if(decision||String(raw).length>500)return normalizeAlleleValue(raw,locus,decision);
    const key=JSON.stringify([locus,raw]);
    if(this.normalizationCache.has(key))return this.normalizationCache.get(key);
    const value=normalizeAlleleValue(raw,locus);
    if(this.normalizationCache.size>=4096)this.normalizationCache.delete(this.normalizationCache.keys().next().value);
    this.normalizationCache.set(key,value);return value;
  }
  convertObject(files, options, panels, profileKey) {
    const { profiles: [profile], issues, conflicts, countEmptyProfiles } = this.convertObjects(files, options, panels, [profileKey]);
    return { profile, issues, conflicts, countEmptyProfiles };
  }

  convertObjects(files, options, panels, profileKeys) {
    if (!Array.isArray(profileKeys) || !profileKeys.length || profileKeys.length > 50000 ||
        profileKeys.some(key => typeof key !== 'string' || !key || key.length > 256)) {
      throw new ConversionError('Некорректный список объектов для пересчёта.');
    }
    const keys = new Set(profileKeys);
    const result = this.convert(files, options, panels, null, keys);
    if (result.profiles.length !== keys.size) {
      throw new ConversionError('Часть объектов не найдена в выбранных файлах.', 'CONVERTER_OBJECT_PREVIEW_UNAVAILABLE', 409);
    }
    return {
      profiles: result.profiles,
      catalogLoci: result.catalogLoci,
      issues: result.issues.filter(issue => keys.has(issue.profileKey)),
      conflicts: result.conflicts,
      bulkDecisions: result.bulkDecisions,
      countEmptyProfiles: options.allowEmptyExcelProfiles === true
    };
  }

  convert(files, options = {}, panels = [], referenceService = null, onlyProfileKeys = null,
    { captureDuplicates = false, preserveErrors = false } = {}) {
    if (!Array.isArray(files) || !files.length || files.length > 100) throw new ConversionError('Выберите от 1 до 100 файлов Excel или GeneMapper TXT.');
    if (files.some(file => !Buffer.isBuffer(file?.buffer))) throw new ConversionError('Некорректные файлы.');
    if (files.reduce((sum, file) => sum + file.buffer.length, 0) > 50 * 1024 * 1024) throw new ConversionError('Общий размер файлов превышает 50 МиБ.');
    if (!options || typeof options !== 'object' || Array.isArray(options) || JSON.stringify(options).length > 2 * 1024 * 1024) throw new ConversionError('Некорректные или слишком большие настройки конвертации.');
    for (const key of ['files', 'cells', 'conflicts', 'objects', 'rows']) if (options[key] != null && (typeof options[key] !== 'object' || Array.isArray(options[key]))) throw new ConversionError('Некорректные настройки решений.');
    if (options.rules != null && (!Array.isArray(options.rules) || options.rules.length > 1000 || options.rules.some(rule => !rule || typeof rule !== 'object' || typeof rule.code !== 'string'))) throw new ConversionError('Некорректные массовые правила.');
    let matchRule;
    try { matchRule = createConverterRuleMatcher(options.rules || []); } catch { throw new ConversionError('Некорректные массовые правила.'); }
    if (options.objects && Object.values(options.objects).some(value => typeof value !== 'string')) throw new ConversionError('Номер объекта должен быть строкой.');
    if (options.usePanels === false) panels = [];
    const allowEmptyExcelProfiles = options.allowEmptyExcelProfiles === true;
    const result = { version: 1, importFormat: options.importFormat || 'genetic', files: [], profiles: [], catalogLoci: this.detector.getAllSupportedLoci(), sourceLoci: [], detectedPanels: [], issues: [], conflicts: [], summary: {} };
    const objects = new Map();
    let originalRows = 0, unchanged = 0, fixed = 0;
    const issue = data => result.issues.push({ hard: hard(data.status), ...data });
    for (let fileIndex = 0; fileIndex < files.length; fileIndex++) {
      const file = files[fileIndex];
      if (!/\.(?:xlsx|xls|txt)$/i.test(file.originalname || '') || !Buffer.isBuffer(file.buffer) || file.buffer.length > 10 * 1024 * 1024) throw new ConversionError('Поддерживаются .xlsx/.xls/.txt размером до 10 МиБ на файл.');
      if (!/\.txt$/i.test(file.originalname) && !(file.buffer[0] === 0x50 && file.buffer[1] === 0x4b || file.buffer.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0])))) throw new ConversionError('Содержимое файла не соответствует Excel .xlsx/.xls.');
      const checksum = createHash('sha256').update(file.buffer).digest('hex');
      const fileId = `${fileIndex}-${checksum.slice(0, 20)}`;
      const settings = options.files?.[fileId] || {};
      if (typeof settings !== 'object' || Array.isArray(settings) || settings.columns != null && (typeof settings.columns !== 'object' || Array.isArray(settings.columns))) throw new ConversionError('Некорректные настройки файла.');
      const year = settings.year == null || settings.year === '' ? null : Number(settings.year);
      if (year != null && (!Number.isInteger(year) || year < 1900 || year > 2100)) throw new ConversionError(`Укажите год для файла ${file.originalname} целым числом от 1900 до 2100.`);
      const info = { id: fileId, name: file.originalname, year, sheets: [], sheet: null, headerRow: null, objectColumn: null, objectCandidates: [], sourceLoci: [], rowCount: 0, detectedPanelId: null, panelCandidates: [], columns: [] };
      result.files.push(info);
      let workbook, detection, ngs, geneMapper, gene;
      try {
        ({ workbook, detection, ngs, geneMapper } = this.readSource(file.buffer, { ...settings, encoding: settings.encoding || options.txtEncoding }, file.originalname, checksum));
        if (geneMapper && !onlyProfileKeys) {
          gene = adaptGeneMapper(geneMapper, settings, panels, options.usePanels !== false);
          workbook = gene.workbook;
          info.geneMapper = gene.preview;
          info.yearConfirmed = year != null;
        }
      }
      catch (error) { throw new ConversionError(`Не удалось прочитать файл ${file.originalname}: ${error.message}`); }
      if (onlyProfileKeys && (ngs || geneMapper || workbook.Custprops?.DNAProfileSourceFormat === IMPORT_V2)) {
        throw new ConversionError('Для этого формата нужна полная проверка.', 'CONVERTER_OBJECT_PREVIEW_UNAVAILABLE', 409);
      }
      info.sourceFormat = detection.format;
      info.detection = detection;
      info.sheets = sourceDetector.meaningfulSheets(workbook);
      if (workbook.Custprops?.DNAProfileSourceFormat === IMPORT_V2) {
        try { originalRows += appendTransferWorkbook(result, workbook, file, checksum, info, year, issue); }
        catch (error) { throw new ConversionError(error.message, 'INVALID_TRANSFER_WORKBOOK', error.status || 400); }
        if (originalRows > 50000) throw new ConversionError('Превышен лимит 50 000 исходных строк. Разделите загрузку.');
        continue;
      }
      const preferred = info.sheets.filter(name => name.trim().toLowerCase() === 'sbt_horizont');
      info.sheet = settings.sheetName || (preferred.length === 1 ? preferred[0] : info.sheets.length === 1 ? info.sheets[0] : null);
      const base = { fileId, sourceFile: info.name, sourceSheet: info.sheet || '', sourceRow: null, objectNumber: '', locus: '', rawValue: '', normalizedValue: '' };
      if (geneMapper) {
        originalRows += geneMapper.rowCount;
        if (originalRows > 50000) throw new ConversionError('Превышен лимит 50 000 исходных строк.');
        for (const sample of gene.preview.samples) {
          const sampleSource = { ...base, objectNumber: sample.sampleName, geneMapperSampleName: sample.sampleName };
          if (!sample.included) issue({ ...sampleSource, id: `${fileId}:sample:${sample.sampleIndex}`, code: 'GENEMAPPER_SAMPLE_EXCLUDED', status: 'WARNING', reason: sample.reason });
          if (options.usePanels !== false && sample.included && sample.multiplePanels && !sample.panelId) issue({ ...sampleSource, id: `${fileId}:sample-panel:${sample.sampleIndex}`, code: 'GENEMAPPER_MULTIPLE_PANELS', status: 'NEEDS_REVIEW', reason: 'У образца несколько исходных панелей. Явно выберите панель образца перед экспортом.' });
          if (sample.included && result.importFormat === 'emergency' && (!sample.emergency.assignedNumber || sample.emergency.assignedNumber.length > 100 || !/^\d{1,12}$/.test(sample.emergency.shippingNumber))) issue({ ...sampleSource, id: `${fileId}:sample-emergency:${sample.sampleIndex}`, code: 'GENEMAPPER_EMERGENCY_METADATA', status: 'NEEDS_REVIEW', reason: 'Заполните номер, присвоенный в в/ч, и числовой номер привоза для образца ЧС.' });
        }
      }
      let ngsSheet;
      if (ngs) {
        info.sheet = detection.resultSheet || '';
        info.ngs = { ...ngs, records: ngs.records.map(record => ({ ...record })), suggestedObjectNumber: suggestObjectNumber(info.name) };
        issue({ ...base, id: `${fileId}:format`, code: 'NGS_FORMAT_DETECTED', status: 'OK', reason: `Распознан NGS ASTR+. Уверенность: ${detection.confidence}.` });
        for (const [index, entry] of ngs.structuralIssues.entries()) issue({ ...base, ...entry, id: `${fileId}:ngs:structure:${index}`, status: 'ERROR' });
        if (ngs.structuralIssues.length) continue;
        if (ngs.records.length > 510) throw new ConversionError('В NGS-файле более 510 маркеров. Разделите источник.');
        const objectNumber = normalizeObjectName(settings.objectNumber || info.ngs.suggestedObjectNumber);
        info.ngs.objectNumber = objectNumber;
        info.ngs.objectConfirmed = settings.objectConfirmed === true && typeof settings.objectNumber === 'string' && Boolean(objectNumber) && objectNumber.length <= 100;
        if (!info.ngs.objectConfirmed) issue({ ...base, id: `${fileId}:ngs:object`, code: 'NGS_OBJECT_REQUIRED', status: 'NEEDS_REVIEW', reason: 'Укажите и явно подтвердите полный номер объекта NGS-файла. Предложение из имени файла не подтверждено.' });
        const ngsHeaders = ngs.records.map(record => record.locus === 'AMEL' ? 'AMEL' : record.originalLocus);
        ngsSheet = XLSX.utils.aoa_to_sheet([['Объект', ...ngsHeaders], [objectNumber || '(номер не подтверждён)', ...ngs.records.map(record => record.rawGenotype)]]);
      }
      if (!info.sheet || !info.sheets.includes(info.sheet)) { issue({ ...base, id: `${fileId}:sheet`, code: 'SELECT_SHEET', status: 'NEEDS_REVIEW', reason: 'Выберите содержательный лист Excel.' }); continue; }
      const sheet = ngsSheet || workbook.Sheets[info.sheet];
      let rows;
      try { rows = this.readSheetRows(sheet, !ngs && !gene); } catch (error) { throw new ConversionError(error.message); }
      const summarizeMissing = options.summarizeMissingCells === true && !ngs && !gene && !referenceService;
      info.headerCandidates = sourceDetector.headerCandidates(rows);
      info.sampleRows = rows.slice(0, 30).map((row, index) => ({ row: index + 1, values: row.slice(0, 12).map(value => String(value).slice(0, 100)) }));
      const headersFound = info.headerCandidates;
      const tied = headersFound.length > 1 && headersFound[0].lociCount === headersFound[1].lociCount && headersFound[0].hasObject === headersFound[1].hasObject;
      info.headerRow = ngs || gene ? 1 : settings.headerRow ?? (!tied ? headersFound[0]?.row : null);
      if (!Number.isInteger(info.headerRow) || info.headerRow < 1 || info.headerRow > rows.length) { issue({ ...base, sourceSheet: info.sheet, id: `${fileId}:header`, code: 'SELECT_HEADER', status: 'NEEDS_REVIEW', reason: 'Не найдена однозначная строка заголовков с минимум тремя локусами. Укажите строку.' }); continue; }
      const headers = [...rows[info.headerRow - 1]];
      const width = Math.max(...rows.map(row => row.length));
      while (headers.length < width) headers.push('');
      const dataRows = rows.slice(info.headerRow).filter(row => row.some(value => String(value).trim() !== ''));
      const yearColumns = headers.map((header, index) => sourceDetector.isYearColumn(header) ? index : -1).filter(index => index >= 0);
      const sourceYears = row => [...new Set(yearColumns.map(index => String(row[index] ?? '').trim()).filter(Boolean).map(Number))];
      if (yearColumns.length) {
        info.hasYearColumn = true;
        info.missingSourceYears = dataRows.filter(row => !sourceYears(row).length).length;
      }
      info.rowCount = dataRows.length;
      info.objectCandidates = sourceDetector.objectCandidates(headers, dataRows);
      info.objectColumn = ngs || gene ? 0 : settings.objectColumn ?? sourceDetector.chooseObjectColumn(info.objectCandidates, dataRows);
      info.columns = headers.map((value, index) => ({ index, letter: XLSX.utils.encode_col(index), header: String(value ?? ''), locus: this.detector.getCanonicalLocusName(value), ignored: false }));
      if (!Number.isInteger(info.objectColumn) || info.objectColumn < 0 || info.objectColumn >= headers.length) { issue({ ...base, sourceSheet: info.sheet, sourceRow: info.headerRow, id: `${fileId}:object`, code: 'SELECT_OBJECT', status: 'NEEDS_REVIEW', reason: 'Выберите колонку полного номера объекта; значения колонок-кандидатов различаются либо колонка не найдена.' }); continue; }
      info.objectHeader = String(headers[info.objectColumn] ?? '');
      const mapped = [], unmappedForExport = [];
      for (const column of info.columns) {
        if (column.index === info.objectColumn) continue;
        if (isAssignedNumberHeader(column.header)) { column.ignored = true; continue; }
        const choice = settings.columns?.[column.index];
        if (choice?.ignore === true || (!choice && (sourceDetector.isServiceColumn(column.header) || info.objectCandidates.some(candidate => candidate.index === column.index && dataRows.every(row => normalizeObjectName(row[column.index]) === normalizeObjectName(row[info.objectColumn])))))) { column.ignored = true; continue; }
        if (choice?.locus) column.locus = this.detector.getCanonicalLocusName(choice.locus);
        if (!column.locus && !column.header.trim() && !dataRows.some(row => String(row[column.index] ?? '').trim() !== '')) { column.ignored = true; continue; }
        if (gene && !column.locus && ![...gene.rowMetadata.values()].some(row => row.records[column.index - 1])) {
          column.ignored = true;
          issue({ ...base, id: `${fileId}:service-column:${column.index}`, code: 'GENEMAPPER_SERVICE_MARKER', status: 'WARNING', rawValue: column.header, reason: 'Маркер встречается только в исключённых служебных образцах; в обычные профили не включён.' });
          continue;
        }
        if (!column.locus) {
          column.suggestions = sourceDetector.suggestLoci(column.header);
          issue({ ...base, sourceSheet: info.sheet, sourceRow: info.headerRow, id: `${fileId}:column:${column.index}`, column: column.index, code: ngs ? 'NGS_UNKNOWN_LOCUS' : 'UNKNOWN_LOCUS', status: 'ERROR', rawValue: column.header, reason: 'Неизвестный столбец: сопоставьте с локусом или явно игнорируйте.', suggestions: column.suggestions });
          if (preserveErrors && !ngs) unmappedForExport.push({ ...column,
            locus: `Исходный столбец ${column.letter}${column.header ? `: ${column.header}` : ''}` });
          continue;
        }
        mapped.push(column);
      }
      for (const [column, choice] of Object.entries(settings.columns || {})) issue({ ...base, sourceSheet: info.sheet, sourceRow: info.headerRow, id: `${fileId}:mapping:${column}`, code: 'COLUMN_DECISION', status: 'AUTO_FIXED', rawValue: headers[Number(column)] || '', normalizedValue: choice.ignore ? 'Игнорировать' : choice.locus || '', reason: 'Явное решение о колонке источника.', userDecision: choice });
      info.sourceLoci = [...new Set(mapped.map(column => column.locus))];
      if (info.sourceLoci.length < 3) { issue({ ...base, sourceSheet: info.sheet, id: `${fileId}:loci`, code: 'INSUFFICIENT_LOCI', status: 'ERROR', reason: 'В источнике нужно минимум три распознанных локуса.' }); continue; }
      if (unmappedForExport.length) info.unmappedExportLoci = unmappedForExport.map(column => column.locus);
      info.panelCandidates = sourceDetector.panelCandidates(info.sourceLoci, panels);
      if (ngs) info.panelCandidates.push(...panels.filter(panel => !info.panelCandidates.some(candidate => candidate.id === panel.id)).map(panel => ({ id: panel.id, name: panel.name, matches: 0, expected: panel.lociOrder.length, missing: panel.lociOrder, extra: info.sourceLoci, score: 0, exact: false })));
      const exact = info.panelCandidates.filter(panel => panel.exact);
      if (options.usePanels !== false && settings.panelId && !panels.some(panel => panel.id === settings.panelId)) throw new ConversionError('Выбранная панель недоступна в активном отделении.', 'PANEL_NOT_FOUND', 404);
      info.detectedPanelId = options.usePanels === false || settings.panelId === '' ? null : settings.panelId || (!ngs && exact.length === 1 ? exact[0].id : null);
      if (gene) {
        const selectedPanels = new Set(gene.preview.samples.filter(sample => sample.included).map(sample => sample.panelId));
        info.detectedPanelId = selectedPanels.size === 1 ? [...selectedPanels][0] : null;
      }
      if (referenceService) info.reference = referenceService.describe(info.detectedPanelId, settings.referenceSetId);
      info.panelLoci = panels.find(panel => panel.id === info.detectedPanelId)?.lociOrder || [];
      for (let index = info.headerRow; index < rows.length; index++) {
        const row = rows[index];
        if (!row.some(value => String(value).trim() !== '')) continue;
        if (!gene) originalRows++;
        if (originalRows > 50000) throw new ConversionError('Превышен лимит 50 000 исходных строк. Разделите загрузку.');
        const objectCell = sheet[XLSX.utils.encode_cell({ r: index, c: info.objectColumn })];
        const rowId = `${fileId}:${info.sheet}:${index + 1}`;
        if (options.rows?.[rowId]?.ignore === true) {
          if (!onlyProfileKeys) issue({ ...base, sourceSheet: info.sheet, sourceRow: index + 1, id: rowId, status: 'AUTO_FIXED', code: 'IGNORED_ROW', reason: 'Строка исключена пользователем.', userDecision: { ignore: true } });
          continue;
        }
        const objectId = `${rowId}:object`;
        const rawObject = String((objectCell?.t === 'n' ? objectCell.w || objectCell.v : row[info.objectColumn]) ?? '');
        const objectNumber = normalizeObjectName(options.objects?.[objectId] ?? rawObject);
        const geneRow = gene?.rowMetadata.get(index + 1);
        if (!objectNumber || objectNumber.length > 100) {
          if (!onlyProfileKeys) issue({ ...base, sourceSheet: info.sheet, sourceRow: index + 1, objectNumber,
            ...(geneRow ? { geneMapperSampleName: geneRow.sample.sampleName } : {}), id: objectId, code: 'INVALID_OBJECT', status: 'ERROR', reason: 'Укажите полный номер объекта длиной до 100 символов.' });
          continue;
        }
        const years = sourceYears(row);
        const rowYear = validYear(years[0]) && years.length === 1 ? years[0] : year;
        const identity = rowYear == null ? `legacy:${geneticObjectKey(objectNumber)}` : geneticProfileKey(rowYear, objectNumber);
        const key = gene && options.mergeGeneMapperSources !== true ? `${fileId}:${rowYear ?? 'legacy'}:${objectNumber}` : identity;
        if (onlyProfileKeys && !onlyProfileKeys.has(key)) continue;
        const source = { ...base, sourceSheet: info.sheet, sourceRow: index + 1, objectNumber,
          ...(geneRow ? { geneMapperSampleName: geneRow.sample.sampleName } : ngs ? {} : { profileKey: key }) };
        const invalidSourceYear = years.length > 1 || years.some(value => !validYear(value));
        if (invalidSourceYear) {
          issue({ ...source, id: `${rowId}:year`, code: 'INVALID_SOURCE_YEAR', status: 'ERROR', reason: 'Проверьте год в исходной строке. Укажите один год от 1900 до 2100.' });
        }
        const rowPanelId = geneRow ? geneRow.sample.panelId : info.detectedPanelId;
        const sampleMarkers = geneRow && new Set(geneRow.sample.markerKeys);
        const rowSourceLoci = geneRow ? [...new Set(mapped.filter(column => sampleMarkers.has(geneMapper.markers[column.index - 1].key)).map(column => column.locus))] : info.sourceLoci;
        if (!objects.has(key)) objects.set(key, { objectNumber, year: rowYear, sourceLoci: new Set(), panelIds: new Set(), sources: [], variants: new Map(), audit: [], counts: { unchanged: 0, autoFixed: 0 } });
        const object = objects.get(key);
        if (!gene && !ngs) {
          object.assignedNumbers ||= new Set();
          headers.forEach((header, column) => {
            const value = String(row[column] ?? '').trim();
            if (isAssignedNumberHeader(header) && value) object.assignedNumbers.add(value);
          });
        }
        if (geneRow) object.emergency = geneRow.sample.emergency;
        if (rawObject !== objectNumber) { const entry = { ...source, id: objectId, rawValue: rawObject, normalizedValue: objectNumber, status: 'AUTO_FIXED', code: options.objects?.[objectId] != null ? 'OBJECT_DECISION' : 'OBJECT_NORMALIZED', hard: false, reason: options.objects?.[objectId] != null ? 'Полный номер объекта исправлен пользователем.' : 'Убраны лишние пробелы в полном номере объекта.', userDecision: options.objects?.[objectId] != null ? { value: objectNumber } : null }; issue(entry); object.audit.push(entry); }
        object.sources.push({ fileId, file: info.name, sheet: info.sheet, row: index + 1, headerRow: info.headerRow, objectColumn: info.objectColumn, sourceLoci: rowSourceLoci, detectedPanelId: rowPanelId,
          ...(invalidSourceYear && preserveErrors ? { unresolvedYear: [...new Set(yearColumns.map(column => String(row[column] ?? '').trim()).filter(Boolean))].join(' / ') } : {}),
          ...(geneRow ? { sourceFormat: sourceDetector.GENEMAPPER_FORMAT, geneMapper: { sampleName: geneRow.sample.sampleName, panelNames: geneRow.sample.panelNames, sampleTypes: geneRow.sample.sampleTypes, reportRow: geneRow.reportRow } } : {}),
          ...(ngs ? { sourceFormat: sourceDetector.NGS_FORMAT, objectConfirmed: info.ngs.objectConfirmed, originalObjectSuggestion: info.ngs.suggestedObjectNumber, qcSummary: { resultRows: ngs.resultCount, detailRows: ngs.detailCount, needsReview: ngs.records.filter(record => record.qc.status === 'NEEDS_REVIEW').length } } : {}) });
        if (ngs) for (const column of info.columns.filter(column => column.ignored && column.index > 0)) {
          const record = ngs.records[column.index - 1];
          object.audit.push({ ...source, id: `${fileId}:ngs:excluded:${column.index}`, locus: column.locus || '', code: 'NGS_LOCUS_EXCLUDED', status: 'WARNING', hard: false, reason: 'Маркер явно исключён пользователем; исходные данные сохранены.', ngs: record, userDecision: settings.columns?.[column.index] });
        }
        rowSourceLoci.forEach(locus => object.sourceLoci.add(locus));
        if (rowPanelId) object.panelIds.add(rowPanelId);
        for (const column of unmappedForExport) {
          if (geneRow && !geneRow.records[column.index - 1]) continue;
          const actualCell = sheet[XLSX.utils.encode_cell({ r: index, c: column.index })];
          const rawValue = actualCell?.f && actualCell.v == null ? `=${actualCell.f}` : String(row[column.index] ?? '');
          if (!object.variants.has(column.locus)) object.variants.set(column.locus, []);
          object.variants.get(column.locus).push({ ...source, hard: true, rawValue, alleles: [],
            id: `${fileId}:${info.sheet}:${index + 1}:${column.index}` });
        }
        for (const column of mapped) {
          if (geneRow && !geneRow.records[column.index - 1]) continue;
          const locus = column.locus;
          const cellId = `${fileId}:${info.sheet}:${index + 1}:${column.index}`;
          const rawValue = String(row[column.index] ?? '');
          const sourceCell = XLSX.utils.encode_cell({ r: index, c: column.index });
          const actualCell = sheet[sourceCell];
          const original = this.normalize(rawValue, locus);
          const originalCode = actualCell?.f && actualCell.v == null ? 'FORMULA_WITHOUT_RESULT' : original.events.find(event => event.hard)?.code || original.events[0]?.code || 'OK';
          const rule = options.rules?.length ? matchRule({ fileId, code: originalCode, rawValue, locusType: this.detector.detectLocusType(locus), locus, sheetName: info.sheet, column: column.index, row: index + 1 }) : undefined;
          const decision = options.cells?.[cellId] || (!ngs ? rule?.decision : null);
          const normalized = decision ? this.normalize(rawValue, locus, decision) : original;
          const cell = { ...source, id: cellId, locus, column: column.index, ruleCode: originalCode, rawValue, normalizedValue: normalized.normalizedValue, status: normalized.status, hard: normalized.hard, code: normalized.events.find(event => event.hard)?.code || normalized.events[0]?.code || 'OK', reason: normalized.events.map(event => event.reason).join(' '), events: normalized.events, alleles: normalized.alleles, userDecision: decision || null };
          if (geneRow?.records[column.index - 1]) Object.assign(cell, applyGeneMapperCell(geneRow.records[column.index - 1], locus, decision, settings));
          if (ngs) {
            const record = ngs.records[column.index - 1];
            Object.assign(cell, applyNgsDecision(record, locus, decision), { sourceRow: record.resultRows[0]?.sourceRow || record.detailRows[0]?.sourceRow });
            const { ngs: evidence, ...previewCell } = cell;
            Object.assign(info.ngs.records[column.index - 1], { cell: previewCell });
          }
          if (referenceService) {
            cell.reference = { ...referenceService.evaluate(rawValue, locus, rowPanelId, settings.referenceSetId), decision: decision || null, appliedValue: cell.normalizedValue };
            if (cell.status === 'OK' && cell.reference.status === 'NO_REFERENCE_EVIDENCE') Object.assign(cell, { status: 'WARNING', code: 'NO_REFERENCE_EVIDENCE', reason: cell.reference.reason });
          }
          if (actualCell?.f && actualCell.v == null) Object.assign(cell, { status: 'ERROR', hard: true, code: 'FORMULA_WITHOUT_RESULT', reason: 'Формула не содержит сохранённого результата. Пересчитайте исходный файл или задайте значение вручную.' });
          if (decision && actualCell?.f && actualCell.v == null && !normalized.hard) Object.assign(cell, { status: normalized.status, hard: false, code: 'USER_DECISION', reason: 'Пользователь явно задал результат вместо формулы.' });
          if (preserveErrors && cell.code === 'FORMULA_WITHOUT_RESULT') cell.unresolvedFormula = `=${actualCell.f}`;
          if (decision && !ngs && !options.cells?.[cellId] && decision === rule?.decision && typeof rule.bulkOperation === 'string') {
            const batches = result.bulkDecisions ||= Object.create(null);
            const stats = batches[rule.bulkOperation] ||= { matched: 0, accepted: 0, needsReview: 0, warnings: 0, specialWarnings: 0, value: cell.normalizedValue, mixedValues: false };
            stats.matched++;
            if (cell.hard) stats.needsReview++; else stats.accepted++;
            if (cell.normalizedValue !== stats.value) stats.mixedValues = true;
            if (cell.status === 'WARNING') stats.warnings++;
            if (cell.events.some(event => event.code === 'SPECIAL_ALLELE')) stats.specialWarnings++;
          }
          if (cell.status === 'OK') { object.counts.unchanged++; if (ngs || geneRow?.records[column.index - 1] || cell.reference?.hasData) object.audit.push(cell); }
          else if (summarizeMissing && !decision && !cell.hard && cell.code === 'MISSING_VALUE') {
            // A placeholder is already resolved. Keep totals and merge evidence.
            object.counts.autoFixed++;
          }
          else {
            if (!gene && !ngs) cell.sourceCell = sourceCell;
            issue(cell);
            object.audit.push(cell);
            if (cell.events.some(event => event.status === 'AUTO_FIXED')) object.counts.autoFixed++;
          }
          if (!object.variants.has(locus)) object.variants.set(locus, []);
          object.variants.get(locus).push(cell);
        }
      }
    }
    for (const [key, object] of objects) {
      unchanged += object.counts.unchanged;
      fixed += object.counts.autoFixed;
      if (object.year == null && new Set(object.sources.map(source => source.fileId)).size > 1) {
        issue({ id: `year:${key}`, profileKey: key, objectNumber: object.objectNumber, status: 'NEEDS_REVIEW', code: 'MISSING_SOURCE_YEAR',
          reason: `Объект «${object.objectNumber}» встретился в нескольких файлах. Укажите год каждого файла, чтобы правильно объединить данные.` });
      }
      const strData = Object.fromEntries(result.catalogLoci.map(locus => [locus, []]));
      for (const [locus, variants] of object.variants) {
        const conflictId = `merge:${key}:${locus}`;
        const decision = options.conflicts?.[conflictId];
        if (variants.length === 1 && !decision) {
          strData[locus] = variants[0].alleles;
          continue;
        }
        const rank = cell => !cell.alleles.length ? 0 : !informativeAlleles(cell.alleles).length ? 1 : cell.alleles.some(allele => !informativeAlleles([allele]).length) || cell.hard ? 2 : 3;
        const sorted = [...variants].sort((a, b) => rank(b) - rank(a));
        const best = sorted[0];
        const bestKnown = informativeAlleles(best.alleles);
        const conflicting = sorted.filter(cell => rank(cell) >= 2 && (rank(cell) === rank(best) ? !sameAlleles(cell.alleles, best.alleles) : informativeAlleles(cell.alleles).some(allele => !bestKnown.includes(allele))));
        let selected = best.alleles;
        if (conflicting.length || decision) {
          let resolved = false, manualError = '';
          if (decision?.sourceId) {
            const chosen = variants.find(cell => cell.id === decision.sourceId && !cell.hard);
            if (chosen) { selected = chosen.alleles; resolved = true; }
          } else if (decision?.action === 'manual') {
            const normalized = normalizeAlleleValue(decision.value, locus);
            selected = normalized.alleles;
            if (!normalized.hard) resolved = true;
            else manualError = normalized.events.map(event => event.reason).join(' ');
          }
          const conflict = { id: conflictId, profileKey: key, objectNumber: object.objectNumber, locus, status: resolved ? 'AUTO_FIXED' : 'CONFLICT', hard: !resolved, code: conflicting.length ? 'REPEATED_RESULT' : 'MANUAL_RESULT', reason: manualError || (resolved ? (conflicting.length ? 'Конфликт повторного исследования разрешён пользователем.' : 'Итоговое значение изменено пользователем.') : 'Разные результаты повторного исследования: выберите источник или введите значение.'), variants: variants.filter(cell => cell.alleles.length), normalizedValue: selected.join(','), userDecision: decision || null, sourceFile: '', sourceSheet: '', sourceRow: null, rawValue: '' };
          if (referenceService && decision?.action === 'manual') conflict.reference = { ...referenceService.evaluate(decision.value, locus, object.panelIds.size === 1 ? [...object.panelIds][0] : null), decision, appliedValue: conflict.normalizedValue };
          result.conflicts.push(conflict); issue(conflict); object.audit.push(conflict);
        } else if (variants.length > 1 && variants.some(cell => cell.alleles.length)) {
          const entry = { id: conflictId, profileKey: key, objectNumber: object.objectNumber, locus, status: 'AUTO_FIXED', hard: false, code: 'MERGE', reason: variants.every(cell => sameAlleles(cell.alleles, best.alleles)) ? 'Одинаковые результаты объединены; сохранены все источники.' : 'Значение дополнено полноценным результатом из другого источника.', variants, normalizedValue: selected.join(','), sourceFile: best.sourceFile, sourceSheet: best.sourceSheet, sourceRow: best.sourceRow, rawValue: variants.map(cell => cell.rawValue).join(' → ') };
          issue(entry); object.audit.push(entry);
        }
        strData[locus] = selected;
      }
      const populatedLoci = result.catalogLoci.filter(locus => strData[locus].length);
      if (!populatedLoci.length && !object.sources.every(source => source.geneMapper) &&
          !(allowEmptyExcelProfiles && isProfileTable(object.sources))) {
        issue({ id: `empty:${key}`, profileKey: key, objectNumber: object.objectNumber, status: 'ERROR', code: 'EMPTY_PROFILE', reason: 'В объекте нет ни одного результата генотипирования.' });
      }
      if (object.panelIds.size > 1) { const entry = { id: `panels:${key}`, objectNumber: object.objectNumber, locus: '', sourceFile: '', sourceSheet: '', sourceRow: null, rawValue: '', normalizedValue: '', status: 'WARNING', code: 'MIXED_PANELS', hard: false, reason: 'Источники относятся к разным панелям; панель не назначена. При необходимости выберите её в обычной загрузке.' }; issue(entry); object.audit.push(entry); }
      const sourceLoci = [...object.sourceLoci];
      for (const entry of object.audit.filter(entry => entry.ngs)) entry.ngs = { ...entry.ngs, selectedGenotype: entry.normalizedValue || '', finalGenotype: (strData[entry.locus] || []).join(',') };
      if (object.assignedNumbers?.size > 1) issue({ id: `assigned:${key}`, profileKey: key, objectNumber: object.objectNumber, status: 'ERROR', code: 'ASSIGNED_NUMBER_CONFLICT', hard: true, reason: 'Для одного объекта найдены разные номера, присвоенные в в/ч. Исправьте исходные Excel-файлы.' });
      result.profiles.push({ key, assignedNumber: object.assignedNumbers?.size === 1 ? [...object.assignedNumbers][0] : '', emergency: object.emergency, objectNumber: object.objectNumber, year: object.year, strData, sourceLoci, populatedLoci, detectedPanelId: object.panelIds.size === 1 ? [...object.panelIds][0] : null,
        panelLoci: object.panelIds.size === 1 ? panels.find(panel => panel.id === [...object.panelIds][0])?.lociOrder || [] : [], sources: object.sources, audit: object.audit,
        ...(isProfileTable(object.sources) ? { conversionCounts: object.counts } : {}) });
    }
    result.sourceLoci = result.catalogLoci.filter(locus => result.files.some(file => file.sourceLoci.includes(locus)));
    result.exportLoci = result.files.some(file => file.ngs)
      ? [...new Set([...result.profiles.flatMap(profile => profile.panelLoci), ...result.files.flatMap(file => file.sourceLoci), ...result.catalogLoci])]
      : result.catalogLoci;
    result.detectedPanels = result.files.filter(file => file.detectedPanelId).map(file => ({ fileId: file.id, panelId: file.detectedPanelId }));
    if (!result.profiles.length && !result.issues.some(item => item.hard)) issue({ id: 'empty', status: 'ERROR', code: 'EMPTY_FILE', hard: true, reason: 'Не найдено ни одного объекта.' });
    result.summary = { files: files.length, sheets: result.files.filter(file => file.sheet).length, originalRows, uniqueObjects: result.profiles.length, sourceLoci: result.sourceLoci.length, unchanged, autoFixed: fixed,
      emptyExcelProfiles: allowEmptyExcelProfiles ? result.profiles.filter(profile => !profile.populatedLoci.length && isProfileTable(profile.sources)).length : 0,
      warnings: result.issues.filter(item => item.status === 'WARNING').length, unresolved: result.issues.filter(item => item.hard && item.status !== 'CONFLICT').length, conflicts: result.conflicts.filter(item => item.hard).length };
    result.canImport = result.profiles.length > 0 && !result.issues.some(item => item.hard);
    result.canUpload = result.canImport && result.profiles.every(profile => profile.year != null);
    const ambiguous = result.profiles.flatMap(profile => profile.audit).filter(item => item.reference?.ambiguous);
    result.referenceSummary = { ambiguous: ambiguous.length, high: ambiguous.filter(item => item.reference.suggestedValue && item.reference.confidence === 'HIGH').length,
      medium: ambiguous.filter(item => item.reference.suggestedValue && item.reference.confidence === 'MEDIUM').length,
      insufficient: ambiguous.filter(item => !item.reference.suggestedValue || ['LOW', 'UNKNOWN'].includes(item.reference.confidence)).length };
    if (referenceService) result.referenceSets = referenceService.sets.map(({ index, values, ...set }) => set);
    if (captureDuplicates) result.duplicateGroups = captureDuplicateRows(result, objects);
    if (preserveErrors) result.unresolvedCalls = captureUnresolvedCalls(result, objects);
    finalizeGeneMapper(result);
    return result;
  }

  export(result, options = {}) {
    if (!result.canImport) throw new ConversionError('Сначала разрешите все ошибки и конфликты.', 'UNRESOLVED_CONVERSION', 409);
    if (!options || typeof options !== 'object' || Array.isArray(options) || options.hideEmptyLoci != null && typeof options.hideEmptyLoci !== 'boolean') throw new ConversionError('Некорректные настройки скрытия пустых локусов.');
    return createImportWorkbook({
      profiles: sortProfilesByObjectNumber(result.profiles), loci: result.exportLoci || result.catalogLoci,
      importFormat: result.importFormat,
      sourceFormat: result.sourceFormat === sourceDetector.GENEMAPPER_FORMAT ? sourceDetector.GENEMAPPER_FORMAT
        : result.profiles.some(profile => profile.transfer) ? IMPORT_V2 : undefined,
      hideEmptyLoci: options.hideEmptyLoci === true
    });
  }
}

module.exports = { GeneticExcelConverterService, ConversionError };
