const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const XLSX = require('xlsx');
const { parseGeneMapperTxt, suggestGeneMapperYear } = require('../src/services/converters/geneMapperTxtParser');
const { GeneticExcelConverterService } = require('../src/services/converters/geneticExcelConverterService');
const { geneMapperExportResult } = require('../src/services/converters/geneMapperSourceAdapter');
const { detectSourceFormat, GENEMAPPER_FORMAT } = require('../src/services/converters/geneticSourceDetector');
const { geneMapperExportFilename } = require('../src/utils/normalizedExcelLayout');
const { ExcelService } = require('../src/services/converters/excelService');
const { FileValidationService } = require('../src/services/converters/fileValidationService');
const converter = new GeneticExcelConverterService();
const headers = ['Status', 'Sample Name', 'Sample Type', 'Panel', 'Cap', 'Marker', 'Allele 1', 'Allele 2', 'Allele 3', 'Allele 4', 'Allele 5', ''];
function tsv(records, custom = headers, separator = '\r\n') {
  return Buffer.from([custom.join('\t'), ...records.map(record => custom.map(header => record[header] || '').join('\t'))].join(separator));
}
function row(marker, alleles, patch = {}) {
  return { Status: 'Analyzed', 'Sample Name': '265-27', 'Sample Type': 'Sample', Panel: 'Synthetic panel', Cap: '1', Marker: marker,
    ...Object.fromEntries(alleles.map((allele, index) => [`Allele ${index + 1}`, allele])), ...patch };
}
const basic = () => [row('TH01', ['7', '9.3']), row('TPOX', ['8', '8']), row('D21S11', ['29', '30'])];
const file = (records = basic(), originalname = '10-09-2026_образцы.txt') => ({ originalname, buffer: tsv(records) });
function convert(source, settings = {}, options = {}, panels = []) {
  const initial = converter.convert([source]);
  return converter.convert([source], { ...options, files: { [initial.files[0].id]: { year: 2026, ...settings } } }, panels);
}
function output(result) { return geneMapperExportResult(result, result.files[0].id); }

test('Обычный Excel из GeneMapper сортирует обе числовые части номера', () => {
  const unsorted = ['513-1', '474-10', '474-2', '474-1'];
  const records = unsorted.flatMap(number => basic().map(record => ({ ...record, 'Sample Name': number })));
  const result = converter.convert([file(records)]);
  assert.deepEqual(result.profiles.map(profile => profile.objectNumber), unsorted);
  const book = XLSX.read(converter.export(output(result)), { type: 'buffer' });
  assert.deepEqual(XLSX.utils.sheet_to_json(book.Sheets.Импорт).map(row => row.Объект), ['474-1', '474-2', '474-10', '513-1']);
  assert.deepEqual(result.profiles.map(profile => profile.objectNumber), unsorted);
});

