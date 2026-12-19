import assert from 'node:assert/strict';
import test from 'node:test';
import { computeMarketBreadth, institutionalRegime } from '../src/market-breadth.mjs';

test('classifies institutional FII/DII flow regimes', () => {
  assert.equal(institutionalRegime([{ tradingDate: '2026-12-10', fiiNet: 500, diiNet: 1200 }]).regime, 'Dual institutional buying');
  assert.equal(institutionalRegime([{ tradingDate: '2026-12-10', fiiNet: -1000, diiNet: 1200 }]).regime, 'DII absorbing FII supply');
  assert.equal(institutionalRegime([{ tradingDate: '2026-12-10', fiiNet: -1000, diiNet: -300 }]).regime, 'Dual institutional selling');
});

test('aggregates advancing/declining breadth across business themes and sectors', () => {
  const result = computeMarketBreadth({
    stocks: [
      { symbol: 'A', displayName: 'A Ltd', sector: 'Auto', industry: 'Tyres & Rubber', businessTheme: 'Tyres; Mobility', lastPrice: 105, previousClose: 100, fiveSessionBase: 98, signal: 'Momentum now' },
      { symbol: 'B', displayName: 'B Ltd', sector: 'Auto', industry: 'Tyres & Rubber', businessTheme: 'Tyres', lastPrice: 204, previousClose: 200, fiveSessionBase: 195, signal: 'Momentum building' },
      { symbol: 'C', displayName: 'C Ltd', sector: 'IT', industry: 'IT Services', businessTheme: 'Software', lastPrice: 97, previousClose: 100, fiveSessionBase: 102, signal: null },
      { symbol: 'D', displayName: 'D Ltd', sector: 'IT', industry: 'IT Services', businessTheme: 'Software', lastPrice: 99, previousClose: 100, fiveSessionBase: 101, signal: null }
    ],
    fiiDii: [
      { tradingDate: '2026-12-11', fiiNet: -450, diiNet: 920 }
    ]
  });

  assert.equal(result.marketBreadth.advancing, 2);
  assert.equal(result.marketBreadth.declining, 2);
  assert.equal(result.marketBreadth.breadthPct, 50);
  assert.equal(result.marketBreadth.momentumNowCount, 1);
  assert.equal(result.institutionalContext.regime, 'DII absorbing FII supply');
  assert.equal(result.themes[0].name, 'Tyres');
  assert.equal(result.themes[0].breadthPct, 100);
  assert.equal(result.themes[0].signalCount, 2);
  assert.equal(result.themes[0].leaders[0].symbol, 'A');
  assert.equal(result.themes[0].stocks.length, 2);
  assert.equal(result.industries[0].name, 'Tyres & Rubber');
  assert.equal(result.industries[0].stocks[0].symbol, 'A');
  assert.equal(result.sectors[0].name, 'Auto');
});
