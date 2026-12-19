export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"') {
      if (quoted && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === ',' && !quoted) {
      row.push(field);
      field = '';
    } else if ((character === '\n' || character === '\r') && !quoted) {
      if (character === '\r' && text[index + 1] === '\n') index += 1;
      row.push(field);
      if (row.some((value) => value !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += character;
    }
  }
  if (field || row.length) rows.push([...row, field]);
  return rows;
}

export function parseClassifications(text) {
  const rows = parseCsv(text.replace(/^\uFEFF/, ''));
  const headers = rows.shift()?.map((header) => header.trim()) ?? [];
  const canonicalHeaders = new Map(headers.map((header, index) => [header.toLowerCase(), index]));
  const required = ['stock name', 'symbol', 'sector', 'industry', 'fno'];
  const missing = required.filter((header) => !canonicalHeaders.has(header));
  if (missing.length) throw new Error(`CSV is missing required columns: ${missing.join(', ')}`);

  const column = (name) => canonicalHeaders.get(name.toLowerCase());
  return rows.map((row) => ({
    displayName: row[column('stock name')]?.trim() ?? '',
    symbol: row[column('Symbol')]?.trim().toUpperCase() ?? '',
    sector: row[column('sector')]?.trim() ?? '',
    industry: row[column('industry')]?.trim() ?? '',
    basicIndustry: row[column('basic industry')]?.trim() ?? '',
    businessTheme: row[column('business theme')]?.trim() ?? '',
    businessSpecialization: row[column('business specialization')]?.trim() ?? '',
    ownership: row[column('ownership')]?.trim() ?? '',
    segment: row[column('fno')]?.trim().toLowerCase() === 'yes' ? 'FNO' : 'CASH'
  })).filter((row) => row.symbol);
}
