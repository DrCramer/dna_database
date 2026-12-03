const { test } = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { GeneticExcelConverterService } = require("../src/services/converters/geneticExcelConverterService");
const { normalizeAlleleValue: normalize } = require('../src/utils/alleleNormalizer');
const { ALL_LOCI, LociTypeDetector } = require('../src/utils/lociTypeDetector');
const { orderNormalizedLoci } = require('../src/utils/normalizedExcelLayout');
const { informativeAlleles } = require('../src/utils/alleleTokens');
const { ExcelService } = require("../src/services/converters/excelService");
const { FileValidationService } = require("../src/services/converters/fileValidationService");
const { GenotypePanel } = require('../src/models/GenotypePanel');
const User = require('../src/models/User');
const converter = new GeneticExcelConverterService();
const detector = new LociTypeDetector();
function file(rows, name = 'old.xlsx', sheets) {
  const book = XLSX.utils.book_new();
  for (const [sheet, values] of sheets || [['Legacy', rows]]) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(values), sheet);
  return { originalname: name, buffer: XLSX.write(book, { type: 'buffer', bookType: name.endsWith('.xls') ? 'biff8' : 'xlsx' }) };
}
const headers = ['Объект', 'TH01', 'D5S818', 'D21S11'];
const values = ['7,9', '11,12', '29,30'];
const standard = [headers, ['258-11x (2)_a', ...values]];
test('Обычный Excel: год считывается из строки и различает одинаковые номера объектов', () => {
  const input = file([
    ['Объект', 'Год', ...headers.slice(1)],
    ['SYN-1', 2024, ...values],
    ['SYN-1', '2025', ...values],
    ['SYN-2', '', ...values]
  ]);
  const first = converter.convert([input]);
  assert.equal(first.files[0].missingSourceYears, 1);
  assert.equal(first.canUpload, false);
  const result = converter.convert([input], { files: { [first.files[0].id]: { year: 2026 } } });
  assert.equal(result.canUpload, true);
  assert.deepEqual(result.profiles.map(row => row.year), [2024, 2025, 2026]);
});

test('Сокращённый DNA_IMPORT_V2: локусы без JSON и годы из файла переживают оба пути импорта', () => {
  const { parseFiles } = require('../src/services/workspace/importSourceService');
  const book = XLSX.utils.book_new();
  book.Custprops = { DNAProfileSourceFormat: 'DNA_IMPORT_V2' };
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ['Объект', 'Год', 'TH01', 'D5S818', 'DYS391'],
    ['SYN-1', '2024', '9.3', '12,F', '10,10'],
    ['SYN-2', '', '**', '?', '']
  ]), 'Импорт');
  const input = { originalname: 'transfer.xlsx', buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) };
  const parsed = parseFiles([input]).rows;
  assert.deepEqual(parsed.map(row => row.strData), [
    { TH01: ['9.3'], D5S818: ['12', 'F'], DYS391: ['10', '10'] },
    { TH01: ['**'], D5S818: ['?'], DYS391: [] }
  ]);
  assert.deepEqual(parsed.map(row => row.year), [2024, null]);
  const first = converter.convert([input]);
  assert.equal(first.canImport, true);
  const result = converter.convert([input], { files: { [first.files[0].id]: { year: 2026 } } });
  assert.equal(result.canUpload, true);
  assert.equal(result.files[0].missingSourceYears, 1);
  const copied = parseFiles([{ ...input, buffer: converter.export(result) }]).rows;
  assert.deepEqual(copied.map(row => row.year), [2024, 2026]);
  assert.deepEqual(copied.map(row => row.strData), parsed.map(row => row.strData));
  assert(copied.every(row => !row.sourceIssues.length));
});

test('DNA_IMPORT_V2: заполненный локус рядом с пустым объектом JSON требует проверки', () => {
  const { parseFiles } = require('../src/services/workspace/importSourceService');
  const book = XLSX.utils.book_new();
  book.Custprops = { DNAProfileSourceFormat: 'DNA_IMPORT_V2' };
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ['Объект', 'Год', 'TH01', 'Генотип JSON'],
    ['SYN-1', 2024, '9.3', '{}']
  ]), 'Импорт');
  const input = { originalname: 'transfer.xlsx', buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) };
  assert(parseFiles([input]).rows[0].sourceIssues.some(issue => issue.code === 'GENOTYPE_CONFLICT' && issue.locus === 'TH01'));
  assert.equal(converter.convert([input]).canImport, false);
});