test('Обычная выгрузка GeneMapper сортирует профили и сохраняет рядом отдельные серии', async () => {
  const ExcelJS = require('exceljs');
  const { executeConverterJob } = require('../src/services/converters/converterJob');
  const { groupDuplicateNumberSources } = require('../src/utils/converterDuplicateNumbers');
  const columns = ['Sample Name', 'Marker', 'Allele 1', 'Allele 2', 'Allele 3', 'Allele 4'];
  const records = [
    ...basic().map(record => ({ ...record, 'Sample Name': '265-28' })),
    ...basic(),
    row('TH01', ['7', '9.3']), row('TPOX', ['8', '9']), row('D21S11', ['31', '32']),
    ...basic().flatMap(record => Array(2).fill({ ...record, 'Sample Name': '265-29' }))
  ];
  const files = [{ originalname: 'SYN-repeated.txt', buffer: tsv(records, columns, '\n') }];
  const options = { lazyFiles: true, usePanels: false };
  const preview = JSON.parse(Buffer.from((await executeConverterJob({ files, options, operation: 'preview' })).bytes).toString('utf8'));
  const groups = groupDuplicateNumberSources(preview.profiles);
  assert.deepEqual(groups.map(group => group.map(({ source }) => source.geneMapper.reportRow)), [[5, 8]]);
  const fileId = preview.files[0].id;
  const report = await executeConverterJob({ files, operation: 'export', options: { ...options, export: { highlightDuplicates: true, fileId } } });
  assert.equal(report.filename, 'SYN-repeated.xlsx');
  assert.equal(XLSX.read(report.bytes, { type: 'buffer' }).Custprops.DNAProfileSourceFormat, GENEMAPPER_FORMAT);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(report.bytes);
  const sheet = book.getWorksheet('Импорт');
  assert.equal(book.worksheets.length, 1);
  assert.equal(sheet.rowCount, 5);
  assert.deepEqual(sheet.getRows(2, 4).map(row => row.getCell(1).value), ['265-27', '265-27', '265-28', '265-29']);
  const cell = locus => sheet.getRow(3).getCell(sheet.getRow(1).values.indexOf(locus));
  assert.equal(cell('TH01').fill.fgColor.argb, 'FF90EE90');
  assert.equal(cell('TPOX').fill.fgColor.argb, 'FF9D8311');
  assert.equal(cell('D21S11').fill.fgColor.argb, 'FFFFB6C1');
  const selected = await executeConverterJob({ files, operation: 'export', options: { ...options, export: {
    highlightDuplicates: true, fileId, profileSelection: { fingerprint: preview.selectionFingerprint, excludedIndices: [1] }
  } } });
  const selectedBook = XLSX.read(selected.bytes, { type: 'buffer' });
  assert.deepEqual(XLSX.utils.sheet_to_json(selectedBook.Sheets.Импорт).map(row => row.Объект), ['265-28', '265-29']);
  const forImport = await executeConverterJob({ files, operation: 'export', options: { ...options, export: { fileId } } });
  const importBook = XLSX.read(forImport.bytes, { type: 'buffer' });
  assert.deepEqual(XLSX.utils.sheet_to_json(importBook.Sheets.Импорт).map(row => row.Объект), ['265-28', '265-29']);
});

test('Скачивание GeneMapper с замечаниями сохраняет образцы с недопустимыми аллелями', async () => {
  const { executeConverterJob } = require('../src/services/converters/converterJob');
  const files = [file([
    ...basic(),
    ...basic().map(record => ({ ...record, 'Sample Name': '265-28' })),
    row('DYS391', ['10', '11'], { 'Sample Name': '265-28' })
  ])];
  const options = { lazyFiles: true };
  const preview = await executeConverterJob({ files, options, operation: 'preview' });
  const result = JSON.parse(Buffer.from(preview.bytes).toString('utf8'));
  const fileId = result.files[0].id;
  assert(result.issues.some(issue => issue.hard && issue.code === 'GENEMAPPER_HAPLOID_VALUES'));
  const save = extra => executeConverterJob({ files, operation: 'export', options: { ...options, export: { fileId, ...extra } } });
  const readRows = ({ bytes }) => XLSX.utils.sheet_to_json(XLSX.read(bytes, { type: 'buffer' }).Sheets.Импорт);
  assert.deepEqual(readRows(await save({ preserveErrors: true })).map(record => [record.Объект, record.DYS391]), [
    ['265-27', ''], ['265-28', '10,11']
  ]);
  assert.deepEqual(readRows(await save({ forImport: true, preserveErrors: true })).map(record => record.Объект), ['265-27']);
  const selected = await save({ preserveErrors: true, profileSelection: {
    fingerprint: result.selectionFingerprint, excludedIndices: [0]
  } });
  assert.deepEqual(readRows(selected).map(record => record.Объект), ['265-28']);
});

