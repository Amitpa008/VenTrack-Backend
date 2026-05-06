function sanitizeCsvCell(value) {
  if (value === null || value === undefined) {
    return "";
  }

  const stringValue = String(value);
  if (/^[=+\-@\t\r]/.test(stringValue)) {
    return `'${stringValue}`;
  }

  return stringValue;
}

function escapeCsvValue(value) {
  const sanitized = sanitizeCsvCell(value);
  if (/[",\n]/.test(sanitized)) {
    return `"${sanitized.replace(/"/g, '""')}"`;
  }

  return sanitized;
}

function buildCsv(columns, rows) {
  const header = columns.map((column) => escapeCsvValue(column.header)).join(",");
  const body = rows.map((row) => columns.map((column) => escapeCsvValue(row[column.key])).join(","));
  return [header, ...body].join("\n");
}

module.exports = {
  sanitizeCsvCell,
  buildCsv
};