test('Конвертер сохраняет присвоенный номер из Excel как служебную колонку; разные номера одного объекта блокируют выгрузку', () => {
  const { ASSIGNED_HEADER } = require('../src/utils/emergencyAssignedNumber');
  const source = file([[...headers, 'роСТОвский НОМЕР'], ['SYN-101', ...values, '000123/А']]);
  const result = converter.convert([source], { year: 2026 });
  assert.equal(result.canImport, true);
  assert.equal(result.profiles[0].assignedNumber, '000123/А');
  const exported = converter.export(result);
  const sheet = XLSX.read(exported).Sheets['Импорт'];
  assert(XLSX.utils.sheet_to_json(sheet, { header: 1 })[0].includes('Ростовский номер'));
  const [parsed] = require('../src/services/workspace/importSourceService').parseFiles([{ originalname: 'SYN.xlsx', buffer: exported }]).rows;
  assert.equal(parsed.assignedNumber, '000123/А');
  const conflicting = converter.convert([file([[...headers,ASSIGNED_HEADER],['SYN-101',...values,'0001'],['SYN-101',...values,'0002']])], { year: 2026 });
  assert.equal(conflicting.canImport, false);
  assert(conflicting.issues.some(issue => issue.code === 'ASSIGNED_NUMBER_CONFLICT' && issue.hard));
});
function withImportYear(buffer, year = 2024) {
  const book = XLSX.read(buffer, { type: 'buffer' });
  const sheet = book.Sheets['Импорт'];
  if (!sheet) return buffer;
  const range = XLSX.utils.decode_range(sheet['!ref']);
  for (let row = 1; row <= range.e.r; row += 1) sheet[XLSX.utils.encode_cell({ r: row, c: 1 })] = { t: 'n', v: year };
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

test('Нормализация безопасных разделителей, микроаллелей, AMEL и Y', () => {
  for (const input of ['12 ,13', '12/13', '12;13']) assert.equal(normalize(input, 'TH01').normalizedValue, '12,13');
  for (const input of ['9.3,31.2', '17.3,18']) assert.equal(normalize(input, 'TH01').normalizedValue, input);
  for (const [raw, expected] of [['XY','X,Y'], ['XX','X,X'], ['YY','Y,Y'], ['ХХ','X,X'], ['ХY','X,Y'], ['X,Y','X,Y'], ['X,X','X,X'], ['Y,Y','Y,Y'], ['X','X'], ['Y','Y']]) assert.equal(normalize(raw, 'AMEL').normalizedValue, expected);
  for (const locus of ['DYS392', 'SRY', 'Yindel']) { const n = normalize('12', locus); assert.equal(n.normalizedValue, '12'); assert.equal(n.hard, false); }
  for (const missing of ['', ' ', '-', '—', '–']) assert.deepEqual(normalize(missing, 'TH01').alleles, []);
});

test('AMEL с F: компактные и раздельные пары дают одну известную аллель при конвертации и импорте', async () => {
  const cases = [
    ['FX', 'X'], ['F,X', 'X'], ['XF', 'X'], ['X,F', 'X'],
    ['FY', 'Y'], ['F,Y', 'Y'], ['YF', 'Y'], ['Y,F', 'Y'],
    [' х , f ', 'X'], ['F', 'F'], ['FF', 'F'], ['F,F', 'F']
  ];
  const input = file([
    ['Объект', 'Год', ...headers.slice(1), 'AMEL'],
    ...cases.map(([raw], index) => [`SYN-${index}`, 2026, ...values, raw])
  ]);
  const converted = converter.convert([input]);
  const directlyImported = await new ExcelService().parseExcelFile(input.buffer, input.originalname, { importFormat: 'genetic' });
  const expected = cases.map(([, allele]) => [allele]);
  assert.equal(converted.canImport, true);
  assert.deepEqual(converted.profiles.map(profile => profile.strData.AMEL), expected);
  assert.deepEqual(directlyImported.map(profile => profile.strData.AMEL), expected);
  assert.equal(normalize('XF', 'TH01').hard, true);
  assert.equal(normalize('X,F?', 'AMEL').hard, true);
  assert.deepEqual(normalize('X,Y,F', 'AMEL').alleles, ['X', 'Y', 'F']);

  const { prepareLocusData, isExactLocusMatch } = require('../src/utils/exactLocusComparison');
  const { compareLocusV5 } = require('../src/utils/contaminationAlgorithm');
  assert.equal(isExactLocusMatch(prepareLocusData(expected[0]), prepareLocusData(['X', 'X'])), true);
  assert.equal(isExactLocusMatch(prepareLocusData(expected[0]), prepareLocusData(['X', 'Y'])), false);
  assert.equal(isExactLocusMatch(prepareLocusData(['F']), prepareLocusData(['F'])), false);
  assert.equal(compareLocusV5(['F'], ['X'], 'AMEL').score, 0);
});

test('Конвертер объясняет запись AMEL в другом локусе и указывает адрес исходной ячейки', () => {
  const input = file([
    ['Объект', 'Год', 'TH01', 'D8S1179', 'AMEL'],
    ['SYN-1', 2026, '7,9.3', 'YF', 'YF']
  ]);
  const result = converter.convert([input]);
  const invalid = result.issues.find(issue => issue.hard);
  assert.equal(result.canImport, false);
  assert.equal(result.canUpload, false);
  assert.throws(() => converter.export(result), { code: 'UNRESOLVED_CONVERSION' });
  assert.equal(invalid.locus, 'D8S1179');
  assert.equal(invalid.sourceCell, 'D2');
  assert.equal(invalid.sourceSheet, 'Legacy');
  const expectedReason = /Недопустимое значение «YF» в локусе D8S1179\. Это запись формата AMEL\. Ожидается числовая аллель\./;
  assert.match(invalid.reason, expectedReason);
  assert.deepEqual(result.profiles[0].strData.AMEL, ['Y']);
  const { packConverterPreview, unpackConverterPreview } = require('../src/utils/converterPreviewTransport');
  assert.equal(unpackConverterPreview(packConverterPreview(result)).issues.find(issue => issue.hard).sourceCell, 'D2');
  const [direct] = require('../src/services/workspace/importSourceService').parseFiles([input]).rows;
  assert.equal(direct.sourceIssues[0].cell, 'D2');
  assert.match(direct.sourceIssues[0].message, expectedReason);
});

test('Отдельные дефисы, тире и минус хранятся и выгружаются как пустые ячейки', async () => {
  const missing = ['-', '–', '—', '‑', '−', ' -, − '];
  const input = file([
    ['Объект', 'Год', 'TH01', 'D5S818', 'D21S11', 'AMEL', 'rs759551978'],
    ...missing.map((value, index) => [`SYN-${index}`, 2026, value, '11,12', '29,30', value, value])
  ]);
  const converted = converter.convert([input]);
  assert.equal(converted.canImport, true);
  const direct = require('../src/services/workspace/importSourceService').parseFiles([input]).rows;
  const legacy = await new ExcelService().parseExcelFile(input.buffer, input.originalname, { importFormat: 'genetic' });
  assert.equal(new FileValidationService().validateFile(input.buffer, input.originalname, { importFormat: 'genetic' }).valid, true);
  for (const profile of [...converted.profiles, ...direct, ...legacy]) {
    for (const locus of ['TH01', 'AMEL', 'rs759551978']) assert.deepEqual(profile.strData[locus], []);
    assert.deepEqual(profile.strData.D21S11, ['29', '30']);
  }
  const exported = XLSX.read(converter.export(converted), { type: 'buffer' });
  for (const row of XLSX.utils.sheet_to_json(exported.Sheets[exported.SheetNames[0]], { defval: '' })) {
    assert.equal(row.TH01, '');
    assert.equal(row.AMEL, '');
    assert.equal(row.rs759551978, '');
  }
  assert.deepEqual(normalize('12,−', 'TH01').alleles, ['12', '?']);
});

test('Для личного массива объекты без генотипа считаются отдельно и сохраняются в Excel', async () => {
  const { executeConverterJob } = require('../src/services/converters/converterJob');
  const { parseFiles } = require('../src/services/workspace/importSourceService');
  const { FORMAT: previewFormat, unpackConverterPreview } = require('../src/utils/converterPreviewTransport');
  const input = {
    files: [file([
      ['Объект', 'Год', 'TH01', 'D8S1179', 'FGA'],
      ['SYN-EMPTY', 2026, '—', '-', '−'],
      ['SYN-CALLED', 2026, '7,9.3', '12,13', '21,24']
    ])],
    options: { allowEmptyExcelProfiles: true, previewFormat, export: { hideEmptyLoci: true } }
  };
  const preview = await executeConverterJob({ ...input, operation: 'preview' });
  const result = unpackConverterPreview(JSON.parse(Buffer.from(preview.bytes).toString('utf8')));
  assert.equal(result.summary.emptyExcelProfiles, 1);
  assert.equal(result.legacyCanUpload, true);
  assert(!result.issues.some(issue => issue.hard));
  const exported = await executeConverterJob({ ...input, operation: 'export' });
  const rows = parseFiles([{ originalname: 'SYN-result.xlsx', buffer: Buffer.from(exported.bytes) }]).rows;
  assert.deepEqual(rows.map(row => row.objectNumber), ['SYN-CALLED', 'SYN-EMPTY']);
  assert.deepEqual(rows[0].strData.D8S1179, ['12', '13']);
  assert(Object.values(rows[1].strData).every(alleles => !alleles.length));

  const strict = converter.convert(input.files);
  assert(strict.issues.some(issue => issue.code === 'EMPTY_PROFILE' && issue.hard));
  const invalid = converter.convert([file([
    ['Объект', 'Год', 'TH01', 'D8S1179', 'FGA'], ['SYN-ERROR', 2026, '—', 'YF', '−']
  ])], input.options);
  assert.equal(invalid.canImport, false);
  assert(invalid.issues.some(issue => issue.locus === 'D8S1179' && issue.hard));
});

test('Обычная выгрузка Excel сохраняет строки без генотипа в строгом режиме', async () => {
  const { executeConverterJob } = require('../src/services/converters/converterJob');
  const { legacyConverterResult } = require('../src/utils/converterSelection');
  const headings = ['Объект', 'Год', 'TH01', 'D5S818', 'D21S11'];
  const emptyRow = ['SYN-2', 2025, '', '—', ''];
  const calledRow = ['SYN-1', 2026, ...values];
  const files = [file([headings, emptyRow, calledRow])];
  const options = { lazyFiles: true };
  const preview = await executeConverterJob({ files, options, operation: 'preview' });
  const result = JSON.parse(Buffer.from(preview.bytes).toString('utf8'));
  assert.equal(legacyConverterResult(result).canDownload, true);
  assert.equal(result.legacyCanUpload, false);
  const save = (extra, sources = files) => executeConverterJob({
    files: sources, operation: 'export', options: { ...options, export: { hideEmptyLoci: true, ...extra } }
  });
  const readRows = output => XLSX.utils.sheet_to_json(XLSX.read(output.bytes, { type: 'buffer' }).Sheets.Импорт, { defval: '' });
  const compact = rows => rows.map(record => [record.Объект, record.Год, record.TH01, record.D5S818, record.D21S11]);
  const withoutGenotype = ['SYN-2', '2025', '', '', ''];
  const expected = [['SYN-1', '2026', ...values], withoutGenotype];
  const exported = await save({ highlightDuplicates: true });
  assert.deepEqual(compact(readRows(exported)), expected);
  assert.deepEqual(compact(readRows(await save({}, [{ originalname: exported.filename, buffer: Buffer.from(exported.bytes) }]))), expected);
  assert.deepEqual(compact(readRows(await save({}, [file([headings, emptyRow])]))), [withoutGenotype]);
  const styled = await save({ highlightDuplicates: true }, [file([headings, calledRow, emptyRow, calledRow])]);
  assert.deepEqual(compact(readRows(styled)), [expected[0], expected[0], withoutGenotype]);
  await assert.rejects(() => save({ forImport: true }), { code: 'UNRESOLVED_CONVERSION' });
  await assert.rejects(() => save({}, [file([headings, emptyRow, ['SYN-BAD', 2026, 'YF', '', '']])]),
    { code: 'UNRESOLVED_CONVERSION' });
});

test('Скачивание с замечаниями сохраняет ошибочную ячейку Excel как текст', async () => {
  const ExcelJS = require('exceljs');
  const { executeConverterJob } = require('../src/services/converters/converterJob');
  const sources = [file([
    ['Объект', 'Год', ...headers.slice(1), 'Локус_без_соответствия'],
    ['SYN-1', 2026, ...values, ''],
    ['SYN-2', 'не указан', '=неизвестно', ...values.slice(1), 'Исходный текст']
  ])];
  const save = extra => executeConverterJob({ files: sources, operation: 'export', options: { export: extra } });
  const out = await save({ preserveErrors: true, highlightDuplicates: true });
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(out.bytes);
  const sheet = book.getWorksheet('Импорт');
  assert.equal(sheet.rowCount, 3);
  const cell = sheet.getRow(3).getCell(sheet.getRow(1).values.indexOf('TH01'));
  assert.equal(cell.value, '=неизвестно');
  assert.equal(cell.fill.fgColor.argb, 'FFFFD8B5');
  const unmapped = sheet.getRow(3).getCell(sheet.getRow(1).values.indexOf('Исходный столбец F: Локус_без_соответствия'));
  assert.equal(unmapped.value, 'Исходный текст');
  assert.equal(unmapped.fill.fgColor.argb, 'FFFFD8B5');
  assert.equal(sheet.getCell('B3').value, 'не указан');
  await assert.rejects(() => save({ preserveErrors: true, forImport: true }), { code: 'UNRESOLVED_CONVERSION' });
});

test('Конвертер сохраняет только выбранные объекты и проверяет их замечания', async () => {
  const { executeConverterJob } = require('../src/services/converters/converterJob');
  const { parseFiles } = require('../src/services/workspace/importSourceService');
  const { SPARSE_FORMAT: previewFormat, unpackConverterPreview } = require('../src/utils/converterPreviewTransport');
  const { updateConverterYear } = require('../src/utils/converterYearMetadata');
  const files = [file([headers, ['SYN-GOOD', ...values], ['SYN-BAD', 'YF', ...values.slice(1)]])];
  const options = { lazyFiles: true, previewFormat };
  const preview = await executeConverterJob({ files, options, operation: 'preview' });
  const result = unpackConverterPreview(JSON.parse(Buffer.from(preview.bytes).toString('utf8')));
  const fingerprint = result.selectionFingerprint;
  assert.equal(result.legacyCanImport, false);
  assert.deepEqual(result.profiles.map(profile => profile.objectNumber), ['SYN-GOOD', 'SYN-BAD']);
  const updated = updateConverterYear(result, options, result.files[0].id, 2026);
  const save = (excludedIndices, hash = fingerprint) => executeConverterJob({
    files, operation: 'export',
    options: { ...updated.options, export: { hideEmptyLoci: true, profileSelection: { excludedIndices, fingerprint: hash } } }
  });
  const output = await save([1]);
  const { rows } = parseFiles([{ originalname: output.filename, buffer: Buffer.from(output.bytes) }]);
  assert.deepEqual(rows.map(row => [row.objectNumber, row.year, row.strData.TH01]), [['SYN-GOOD', 2026, ['7', '9']]]);
  await assert.rejects(() => save([0]), { code: 'UNRESOLVED_CONVERSION' });
  await assert.rejects(() => save([1], 'stale'), { code: 'CONVERTER_SELECTION_CHANGED' });
  await assert.rejects(() => save([0, 1]), /Выберите хотя бы один объект/);
  await assert.rejects(() => save([20]), /Некорректный выбор объектов/);
});

test('Обычный XLSX конвертера сохраняет все объекты и выделяет соседние повторы', async () => {
  const ExcelJS = require('exceljs');
  const { executeConverterJob } = require('../src/services/converters/converterJob');
  const files = [file([
    ['Объект', 'Год', 'TH01', 'D5S818', 'D21S11', 'FGA', 'TPOX'],
    ['217-1', 2026, '7,9', '11,12', '29,30', '21,24', ''],
    ['217-2', 2026, '6,9', '10,12', '28,31', '21,24', '8,9'],
    ['217-1', 2026, '7,9', '11,14', '31,32', '?', ''],
    ['217-1', 2025, '=1+2', '11,12', '29,30', '21,24', '']
  ])];
  const run = (operation, options = {}) => executeConverterJob({ files, operation, options });
  const preview = JSON.parse(Buffer.from((await run('preview')).bytes).toString('utf8'));
  assert.equal(preview.profiles.length, 3);
  assert.equal(preview.duplicateGroups, undefined);
  assert(preview.conflicts.some(issue => issue.hard));
  await assert.rejects(() => run('export'), { code: 'UNRESOLVED_CONVERSION' });
  const result = await run('export', { export: { highlightDuplicates: true, hideEmptyLoci: true } });
  assert.equal(result.filename, '217-2025_217-2026.xlsx');
  const report = new ExcelJS.Workbook();
  await report.xlsx.load(result.bytes);
  const sheet = report.getWorksheet('Импорт');
  assert.equal(report.worksheets.length, 1);
  assert.deepEqual(sheet.getRows(2, 4).map(row => [row.getCell(1).value, row.getCell(2).value]), [
    ['217-1', '2026'], ['217-1', '2026'], ['217-1', '2025'], ['217-2', '2026']
  ]);
  const column = locus => sheet.getColumn(sheet.getRow(1).values.indexOf(locus));
  assert.equal(column('TPOX').hidden, false);
  assert.equal(column('vWA').hidden, true);
  assert.equal(sheet.rowCount, 5);
  assert.equal(sheet.getCell('A3').fill.fgColor.argb, 'FFFFE7A8');
  assert.equal(sheet.getCell('A5').fill?.fgColor, undefined);
  const cell = locus => sheet.getRow(3).getCell(sheet.getRow(1).values.indexOf(locus));
  assert.equal(cell('TH01').fill.fgColor.argb, 'FF90EE90');
  assert.equal(cell('D5S818').fill.fgColor.argb, 'FF9D8311');
  assert.equal(cell('D5S818').value.richText[0].font.color.argb, 'FF1400E8');
  assert.equal(cell('D21S11').fill.fgColor.argb, 'FFFFB6C1');
  assert.equal(cell('FGA').fill?.fgColor, undefined);
  const unrecognized = sheet.getRow(4).getCell(sheet.getRow(1).values.indexOf('TH01'));
  assert.equal(unrecognized.value, '=1+2');
  assert.equal(unrecognized.fill?.fgColor.argb, 'FFFFD8B5');
  const withoutDuplicates = await run('export', { export: { highlightDuplicates: true,
    profileSelection: { fingerprint: preview.selectionFingerprint, excludedIndices: [0, 2] }
  } });
  const plain = XLSX.read(withoutDuplicates.bytes, { type: 'buffer' });
  assert.deepEqual(XLSX.utils.sheet_to_json(plain.Sheets.Импорт).map(row => row.Объект), ['217-2']);
});

test('Y-InDel заголовки распознаются, одиночные значения сохраняются при импорте и экспорте', async () => {
  const markerNames = ['rs199815934', 'RS771783753', 'rs759551978'];
  const headers = ['Объект', 'TH01', 'D5S818', 'D21S11', ...markerNames];
  const row = ['PGP-1', '7,9', '11,12', '29,30', '1', '2', '1'];
  const source = file([headers, row], 'panglobal.xlsx');
  const directSource = file([['Объект', 'Год', ...headers.slice(1)], ['PGP-1', 2024, ...row.slice(1)]], 'panglobal-with-year.xlsx');
  const direct = await new ExcelService().parseExcelFile(directSource.buffer, directSource.originalname, { importFormat: 'genetic' });
  assert.deepEqual(direct[0].strData, {
    TH01: ['7', '9'], D5S818: ['11', '12'], D21S11: ['29', '30'],
    rs199815934: ['1'], Rs771783753: ['2'], rs759551978: ['1']
  });

  const panel = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'SureID PanGlobal Plus', lociOrder: headers.slice(1).map(name => detector.getCanonicalLocusName(name)) };
  const converted = converter.convert([source], {}, [panel]);
  assert.equal(converted.canImport, true, JSON.stringify(converted.issues));
  assert.deepEqual(converted.profiles[0].strData.rs199815934, ['1']);
  assert.deepEqual(converted.profiles[0].strData.Rs771783753, ['2']);
  assert.deepEqual(converted.profiles[0].strData.rs759551978, ['1']);
  const exported = withImportYear(converter.export(converted));
  const roundTrip = await new ExcelService().parseExcelFile(exported, 'round-trip.xlsx', { importFormat: 'genetic' });
  for (const locus of panel.lociOrder.slice(-3)) assert.deepEqual(roundTrip[0].strData[locus], converted.profiles[0].strData[locus]);
});