test('GeneMapper без заголовков сохраняет первую строку, пустой профиль и подсвечивает ошибку в Excel', async () => {
  const ExcelJS = require('exceljs');
  const { executeConverterJob } = require('../src/services/converters/converterJob');
  const buffer = Buffer.from([
    '\uFEFF265-28\tD8S1179\tYF\t\t\t\t',
    '',
    '265-27\tD8S1179\t\t\t\t\t',
    '265-29\tD8S1179\t10\t11.1\t12\t13\t14',
    '265-29\tTH01\t7\t9',
    '265-29\tD21S11\t29\t30'
  ].join('\r\n'));
  assert.equal(detectSourceFormat(buffer).headerless, true);
  const files = [{ originalname: 'synthetic.txt', buffer }];
  const options = { lazyFiles: true, usePanels: false };
  const preview = await executeConverterJob({ files, options, operation: 'preview' });
  const result = JSON.parse(Buffer.from(preview.bytes).toString('utf8'));
  assert.equal(result.files[0].geneMapper.originalRows, 5);
  const issue = result.issues.find(entry => entry.hard && entry.locus === 'D8S1179' && entry.objectNumber === '265-28');
  assert.ok(issue);
  assert.equal(issue.sourceRow, 1);
  assert.equal(issue.rawValue, 'YF');

  const report = await executeConverterJob({ files, operation: 'export', options: { ...options, export: {
    fileId: result.files[0].id, highlightDuplicates: true, preserveErrors: true
  } } });
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(report.bytes);
  const sheet = book.getWorksheet('Импорт');
  const locusColumn = sheet.getRow(1).values.indexOf('D8S1179');
  assert.deepEqual(sheet.getRows(2, 3).map(entry => [entry.getCell(1).text, entry.getCell(locusColumn).text]), [
    ['265-27', ''], ['265-28', 'YF'], ['265-29', '10,11.1,12,13,14']
  ]);
  assert.equal(sheet.getRow(3).getCell(locusColumn).fill.fgColor.argb, 'FFFFD8B5');
});

test('Определение GeneMapper без заголовков отклоняет неоднозначную разметку', () => {
  for (const text of [
    'Sample Name\tMarker\tAllele 1\n265-27\tTH01\t7',
    '265-27\t7\t9',
    '265-27\tTH01\t7\t9\t10\t11\t12\tExtra'
  ]) {
    assert.throws(() => detectSourceFormat(Buffer.from(text)), /распознать структуру GeneMapper TXT/);
  }
});

test('Выбор объектов GeneMapper действует для отдельного Excel и архива', async () => {
  const { executeConverterJob } = require('../src/services/converters/converterJob');
  const { parseFiles } = require('../src/services/workspace/importSourceService');
  const JSZip = require('jszip');
  const files = [
    file([...basic(), ...basic().map(record => ({ ...record, 'Sample Name': '265-28' }))], 'synthetic_1.txt'),
    file(basic().map(record => ({ ...record, 'Sample Name': '265-29' })), 'synthetic_2.txt')
  ];
  const options = { lazyFiles: true, usePanels: false };
  const preview = await executeConverterJob({ files, options, operation: 'preview' });
  const result = JSON.parse(Buffer.from(preview.bytes).toString('utf8'));
  const [first, second] = result.preparedFiles;
  assert.deepEqual(result.profiles.map(profile => profile.objectNumber), ['265-27', '265-28', '265-29']);
  const profileSelection = { fingerprint: result.selectionFingerprint, excludedIndices: [1, 2] };
  const run = fileId => executeConverterJob({ files, operation: 'export',
    options: { ...options, export: { ...(fileId && { fileId }), profileSelection } } });
  const output = await run(first.fileId);
  const rows = bytes => parseFiles([{ originalname: first.filename, buffer: Buffer.from(bytes) }]).rows;
  assert.deepEqual(rows(output.bytes).map(row => row.objectNumber), ['265-27']);
  assert.equal(output.auditFiles[0].summary.readyProfiles, 1);
  assert(output.auditFiles[0].excludedObjects.some(entry => entry.name === '265-28' && entry.status === 'Снят с выбора'));
  await assert.rejects(() => run(second.fileId), { code: 'UNRESOLVED_CONVERSION' });
  const archive = await JSZip.loadAsync((await run()).bytes);
  assert.deepEqual(Object.keys(archive.files), [first.filename]);
  assert.deepEqual(rows(await archive.file(first.filename).async('nodebuffer')).map(row => row.objectNumber), ['265-27']);
});

