import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseClassifications } from '../src/csv.mjs';
import { openStore } from '../src/storage.mjs';

const sourceIndex = process.argv.indexOf('--source');
if (sourceIndex === -1 || !process.argv[sourceIndex + 1]) {
  throw new Error('Usage: npm run import:allowlist -- --source /absolute/path/to/classification.csv');
}
const sourcePath = resolve(process.argv[sourceIndex + 1]);
const databasePath = process.env.MARKETSCOPE_DB_PATH ?? resolve('../data/marketscope.sqlite');
const raw = readFileSync(sourcePath, 'utf8');
const rows = parseClassifications(raw);
const sourceRevision = createHash('sha256').update(raw).digest('hex').slice(0, 16);
const store = openStore(databasePath);
store.importAllowlist(rows, sourceRevision);
console.log(JSON.stringify({ sourceRevision, imported: rows.length, counts: store.counts() }, null, 2));
store.close();