test('Сигнал SRY проходит каталог, нормализацию и повторный импорт без диагностических листов', async () => {
  for (const signal of ['SRY', ' sry ', 'SrY']) {
    const normalized = normalize(signal, 'SRY');
    assert.equal(normalized.hard, false);
    assert.deepEqual(normalized.alleles, ['SRY']);
    assert(detector.validateAlleles('SRY', [signal]).isValid);
  }
  assert.equal(normalize('SRY', 'TH01').hard, true);
  assert.equal(normalize('SRY', 'DYS391').hard, true);
  assert.equal(detector.validateAlleles('DYS391', ['SRY']).isValid, false);
  assert.equal(normalize('SRY', 'SRY', { action: 'homozygous' }).hard, true);
  assert.deepEqual(normalize('-', 'SRY').alleles, []);
  assert.deepEqual(normalize('1', 'SRY').alleles, ['1']);
  assert(GenotypePanel.catalog().some(entry => entry.name === 'SRY'));
  const source = file([['Объект', 'TH01', 'D5S818', 'D21S11', ' sry '], ['SRY-1', ...values, 'sry']]);
  const converted = converter.convert([source]);
  assert(converted.canImport, JSON.stringify(converted.issues));
  assert.deepEqual(converted.profiles[0].strData.SRY, ['SRY']);
  const output = withImportYear(converter.export(converted));
  const book = XLSX.read(output, { type: 'buffer' });
  assert.deepEqual(book.SheetNames, ['Импорт']);
  assert.deepEqual(book.Workbook.Sheets.filter(sheet => !sheet.Hidden).map(sheet => sheet.name), ['Импорт']);
  assert(new FileValidationService().validateFile(output, 'sry.xlsx', { importFormat: 'genetic' }).valid);
  const [profile] = await new ExcelService().parseExcelFile(output, 'sry.xlsx', { importFormat: 'genetic' });
  assert.deepEqual(profile.strData.SRY, ['SRY']);
  assert(profile.metadata.sourceLoci.includes('SRY'));
  assert.equal(profile.metadata.conversion, undefined);
  const excel = new ExcelService();
  assert.deepEqual(excel.parseAlleleValue('sry', 'SRY', 'Y_CHROMOSOME', 2, 'emergency.xlsx'), ['SRY']);
  assert.throws(() => excel.parseAlleleValue('other', 'SRY', 'Y_CHROMOSOME', 2, 'invalid.xlsx'), /Недопустимые значения/);
});