test('GeneMapper: TAB, trailing TAB, CRLF/LF, BOM, порядок и дополнительные столбцы', () => {
  for (const separator of ['\r\n', '\n']) for (const bom of ['', '\uFEFF']) {
    const custom = ['Extra', ...headers.slice().reverse().map(header => header.toUpperCase())];
    const records = basic().map(record => Object.fromEntries(Object.entries(record).map(([key, value]) => [key.toUpperCase(), value])));
    const buffer = Buffer.concat([Buffer.from(bom), tsv(records, custom, separator)]);
    const parsed = parseGeneMapperTxt(buffer);
    assert.equal(parsed.samples.length, 1); assert.equal(parsed.samples[0].records.length, 3);
    assert.equal(detectSourceFormat(buffer).format, GENEMAPPER_FORMAT);
    assert.deepEqual(parsed.samples[0].records[0].rawAlleles, ['7', '9.3']);
  }
});
test('GeneMapper: строгая кодировка, безопасный выбор Windows-1251, UTF-16 BOM, повреждённый TXT', () => {
  assert.equal(parseGeneMapperTxt(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(tsv(basic()).toString(), 'utf16le')])).encoding, 'utf-16le');
  const cp = Buffer.from(tsv(basic()).toString().replace('265-27', 'X65-27')); cp[cp.indexOf('X65-27')] = 0xc0;
  assert.throws(() => parseGeneMapperTxt(cp), /кодировк/);
  assert.equal(parseGeneMapperTxt(cp, { encoding: 'windows-1251' }).samples[0].sampleName, 'А65-27');
  for (const buffer of [Buffer.from('not GeneMapper\t12\t13'), Buffer.from('Sample Name\tMarker\tAllele 1'), Buffer.from([0, 1, 2]), Buffer.from('"unfinished')]) assert.throws(() => parseGeneMapperTxt(buffer));
  assert.throws(() => parseGeneMapperTxt(tsv(basic(), [...headers, 'Sample Name'])), /распознать|Повторяющ/);
  assert.throws(() => converter.convert([{ originalname: 'fake.txt', buffer: Buffer.from('arbitrary text') }]), /GeneMapper TXT/);
  assert.throws(() => converter.convert([{ originalname: 'fake.xlsx', buffer: tsv(basic()) }]), /не соответствует Excel/);
});
test('GeneMapper: сокращённый TXT без Sample Type, Panel и Status сохраняет аллели через XLSX', async () => {
  const records = [...basic(), row('D13S317', ['11']), row('FGA', ['20', '21', '22', '23', '24']), row('SE33', ['22.2', 'OL'])];
  for (const columns of [
    ['Sample Name', 'Marker', 'Allele 1', 'Allele 2', 'Allele 3', 'Allele 4', 'Allele 5', ''],
    ['Allele 2', 'Marker', 'Sample Name', 'Allele 1', ''],
  ]) {
    const source = { originalname: '20260508_synthetic.txt', buffer: Buffer.concat([Buffer.from('\uFEFF'), tsv(records, columns)]) };
    const parsed = parseGeneMapperTxt(source.buffer, { filename: source.originalname });
    assert.equal(parsed.sampleTypeInferred, true);
    assert.equal(parsed.samples[0].included, true);
    assert.equal(parsed.samples[0].records[0].sampleTypeInferred, true);
    assert.equal(parsed.suggestedYear, 2026);
    assert.equal(detectSourceFormat(source.buffer).format, GENEMAPPER_FORMAT);
    const initial = converter.convert([source]);
    assert.equal(initial.files[0].yearConfirmed, false);
    assert.equal(initial.preparedFiles[0].canUpload, false, 'Подсказка года не заменяет подтверждение перед загрузкой');
    const result = convert(source), selected = output(result);
    assert.equal(result.preparedFiles[0].canUpload, true);
    assert.equal(result.files[0].geneMapper.sampleTypeInferred, true);
    assert.equal(result.files[0].geneMapper.samples[0].sampleTypeInferred, true);
    const imported = await new ExcelService().parseExcelFile(converter.export(selected), selected.filename, { importFormat: 'genetic' });
    assert.equal(imported.length, 1);
    assert.deepEqual(imported[0].strData.TPOX, ['8', '8']);
    assert.deepEqual(imported[0].strData.D13S317, ['11']);
    assert.deepEqual(imported[0].strData.SE33, ['22.2', '?']);
    assert.deepEqual(imported[0].strData.FGA, columns.includes('Allele 5') ? ['20', '21', '22', '23', '24'] : ['20', '21']);
    for (const locus of selected.exportLoci) assert.deepEqual(imported[0].strData[locus], selected.profiles[0].strData[locus], locus);
  }
});
test('GeneMapper: отсутствие Sample Type отличается от явно пустого или неизвестного типа', () => {
  const columns = ['Sample Name', 'Sample Type', 'Marker', 'Allele 1', 'Allele 2'];
  for (const type of ['', 'Other', 'Negative Control', 'Positive Control', 'Allelic Ladder']) {
    const parsed = parseGeneMapperTxt(tsv([row('TH01', ['7', '9.3'], { 'Sample Type': type })], columns));
    assert.equal(parsed.sampleTypeInferred, false);
    assert.equal(parsed.samples[0].included, false);
  }
  assert.throws(() => parseGeneMapperTxt(tsv(basic(), [...columns, 'Sample Type'])), /Повторяющ/);
});
test('GeneMapper: в сокращённом TXT служебные имена исключаются без отсечения номеров по префиксу', () => {
  const controls = ['L1', 'L6', 'Ladder', 'Allelic Ladder', 'allelic_ladder', 'NC', 'PC', 'PC_Rt', 'Negative Control', 'positive-control'];
  const records = [...basic(), ...controls.map(name => row('TH01', ['7', '9'], { 'Sample Name': name })),
    ...basic().map(record => ({ ...record, 'Sample Name': 'PC-265-real' }))];
  const source = { originalname: '20260508_synthetic.txt', buffer: tsv(records, ['Sample Name', 'Marker', 'Allele 1', 'Allele 2', '']) };
  const parsed = parseGeneMapperTxt(source.buffer);
  assert.deepEqual(parsed.samples.filter(sample => sample.included).map(sample => sample.sampleName), ['265-27', 'PC-265-real']);
  assert.deepEqual(output(convert(source)).profiles.map(profile => profile.objectNumber), ['265-27', 'PC-265-real']);
});
test('GeneMapper: год из YYYYMMDD проверяет календарь и границы цифровой даты', () => {
  for (const [filename, year] of [['20260508_synthetic.txt', 2026], ['prefix_20240229_file.txt', 2024],
    ['20000229.txt', 2000], ['19000101.txt', 1900], ['21001231.txt', 2100], ['20260508_test_08-05-25.txt', 2026]]) {
    assert.equal(suggestGeneMapperYear(filename), year, filename);
  }
  for (const filename of ['20260230.txt', '20260229.txt', '20261301.txt', '20260008.txt', '20260500.txt',
    '19000229.txt', '18991231.txt', '21010101.txt', '1202605080.txt']) {
    assert.equal(suggestGeneMapperYear(filename), null, filename);
  }
});
test('GeneMapper: все пять аллелей, гомозиготы, микроаллели, пустые локусы и специальные значения', async () => {
  const records = [...basic(), row('D19S433', ['14', '15', '17']), row('D18S51', ['12', '13', '14', '15']), row('FGA', ['20', '21', '22', '23', '24']),
    row('AMEL', ['X', 'Y']), row('D5S818', []), row('D13S317', ['11']), row('SE33', ['22.2', 'OL']), row('D2S441', ['*', '?']), row('D7S820', ['F'])];
  const result = convert(file(records)); const profile = result.profiles[0];
  assert.deepEqual(profile.strData.TPOX, ['8', '8']); assert.deepEqual(profile.strData.D19S433, ['14', '15', '17']);
  assert.equal(profile.strData.FGA.length, 5); assert.deepEqual(profile.strData.SE33, ['22.2', '?']);
  assert.deepEqual(profile.strData.D5S818, []); assert.deepEqual(profile.strData.D13S317, ['11']);
  assert(profile.audit.some(entry => entry.geneMapper?.rawAlleles.includes('OL') && entry.events.some(event => event.code === 'OFF_LADDER')));
  const selected = output(result), buffer = converter.export(selected);
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  assert.deepEqual(workbook.SheetNames, ['Импорт']);
  assert.equal(workbook.Custprops.DNAProfileSourceFormat, GENEMAPPER_FORMAT);
  assert(new FileValidationService().validateFile(buffer, selected.filename, { importFormat: 'genetic' }).valid);
  const parsed = await new ExcelService().parseExcelFile(buffer, selected.filename, { importFormat: 'genetic' });
  for (const locus of selected.exportLoci) assert.deepEqual(parsed[0].strData[locus], profile.strData[locus], locus);
  assert.equal(parsed[0].internalNumber, '265-27'); assert.equal(parsed[0].year, 2026);
});
test('GeneMapper: Y и Y-InDel сохраняются; сведение одинаковых вызовов требует подтверждения', () => {
  const names = ['DYS391', 'Yindel', 'rs199815934', 'rs759551978', 'rs771783753'];
  const source = file([...basic(), ...names.map(name => row(name, ['2', '2']))]);
  for (const confirm of [false, true]) {
    const result = convert(source, { confirmHaploidDuplicates: confirm });
    for (const name of ['DYS391', 'Yindel', 'rs199815934', 'rs759551978', 'Rs771783753']) assert.deepEqual(result.profiles[0].strData[name], confirm ? ['2'] : ['2', '2']);
    assert.deepEqual(result.profiles[0].strData.TPOX, ['8', '8']);
  }
  const mixed = file([...basic(), row('DYS391', ['10', '11']), ...basic().map(record => ({ ...record, 'Sample Name': '265-28' }))]);
  const result = convert(mixed); assert.equal(result.preparedFiles[0].profiles, 1);
  const issue = result.issues.find(issue => issue.code === 'GENEMAPPER_HAPLOID_VALUES'); assert(issue.hard);
  const resolved = convert(mixed, {}, { cells: { [issue.id]: { action: 'keep' } } });
  assert.equal(resolved.preparedFiles[0].profiles, 2); assert.deepEqual(resolved.profiles[0].strData.DYS391, ['10', '11']);
});
test('GeneMapper: контроли и лестницы исключаются; точный PC_Rt можно переклассифицировать', () => {
  const records = basic();
  for (const name of ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'Ladder', 'ladder', 'NC', 'PC', 'PC_Rt']) records.push(row('TH01', ['7', '9'], { 'Sample Name': name }));
  for (const type of ['Allelic Ladder', 'Negative Control', 'Positive Control']) records.push(row('TH01', ['7'], { 'Sample Name': type, 'Sample Type': type }));
  records.push(...basic().map(record => ({ ...record, 'Sample Name': 'PC-265-real' })));
  records.push(...basic().map(record => ({ ...record, 'Sample Name': 'empty', 'Allele 1': '', 'Allele 2': '' })));
  records.push(row('TH01', ['7'], { 'Sample Name': 'unknown', 'Sample Type': 'Other' }));
  const source = file(records); const result = convert(source);
  assert.deepEqual(output(result).profiles.map(profile => profile.objectNumber), ['265-27', 'PC-265-real', 'empty']);
  assert.equal(result.files[0].geneMapper.samples.find(sample => sample.sampleName === 'empty').status, 'Без генотипа');
  assert.equal(convert(source, { samples: { PC_Rt: { include: true } } }).preparedFiles[0].profiles, 4);
  assert.equal(convert(source, { samples: { 'Allelic Ladder': { include: true } } }).preparedFiles[0].profiles, 3);
  const serviceMarker = convert(file([...basic(), row('Ladder-only-marker', ['12'], { 'Sample Name': 'Ladder', 'Sample Type': 'Allelic Ladder' })]));
  assert.equal(serviceMarker.preparedFiles[0].ready, true);
  assert(serviceMarker.issues.some(issue => issue.code === 'GENEMAPPER_SERVICE_MARKER'));
  const emptyOnly = convert(file([row('TH01', []), row('TPOX', []), row('D21S11', [])])).preparedFiles[0];
  assert.equal(emptyOnly.ready, true);
  assert.equal(emptyOnly.canUpload, false);
});

