import assert from 'node:assert/strict';
import test from 'node:test';
import { buildWorkbookXlsx } from '../src/xlsx.mjs';

test('builds a multi-sheet XLSX ZIP buffer with Cash and FnO sheets', () => {
  const buffer = buildWorkbookXlsx([
    {
      name: 'Cash',
      rows: [
        ['Symbol', 'Price', 'Reason'],
        ['COROMANDEL', 2028.3, 'Momentum now'],
        ['ITCHOTELS', 202.65, 'Momentum building']
      ]
    },
    {
      name: 'FnO',
      rows: [
        ['Symbol', 'Price', 'Reason'],
        ['WAAREEENER', 2444, 'Bearish setup']
      ]
    },
    {
      name: 'HitRate',
      rows: [
        ['Strategy', 'Logged', '+1D Win %'],
        ['CASH_MOMENTUM_NOW', 12, 58.3]
      ]
    }
  ]);

  assert.equal(buffer.subarray(0, 2).toString('ascii'), 'PK');
  assert.ok(buffer.includes('xl/workbook.xml'));
  assert.ok(buffer.includes('xl/worksheets/sheet1.xml'));
  assert.ok(buffer.includes('xl/worksheets/sheet2.xml'));
  assert.ok(buffer.includes('xl/worksheets/sheet3.xml'));
});