test('Экспорт скрывает только локусы, пустые у всех объектов, и сохраняет данные для импорта', async () => {
  const source = file([
    ['Объект', 'TH01', 'D5S818', 'D21S11', 'AMEL', 'SRY', 'D19S433'],
    ['A-1', '7,9', '?', '*', '', '', '-'],
    ['A-2', '10,11', '?', '*', 'X,Y', 'SRY', '']
  ]);
  const draft = converter.convert([source]);
  const result = converter.convert([source], { files: { [draft.files[0].id]: { year: 2026 } } });
  assert(result.canUpload, JSON.stringify(result.issues));
  const output = converter.export(result, { hideEmptyLoci: true });
  const book = XLSX.read(output, { type: 'buffer', cellStyles: true });
  const sheet = book.Sheets['Импорт'];
  const names = XLSX.utils.sheet_to_json(sheet, { header: 1 })[0];
  const visible = names.filter((name, index) => !sheet['!cols'][index]?.hidden);
  assert.deepEqual(visible, ['Объект', 'Год', ...ALL_LOCI.filter(locus => ['TH01', 'D5S818', 'D21S11', 'AMEL', 'SRY'].includes(locus))]);
  assert(sheet['!cols'][names.indexOf('D19S433')].hidden);
  const rawBook = XLSX.read(output, { type: 'buffer', bookFiles: true });
  const xml = Buffer.from(rawBook.files['xl/worksheets/sheet1.xml'].content).toString('utf8');
  const xmlColumns = [...xml.matchAll(/<col\b([^>]*)\/>/g)].map(match => Object.fromEntries([...match[1].matchAll(/(\w+)="([^"]*)"/g)].map(attribute => [attribute[1], attribute[2]])));
  assert.equal(xmlColumns.length, names.length);
  for (const [index, column] of xmlColumns.entries()) {
    assert(Number(column.width) > 0, `${names[index]} must have an explicit positive width in the XLSX XML`);
    assert.equal(Number(column.min), index + 1);
    assert.equal(Number(column.max), index + 1);
    const shouldBeVisible = visible.includes(names[index]);
    assert.equal(column.hidden === 'true' || column.hidden === '1', !shouldBeVisible, names[index]);
  }
  const parsed = await new ExcelService().parseExcelFile(output, 'hidden-empty.xlsx', { importFormat: 'genetic' });
  assert.equal(parsed.length, 2);
  for (const [index, profile] of parsed.entries()) {
    for (const locus of result.sourceLoci) assert.deepEqual([...(profile.strData[locus] || [])], result.profiles[index].strData[locus] || []);
  }
  for (const settings of [{}, { hideEmptyLoci: false }]) {
    const expanded = XLSX.read(converter.export(result, settings), { type: 'buffer', cellStyles: true });
    assert(!(expanded.Sheets['Импорт']['!cols'] || []).some(column => column?.hidden));
    assert(expanded.Sheets['Импорт']['!cols'].every(column => column.width > 0));
  }
  assert.throws(() => converter.export(result, { hideEmptyLoci: 'true' }), /настройки скрытия/);
});

test('Неоднозначные точки требуют решения, одиночные аллели сохраняются как в исходнике', () => {
  assert.equal(normalize('11.12', 'TH01').status, 'NEEDS_REVIEW');
  assert.equal(normalize('11.12', 'TH01', { action: 'split_dot' }).normalizedValue, '11,12');
  assert.equal(normalize('11.12', 'TH01', { action: 'keep' }).normalizedValue, '11.12');
  for (const raw of ['12', '9.3', '12,12', '9.3,9.3']) {
    const normalized = normalize(raw, 'TH01');
    assert.equal(normalized.status, 'OK');
    assert.equal(normalized.hard, false);
    assert.equal(normalized.normalizedValue, raw);
  }
  assert.equal(normalize('12', 'TH01', { action: 'homozygous' }).normalizedValue, '12,12');
  assert.equal(normalize('12', 'TH01', { action: 'unknown' }).normalizedValue, '12,?');
  assert.equal(normalize('12', 'DYS392', { action: 'homozygous' }).hard, true);
});

test('Спецтокены, Off Ladder, неизвестные слова и многoаллельность', () => {
  for (const raw of ['OL','O.L.','OFF LADDER','OFFLADDER']) { const n = normalize(raw, 'TH01'); assert.equal(n.normalizedValue, '?'); assert(n.events.some(e => e.code === 'OFF_LADDER')); }
  assert.equal(normalize('OL,OL', 'TH01').normalizedValue, '?,?');
  assert.equal(normalize('OL,15', 'TH01').normalizedValue, '?,15');
  for (const raw of ['*','**','?','F']) assert.equal(normalize(raw, 'TH01').hard, false);
  assert.equal(normalize('**', 'TH01').normalizedValue, '*');
  for (const raw of ['ABC','ERROR','xxx']) { assert.equal(normalize(raw, 'TH01').status, 'ERROR'); assert.equal(normalize(raw, 'TH01', { action: 'missing' }).normalizedValue, ''); assert.equal(normalize(raw, 'TH01', { action: 'unknown' }).normalizedValue, '?'); }
  const mixture = normalize('17.3,15,16', 'TH01'); assert.equal(mixture.status, 'WARNING'); assert.deepEqual(mixture.alleles, ['17.3','15','16']);
});

test('Legacy XLSX сохраняет исходные одиночные значения и гомозиготы без добавления ?', async () => {
  const rawValues = [12, '9.3', '12,12', '9.3,9.3', '12/12', '12;12', '12,?'];
  const expected = ['12', '9.3', '12,12', '9.3,9.3', '12,12', '12,12', '12,?'];
  const input = file([headers, ...rawValues.map((value, index) => [`A-${index + 1}`, value, '11,12', '29,30'])]);
  const original = Buffer.from(input.buffer);
  const draft = converter.convert([input]);
  const result = converter.convert([input], { files: { [draft.files[0].id]: { year: 2026 } } });
  assert(result.canUpload, JSON.stringify(result.issues));
  for (const hideEmptyLoci of [false, true]) {
    const output = converter.export(result, { hideEmptyLoci });
    const book = XLSX.read(output, { type: 'buffer', cellStyles: true });
    assert.deepEqual(book.SheetNames, ['Импорт']);
    const sheet = book.Sheets['Импорт'];
    const rows = XLSX.utils.sheet_to_json(sheet);
    assert.deepEqual(rows.map(row => row.TH01), expected);
    const column = XLSX.utils.sheet_to_json(sheet, { header: 1 })[0].indexOf('TH01');
    assert(!sheet['!cols'][column].hidden);
    const imported = await new ExcelService().parseExcelFile(output, 'homozygotes.xlsx', { importFormat: 'genetic' });
    // Обычный импорт использует гомозиготную пару для одиночного числового STR.
    assert.deepEqual(imported.map(profile => profile.strData.TH01), [
      ['12', '12'], ['9.3', '9.3'], ['12', '12'], ['9.3', '9.3'], ['12', '12'], ['12', '12'], ['12', '?']
    ]);
  }
  assert.deepEqual(input.buffer, original);
});

for (const [name, rows, object] of [
  ['A', [[], ['№пп','Локус\nОбъект','D3S1358','vWA','D16S539','DYS392'], [1,'258-11x','12,13','14,15','9,10','12']], '258-11x'],
  ['B', [['Smpl','Sample','AMEL','TH01','D21S11'], ['258-1','258-1','XY','7,9','29,30']], '258-1'],
  ['C', [['Smpl','№п/п','Объект/Локус','TH01','D5S818','D21S11'], ['258-2',1,'258-2',...values]], '258-2'],
  ['D', [['N_препарата','AMEL','TH01','D21S11'], ['258-3','XX','7,9','29,30']], '258-3'],
  ['E', [['SampleName','Penta E','DYS392','SRY','TH01','AMEL','Penta D'], ['258-4','14,15','12','1','7,9','X,Y','11,12']], '258-4']
]) test(`Структура ${name}: заголовки, объект и произвольные локусы`, () => {
  const result = converter.convert([file(rows, `${name}.xls`)]);
  assert.equal(result.canImport, true, JSON.stringify(result.issues));
  assert.equal(result.profiles[0].objectNumber, object);
  assert.equal(result.files[0].headerRow, name === 'A' ? 2 : 1);
});

test('Выбор листа, заголовка и разных колонок объекта; неизвестный локус не угадывается', () => {
  const preferred = file(null, 'preferred.xlsx', [['SBT_HORIZONT', standard], ['Another', standard]]);
  assert.equal(converter.convert([preferred]).files[0].sheet, 'SBT_HORIZONT');
  const ambiguous = file(null, 'multi.xlsx', [['One', standard], ['Two', standard], ['Empty', []]]);
  let result = converter.convert([ambiguous]); assert.equal(result.canImport, false); assert.equal(result.files[0].sheets.length, 2);
  result = converter.convert([ambiguous], { files: { [result.files[0].id]: { sheetName: 'Two' } } }); assert.equal(result.canImport, true);
  const candidates = file([['Sample','Smpl',...headers.slice(1)], ['correct-1','other-1',...values]]);
  result = converter.convert([candidates]); assert.equal(result.files[0].objectColumn, null);
  result = converter.convert([candidates], { files: { [result.files[0].id]: { objectColumn: 0 } } }); assert.equal(result.canImport, true); assert.equal(result.profiles[0].objectNumber, 'correct-1');
  const unknown = file([['Объект','TH01','D5S818','AMEL','D21S1I'], ['A-1','7,9','11,12','XY','29,30']]);
  result = converter.convert([unknown]); assert.equal(result.canImport, false); assert(result.issues.find(i => i.code === 'UNKNOWN_LOCUS').suggestions.includes('D21S11'));
  result = converter.convert([unknown], { files: { [result.files[0].id]: { columns: { 4: { locus: 'D21S11' } } } } }); assert.equal(result.canImport, true);
  assert.equal(result.profiles[0].strData.D21S11.join(','), '29,30');
});

test('Конвертер сохраняет повторный номер отдельно по годам и требует год перед передачей в импорт', async () => {
  const first = file([headers, ['REPEAT-1', '7,9', '11,12', '29,30']], '2024.xlsx');
  const second = file([headers, ['REPEAT-1', '8,9', '11,12', '29,30']], '2025.xlsx');
  const unresolved = converter.convert([first, second]);
  assert.equal(unresolved.profiles.length, 1, 'без годов источник не даёт права разделять или сливать номера по предположению');
  assert.equal(unresolved.canImport, false);
  assert.equal(unresolved.canUpload, false);
  const withYears = converter.convert([first, second], { files: {
    [unresolved.files[0].id]: { year: '2024' },
    [unresolved.files[1].id]: { year: '2025' }
  } });
  assert.equal(withYears.profiles.length, 2);
  assert.deepEqual(withYears.profiles.map(profile => profile.year).sort(), [2024, 2025]);
  assert.equal(withYears.canUpload, true);
  const imported = await new ExcelService().parseExcelFile(converter.export(withYears), 'two-years.xlsx', { importFormat: 'genetic' });
  assert.deepEqual(imported.map(profile => profile.year).sort(), [2024, 2025]);
});

test('Слияние по полному номеру, заполнение специального значения и конфликт без потери источников', () => {
  const a = file([headers, ['258-1','*','11,12','29,30']], 'one.xlsx');
  const b = file([headers, [' 258-1 ','7,9','11,12','29,30'], ['258-11x',...values]], 'two.xlsx');
  const yearSettings = files => ({ files: Object.fromEntries(converter.convert(files).files.map(source => [source.id, { year: '2024' }])) });
  const result = converter.convert([a,b], yearSettings([a,b])); assert.equal(result.canImport, true); assert.equal(result.profiles.length, 2);
  assert.deepEqual(result.profiles[0].strData.TH01, ['7','9']); assert.equal(result.profiles[0].sources.length, 2);
  assert(result.profiles[0].audit.find(i => i.code === 'MERGE').variants.some(v => v.rawValue === '*'));
  const conflictFile = file([headers, ['258-1','7,9','11,13','29,30']], 'conflict.xlsx');
  const conflictYears = yearSettings([b,conflictFile]);
  let conflict = converter.convert([b,conflictFile], conflictYears); assert.equal(conflict.canImport, false); assert.equal(conflict.summary.conflicts, 1);
  assert.throws(() => converter.export(conflict), /разрешите/);
  const c = conflict.conflicts[0]; conflict = converter.convert([b,conflictFile], { ...conflictYears, conflicts: { [c.id]: { sourceId: c.variants[1].id } } });
  assert.equal(conflict.canImport, true); assert.deepEqual(conflict.profiles[0].strData.D5S818, ['11','13']);
});

test('Ручные решения, массовое правило, исправление объекта и исключение строки', () => {
  const old = file([headers, ['A-1','11.12','11,12','29,30'], ['A-2','11.12','11,12','29,30'], ['',...values]]);
  let result = converter.convert([old]); const issue = result.issues.find(i => i.code === 'AMBIGUOUS_DOT'); const invalid = result.issues.find(i => i.code === 'INVALID_OBJECT');
  const options = { rules: [{ fileId: issue.fileId, code: issue.code, rawValue: '11.12', locusType: 'STR', decision: { action: 'split_dot' } }], objects: { [invalid.id]: 'A-3' } };
  result = converter.convert([old], options); assert.equal(result.canImport, true); assert.equal(result.profiles.length, 3); assert.equal(result.profiles[1].strData.TH01.join(','), '11,12');
  result = converter.convert([old], { ...options, rows: { [invalid.id.replace(/:object$/, '')]: { ignore: true } } }); assert.equal(result.profiles.length, 2); assert(result.issues.some(i => i.code === 'IGNORED_ROW'));
});

test('Roundtrip без служебного листа: генотипы, качество и явно выбранная панель', async t => {
  const input = file([['Локус/Объект','TH01','D5S818','D21S11','AMEL','DYS392','SRY','Yindel'], [' 258-11x (2)_a ','9.3/11','OL,15','29,30,31.2','ХY','12','1','2']]);
  const panel = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Source', lociOrder: ['TH01','D5S818','D21S11','AMEL','DYS392','SRY','Yindel'] };
  const result = converter.convert([input], {}, [panel]); assert.equal(result.canImport, true); assert.equal(result.profiles[0].detectedPanelId, panel.id);
  const buffer = converter.export(result), book = XLSX.read(buffer, { type: 'buffer' });
  assert.deepEqual(book.SheetNames, ['Импорт']);
  assert.deepEqual(XLSX.utils.sheet_to_json(book.Sheets['Импорт'], { header: 1 })[0], ['Объект','Год',...orderNormalizedLoci(ALL_LOCI)]);
  const importable = withImportYear(buffer);
  assert.equal(new FileValidationService().validateFile(importable, 'converted.xlsx', { importFormat: 'genetic' }).valid, true);
  const excel = new ExcelService(); const [profile] = await excel.parseExcelFile(importable, 'converted.xlsx', { importFormat: 'genetic' });
  assert.equal(profile.internalNumber, '258-11x (2)_a');
  for (const locus of result.sourceLoci) assert.deepEqual([...(profile.strData[locus] || [])], result.profiles[0].strData[locus] || []);
  assert.equal(profile.totalLociCount, 7); assert.equal(Object.keys(profile.strData).length, 7);
  assert.equal(profile.metadata.qualityMetrics.completeness, 100); assert(result.profiles[0].audit.some(i => i.code === 'AMEL'));
  assert.equal(profile.metadata.conversion, undefined);
  t.mock.method(User, 'findById', async () => ({ role: 'user_analyst', department_id: 'dept', can_upload_without_task: true, getAccessibleDepartments: async () => [{ id: 'dept', name: 'Генетические экспертизы', organization_id: 'org' }] }));
  t.mock.method(GenotypePanel, 'resolveAssignment', async options => { assert.equal(options.detectedPanelId, undefined); assert.equal(options.panelId, panel.id); return panel; });
  const context = await excel.parseExcelFileWithContext(importable, 'converted.xlsx', { userId: 'tester', departmentId: 'dept', uploadTarget: 'without_task', panelId: panel.id });
  assert.equal(context.profiles[0].panelId, panel.id); assert(context.panelWarnings.some(warning => /Порядок/.test(warning)));
});

test('Поддельные метаданные не скрывают локусы и не меняют scope', async () => {
  const result = converter.convert([file(standard)]), book = XLSX.read(withImportYear(converter.export(result)), { type: 'buffer' });
  const { metadataSheet } = require('../src/utils/geneticConversionMetadata');
  XLSX.utils.book_append_sheet(book, metadataSheet({ profiles: [{ objectNumber: standard[1][0], sourceLoci: ['TH01','D5S818','AMEL'], sources: [], audit: [], detectedPanelId: null }] }), '_DNA_META');
  await assert.rejects(new ExcelService().parseExcelFile(withImportYear(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })), 'forged.xlsx', { importFormat: 'genetic' }), /не соответствуют/);
  assert.throws(() => converter.convert([file(standard)], { rules: {} }), /массовые правила/);
  assert.throws(() => converter.convert([file(standard)], { files: [] }), /настройки/);
});

