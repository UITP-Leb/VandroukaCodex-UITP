function csvCell(value: unknown): string {
  const raw = value == null ? ""
    : value instanceof Date ? value.toISOString()
    : typeof value === "object" ? JSON.stringify(value)
    : String(value);
  // Prevent spreadsheet formula execution when an exported user-controlled
  // cell is opened in Excel or Google Sheets.
  const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function csvLine(values: unknown[]): string {
  return values.map(csvCell).join(",");
}
