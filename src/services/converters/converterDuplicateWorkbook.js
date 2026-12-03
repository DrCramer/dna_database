const ExcelJS = require('exceljs');
const JSZip = require('jszip');
const { getImportWorkbookLayout, getImportWorkbookRow } = require('../../utils/importWorkbook');
const { getLocusComparisonPresentation } = require('../../utils/locusComparisonPresentation');
const { sortProfilesByObjectNumber } = require('../../utils/normalizedExcelLayout');
const { isMissingAllele } = require('../../utils/alleleTokens');

const fill = argb => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const argb = color => 'FF' + color.slice(1).toUpperCase();
const lineNumber = source => source.geneMapper?.reportRow ?? source.row;

function orderedEntries(profiles, groups, files) {
  const fileOrder = new Map(files.map((file, index) => [file.id, index]));
  const byKey = new Map(profiles.map(profile => [profile.key, profile]));
  const groupsByKey = new Map();
  for (const group of groups) {
    group.sort((a, b) => fileOrder.get(a.source.fileId) - fileOrder.get(b.source.fileId) ||
      lineNumber(a.source) - lineNumber(b.source));
    for (const row of group) groupsByKey.set(row.profileKey, group);
  }
  const seen = new Set();
  return sortProfilesByObjectNumber(profiles).flatMap(profile => {
    const group = groupsByKey.get(profile.key);
    if (!group) return [{ profile }];
    if (seen.has(group)) return [];
    seen.add(group);
    return group.map(({ profileKey, calls }, index) => ({
      profile: { ...byKey.get(profileKey), strData: Object.fromEntries([...calls].map(([locus, call]) =>
        [locus, call.alleles.length || !call.text ? call.alleles : [call.text]])) },
      calls, reference: index ? group[0].calls : null
    }));
  });
}

// Preserve the format flag read by our importers as a standard XLSX custom property.
async function preserveSourceFormat(buffer, sourceFormat) {
  if (!sourceFormat) return buffer;
  const archive = await JSZip.loadAsync(buffer);
  const types = await archive.file('[Content_Types].xml').async('string');
  const relations = await archive.file('_rels/.rels').async('string');
  archive.file('[Content_Types].xml', types.replace('</Types>',
    '<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/></Types>'));
  archive.file('_rels/.rels', relations.replace('</Relationships>',
    '<Relationship Id="rIdCustomProperties" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/></Relationships>'));
  archive.file('docProps/custom.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
    '<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="DNAProfileSourceFormat">' +
    '<vt:lpwstr>' + sourceFormat + '</vt:lpwstr></property></Properties>');
  return archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function createConverterHighlightedWorkbook({ profiles, groups, files, loci, importFormat, sourceFormat, hideEmptyLoci }) {
  const entries = orderedEntries(profiles, groups, files);
  const layout = getImportWorkbookLayout({ profiles: entries.map(entry => entry.profile), loci, importFormat, sourceFormat });
  const { headers, exportLoci, metadataColumns, objectColumn } = layout;
  const populated = new Set();
  if (hideEmptyLoci) for (const { profile } of entries) {
    for (const [locus, alleles] of Object.entries(profile.strData)) if (!isMissingAllele(alleles.join(','))) populated.add(locus);
  }
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ useStyles: true });
  const sheet = workbook.addWorksheet('Импорт', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = headers.map((header, index) => ({ header, width: Math.min(40, Math.max(12, header.length + 2)),
    hidden: hideEmptyLoci && index >= metadataColumns && !populated.has(exportLoci[index - metadataColumns]) }));
  const header = sheet.getRow(1);
  header.font = { bold: true };
  header.fill = fill('FFE8EEF4');
  header.commit();

  for (const { profile, calls, reference } of entries) {
    const values = getImportWorkbookRow(profile, layout).map(value => String(value ?? ''));
    if (values.some(value => value.length > 32767)) throw new RangeError('Значение превышает лимит ячейки Excel.');
    const row = sheet.addRow(values);
    if (calls) {
      row.getCell(objectColumn).font = { bold: true };
      row.getCell(objectColumn).fill = fill(reference ? 'FFFFE7A8' : 'FFEAF2F8');
    }
    if (reference) exportLoci.forEach((locus, index) => {
      const call = calls.get(locus);
      if (!call?.alleles.length) return;
      const comparison = getLocusComparisonPresentation({ referenceData: reference.get(locus)?.alleles, comparedData: call.alleles, locus });
      if (!comparison.backgroundColor) return;
      const cell = row.getCell(metadataColumns + index + 1);
      cell.fill = fill(argb(comparison.backgroundColor));
      if (comparison.status === 'partial' && comparison.alleles.map(allele => allele.value).join(',') === cell.value) {
        cell.value = { richText: comparison.alleles.flatMap(({ value, matched }, alleleIndex) => [
          ...(alleleIndex ? [{ text: ',' }] : []),
          { text: value, ...(matched && { font: { color: { argb: argb(comparison.colors.partialMatchAllele) }, bold: true } }) }
        ]) };
      }
    });
    row.commit();
  }
  await workbook.commit();
  return preserveSourceFormat(workbook.stream.read(), sourceFormat);
}

module.exports = { createConverterHighlightedWorkbook };