test('Старый Excel со служебным листом по-прежнему импортируется', async () => {
  // Служебный лист создаётся только как фикстура старого формата, не в новом экспорте.
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Объект', 'Год', 'TH01', 'D5S818', 'D21S11'], ['250-1', 2026, ...values]]), 'Импорт');
  const { metadataSheet } = require('../src/utils/geneticConversionMetadata');
  XLSX.utils.book_append_sheet(book, metadataSheet({ profiles: [{ objectNumber: '250-1', year: 2026, sourceLoci: ['TH01', 'D5S818', 'D21S11'], detectedPanelId: null, sources: [{ file: 'legacy.xlsx', sheet: 'Импорт', row: 2 }], audit: [] }] }), '_DNA_META');
  const [profile] = await new ExcelService().parseExcelFile(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), 'legacy-meta.xlsx', { importFormat: 'genetic' });
  assert.deepEqual(profile.strData.TH01, ['7', '9']);
  assert.equal(profile.metadata.conversion.sources[0].file, 'legacy.xlsx');
});

test('Перестановки всех локусов используют каталог, а не позиции или фиксированное число', () => {
  const value = locus => detector.detectLocusType(locus) === 'AMELOGENIN' ? 'XY' : detector.detectLocusType(locus) === 'Y_INDEL' ? '1' : detector.detectLocusType(locus) === 'Y_CHROMOSOME' || locus === 'Yindel' ? '12' : '12,13';
  const order = [...ALL_LOCI].reverse(); const result = converter.convert([file([['Объект',...order], ['FULL-1',...order.map(value)]])]);
  assert.equal(result.canImport, true, JSON.stringify(result.issues.filter(i => i.hard)));
  for (const locus of ALL_LOCI) assert.equal(result.profiles[0].strData[locus].join(','), locus === 'AMEL' ? 'X,Y' : value(locus));
});