test('Скачиваемый XLSX из GeneMapper сохраняет пустые объекты при сортировке, подсветке и выборе', async () => {
  const { executeConverterJob } = require('../src/services/converters/converterJob');
  const { selectConverterProfiles } = require('../src/utils/converterSelection');
  const { updateConverterYear } = require('../src/utils/converterYearMetadata');
  const empty = ['TH01', 'TPOX', 'D21S11'].map(marker => row(marker, [], { 'Sample Name': '265-3' }));
  const files = [file([...basic(), ...empty, ...basic()])];
  const options = { lazyFiles: true };
  const preview = await executeConverterJob({ files, options, operation: 'preview' });
  const result = JSON.parse(Buffer.from(preview.bytes).toString('utf8'));
  const fileId = result.files[0].id;
  assert.equal(result.preparedFiles[0].uploadProfiles, 1);
  const exportRows = async extra => {
    const output = await executeConverterJob({ files, operation: 'export', options: { ...options, export: { fileId, ...extra } } });
    const book = XLSX.read(output.bytes, { type: 'buffer' });
    return XLSX.utils.sheet_to_json(book.Sheets.Импорт, { defval: '' });
  };
  for (const highlightDuplicates of [false, true]) {
    const rows = await exportRows({ highlightDuplicates, hideEmptyLoci: true });
    assert.deepEqual(rows.map(record => record.Объект), highlightDuplicates ? ['265-3', '265-27', '265-27'] : ['265-3', '265-27']);
    assert(rows.slice(0, 1).every(record => ['TH01', 'TPOX', 'D21S11'].every(locus => record[locus] === '')));
  }
  assert.deepEqual((await exportRows({ forImport: true })).map(record => record.Объект), ['265-27']);
  const onlyEmpty = selectConverterProfiles(updateConverterYear(result, options, fileId, '2026').result, [0]).preparedFiles[0];
  assert.equal(onlyEmpty.ready, true);
  assert.equal(onlyEmpty.canUpload, false);
  assert.deepEqual((await exportRows({ profileSelection: {
    fingerprint: result.selectionFingerprint, excludedIndices: [0]
  } })).map(record => record.Объект), ['265-3']);
});
test('GeneMapper: повторные результаты требуют решения; исходные строки сохранены', () => {
  const source = file([...basic(), row('TH01', ['7', '9.3']), row('TH01', ['7', '10'])]);
  const result = convert(source); const conflict = result.conflicts.find(issue => issue.hard);
  assert(conflict); assert.equal(result.preparedFiles[0].ready, false);
  const resolved = convert(source, {}, { conflicts: { [conflict.id]: { sourceId: conflict.variants[0].id } } });
  assert.equal(resolved.preparedFiles[0].ready, true);
  assert.equal(resolved.profiles[0].audit.filter(entry => entry.geneMapper && entry.locus === 'TH01').length, 3);
});
test('GeneMapper: панели по имени и точному составу, неизвестные локусы не теряются', () => {
  const panel = { id: 'synthetic', name: 'GlobalFiler', lociOrder: ['TH01', 'TPOX', 'D21S11'] };
  const source = file(basic().map(record => ({ ...record, Panel: 'GlobalFiler_Panel_v1' })));
  assert.equal(convert(source, {}, {}, [panel]).profiles[0].detectedPanelId, panel.id);
  assert.equal(convert(source, {}, {}, [{ ...panel, lociOrder: ['TH01'] }]).profiles[0].detectedPanelId, null);
  assert.equal(convert(source, {}, {}, [{ ...panel, name: 'Different' }]).profiles[0].detectedPanelId, null);
  assert.equal(convert(source, { panelId: panel.id }, {}, [{ ...panel, name: 'Different' }]).profiles[0].detectedPanelId, panel.id);
  const unknown = file([...basic(), row('TypoLocus', ['12'])]);
  const result = convert(unknown); assert(result.issues.some(issue => issue.code === 'UNKNOWN_LOCUS' && issue.hard));
  const column = result.files[0].columns.find(column => column.header === 'TypoLocus');
  assert.equal(convert(unknown, { columns: { [column.index]: { locus: 'D5S818' } } }).preparedFiles[0].ready, true);
  const mixed = file([...basic(), row('TH01', ['7', '9.3'], { Panel: 'Other' })]);
  assert.equal(convert(mixed).preparedFiles[0].ready, false);
  const withoutPanels = convert(mixed, { panelId: 'old-selection' }, { usePanels: false }, [panel]);
  assert.equal(withoutPanels.preparedFiles[0].ready, true);
  assert.equal(withoutPanels.profiles[0].detectedPanelId, null);
  assert.equal(convert(mixed, { samples: { '265-27': { panelId: panel.id } } }, {}, [panel]).preparedFiles[0].ready, true);
  const separatePanels = [panel, { id: 'second', name: 'Second', lociOrder: ['D5S818', 'FGA', 'D19S433'] }];
  const separate = file([...basic().map(record => ({ ...record, Panel: 'GlobalFiler_Panel_v1' })),
    ...['D5S818', 'FGA', 'D19S433'].map(marker => row(marker, ['12', '13'], { 'Sample Name': '265-28', Panel: 'Second' }))]);
  const resolvedPanels = convert(separate, {}, {}, separatePanels);
  assert.deepEqual(resolvedPanels.profiles.map(profile => profile.detectedPanelId), ['synthetic', 'second']);
  assert(resolvedPanels.profiles.every(profile => profile.sourceLoci.length === 3));
});
test('GeneMapper: отдельные источники не объединяются; имена и даты безопасны', () => {
  const result = converter.convert([file(), file(), file(basic(), '10-09-2026_образцы (2).txt')]);
  assert.equal(result.profiles.length, 3); assert.equal(new Set(result.preparedFiles.map(file => file.filename)).size, 3);
  const caseNames = convert(file([...basic(), ...basic().map(record => ({ ...record, 'Sample Name': '265-27a' })), ...basic().map(record => ({ ...record, 'Sample Name': '265-27A' }))]));
  assert.equal(caseNames.profiles.length, 3);
  assert.equal(result.preparedFiles[0].filename, '10-09-2026_образцы.xlsx');
  assert.equal(geneMapperExportFilename('../../опасное\\имя.txt'), 'имя.xlsx');
  for (const name of ['07-10-26_GF-1.txt', '10-09-2026_PGlplus.txt', '02-10-2026_PGplus_1.txt']) assert.equal(suggestGeneMapperYear(name), 2026);
  assert.equal(suggestGeneMapperYear('31-02-2026.txt'), null); assert.equal(suggestGeneMapperYear('no-date.txt'), null);
  const formula = convert(file(basic().map(record => ({ ...record, 'Sample Name': '=1+1' }))));
  const book = XLSX.read(converter.export(output(formula)), { type: 'buffer' });
  assert.equal(book.Sheets['Импорт'].A2.t, 's'); assert.equal(book.Sheets['Импорт'].A2.f, undefined);
  assert.throws(() => convert(file(basic().map(record => ({ ...record, 'Sample Name': 'X'.repeat(101) })))), /100/);
});
test('GeneMapper ЧС: без обязательных метаданных экспорта нет; корректная legacy-схема проходит импорт', async () => {
  const source = file();
  assert.equal(convert(source, {}, { importFormat: 'emergency' }).preparedFiles[0].ready, false);
  const result = convert(source, { shippingNumber: '25', samples: { '265-27': { assignedNumber: '1234' } } }, { importFormat: 'emergency' });
  const selected = output(result), buffer = converter.export(selected);
  assert(new FileValidationService().validateFile(buffer, selected.filename, { importFormat: 'emergency' }).valid);
  const parsed = await new ExcelService().parseExcelFile(buffer, selected.filename, { importFormat: 'emergency' });
  assert.equal(parsed.length, 1); assert.equal(parsed[0].internalNumber, '265-27'); assert.equal(parsed[0].sampleName, '1234');
  assert.equal(parsed[0].year, 2026); assert.deepEqual(parsed[0].strData.TH01, ['7', '9.3']);
});
test('Три реальных GeneMapper TXT: отдельные XLSX и полный round-trip каждой принятой аллели', { skip: !process.env.GENEMAPPER_SAMPLE_DIR }, async () => {
  const expected = [ ['07-10-26_GF-1_SS-GTZ.txt', 24, 96, 76], ['10-09-2026_PGlplus.txt', 30, 91, 87], ['02-10-2026_PGplus_1.txt', 30, 92, 55] ];
  for (const [name, loci, samples, included] of expected) {
    const source = { originalname: name, buffer: fs.readFileSync(path.join(process.env.GENEMAPPER_SAMPLE_DIR, name)) };
    const result = convert(source); const selected = output(result);
    assert.equal(result.files[0].geneMapper.summary.totalSamples, samples); assert.equal(selected.profiles.length, included);
    assert.equal(selected.exportLoci.length, loci); assert.equal(selected.filename, name.replace(/\.txt$/i, '.xlsx'));
    const buffer = converter.export(selected);
    const parsed = await new ExcelService().parseExcelFile(buffer, selected.filename, { importFormat: 'genetic' });
    assert.equal(parsed.length, included);
    for (const profile of selected.profiles) {
      const actual = parsed.find(item => item.internalNumber === profile.objectNumber); assert(actual); assert.equal(actual.year, 2026);
      for (const locus of selected.exportLoci) assert.deepEqual(actual.strData[locus], profile.strData[locus], `${name}: ${locus}`);
    }
  }
});
