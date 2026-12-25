export interface CsvParseResult {
  headers: string[];
  rows: Array<Record<string, string>>;
  rowColumnMismatches: Array<{ rowNumber: number; expected: number; actual: number }>;
}

/**
 * RFC 4180 compliant CSV parser handling CRLF/LF, quoted fields,
 * embedded commas, and escaped double quotes ("").
 */
export function parseCsv(content: string): CsvParseResult {
  const cleanContent = content.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < cleanContent.length; i += 1) {
    const char = cleanContent[i];
    const nextChar = cleanContent[i + 1];

    if (inQuotes) {
      if (char === '"' && nextChar === '"') {
        currentField += '"';
        i += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        currentField += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      currentRow.push(currentField);
      currentField = '';
    } else if (char === '\r' && nextChar === '\n') {
      currentRow.push(currentField);
      records.push(currentRow);
      currentRow = [];
      currentField = '';
      i += 1;
    } else if (char === '\n' || char === '\r') {
      currentRow.push(currentField);
      records.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += char;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    records.push(currentRow);
  }

  const nonEmptyRecords = records.filter(
    (row) => !(row.length === 1 && row[0].trim() === '')
  );

  if (nonEmptyRecords.length === 0) {
    return { headers: [], rows: [], rowColumnMismatches: [] };
  }

  const headers = nonEmptyRecords[0].map((header) => header.trim());
  const rows: Array<Record<string, string>> = [];
  const rowColumnMismatches: Array<{ rowNumber: number; expected: number; actual: number }> = [];

  for (let rowIndex = 1; rowIndex < nonEmptyRecords.length; rowIndex += 1) {
    const values = nonEmptyRecords[rowIndex];
    if (values.length !== headers.length) {
      rowColumnMismatches.push({
        rowNumber: rowIndex + 1,
        expected: headers.length,
        actual: values.length,
      });
    }

    const rowObject: Record<string, string> = {};
    for (let colIndex = 0; colIndex < headers.length; colIndex += 1) {
      rowObject[headers[colIndex]] = values[colIndex] ?? '';
    }
    rows.push(rowObject);
  }

  return { headers, rows, rowColumnMismatches };
}
