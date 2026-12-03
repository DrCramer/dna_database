const XLSX = require('xlsx');
const { orderNormalizedLoci } = require('./normalizedExcelLayout');
const { isMissingAllele } = require('./alleleTokens');
const { formatExportLocusValue } = require('./exportAlleles');

const { ASSIGNED_HEADER, getAssignedNumber } = require('./emergencyAssignedNumber');
const { FORMAT, FIELDS, serializeV2 } = require('./objectImportV2');

const MASTER_EXPORT_FORMAT = 'MASTER_ARRAY_EXPORT';

function getImportWorkbookLayout({ profiles, loci, importFormat = 'genetic', sourceFormat }) {
  const exportLoci = orderNormalizedLoci(loci);
  const unified = sourceFormat === FORMAT;
  const emergency = importFormat === 'emergency';
  const assignedColumn = !unified && !emergency && profiles.some(profile => getAssignedNumber(profile));
  const metadataColumns = unified ? Object.keys(FIELDS).length : emergency ? 4 : assignedColumn ? 3 : 2;
  const headers = [...(unified ? Object.values(FIELDS) : emergency ? [ASSIGNED_HEADER, 'Привоз', 'Год', 'Sample Name'] : ['Объект', 'Год', ...(assignedColumn ? [ASSIGNED_HEADER] : [])]), ...exportLoci];
  return { headers, exportLoci, metadataColumns, unified, emergency, assignedColumn,
    objectColumn: emergency && !unified ? 4 : 1, yearColumn: emergency && !unified ? 3 : 2 };
}

function getImportWorkbookRow(profile, { unified, emergency, assignedColumn, exportLoci }) {
  const metadata = unified ? Object.values(serializeV2(profile))
    : emergency ? [profile.emergency.assignedNumber, profile.emergency.shippingNumber, profile.year ?? '', profile.objectNumber]
      : [profile.objectNumber, profile.year ?? '', ...(assignedColumn ? [getAssignedNumber(profile)] : [])];
  return [...metadata, ...exportLoci.map(locus => unified ? (Array.isArray(profile.strData?.[locus]) ? profile.strData[locus].join(',') : '')
    : formatExportLocusValue(profile.strData[locus], locus))];
}

function createImportWorkbook({ profiles, loci, importFormat = 'genetic', sourceFormat, hideEmptyLoci = false }) {
  const book = XLSX.utils.book_new();
  if (sourceFormat) book.Custprops = { DNAProfileSourceFormat: sourceFormat };
  const layout = getImportWorkbookLayout({ profiles, loci, importFormat, sourceFormat });
  const { headers, metadataColumns } = layout;
  const rows = [headers, ...profiles.map(profile => getImportWorkbookRow(profile, layout))];
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  const columns = headers.map((header, index) => ({ wch: Math.min(40, Math.max(12, header.length + 2)), hidden: hideEmptyLoci && index >= metadataColumns }));
  rows.slice(1).forEach((row, rowIndex) => row.forEach((value, column) => {
    // Явные строковые ячейки: =, +, @ и управляющие символы не становятся формулами.
    const address = XLSX.utils.encode_cell({ r: rowIndex + 1, c: column });
    if (String(value ?? '').length > 32767) throw new Error('Значение превышает лимит ячейки Excel; выгрузка остановлена без усечения данных.');
    sheet[address] = { t: 's', v: String(value ?? ''), z: '@' };
    if (!isMissingAllele(value)) {
      columns[column].hidden = false;
      columns[column].wch = Math.max(columns[column].wch, Math.min(40, String(value).length + 2));
    }
  }));
  sheet['!cols'] = columns;
  XLSX.utils.book_append_sheet(book, sheet, 'Импорт');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx', compression: true });
}

module.exports = { createImportWorkbook, getImportWorkbookLayout, getImportWorkbookRow, ASSIGNED_HEADER, MASTER_EXPORT_FORMAT };
