import { analyzeCashMomentumSnapshot, buildCashMomentumLevels, cashMomentumReturns } from './cash-btst.mjs';
import { analyzePriceHistory, buildBtstSignal, buildCombinedSignal } from './market-signal.mjs';
import { analyzeOptionChain } from './option-analysis.mjs';

const istDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

function finite(value) {
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function round(value, digits = 2) {
  return value == null || !Number.isFinite(value) ? null : Number(value.toFixed(digits));
}

function todayIst() {
  return istDateFormatter.format(new Date());
}

function liveSessionCandle(candles, quote) {
  const lastPrice = finite(quote?.last_price ?? quote?.lastPrice);
  if (lastPrice == null) return null;
  const previousClose = finite(quote?.prev_close_price ?? quote?.ohlc?.close ?? quote?.closePrice) ?? finite(candles.at(-1)?.close) ?? lastPrice;
  const open = finite(quote?.ohlc?.open) ?? previousClose;
  const high = Math.max(finite(quote?.ohlc?.high) ?? lastPrice, open, lastPrice);
  const low = Math.min(finite(quote?.ohlc?.low) ?? lastPrice, open, lastPrice);
  const volume = finite(quote?.volume ?? quote?.ohlc?.volume ?? quote?.cumulativeVolume) ?? finite(candles.at(-1)?.volume) ?? 0;
  return { timestamp: todayIst(), open, high, low, close: lastPrice, volume };
}

function mergeLiveCandles(candles, quote) {
  const base = Array.isArray(candles) ? candles.slice() : [];
  const live = liveSessionCandle(base, quote);
  if (!live) return { effectiveCandles: base, priorCandles: base.slice(0, -1), liveQuote: null };
  const lastDate = String(base.at(-1)?.timestamp ?? '').slice(0, 10);
  if (lastDate === live.timestamp) {
    const priorCandles = base.slice(0, -1);
    const merged = {
      ...base.at(-1),
      open: finite(quote?.ohlc?.open) ?? base.at(-1).open,
      high: Math.max(finite(base.at(-1).high) ?? live.high, live.high),
      low: Math.min(finite(base.at(-1).low) ?? live.low, live.low),
      close: live.close,
      volume: live.volume || base.at(-1).volume
    };
    return {
      effectiveCandles: [...priorCandles, merged],
      priorCandles,
      liveQuote: { last_price: live.close, volume: merged.volume, ohlc: { open: merged.open, high: merged.high, low: merged.low } }
    };
  }
  return {
    effectiveCandles: [...base, live],
    priorCandles: base,
    liveQuote: { last_price: live.close, volume: live.volume, ohlc: { open: live.open, high: live.high, low: live.low } }
  };
}

function optionScoreFromAnalysis(optionAnalysis) {
  if (!optionAnalysis?.available) return 0;
  if (optionAnalysis.metrics?.optionScore != null) {
    return Math.min(Math.max(optionAnalysis.metrics.optionScore, -3), 3);
  }
  const pcr = optionAnalysis.metrics?.activePcr ?? optionAnalysis.metrics?.pcr;
  const support = optionAnalysis.levels?.supportWall;
  const resistance = optionAnalysis.levels?.resistanceWall;
  const pcrScore = pcr == null ? 0 : pcr >= 1.15 ? 1 : pcr <= 0.85 ? -1 : 0;
  const wallScore = !support || !resistance ? 0 : support.oi > resistance.oi * 1.15 ? 1 : resistance.oi > support.oi * 1.15 ? -1 : 0;
  return pcrScore + wallScore;
}

export function analyzeStock({ instrument, quote = null, candles = [], benchmarkQuote = null, benchmarkCandles = [], chain = null, sessionFraction = 1 }) {
  const { effectiveCandles, priorCandles, liveQuote } = mergeLiveCandles(candles, quote);
  const chartAnalysis = analyzePriceHistory(effectiveCandles);

  const level = buildCashMomentumLevels(priorCandles, 60);
  const benchmarkMerged = mergeLiveCandles(benchmarkCandles, benchmarkQuote);
  const benchmarkLevel = buildCashMomentumLevels(benchmarkMerged.priorCandles, 15);
  const benchmarkReturns = cashMomentumReturns(benchmarkLevel, benchmarkMerged.liveQuote ?? (benchmarkCandles.at(-1) ? { last_price: benchmarkCandles.at(-1).close } : null));

  const momentumQuote = liveQuote ?? (effectiveCandles.at(-1)
    ? { last_price: effectiveCandles.at(-1).close, volume: effectiveCandles.at(-1).volume, ohlc: effectiveCandles.at(-1) }
    : null);
  const momentumAnalysis = analyzeCashMomentumSnapshot({
    symbol: instrument.symbol,
    displayName: instrument.displayName ?? instrument.display_name,
    businessTheme: instrument.businessTheme ?? instrument.business_theme,
    businessSpecialization: instrument.businessSpecialization ?? instrument.business_specialization,
    instrumentKey: instrument.instrumentKey ?? instrument.instrument_key,
    level,
    quote: momentumQuote,
    benchmarkReturns,
    sessionFraction
  });

  const isFno = (instrument.segment ?? '').toUpperCase() === 'FNO';
  const optionAnalysis = isFno && Array.isArray(chain) ? analyzeOptionChain(chain) : null;
  const benchmarkChart = benchmarkMerged.effectiveCandles.length >= 20 ? analyzePriceHistory(benchmarkMerged.effectiveCandles) : null;
  const combinedSignal = optionAnalysis?.available ? buildCombinedSignal(optionAnalysis, chartAnalysis, benchmarkChart) : null;
  const btstSignal = optionAnalysis?.available ? buildBtstSignal(optionAnalysis) : null;

  const spot = finite(quote?.last_price ?? quote?.lastPrice)
    ?? optionAnalysis?.metrics?.spot
    ?? finite(effectiveCandles.at(-1)?.close);
  const previousClose = finite(quote?.prev_close_price ?? quote?.ohlc?.close ?? quote?.closePrice)
    ?? finite(priorCandles.at(-1)?.close);
  const changePct = spot != null && previousClose != null && previousClose !== 0
    ? round(((spot - previousClose) / previousClose) * 100)
    : null;

  const recent10 = effectiveCandles.slice(-10);
  const recent20 = effectiveCandles.slice(-20);
  const swingLow10 = recent10.length ? round(Math.min(...recent10.map((c) => finite(c.low) ?? finite(c.close)).filter((v) => v != null))) : null;
  const swingHigh20 = recent20.length ? round(Math.max(...recent20.map((c) => finite(c.high) ?? finite(c.close)).filter((v) => v != null))) : null;

  const chartScore = chartAnalysis.available ? chartAnalysis.score : 0;
  const optionScore = optionScoreFromAnalysis(optionAnalysis);
  const momSig = momentumAnalysis.signal ?? '';
  const isCashBreakout = ['Momentum now', 'BTST — Momentum Breakout', 'BTST — Strong Close', 'Swing — Base Breakout', 'Breakout Retest'].includes(momSig);
  const isCashSwing = ['Momentum building', 'Swing — Consolidation Breakout', 'Ride the Trend — EMA Pullback', 'Pullback Buy — EMA Dip & Retest'].includes(momSig);
  const momentumBoost = isCashBreakout ? 2 : isCashSwing ? 1 : 0;
  const totalScore = chartScore + optionScore + momentumBoost;

  const rsiValue = chartAnalysis.rsi14 ?? null;
  const dailyMove = momentumAnalysis.metrics?.dailyChange ?? changePct;
  const fiveDayMove = chartAnalysis.fiveDayReturn ?? momentumAnalysis.metrics?.fiveDayReturn ?? null;
  const atrOverstretched = chartAnalysis.atr14 && chartAnalysis.ema20 && spot
    ? ((spot - chartAnalysis.ema20) / chartAnalysis.atr14) > 3.2
    : false;
  const isOverextended = (rsiValue != null && rsiValue > 78) || (dailyMove != null && dailyMove > 6.5) || (fiveDayMove != null && fiveDayMove > 14) || atrOverstretched;
  const wallCapLong = isFno && optionAnalysis?.available && spot && optionAnalysis.levels?.resistanceWall?.strike
    ? (((optionAnalysis.levels.resistanceWall.strike - spot) / spot) * 100 < 0.5 && (optionAnalysis.metrics?.callOiChange ?? 0) > 0)
    : false;

  let action = 'WAIT';
  let signalLabel = 'Neutral / Wait';
  let confidence = 'Low';

  if (isFno && combinedSignal?.available) {
    if (combinedSignal.headline === 'Bullish setup' || (totalScore >= 3 && chartScore > 0)) {
      if (isOverextended || wallCapLong) {
        action = 'WAIT';
        signalLabel = wallCapLong ? 'Wait · At call OI wall' : 'Wait · Extended rally';
        confidence = 'Moderate';
      } else {
        action = 'BUY';
        signalLabel = (totalScore >= 4 && combinedSignal.confidence === 'Higher') || isCashBreakout ? 'Strong Buy' : 'Buy';
        confidence = combinedSignal.confidence === 'Higher' || totalScore >= 4 ? 'High' : 'Moderate';
      }
    } else if (combinedSignal.headline === 'Bearish setup' || (totalScore <= -3 && chartScore < 0)) {
      action = 'SELL';
      signalLabel = totalScore <= -4 && combinedSignal.confidence === 'Higher' ? 'Strong Sell' : 'Sell';
      confidence = combinedSignal.confidence === 'Higher' || totalScore <= -4 ? 'High' : 'Moderate';
    } else {
      action = 'WAIT';
      signalLabel = isCashSwing ? 'Watch · Building setup' : 'Neutral / Wait';
      confidence = 'Low';
    }
  } else if (chartAnalysis.available) {
    if (chartScore >= 2) {
      if (isOverextended) {
        action = 'WAIT';
        signalLabel = 'Wait · Extended above trend';
        confidence = 'Moderate';
      } else {
        action = 'BUY';
        signalLabel = isCashBreakout && momentumAnalysis.confidence === 'Higher' ? 'Strong Buy' : 'Buy';
        confidence = isCashBreakout ? 'High' : 'Moderate';
      }
    } else if (chartScore <= -2) {
      action = 'SELL';
      signalLabel = chartScore === -3 && (dailyMove ?? 0) <= -1 ? 'Strong Sell' : 'Sell';
      confidence = chartScore === -3 ? 'High' : 'Moderate';
    } else {
      action = 'WAIT';
      signalLabel = isCashSwing ? 'Watch · Building momentum' : 'Neutral / Wait';
      confidence = 'Low';
    }
  }

  const supportLevel = optionAnalysis?.levels?.supportWall?.strike ?? swingLow10 ?? chartAnalysis.ema20 ?? null;
  const resistanceLevel = optionAnalysis?.levels?.resistanceWall?.strike ?? swingHigh20 ?? momentumAnalysis.metrics?.breakoutLevel ?? null;

  const summaryParts = [];
  if (chartAnalysis.available) {
    summaryParts.push(`${chartAnalysis.bias} (close ${spot ?? chartAnalysis.lastClose} vs 20D EMA ${chartAnalysis.ema20})`);
  } else {
    summaryParts.push('Daily price history is still building (under 20 sessions)');
  }
  if (momentumAnalysis.available) {
    summaryParts.push(`cash screen: ${momentumAnalysis.signal.toLowerCase()} (${momentumAnalysis.score}/5)`);
  }
  if (optionAnalysis?.available) {
    summaryParts.push(`option chain: ${optionAnalysis.headline.toLowerCase()} (PCR ${optionAnalysis.metrics.pcr ?? '—'})`);
  }
  const summary = `${summaryParts.join('; ')}. Research signal only, not an order instruction.`;

  const factors = [
    {
      label: 'Trend & EMAs',
      value: chartAnalysis.available ? chartAnalysis.bias : 'History building',
      detail: chartAnalysis.available
        ? `5D EMA ${chartAnalysis.ema5} · 20D EMA ${chartAnalysis.ema20} · 5D return ${chartAnalysis.fiveDayReturn ?? '—'}%`
        : 'At least 20 daily candles are required for EMA trend alignment.',
      tone: chartScore > 0 ? 'positive' : chartScore < 0 ? 'negative' : 'neutral'
    },
    {
      label: 'Momentum & Volume',
      value: momentumAnalysis.available ? `${momentumAnalysis.signal} (${momentumAnalysis.score}/5)` : 'History building',
      detail: momentumAnalysis.available
        ? `${momentumAnalysis.reason}. Volume ${momentumAnalysis.metrics.volumeRatio ?? '—'}× 20D median.`
        : (momentumAnalysis.reason ?? 'Need 60 daily candles for breakout and liquidity checks.'),
      tone: isCashBreakout ? 'positive' : isCashSwing ? 'neutral' : (dailyMove != null && dailyMove < -1.5 ? 'negative' : 'neutral')
    },
    {
      label: 'RSI (14) & Extension',
      value: rsiValue == null ? '—' : `RSI ${rsiValue}`,
      detail: isOverextended
        ? 'Move is extended; waiting for pullback or consolidation reduces chase risk.'
        : rsiValue != null && rsiValue >= 55 && rsiValue <= 70
          ? 'Healthy bullish momentum zone without extreme overbought stretch.'
          : rsiValue != null && rsiValue < 35
            ? 'Oversold zone; wait for price stabilization above short-term averages.'
            : 'Balanced momentum reading.',
      tone: isOverextended ? 'negative' : rsiValue != null && rsiValue >= 55 && rsiValue <= 70 ? 'positive' : 'neutral'
    }
  ];

  if (optionAnalysis?.available) {
    factors.push({
      label: 'Option Positioning',
      value: `${optionAnalysis.headline} · PCR ${optionAnalysis.metrics.pcr ?? '—'}`,
      detail: `Put wall ${optionAnalysis.levels.supportWall?.strike ?? '—'} · Call wall ${optionAnalysis.levels.resistanceWall?.strike ?? '—'} · Max pain ${optionAnalysis.levels.maxPain ?? '—'}.`,
      tone: optionScore > 0 ? 'positive' : optionScore < 0 ? 'negative' : 'neutral'
    });
  }

  return {
    action,
    signalLabel,
    confidence,
    score: totalScore,
    summary,
    isFno,
    levels: {
      spot,
      previousClose,
      changePct,
      ema5: chartAnalysis.ema5 ?? null,
      ema20: chartAnalysis.ema20 ?? null,
      rsi14: rsiValue,
      support: supportLevel,
      resistance: resistanceLevel,
      breakoutLevel: momentumAnalysis.metrics?.breakoutLevel ?? swingHigh20,
      volumeRatio: momentumAnalysis.metrics?.volumeRatio ?? null,
      relativeFive: momentumAnalysis.metrics?.relativeFive ?? null,
      pcr: optionAnalysis?.metrics?.pcr ?? null,
      activePcr: optionAnalysis?.metrics?.activePcr ?? null,
      oiImbalance: optionAnalysis?.metrics?.oiImbalance ?? null,
      expectedMove: optionAnalysis?.metrics?.impliedMove ?? null,
      atr14: chartAnalysis.atr14 ?? null,
      maxPain: optionAnalysis?.levels?.maxPain ?? null
    },
    factors,
    chartAnalysis,
    momentumAnalysis,
    optionAnalysis,
    combinedSignal,
    btstSignal
  };
}