test('Несколько тысяч объектов: независимые Map, сохранность оригинала и полный экспорт', () => {
  const original = file([headers,...Array.from({ length: 2500 }, (_, i) => [`PERF-${i}`, ...values])]); const before = Buffer.from(original.buffer);
  const result = converter.convert([original]); assert.equal(result.profiles.length, 2500); assert.equal(result.canImport, true); assert.deepEqual(original.buffer, before);
  const book = XLSX.read(converter.export(result), { type: 'buffer' }); assert.equal(XLSX.utils.decode_range(book.Sheets['Импорт']['!ref']).e.r, 2500);
});

test('Спецтокены не становятся совпадениями в DNA, Bayesian, дублях и контаминации', async () => {
  const { DNAAnalysisService } = require("../src/services/profiles/dnaAnalysisService");
  const Staff = require("../src/services/contamination/staffContaminationAnalyzer");
  const { utils, calculateDuplicateSimilarity } = require("../src/services/profiles/duplicateDetectionService");
  const { compareLocusObjects } = require("../src/services/profiles/duplicateDetectionService");
  const analysis = new DNAAnalysisService({ enableBayesianAnalysis: false });
  assert.deepEqual(informativeAlleles(['*','**','?','F','17?','9.3','12']), ['9.3','12']);
  assert.deepEqual(new Staff().parseAlleles(['*','**','?','F','12']), ['12']);
  for (const special of ['*','**','?','F']) {
    assert.equal(analysis.isNumericAlleleValue(special), false);
    assert.equal(analysis.convertToBayesianFormat({ strData: { TH01: [special] } }).loci.get('TH01').alleles.length, 0);
    assert.equal(utils.parseAlleles(special).size, 0);
    assert.equal(compareLocusObjects([special], [special]).status, 'no_call');
    assert.equal(calculateDuplicateSimilarity({ TH01: special }, { TH01: special }).comparedLociCount, 0);
  }
  const { compareLocusV5 } = require('../src/utils/contaminationAlgorithm');
  assert.equal(compareLocusV5(['*','F'], ['*','F'], 'TH01').score, 0);
  assert.equal(compareLocusObjects(['11','12'], ['12','11']).score, 1);
  assert.equal(calculateDuplicateSimilarity({ TH01: '11,12' }, { TH01: '12,11' }).totalScore, 1);
  const ordinary = await analysis.compareProfiles({ id: 'a', strData: { TH01: ['11','12'], D5S818: ['11','12'], D21S11: ['29','30'] } }, { id: 'b', strData: { TH01: ['12','11'], D5S818: ['12','11'], D21S11: ['30','29'] } }, { enableBayesianAnalysis: false });
  assert.equal(ordinary.numericMatchCount, 3);
});

