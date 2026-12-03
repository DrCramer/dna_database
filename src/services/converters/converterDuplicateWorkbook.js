const ExcelJS = require('exceljs');
const { orderNormalizedLoci } = require('../../utils/normalizedExcelLayout');
const { getLocusComparisonPresentation } = require('../../utils/locusComparisonPresentation');

const fill = argb => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const argb = color => `FF${color.slice(1).toUpperCase()}`;
const lineNumber = source => source.geneMapper?.reportRow ?? source.row;
const metadata = [
  ['Роль', 18], ['Объект', 22], ['Год', 10], ['Файл', 35],
  ['Лист', 20], ['Строка', 10], ['Совпавшие локусы', 22]
];

async function createConverterDuplicateWorkbook(groups, files, hideEmptyLoci) {
  const fileOrder = new Map(files.map((file, index) => [file.id, index]));
  const exportLoci = new Set();
  for (const group of groups) for (const row of group) {
    for (const [locus, call] of row.calls) if (!hideEmptyLoci || call.text) exportLoci.add(locus);
  }
  const loci = orderNormalizedLoci([...exportLoci]);
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ useStyles: true });
  const sheet = workbook.addWorksheet('Дубликаты номеров', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = [...metadata, ...loci.map(locus => [locus, Math.max(12, locus.length + 2)])]
    .map(([header, width]) => ({ header, width }));
  const header = sheet.getRow(1);
  header.font = { bold: true };
  header.fill = fill('FFE8EEF4');
  sheet.autoFilter = { from: 'A1', to: header.getCell(metadata.length + loci.length).address };
  header.commit();

  for (const group of groups) {
    const records = [...group].sort((a, b) => fileOrder.get(a.source.fileId) - fileOrder.get(b.source.fileId)
      || lineNumber(a.source) - lineNumber(b.source));
    const reference = records[0];
    records.forEach((record, index) => {
      const { source } = record;
      const row = sheet.addRow([
        index ? 'Повтор' : 'Первая строка', record.objectNumber, record.year ?? '',
        source.file, source.geneMapper ? '' : source.sheet, lineNumber(source)
      ]);
      row.getCell(2).font = { bold: true };
      row.getCell(2).fill = fill(index ? 'FFFFE7A8' : 'FFEAF2F8');
      let fullMatches = 0;
      loci.forEach((locus, column) => {
        const call = record.calls.get(locus);
        if (!call?.text) return;
        const cell = row.getCell(metadata.length + column + 1);
        cell.value = call.text;
        cell.numFmt = '@';
        if (!index) return;
        const comparison = getLocusComparisonPresentation({
          referenceData: reference.calls.get(locus)?.alleles, comparedData: call.alleles, locus
        });
        if (comparison.status === 'full') fullMatches++;
        if (comparison.backgroundColor) cell.fill = fill(argb(comparison.backgroundColor));
        if (comparison.status === 'partial') {
          cell.value = { richText: comparison.alleles.flatMap(({ value, matched }, alleleIndex) => [
            ...(alleleIndex ? [{ text: ',' }] : []),
            { text: value, ...(matched && { font: { color: { argb: argb(comparison.colors.partialMatchAllele) }, bold: true } }) }
          ]) };
        }
      });
      if (index) row.getCell(metadata.length).value = fullMatches;
      row.commit();
    });
  }
  await workbook.commit();
  return workbook.stream.read();
}

module.exports = { createConverterDuplicateWorkbook };
