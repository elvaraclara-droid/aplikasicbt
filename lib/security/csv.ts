/**
 * Neutralizes spreadsheet formula-injection triggers (`=`, `+`, `-`, `@`, tab, CR)
 * even when preceded by leading whitespace, for safe CSV and Excel cell export.
 */
export function sanitizeSpreadsheetValue(value: unknown): string {
  const str = String(value ?? "");
  if (/^[\s]*[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

export function sanitizeCsvCell(value: unknown): string {
  const safe = sanitizeSpreadsheetValue(value);
  return `"${safe.replace(/"/g, '""')}"`;
}

export function buildCsvDocument(
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<unknown>>
): string {
  const headerLine = headers.map((h) => sanitizeCsvCell(h)).join(",");
  const bodyLines = rows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(","));
  // Include UTF-8 BOM so Indonesian / math symbols render cleanly in desktop Excel
  return `\uFEFF${[headerLine, ...bodyLines].join("\n")}`;
}