test('Расширение каталога автоматически добавляет пустую колонку экспорта', () => {
  ALL_LOCI.push('FutureSyntheticLocus');
  try { const result = converter.convert([file(standard)]); const book = XLSX.read(converter.export(result), { type: 'buffer' }); const columns = XLSX.utils.sheet_to_json(book.Sheets['Импорт'], { header: 1 })[0]; assert.deepEqual(columns, ['Объект','Год',...orderNormalizedLoci(ALL_LOCI)]); assert(columns.includes('FutureSyntheticLocus')); assert(columns.indexOf('FutureSyntheticLocus') < columns.indexOf('SRY')); assert.equal(result.sourceLoci.length,3); }
  finally { ALL_LOCI.pop(); }
});

test('Частичный источник, разные панели объектов и ручное редактирование итоговой ячейки', async t => {
  const one = file([headers, ['P-1','7,9','','29,30']], 'one.xlsx');
  const two = file([['Объект','TH01','D5S818','AMEL'], ['P-2','7,9','11,12','XY']], 'two.xlsx');
  const panels = [{id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name:'One', lociOrder:headers.slice(1)}, {id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',name:'Two',lociOrder:['TH01','D5S818','AMEL']}];
  const yearOptions = { files: Object.fromEntries(converter.convert([one,two], {}, panels).files.map(source => [source.id, { year: '2024' }])) };
  let result = converter.convert([one,two],yearOptions,panels); assert.deepEqual(result.profiles.map(p => p.detectedPanelId),panels.map(p => p.id));
  result = converter.convert([one,two], { ...yearOptions, conflicts:{'merge:2024:p-1:TH01':{action:'manual',value:'9,10'}}},panels); assert.deepEqual(result.profiles[0].strData.TH01,['9','10']); assert(result.profiles[0].audit.some(i => i.code==='MANUAL_RESULT'));
  const excel = new ExcelService(),buffer = withImportYear(converter.export(result));
  const parsed = await excel.parseExcelFile(buffer,'multiple.xlsx',{importFormat:'genetic'}); assert.equal(parsed[0].totalLociCount,4); assert.equal(parsed[0].metadata.qualityMetrics.completeness,50); assert.equal(parsed[0].metadata.conversion, undefined);
  t.mock.method(User,'findById',async()=>({role:'user_analyst',department_id:'dept',can_upload_without_task:true,getAccessibleDepartments:async()=>[{id:'dept',name:'Генетические экспертизы',organization_id:'org'}]}));
  t.mock.method(GenotypePanel,'resolveAssignment',async options=>{ assert.equal(options.detectedPanelId,undefined); return null; });
  const context = await excel.parseExcelFileWithContext(buffer,'multiple.xlsx',{userId:'user',departmentId:'dept',uploadTarget:'without_task'}); assert(context.profiles.every(profile=>!profile.panelId));
});

test('Формула без результата и безымянная колонка требуют решения; неоднозначный заголовок не угадывается', () => {
  const old = file([headers,headers,['A-1',...values]]); let result=converter.convert([old]); assert.equal(result.files[0].headerRow,null);
  result=converter.convert([old],{files:{[result.files[0].id]:{headerRow:2}}}); assert.equal(result.canImport,true);
  const book=XLSX.read(file(standard).buffer,{type:'buffer'}); book.Sheets.Legacy.B2={t:'n',f:'1+1'};
  const formula={originalname:'formula.xlsx',buffer:XLSX.write(book,{type:'buffer',bookType:'xlsx'})};
  result=converter.convert([formula]); const issue=result.issues.find(i=>i.code==='FORMULA_WITHOUT_RESULT'); assert(issue?.hard);
  result=converter.convert([formula],{cells:{[issue.id]:{action:'manual',value:'7,9'}}}); assert.equal(result.canImport,true);
  result=converter.convert([file([headers,['A-1',...values,'unexpected']])]); assert(result.issues.some(i=>i.code==='UNKNOWN_LOCUS'));
});

test('Мастер-массив и bulkSearch не принимают специальные значения за совпадения', async () => {
  const names=ALL_LOCI.filter(locus=>detector.detectLocusType(locus)==='STR').slice(0,18);
  const profile={id:'ordinary',sampleName:'synthetic',strData:Object.fromEntries(names.map(locus=>[locus,['11','12']]))};
  const special={id:'special',sampleName:'synthetic-special',strData:Object.fromEntries(names.map(locus=>[locus,['*','F']]))};
  const {DNAAnalysisService}=require("../src/services/profiles/dnaAnalysisService"); const engine=new DNAAnalysisService({enableBayesianAnalysis:false});
  const matches=await engine.bulkSearch(profile,[special,{...profile,id:'copy'}],{minNumericMatches:15}); assert.equal(matches.length,1);
  const master=await new ExcelService().compareWithMasterArray(special,[{...special,id:'special-copy'}]); assert.deepEqual(master,[]);
  assert.equal((await new ExcelService().compareWithMasterArray(profile,[{...profile,id:'ordinary-copy'}])).length,1);
});

test('Неполные генотипы исключаются из настоящего LR, обычная формула сохраняется', () => {
  const LR = require('../src/services/bayesian/LRCalculator'); const lr = new LR();
  const frequencies=new Map([['11',0.2],['12',0.3],['*',0.5]]);
  assert(Math.abs(lr.calculateHardyWeinbergProbability(['11','12'],frequencies)-0.12)<1e-10);
  for(const token of ['*','**','?','F']) {
    assert.equal(lr.compareAlleles([token],[token]),false); assert.equal(lr.getAlleleFrequency(token,frequencies),null);
    assert.throws(()=>lr.calculateHardyWeinbergProbability(['11',token],frequencies),/excluded from LR/);
    assert.deepEqual(lr.extractLociData({str_data:{TH01:['11',token]}}).get('TH01').alleles,[]);
  }
  const {DNAAnalysisService}=require("../src/services/profiles/dnaAnalysisService");
  assert.deepEqual(new DNAAnalysisService().convertToBayesianFormat({strData:{TH01:['11','?']}}).loci.get('TH01').alleles,[]);
  assert.equal(normalize('1 2','DYS392').hard,true);
});


test('Без метаданных повторно импортируется и профиль с двумя заполненными локусами', async () => {
  const result=converter.convert([file([headers,['SPARSE-1','7,9','','29,30']])]);
  const book=XLSX.read(converter.export(result),{type:'buffer'}); delete book.Sheets._DNA_META; book.SheetNames=book.SheetNames.filter(name=>name!=='_DNA_META');
  const [profile]=await new ExcelService().parseExcelFile(withImportYear(XLSX.write(book,{type:'buffer',bookType:'xlsx'})),'no-metadata.xlsx',{importFormat:'genetic'});
  assert.equal(profile.totalLociCount,2); assert.deepEqual(profile.strData.TH01,['7','9']); assert.deepEqual(profile.strData.D21S11,['29','30']);
});
