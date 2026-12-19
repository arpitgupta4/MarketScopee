import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function toPaise(value) {
  if (value == null || value === '') return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;
  return Math.round(numeric * 100);
}

export function fromPaise(value) {
  return value == null ? null : value / 100;
}

export function openStore(path) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS instrument_allowlist (
      symbol TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      sector TEXT NOT NULL,
      industry TEXT NOT NULL,
      basic_industry TEXT NOT NULL DEFAULT '',
      business_theme TEXT NOT NULL DEFAULT '',
      business_specialization TEXT NOT NULL DEFAULT '',
      ownership TEXT NOT NULL DEFAULT '',
      segment TEXT NOT NULL CHECK (segment IN ('FNO', 'CASH')),
      source_revision TEXT NOT NULL,
      imported_at_ms INTEGER NOT NULL
    ) WITHOUT ROWID;

    CREATE INDEX IF NOT EXISTS instrument_allowlist_segment_symbol
      ON instrument_allowlist(segment, symbol);

    CREATE TABLE IF NOT EXISTS instrument_mapping (
      symbol TEXT PRIMARY KEY REFERENCES instrument_allowlist(symbol) ON DELETE CASCADE,
      instrument_key TEXT NOT NULL UNIQUE,
      upstox_segment TEXT NOT NULL,
      exchange TEXT NOT NULL,
      instrument_type TEXT NOT NULL,
      verified_at_ms INTEGER NOT NULL
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS quote_latest (
      instrument_key TEXT PRIMARY KEY,
      last_price_paise INTEGER NOT NULL,
      close_price_paise INTEGER,
      last_traded_quantity INTEGER,
      cumulative_volume INTEGER,
      received_at_ms INTEGER NOT NULL
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS candle_1m (
      instrument_key TEXT NOT NULL,
      bucket_start_ms INTEGER NOT NULL,
      open_paise INTEGER NOT NULL,
      high_paise INTEGER NOT NULL,
      low_paise INTEGER NOT NULL,
      close_paise INTEGER NOT NULL,
      last_cumulative_volume INTEGER,
      sample_count INTEGER NOT NULL,
      PRIMARY KEY (instrument_key, bucket_start_ms)
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS signal_latest (
      symbol TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      instrument_key TEXT NOT NULL,
      is_index INTEGER NOT NULL,
      signal TEXT NOT NULL,
      confidence TEXT NOT NULL,
      score INTEGER NOT NULL,
      chart_bias TEXT NOT NULL,
      option_bias TEXT NOT NULL,
      spot_paise INTEGER,
      pcr REAL,
      support_strike_paise INTEGER,
      resistance_strike_paise INTEGER,
      expiry TEXT,
      chain_rows INTEGER NOT NULL,
      rank_score REAL,
      scanned_at_ms INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS signal_latest_rank ON signal_latest(confidence, score, scanned_at_ms);

    CREATE TABLE IF NOT EXISTS btst_latest (
      symbol TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      instrument_key TEXT NOT NULL,
      is_index INTEGER NOT NULL,
      signal TEXT NOT NULL,
      confidence TEXT NOT NULL,
      checks INTEGER NOT NULL,
      spot_paise INTEGER,
      ema5_paise INTEGER,
      three_day_return REAL,
      pcr REAL,
      support_strike_paise INTEGER,
      resistance_strike_paise INTEGER,
      chain_rows INTEGER NOT NULL,
      oi_breadth INTEGER NOT NULL DEFAULT 0,
      rank_score REAL,
      reason TEXT NOT NULL,
      scanned_at_ms INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS btst_latest_rank ON btst_latest(confidence, checks, scanned_at_ms);

    CREATE TABLE IF NOT EXISTS daily_candle (
      instrument_key TEXT NOT NULL,
      trading_date TEXT NOT NULL,
      open_paise INTEGER NOT NULL,
      high_paise INTEGER NOT NULL,
      low_paise INTEGER NOT NULL,
      close_paise INTEGER NOT NULL,
      volume INTEGER,
      PRIMARY KEY (instrument_key, trading_date)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS daily_candle_latest ON daily_candle(instrument_key, trading_date DESC);

    CREATE TABLE IF NOT EXISTS daily_history_state (
      instrument_key TEXT PRIMARY KEY,
      refreshed_at_ms INTEGER NOT NULL,
      candle_count INTEGER NOT NULL,
      covered_from_date TEXT
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS app_setting (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT NOT NULL,
      updated_at_ms INTEGER NOT NULL
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS cash_signal_latest (
      symbol TEXT PRIMARY KEY REFERENCES instrument_allowlist(symbol) ON DELETE CASCADE,
      display_name TEXT NOT NULL,
      instrument_key TEXT NOT NULL,
      business_theme TEXT NOT NULL,
      business_specialization TEXT NOT NULL,
      signal TEXT NOT NULL,
      confidence TEXT NOT NULL,
      score INTEGER NOT NULL,
      close_paise INTEGER,
      daily_change_pct REAL,
      volume_ratio REAL,
      close_position_pct REAL,
      breakout_level_paise INTEGER,
      median_turnover_rupees REAL,
      theme_breadth_pct REAL,
      return_5d_pct REAL,
      return_10d_pct REAL,
      compression_pct REAL,
      rank_score REAL,
      details_json TEXT,
      reason TEXT NOT NULL,
      scanned_at_ms INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS cash_signal_latest_rank ON cash_signal_latest(score DESC, theme_breadth_pct DESC, median_turnover_rupees DESC, scanned_at_ms DESC);

    CREATE TABLE IF NOT EXISTS cash_momentum_level (
      instrument_key TEXT PRIMARY KEY,
      history_date TEXT NOT NULL,
      level_json TEXT NOT NULL,
      calculated_at_ms INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS cash_momentum_level_date ON cash_momentum_level(history_date);

    CREATE TABLE IF NOT EXISTS news_article (
      instrument_key TEXT NOT NULL,
      article_link TEXT NOT NULL,
      heading TEXT NOT NULL,
      summary TEXT NOT NULL,
      thumbnail TEXT,
      published_at_ms INTEGER NOT NULL,
      fetched_at_ms INTEGER NOT NULL,
      PRIMARY KEY (instrument_key, article_link)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS news_article_latest ON news_article(published_at_ms DESC);

    CREATE TABLE IF NOT EXISTS fii_dii_activity (
      trading_date TEXT PRIMARY KEY,
      fii_buy_crore_paise INTEGER,
      fii_sell_crore_paise INTEGER,
      dii_buy_crore_paise INTEGER,
      dii_sell_crore_paise INTEGER,
      fetched_at_ms INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS fii_dii_activity_latest ON fii_dii_activity(trading_date DESC);

    CREATE TABLE IF NOT EXISTS fii_dii_sync_state (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      history_complete INTEGER NOT NULL DEFAULT 0,
      completed_at_ms INTEGER
    );

    CREATE TABLE IF NOT EXISTS signal_history (
      strategy TEXT NOT NULL,
      session_date TEXT NOT NULL,
      symbol TEXT NOT NULL,
      display_name TEXT NOT NULL,
      instrument_key TEXT,
      signal TEXT NOT NULL,
      direction TEXT NOT NULL,
      confidence TEXT,
      score REAL,
      rank_score REAL,
      entry_price_paise INTEGER,
      day_close_paise INTEGER,
      snapshot_at_ms INTEGER NOT NULL,
      PRIMARY KEY (strategy, session_date, symbol)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS signal_history_session ON signal_history(session_date DESC, strategy, rank_score DESC);

    CREATE TABLE IF NOT EXISTS watchlist_pin (
      symbol TEXT PRIMARY KEY REFERENCES instrument_allowlist(symbol) ON DELETE CASCADE,
      note TEXT NOT NULL DEFAULT '',
      pinned_at_ms INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS watchlist_pin_order ON watchlist_pin(pinned_at_ms DESC);

    CREATE TABLE IF NOT EXISTS cash_intraday_latest (
      symbol TEXT PRIMARY KEY REFERENCES instrument_allowlist(symbol) ON DELETE CASCADE,
      display_name TEXT NOT NULL,
      instrument_key TEXT NOT NULL,
      business_theme TEXT NOT NULL DEFAULT '',
      business_specialization TEXT NOT NULL DEFAULT '',
      side TEXT NOT NULL,
      signal TEXT NOT NULL,
      strategy TEXT NOT NULL,
      confidence TEXT NOT NULL,
      score INTEGER NOT NULL,
      rank_score REAL NOT NULL,
      reason TEXT NOT NULL,
      metrics_json TEXT NOT NULL,
      scanned_at_ms INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS cash_intraday_latest_rank ON cash_intraday_latest(side, rank_score DESC);
  `);
  const allowlistColumns = db.prepare("PRAGMA table_info('instrument_allowlist')").all().map((column) => column.name);
  const classificationMigrations = [
    ['basic_industry', "TEXT NOT NULL DEFAULT ''"],
    ['business_theme', "TEXT NOT NULL DEFAULT ''"],
    ['business_specialization', "TEXT NOT NULL DEFAULT ''"],
    ['ownership', "TEXT NOT NULL DEFAULT ''"]
  ];
  for (const [column, definition] of classificationMigrations) {
    if (!allowlistColumns.includes(column)) db.exec(`ALTER TABLE instrument_allowlist ADD COLUMN ${column} ${definition}`);
  }
  const signalColumns = db.prepare("PRAGMA table_info('signal_latest')").all().map((column) => column.name);
  if (!signalColumns.includes('rank_score')) db.exec('ALTER TABLE signal_latest ADD COLUMN rank_score REAL');
  const btstColumns = db.prepare("PRAGMA table_info('btst_latest')").all().map((column) => column.name);
  if (!btstColumns.includes('oi_breadth')) db.exec('ALTER TABLE btst_latest ADD COLUMN oi_breadth INTEGER NOT NULL DEFAULT 0');
  if (!btstColumns.includes('rank_score')) db.exec('ALTER TABLE btst_latest ADD COLUMN rank_score REAL');
  const cashSignalColumns = db.prepare("PRAGMA table_info('cash_signal_latest')").all().map((column) => column.name);
  const cashSignalMigrations = [
    ['return_5d_pct', 'REAL'],
    ['return_10d_pct', 'REAL'],
    ['compression_pct', 'REAL'],
    ['rank_score', 'REAL'],
    ['details_json', 'TEXT']
  ];
  for (const [column, definition] of cashSignalMigrations) {
    if (!cashSignalColumns.includes(column)) db.exec(`ALTER TABLE cash_signal_latest ADD COLUMN ${column} ${definition}`);
  }
  const dailyHistoryStateColumns = db.prepare("PRAGMA table_info('daily_history_state')").all().map((column) => column.name);
  if (!dailyHistoryStateColumns.includes('covered_from_date')) db.exec('ALTER TABLE daily_history_state ADD COLUMN covered_from_date TEXT');
  const mappingColumns = db.prepare("PRAGMA table_info('instrument_mapping')").all().map((column) => column.name);
  if (!mappingColumns.includes('exchange_token')) db.exec('ALTER TABLE instrument_mapping ADD COLUMN exchange_token TEXT');
  const signalHistoryColumns = db.prepare("PRAGMA table_info('signal_history')").all().map((column) => column.name);
  if (!signalHistoryColumns.includes('day_close_paise')) db.exec('ALTER TABLE signal_history ADD COLUMN day_close_paise INTEGER');
  db.exec('UPDATE signal_history SET day_close_paise = NULL WHERE day_close_paise <= 0');

  const putAllowlist = db.prepare(`
    INSERT INTO instrument_allowlist (symbol, display_name, sector, industry, basic_industry, business_theme, business_specialization, ownership, segment, source_revision, imported_at_ms)
    VALUES (:symbol, :displayName, :sector, :industry, :basicIndustry, :businessTheme, :businessSpecialization, :ownership, :segment, :sourceRevision, :importedAt)
    ON CONFLICT(symbol) DO UPDATE SET
      display_name = excluded.display_name,
      sector = excluded.sector,
      industry = excluded.industry,
      basic_industry = excluded.basic_industry,
      business_theme = excluded.business_theme,
      business_specialization = excluded.business_specialization,
      ownership = excluded.ownership,
      segment = excluded.segment,
      source_revision = excluded.source_revision,
      imported_at_ms = excluded.imported_at_ms
  `);
  const listUnmapped = db.prepare(`
    SELECT a.symbol, a.display_name, a.sector, a.industry, a.basic_industry, a.business_theme, a.business_specialization, a.ownership, a.segment
    FROM instrument_allowlist a
    LEFT JOIN instrument_mapping m ON m.symbol = a.symbol
    WHERE a.segment = :segment AND m.symbol IS NULL
    ORDER BY a.symbol LIMIT :limit
  `);
  const listMapped = db.prepare(`
    SELECT a.symbol, a.display_name, a.sector, a.industry, a.basic_industry, a.business_theme, a.business_specialization, a.ownership, a.segment,
      m.instrument_key, m.upstox_segment, m.exchange, m.instrument_type, m.verified_at_ms
    FROM instrument_allowlist a
    JOIN instrument_mapping m ON m.symbol = a.symbol
    WHERE a.segment = :segment
    ORDER BY a.symbol LIMIT :limit
  `);
  const findMappedBySymbol = db.prepare(`
    SELECT a.symbol, a.display_name, a.sector, a.industry, a.basic_industry, a.business_theme, a.business_specialization, a.ownership, a.segment,
      m.instrument_key, m.upstox_segment, m.exchange, m.instrument_type, m.verified_at_ms
    FROM instrument_allowlist a
    JOIN instrument_mapping m ON m.symbol = a.symbol
    WHERE a.segment = :segment AND a.symbol = :symbol
  `);
  const putMapping = db.prepare(`
    INSERT INTO instrument_mapping (symbol, instrument_key, upstox_segment, exchange, instrument_type, exchange_token, verified_at_ms)
    VALUES (:symbol, :instrumentKey, :upstoxSegment, :exchange, :instrumentType, :exchangeToken, :verifiedAt)
    ON CONFLICT(symbol) DO UPDATE SET
      instrument_key = excluded.instrument_key,
      upstox_segment = excluded.upstox_segment,
      exchange = excluded.exchange,
      instrument_type = excluded.instrument_type,
      exchange_token = COALESCE(excluded.exchange_token, instrument_mapping.exchange_token),
      verified_at_ms = excluded.verified_at_ms
  `);
  const findExchangeTokenBySymbol = db.prepare('SELECT exchange_token, instrument_key FROM instrument_mapping WHERE symbol = :symbol');
  const updateExchangeTokenBySymbol = db.prepare('UPDATE instrument_mapping SET exchange_token = :exchangeToken WHERE symbol = :symbol OR (:instrumentKey IS NOT NULL AND instrument_key = :instrumentKey)');
  const countMissingExchangeTokensStmt = db.prepare('SELECT COUNT(*) AS missing FROM instrument_mapping WHERE exchange_token IS NULL');
  const countBySegment = db.prepare(`
    SELECT segment, COUNT(*) AS total,
      SUM(CASE WHEN m.symbol IS NOT NULL THEN 1 ELSE 0 END) AS mapped
    FROM instrument_allowlist a LEFT JOIN instrument_mapping m ON m.symbol = a.symbol
    GROUP BY segment ORDER BY segment
  `);
  const findAllowlistedBySymbol = db.prepare(`
    SELECT a.symbol, a.display_name, a.sector, a.industry, a.basic_industry, a.business_theme, a.business_specialization, a.ownership, a.segment,
      m.instrument_key, m.upstox_segment, m.exchange, m.instrument_type, m.verified_at_ms
    FROM instrument_allowlist a
    LEFT JOIN instrument_mapping m ON m.symbol = a.symbol
    WHERE a.segment = :segment AND a.symbol = :symbol
  `);
  const findAllowlistedCashUniverseBySymbol = db.prepare(`
    SELECT a.symbol, a.display_name, a.sector, a.industry, a.basic_industry, a.business_theme, a.business_specialization, a.ownership, a.segment,
      m.instrument_key, m.upstox_segment, m.exchange, m.instrument_type, m.verified_at_ms
    FROM instrument_allowlist a
    LEFT JOIN instrument_mapping m ON m.symbol = a.symbol
    WHERE a.symbol = :symbol
  `);
  const listCashUniverse = db.prepare(`
    SELECT a.symbol, a.display_name, a.sector, a.industry, a.basic_industry, a.business_theme, a.business_specialization, a.ownership, a.segment,
      m.instrument_key, m.upstox_segment, m.exchange, m.instrument_type, m.verified_at_ms
    FROM instrument_allowlist a
    LEFT JOIN instrument_mapping m ON m.symbol = a.symbol
    ORDER BY a.symbol
    LIMIT :limit
  `);
  const listWatchlist = db.prepare(`
    SELECT a.symbol, a.display_name, a.business_theme, a.business_specialization, a.segment,
      m.instrument_key, q.last_price_paise, q.close_price_paise, q.received_at_ms,
      c.signal AS cash_signal, c.score AS cash_score,
      s.signal AS fno_signal, s.confidence AS fno_confidence,
      b.signal AS btst_signal
    FROM instrument_allowlist a
    LEFT JOIN instrument_mapping m ON m.symbol = a.symbol
    LEFT JOIN quote_latest q ON q.instrument_key = m.instrument_key
    LEFT JOIN cash_signal_latest c ON c.symbol = a.symbol
    LEFT JOIN signal_latest s ON s.symbol = a.symbol
    LEFT JOIN btst_latest b ON b.symbol = a.symbol
    ORDER BY a.symbol
    LIMIT :limit
  `);
  const listNewsInstruments = db.prepare(`
    SELECT DISTINCT m.instrument_key
    FROM instrument_mapping m
    JOIN instrument_allowlist a ON a.symbol = m.symbol
    WHERE m.instrument_key LIKE 'NSE_EQ|%'
    ORDER BY m.instrument_key
  `);
  const searchCash = db.prepare(`
    SELECT a.symbol, a.display_name, a.sector, a.industry, a.basic_industry, a.business_theme, a.business_specialization, a.ownership, a.segment,
      m.instrument_key, m.upstox_segment, m.exchange, m.instrument_type, m.verified_at_ms
    FROM instrument_allowlist a
    LEFT JOIN instrument_mapping m ON m.symbol = a.symbol
    WHERE (
      :query = '' OR lower(a.symbol) LIKE :likeQuery OR lower(a.display_name) LIKE :likeQuery
      OR lower(a.sector) LIKE :likeQuery OR lower(a.industry) LIKE :likeQuery
      OR lower(a.basic_industry) LIKE :likeQuery OR lower(a.business_theme) LIKE :likeQuery
      OR lower(a.business_specialization) LIKE :likeQuery OR lower(a.ownership) LIKE :likeQuery
    )
    ORDER BY
      CASE WHEN lower(a.symbol) = :query THEN 0 WHEN lower(a.business_theme) = :query THEN 1 WHEN lower(a.business_specialization) = :query THEN 2 ELSE 3 END,
      a.business_theme, a.symbol
    LIMIT :limit
  `);
  const searchCashSymbols = db.prepare(`
    SELECT a.symbol, a.display_name, a.segment, m.instrument_key
    FROM instrument_allowlist a
    LEFT JOIN instrument_mapping m ON m.symbol = a.symbol
    WHERE lower(a.symbol) LIKE :prefix OR lower(a.display_name) LIKE :likeQuery
    ORDER BY
      CASE WHEN lower(a.symbol) = :query THEN 0 WHEN lower(a.symbol) LIKE :prefix THEN 1 ELSE 2 END,
      a.symbol
    LIMIT :limit
  `);
  const cashThemes = db.prepare(`
    SELECT business_theme AS theme, COUNT(*) AS count
    FROM instrument_allowlist
    WHERE trim(business_theme) != ''
    GROUP BY business_theme
    ORDER BY count DESC, business_theme
    LIMIT :limit
  `);
  const putQuote = db.prepare(`
    INSERT INTO quote_latest (instrument_key, last_price_paise, close_price_paise, last_traded_quantity, cumulative_volume, received_at_ms)
    VALUES (:instrumentKey, :lastPricePaise, :closePricePaise, :lastTradedQuantity, :cumulativeVolume, :receivedAt)
    ON CONFLICT(instrument_key) DO UPDATE SET
      last_price_paise = excluded.last_price_paise,
      close_price_paise = excluded.close_price_paise,
      last_traded_quantity = excluded.last_traded_quantity,
      cumulative_volume = excluded.cumulative_volume,
      received_at_ms = excluded.received_at_ms
  `);
  const findCandle = db.prepare(`SELECT * FROM candle_1m WHERE instrument_key = :instrumentKey AND bucket_start_ms = :bucketStart`);
  const putCandle = db.prepare(`
    INSERT INTO candle_1m (instrument_key, bucket_start_ms, open_paise, high_paise, low_paise, close_paise, last_cumulative_volume, sample_count)
    VALUES (:instrumentKey, :bucketStart, :openPaise, :highPaise, :lowPaise, :closePaise, :cumulativeVolume, 1)
  `);
  const updateCandle = db.prepare(`
    UPDATE candle_1m SET high_paise = :highPaise, low_paise = :lowPaise, close_paise = :closePaise,
      last_cumulative_volume = :cumulativeVolume, sample_count = sample_count + 1
    WHERE instrument_key = :instrumentKey AND bucket_start_ms = :bucketStart
  `);
  const latestQuotes = db.prepare(`
    SELECT m.symbol, m.instrument_key, q.last_price_paise, q.close_price_paise, q.last_traded_quantity,
      q.cumulative_volume, q.received_at_ms
    FROM instrument_mapping m JOIN quote_latest q ON q.instrument_key = m.instrument_key
    JOIN instrument_allowlist a ON a.symbol = m.symbol
    WHERE a.segment = :segment ORDER BY a.symbol LIMIT :limit
  `);
  const latestQuoteByInstrumentKey = db.prepare(`
    SELECT instrument_key, last_price_paise, close_price_paise, last_traded_quantity, cumulative_volume, received_at_ms
    FROM quote_latest WHERE instrument_key = :instrumentKey
  `);
  const candlesForSymbol = db.prepare(`
    SELECT c.bucket_start_ms, c.open_paise, c.high_paise, c.low_paise, c.close_paise, c.last_cumulative_volume, c.sample_count
    FROM candle_1m c
    JOIN instrument_mapping m ON m.instrument_key = c.instrument_key
    JOIN instrument_allowlist a ON a.symbol = m.symbol
    WHERE a.segment = :segment AND a.symbol = :symbol AND c.bucket_start_ms >= :from
    ORDER BY c.bucket_start_ms
  `);
  const pruneCandles = db.prepare('DELETE FROM candle_1m WHERE bucket_start_ms < :cutoff');
  const pruneOrphanQuotes = db.prepare('DELETE FROM quote_latest WHERE instrument_key NOT IN (SELECT instrument_key FROM instrument_mapping)');
  const clearSignals = db.prepare('DELETE FROM signal_latest');
  const clearBtst = db.prepare('DELETE FROM btst_latest');
  const putSignal = db.prepare(`
    INSERT INTO signal_latest (symbol, display_name, instrument_key, is_index, signal, confidence, score, chart_bias, option_bias, spot_paise, pcr, support_strike_paise, resistance_strike_paise, expiry, chain_rows, rank_score, scanned_at_ms)
    VALUES (:symbol, :displayName, :instrumentKey, :isIndex, :signal, :confidence, :score, :chartBias, :optionBias, :spotPaise, :pcr, :supportStrikePaise, :resistanceStrikePaise, :expiry, :chainRows, :rankScore, :scannedAt)
    ON CONFLICT(symbol) DO UPDATE SET display_name=excluded.display_name, instrument_key=excluded.instrument_key, is_index=excluded.is_index, signal=excluded.signal, confidence=excluded.confidence, score=excluded.score, chart_bias=excluded.chart_bias, option_bias=excluded.option_bias, spot_paise=excluded.spot_paise, pcr=excluded.pcr, support_strike_paise=excluded.support_strike_paise, resistance_strike_paise=excluded.resistance_strike_paise, expiry=excluded.expiry, chain_rows=excluded.chain_rows, rank_score=excluded.rank_score, scanned_at_ms=excluded.scanned_at_ms
  `);
  const listSignals = db.prepare(`
    SELECT s.*, im.exchange_token
    FROM signal_latest s
    LEFT JOIN instrument_mapping im ON im.symbol = s.symbol
    ORDER BY CASE s.confidence WHEN 'Higher' THEN 3 WHEN 'Moderate' THEN 2 ELSE 1 END DESC, s.rank_score DESC, ABS(s.score) DESC, s.scanned_at_ms DESC
    LIMIT :limit
  `);
  const putBtst = db.prepare(`
    INSERT INTO btst_latest (symbol, display_name, instrument_key, is_index, signal, confidence, checks, spot_paise, ema5_paise, three_day_return, pcr, support_strike_paise, resistance_strike_paise, chain_rows, oi_breadth, rank_score, reason, scanned_at_ms)
    VALUES (:symbol, :displayName, :instrumentKey, :isIndex, :signal, :confidence, :checks, :spotPaise, :ema5Paise, :threeDayReturn, :pcr, :supportStrikePaise, :resistanceStrikePaise, :chainRows, :oiBreadth, :rankScore, :reason, :scannedAt)
    ON CONFLICT(symbol) DO UPDATE SET display_name=excluded.display_name, instrument_key=excluded.instrument_key, is_index=excluded.is_index, signal=excluded.signal, confidence=excluded.confidence, checks=excluded.checks, spot_paise=excluded.spot_paise, ema5_paise=excluded.ema5_paise, three_day_return=excluded.three_day_return, pcr=excluded.pcr, support_strike_paise=excluded.support_strike_paise, resistance_strike_paise=excluded.resistance_strike_paise, chain_rows=excluded.chain_rows, oi_breadth=excluded.oi_breadth, rank_score=excluded.rank_score, reason=excluded.reason, scanned_at_ms=excluded.scanned_at_ms
  `);
  const listBtstByDirection = db.prepare(`
    SELECT b.*, im.exchange_token
    FROM btst_latest b
    LEFT JOIN instrument_mapping im ON im.symbol = b.symbol
    WHERE b.signal = :signal
    ORDER BY CASE b.confidence WHEN 'High' THEN 2 WHEN 'Moderate' THEN 1 ELSE 0 END DESC, b.rank_score DESC, b.oi_breadth DESC, b.checks DESC, b.scanned_at_ms DESC
    LIMIT :limit
  `);
  const putDailyCandle = db.prepare(`
    INSERT INTO daily_candle (instrument_key, trading_date, open_paise, high_paise, low_paise, close_paise, volume)
    VALUES (:instrumentKey, :tradingDate, :openPaise, :highPaise, :lowPaise, :closePaise, :volume)
    ON CONFLICT(instrument_key, trading_date) DO UPDATE SET
      open_paise=excluded.open_paise, high_paise=excluded.high_paise, low_paise=excluded.low_paise,
      close_paise=excluded.close_paise, volume=excluded.volume
  `);
  const putDailyHistoryState = db.prepare(`
    INSERT INTO daily_history_state (instrument_key, refreshed_at_ms, candle_count, covered_from_date)
    VALUES (:instrumentKey, :refreshedAt, :candleCount, :coveredFromDate)
    ON CONFLICT(instrument_key) DO UPDATE SET
      refreshed_at_ms=excluded.refreshed_at_ms,
      candle_count=excluded.candle_count,
      covered_from_date=CASE
        WHEN daily_history_state.covered_from_date IS NULL THEN excluded.covered_from_date
        WHEN excluded.covered_from_date IS NULL THEN daily_history_state.covered_from_date
        ELSE MIN(daily_history_state.covered_from_date, excluded.covered_from_date)
      END
  `);
  const dailyHistoryState = db.prepare('SELECT refreshed_at_ms, candle_count, covered_from_date FROM daily_history_state WHERE instrument_key = :instrumentKey');
  const dailyCandleCount = db.prepare('SELECT COUNT(*) AS count FROM daily_candle WHERE instrument_key = :instrumentKey');
  const touchDailyHistoryState = db.prepare('UPDATE daily_history_state SET refreshed_at_ms = :refreshedAt WHERE instrument_key = :instrumentKey');
  const dailyHistoryCoverageForInstrument = db.prepare('SELECT MIN(trading_date) AS earliest_date, MAX(trading_date) AS latest_date, COUNT(*) AS count FROM daily_candle WHERE instrument_key = :instrumentKey');
  const listMappedDailyHistoryStates = db.prepare(`
    SELECT m.instrument_key,
      (SELECT trading_date FROM daily_candle d WHERE d.instrument_key = m.instrument_key ORDER BY d.trading_date ASC LIMIT 1) AS earliest_date,
      (SELECT trading_date FROM daily_candle d WHERE d.instrument_key = m.instrument_key ORDER BY d.trading_date DESC LIMIT 1) AS latest_date,
      s.refreshed_at_ms,
      s.covered_from_date
    FROM instrument_mapping m
    LEFT JOIN daily_history_state s ON s.instrument_key = m.instrument_key
  `);
  const listMappedMomentumCache = db.prepare(`
    SELECT m.instrument_key,
      (SELECT trading_date FROM daily_candle d WHERE d.instrument_key = m.instrument_key ORDER BY d.trading_date DESC LIMIT 1) AS latest_date,
      l.history_date,
      l.level_json
    FROM instrument_mapping m
    LEFT JOIN cash_momentum_level l ON l.instrument_key = m.instrument_key
  `);
  const cashHistoryCoverage = db.prepare(`
    WITH instrument_coverage AS (
      SELECT instrument_key, MIN(trading_date) AS earliest_date, MAX(trading_date) AS latest_date, COUNT(*) AS candle_count
      FROM daily_candle
      GROUP BY instrument_key
    )
    SELECT
      MIN(c.earliest_date) AS earliest_date,
      MAX(c.latest_date) AS latest_date,
      COALESCE(SUM(c.candle_count), 0) AS count,
      COUNT(DISTINCT CASE WHEN c.candle_count IS NOT NULL THEN m.instrument_key END) AS instruments,
      COUNT(DISTINCT m.instrument_key) AS mapped,
      COUNT(DISTINCT CASE WHEN c.earliest_date <= :startDate OR (c.candle_count IS NOT NULL AND s.covered_from_date <= :startDate) THEN m.instrument_key END) AS imported_from_start,
      COUNT(DISTINCT CASE WHEN c.earliest_date IS NOT NULL AND c.earliest_date > :startDate AND (s.covered_from_date IS NULL OR s.covered_from_date > :startDate) THEN m.instrument_key END) AS partial,
      COUNT(DISTINCT CASE WHEN m.instrument_key IS NULL THEN a.symbol END) AS unmapped
    FROM instrument_allowlist a
    LEFT JOIN instrument_mapping m ON m.symbol = a.symbol
    LEFT JOIN instrument_coverage c ON c.instrument_key = m.instrument_key
    LEFT JOIN daily_history_state s ON s.instrument_key = m.instrument_key
  `);
  const getAppSetting = db.prepare('SELECT setting_value, updated_at_ms FROM app_setting WHERE setting_key = :key');
  const putAppSetting = db.prepare(`
    INSERT INTO app_setting (setting_key, setting_value, updated_at_ms)
    VALUES (:key, :value, :updatedAt)
    ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value, updated_at_ms=excluded.updated_at_ms
  `);
  const dailyCandlesForInstrument = db.prepare(`
    SELECT trading_date, open_paise, high_paise, low_paise, close_paise, volume
    FROM daily_candle WHERE instrument_key = :instrumentKey
    ORDER BY trading_date DESC LIMIT :limit
  `);
  const clearCashSignals = db.prepare('DELETE FROM cash_signal_latest');
  const putNewsArticle = db.prepare(`
    INSERT INTO news_article (instrument_key, article_link, heading, summary, thumbnail, published_at_ms, fetched_at_ms)
    VALUES (:instrumentKey, :articleLink, :heading, :summary, :thumbnail, :publishedAt, :fetchedAt)
    ON CONFLICT(instrument_key, article_link) DO UPDATE SET
      heading=excluded.heading, summary=excluded.summary, thumbnail=excluded.thumbnail,
      published_at_ms=excluded.published_at_ms, fetched_at_ms=excluded.fetched_at_ms
  `);
  const pruneNewsArticles = db.prepare('DELETE FROM news_article WHERE published_at_ms < :cutoff');
  const listNewsArticles = db.prepare(`
    SELECT n.instrument_key, n.article_link, n.heading, n.summary, n.thumbnail, n.published_at_ms, n.fetched_at_ms,
      a.symbol, a.display_name, a.segment
    FROM news_article n
    LEFT JOIN instrument_mapping m ON m.instrument_key = n.instrument_key
    LEFT JOIN instrument_allowlist a ON a.symbol = m.symbol
    WHERE :query = '' OR lower(COALESCE(a.symbol, '')) LIKE :likeQuery OR lower(COALESCE(a.display_name, '')) LIKE :likeQuery
      OR lower(n.heading) LIKE :likeQuery
    ORDER BY n.published_at_ms DESC
    LIMIT :limit
  `);
  const listRecentNewsByKey = db.prepare(`
    SELECT instrument_key, heading, published_at_ms
    FROM news_article
    WHERE published_at_ms >= :cutoff
    ORDER BY published_at_ms DESC
  `);
  const listHigh252ByKey = db.prepare(`
    SELECT instrument_key, MAX(high_paise) AS max_high_paise
    FROM daily_candle
    WHERE trading_date >= :sinceDate
    GROUP BY instrument_key
  `);
  const putFiiDiiActivity = db.prepare(`
    INSERT INTO fii_dii_activity (trading_date, fii_buy_crore_paise, fii_sell_crore_paise, dii_buy_crore_paise, dii_sell_crore_paise, fetched_at_ms)
    VALUES (:tradingDate, :fiiBuyCrorePaise, :fiiSellCrorePaise, :diiBuyCrorePaise, :diiSellCrorePaise, :fetchedAt)
    ON CONFLICT(trading_date) DO UPDATE SET
      fii_buy_crore_paise=COALESCE(excluded.fii_buy_crore_paise, fii_dii_activity.fii_buy_crore_paise),
      fii_sell_crore_paise=COALESCE(excluded.fii_sell_crore_paise, fii_dii_activity.fii_sell_crore_paise),
      dii_buy_crore_paise=COALESCE(excluded.dii_buy_crore_paise, fii_dii_activity.dii_buy_crore_paise),
      dii_sell_crore_paise=COALESCE(excluded.dii_sell_crore_paise, fii_dii_activity.dii_sell_crore_paise),
      fetched_at_ms=excluded.fetched_at_ms
  `);
  const listFiiDiiActivity = db.prepare(`
    SELECT trading_date, fii_buy_crore_paise, fii_sell_crore_paise, dii_buy_crore_paise, dii_sell_crore_paise, fetched_at_ms
    FROM fii_dii_activity
    WHERE trading_date >= :from
    ORDER BY trading_date
  `);
  const latestFiiDiiActivityDate = db.prepare('SELECT MAX(trading_date) AS trading_date FROM fii_dii_activity');
  const fiiDiiActivityRange = db.prepare('SELECT MIN(trading_date) AS earliest_date, MAX(trading_date) AS latest_date, COUNT(*) AS count FROM fii_dii_activity');
  const clearFiiDiiActivity = db.prepare('DELETE FROM fii_dii_activity');
  const getFiiDiiSyncState = db.prepare('SELECT history_complete, completed_at_ms FROM fii_dii_sync_state WHERE singleton = 1');
  const putFiiDiiSyncState = db.prepare(`
    INSERT INTO fii_dii_sync_state (singleton, history_complete, completed_at_ms)
    VALUES (1, :historyComplete, :completedAt)
    ON CONFLICT(singleton) DO UPDATE SET history_complete=excluded.history_complete, completed_at_ms=excluded.completed_at_ms
  `);
  const putCashSignal = db.prepare(`
    INSERT INTO cash_signal_latest (symbol, display_name, instrument_key, business_theme, business_specialization, signal, confidence, score, close_paise, daily_change_pct, volume_ratio, close_position_pct, breakout_level_paise, median_turnover_rupees, theme_breadth_pct, return_5d_pct, return_10d_pct, compression_pct, rank_score, details_json, reason, scanned_at_ms)
    VALUES (:symbol, :displayName, :instrumentKey, :businessTheme, :businessSpecialization, :signal, :confidence, :score, :closePaise, :dailyChangePct, :volumeRatio, :closePositionPct, :breakoutLevelPaise, :medianTurnoverRupees, :themeBreadthPct, :returnFiveDayPct, :returnTenDayPct, :compressionPct, :rankScore, :detailsJson, :reason, :scannedAt)
    ON CONFLICT(symbol) DO UPDATE SET
      display_name=excluded.display_name, instrument_key=excluded.instrument_key, business_theme=excluded.business_theme,
      business_specialization=excluded.business_specialization, signal=excluded.signal, confidence=excluded.confidence, score=excluded.score,
      close_paise=excluded.close_paise, daily_change_pct=excluded.daily_change_pct, volume_ratio=excluded.volume_ratio,
      close_position_pct=excluded.close_position_pct, breakout_level_paise=excluded.breakout_level_paise,
      median_turnover_rupees=excluded.median_turnover_rupees, theme_breadth_pct=excluded.theme_breadth_pct,
      return_5d_pct=excluded.return_5d_pct, return_10d_pct=excluded.return_10d_pct, compression_pct=excluded.compression_pct,
      rank_score=excluded.rank_score, details_json=excluded.details_json, reason=excluded.reason, scanned_at_ms=excluded.scanned_at_ms
  `);
  const putCashMomentumLevel = db.prepare(`
    INSERT INTO cash_momentum_level (instrument_key, history_date, level_json, calculated_at_ms)
    VALUES (:instrumentKey, :historyDate, :levelJson, :calculatedAt)
    ON CONFLICT(instrument_key) DO UPDATE SET
      history_date=excluded.history_date, level_json=excluded.level_json, calculated_at_ms=excluded.calculated_at_ms
  `);
  const getCashMomentumLevel = db.prepare(`
    SELECT history_date, level_json, calculated_at_ms
    FROM cash_momentum_level WHERE instrument_key = :instrumentKey
  `);
  const listCashSignals = db.prepare(`
    SELECT c.*, im.exchange_token
    FROM cash_signal_latest c
    LEFT JOIN instrument_mapping im ON im.symbol = c.symbol
    ORDER BY COALESCE(c.rank_score, c.score) DESC, c.score DESC, c.theme_breadth_pct DESC, c.median_turnover_rupees DESC, c.scanned_at_ms DESC
    LIMIT :limit
  `);
  const latestMarketTimestamps = db.prepare(`
    SELECT
      (SELECT MAX(trading_date) FROM daily_candle) AS latest_daily_date,
      (SELECT MAX(bucket_start_ms) FROM candle_1m) AS latest_candle_ms,
      (SELECT MAX(received_at_ms) FROM quote_latest) AS latest_quote_ms,
      (SELECT MAX(scanned_at_ms) FROM cash_signal_latest) AS latest_cash_signal_ms,
      (SELECT MAX(scanned_at_ms) FROM signal_latest) AS latest_fno_signal_ms,
      (SELECT MAX(scanned_at_ms) FROM btst_latest) AS latest_btst_ms
  `);
  const latestSignalSummary = db.prepare(`
    SELECT
      (SELECT MAX(scanned_at_ms) FROM cash_signal_latest) AS cash_scanned_at,
      (SELECT COUNT(*) FROM cash_signal_latest) AS cash_count,
      (SELECT MAX(scanned_at_ms) FROM signal_latest) AS fno_scanned_at,
      (SELECT COUNT(*) FROM signal_latest) AS fno_count
  `);
  const istPartsFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  function istDetails(ms) {
    const parts = istPartsFormatter.formatToParts(new Date(ms));
    const part = (type) => parts.find((item) => item.type === type)?.value ?? '';
    const istDate = `${part('year')}-${part('month')}-${part('day')}`;
    const weekday = part('weekday');
    const minutesOfDay = Number(part('hour')) * 60 + Number(part('minute'));
    const isLiveSession = !['Sat', 'Sun'].includes(weekday) && minutesOfDay >= 9 * 60 + 15;
    let sessionDate = istDate;
    if (weekday === 'Sat') sessionDate = new Date(Date.parse(`${istDate}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    else if (weekday === 'Sun') sessionDate = new Date(Date.parse(`${istDate}T00:00:00Z`) - 2 * 86_400_000).toISOString().slice(0, 10);
    else if (minutesOfDay < 9 * 60 + 15) {
      const backDays = weekday === 'Mon' ? 3 : 1;
      sessionDate = new Date(Date.parse(`${istDate}T00:00:00Z`) - backDays * 86_400_000).toISOString().slice(0, 10);
    }
    return { istDate, weekday, minutesOfDay, isLiveSession, sessionDate };
  }
  const listClassificationRows = db.prepare(`
    SELECT sector, industry, basic_industry, business_theme, business_specialization, ownership
    FROM instrument_allowlist
  `);
  const listBreadthUniverseStmt = db.prepare(`
    SELECT a.symbol, a.display_name, a.sector, a.industry, a.business_theme, a.business_specialization, a.segment,
      m.instrument_key, m.exchange_token, q.last_price_paise, q.close_price_paise,
      c.signal, c.rank_score, l.level_json
    FROM instrument_allowlist a
    LEFT JOIN instrument_mapping m ON m.symbol = a.symbol
    LEFT JOIN quote_latest q ON q.instrument_key = m.instrument_key
    LEFT JOIN cash_signal_latest c ON c.symbol = a.symbol
    LEFT JOIN cash_momentum_level l ON l.instrument_key = m.instrument_key
    ORDER BY a.symbol
  `);
  const listMappedUniverseStmt = db.prepare(`
    SELECT a.symbol, a.display_name, a.sector, a.business_theme, a.business_specialization, a.segment, m.instrument_key, m.exchange_token
    FROM instrument_allowlist a
    JOIN instrument_mapping m ON m.symbol = a.symbol
    ORDER BY a.symbol
  `);
  const listDailyCandlesSinceStmt = db.prepare(`
    SELECT instrument_key, trading_date, open_paise, high_paise, low_paise, close_paise, volume
    FROM daily_candle
    WHERE trading_date >= :fromDate
    ORDER BY instrument_key, trading_date ASC
  `);
  const listAllQuotesStmt = db.prepare('SELECT instrument_key, last_price_paise, close_price_paise, received_at_ms FROM quote_latest');
  const upsertSignalHistoryStmt = db.prepare(`
    INSERT INTO signal_history (strategy, session_date, symbol, display_name, instrument_key, signal, direction, confidence, score, rank_score, entry_price_paise, day_close_paise, snapshot_at_ms)
    VALUES (:strategy, :sessionDate, :symbol, :displayName, :instrumentKey, :signal, :direction, :confidence, :score, :rankScore, :entryPricePaise, :dayClosePaise, :snapshotAt)
    ON CONFLICT(strategy, session_date, symbol) DO UPDATE SET
      display_name=excluded.display_name, instrument_key=excluded.instrument_key, signal=excluded.signal, direction=excluded.direction,
      confidence=excluded.confidence, score=excluded.score, rank_score=excluded.rank_score,
      entry_price_paise=excluded.entry_price_paise,
      day_close_paise=COALESCE(excluded.day_close_paise, signal_history.day_close_paise),
      snapshot_at_ms=excluded.snapshot_at_ms
  `);
  const syncSignalHistoryDayClosesStmt = db.prepare(`
    UPDATE signal_history
    SET day_close_paise = (
      SELECT dc.close_paise
      FROM daily_candle dc
      WHERE dc.instrument_key = signal_history.instrument_key
        AND dc.trading_date = signal_history.session_date
    )
    WHERE instrument_key IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM daily_candle dc
        WHERE dc.instrument_key = signal_history.instrument_key
          AND dc.trading_date = signal_history.session_date
          AND (signal_history.day_close_paise IS NULL OR signal_history.day_close_paise != dc.close_paise)
      )
  `);
  const listSignalHistoryStmt = db.prepare(`
    SELECT * FROM signal_history
    WHERE (:strategy = 'all'
      OR (:strategy = 'cash' AND strategy IN ('CASH_MOMENTUM_NOW', 'CASH_MOMENTUM_BUILDING', 'CASH_BTST_BREAKOUT', 'CASH_SWING_CONSOLIDATION', 'CASH_EMA_PULLBACK', 'CASH_BREAKOUT_RETEST'))
      OR (:strategy = 'fno' AND strategy IN ('FNO_COMBINED', 'FNO_BTST'))
      OR strategy = :strategy)
    ORDER BY session_date DESC, COALESCE(rank_score, score, 0) DESC, score DESC, symbol ASC
    LIMIT :limit
  `);
  const listSignalHistoryRankedStmt = db.prepare(`
    WITH filtered AS (
      SELECT *,
        ROW_NUMBER() OVER (
          PARTITION BY session_date, strategy
          ORDER BY COALESCE(score, 0) DESC, COALESCE(rank_score, score, 0) DESC, symbol ASC
        ) AS cash_tab_rank
      FROM signal_history
      WHERE (:strategy = 'all'
        OR (:strategy = 'cash' AND strategy IN ('CASH_MOMENTUM_NOW', 'CASH_MOMENTUM_BUILDING', 'CASH_BTST_BREAKOUT', 'CASH_SWING_CONSOLIDATION', 'CASH_EMA_PULLBACK', 'CASH_BREAKOUT_RETEST'))
        OR (:strategy = 'fno' AND strategy IN ('FNO_COMBINED', 'FNO_BTST'))
        OR strategy = :strategy)
    ),
    tab_scoped AS (
      SELECT *
      FROM filtered
      WHERE strategy NOT IN ('CASH_MOMENTUM_NOW', 'CASH_MOMENTUM_BUILDING') OR cash_tab_rank <= 20
    ),
    recent_dates AS (
      SELECT DISTINCT session_date
      FROM tab_scoped
      ORDER BY session_date DESC
      LIMIT :maxDays
    ),
    ranked AS (
      SELECT f.*,
        ROW_NUMBER() OVER (
          PARTITION BY f.session_date
          ORDER BY COALESCE(f.rank_score, f.score, 0) DESC, f.score DESC, f.symbol ASC
        ) AS day_rank,
        COUNT(*) OVER (PARTITION BY f.session_date) AS day_total
      FROM tab_scoped f
      JOIN recent_dates d ON d.session_date = f.session_date
    )
    SELECT * FROM ranked
    ORDER BY session_date DESC, day_rank ASC
  `);
  const listTodayOpeningCandlesStmt = db.prepare(`
    SELECT instrument_key, open_paise, bucket_start_ms
    FROM candle_1m
    WHERE bucket_start_ms >= :dayStartMs
    ORDER BY instrument_key, bucket_start_ms ASC
  `);
  const deleteSignalHistoryBySymbol = db.prepare('DELETE FROM signal_history WHERE symbol = :symbol');
  const clearSignalHistoryStmt = db.prepare('DELETE FROM signal_history');
  const putWatchlistPinStmt = db.prepare(`
    INSERT INTO watchlist_pin (symbol, note, pinned_at_ms)
    VALUES (:symbol, :note, :pinnedAt)
    ON CONFLICT(symbol) DO UPDATE SET note=excluded.note, pinned_at_ms=excluded.pinned_at_ms
  `);
  const deleteWatchlistPinStmt = db.prepare('DELETE FROM watchlist_pin WHERE symbol = :symbol');
  const listWatchlistPinsStmt = db.prepare(`
    SELECT p.symbol, p.note, p.pinned_at_ms,
      a.display_name, a.segment, a.business_theme, a.business_specialization,
      m.instrument_key, q.last_price_paise, q.close_price_paise, q.received_at_ms,
      c.signal AS cash_signal, c.score AS cash_score,
      s.signal AS fno_signal, s.confidence AS fno_confidence,
      b.signal AS btst_signal
    FROM watchlist_pin p
    JOIN instrument_allowlist a ON a.symbol = p.symbol
    LEFT JOIN instrument_mapping m ON m.symbol = p.symbol
    LEFT JOIN quote_latest q ON q.instrument_key = m.instrument_key
    LEFT JOIN cash_signal_latest c ON c.symbol = p.symbol
    LEFT JOIN signal_latest s ON s.symbol = p.symbol
    LEFT JOIN btst_latest b ON b.symbol = p.symbol
    ORDER BY p.pinned_at_ms DESC
  `);
  const listAllCashSignalsForSnapshot = db.prepare('SELECT * FROM cash_signal_latest');
  const listAllFnoSignalsForSnapshot = db.prepare("SELECT * FROM signal_latest WHERE confidence != 'Low' AND signal != 'Mixed / neutral setup'");
  const listAllBtstForSnapshot = db.prepare('SELECT * FROM btst_latest');
  const deleteQuoteByKey = db.prepare('DELETE FROM quote_latest WHERE instrument_key = :instrumentKey');
  const deleteCandle1mByKey = db.prepare('DELETE FROM candle_1m WHERE instrument_key = :instrumentKey');
  const deleteDailyCandleByKey = db.prepare('DELETE FROM daily_candle WHERE instrument_key = :instrumentKey');
  const deleteDailyHistoryStateByKey = db.prepare('DELETE FROM daily_history_state WHERE instrument_key = :instrumentKey');
  const deleteCashMomentumLevelByKey = db.prepare('DELETE FROM cash_momentum_level WHERE instrument_key = :instrumentKey');
  const deleteNewsByKey = db.prepare('DELETE FROM news_article WHERE instrument_key = :instrumentKey');
  const deleteSignalBySymbolOrKey = db.prepare('DELETE FROM signal_latest WHERE symbol = :symbol OR (:instrumentKey IS NOT NULL AND instrument_key = :instrumentKey)');
  const deleteBtstBySymbolOrKey = db.prepare('DELETE FROM btst_latest WHERE symbol = :symbol OR (:instrumentKey IS NOT NULL AND instrument_key = :instrumentKey)');
  const deleteCashSignalBySymbol = db.prepare('DELETE FROM cash_signal_latest WHERE symbol = :symbol');
  const clearCashIntraday = db.prepare('DELETE FROM cash_intraday_latest');
  const deleteCashIntradayBySymbol = db.prepare('DELETE FROM cash_intraday_latest WHERE symbol = :symbol');
  const putCashIntraday = db.prepare(`
    INSERT INTO cash_intraday_latest (symbol, display_name, instrument_key, business_theme, business_specialization, side, signal, strategy, confidence, score, rank_score, reason, metrics_json, scanned_at_ms)
    VALUES (:symbol, :displayName, :instrumentKey, :businessTheme, :businessSpecialization, :side, :signal, :strategy, :confidence, :score, :rankScore, :reason, :metricsJson, :scannedAt)
    ON CONFLICT(symbol) DO UPDATE SET
      display_name=excluded.display_name, instrument_key=excluded.instrument_key,
      business_theme=excluded.business_theme, business_specialization=excluded.business_specialization,
      side=excluded.side, signal=excluded.signal, strategy=excluded.strategy, confidence=excluded.confidence,
      score=excluded.score, rank_score=excluded.rank_score, reason=excluded.reason,
      metrics_json=excluded.metrics_json, scanned_at_ms=excluded.scanned_at_ms
  `);
  const listCashIntraday = db.prepare(`
    SELECT i.*, im.exchange_token
    FROM cash_intraday_latest i
    LEFT JOIN instrument_mapping im ON im.symbol = i.symbol
    ORDER BY i.rank_score DESC, i.symbol ASC
    LIMIT :limit
  `);
  const deleteMappingBySymbol = db.prepare('DELETE FROM instrument_mapping WHERE symbol = :symbol');
  const deleteAllowlistBySymbol = db.prepare('DELETE FROM instrument_allowlist WHERE symbol = :symbol');

  return {
    importAllowlist(rows, sourceRevision) {
      const importedAt = Date.now();
      const latestBySymbol = new Map(rows.map((row) => [row.symbol, row]));
      db.exec('BEGIN');
      try {
        // Preserve mappings and compact local price history for symbols that remain
        // in the source. This lets new classifications be imported without resetting
        // the F&O collector.
        db.exec('CREATE TEMP TABLE IF NOT EXISTS imported_symbols (symbol TEXT PRIMARY KEY) WITHOUT ROWID; DELETE FROM imported_symbols;');
        const stageSymbol = db.prepare('INSERT OR IGNORE INTO imported_symbols (symbol) VALUES (:symbol)');
        for (const row of latestBySymbol.values()) {
          putAllowlist.run({ basicIndustry: '', businessTheme: '', businessSpecialization: '', ownership: '', ...row, sourceRevision, importedAt });
          stageSymbol.run({ symbol: row.symbol });
        }
        db.exec(`
          DELETE FROM instrument_allowlist WHERE symbol NOT IN (SELECT symbol FROM imported_symbols);
          DELETE FROM signal_latest WHERE symbol NOT IN (SELECT symbol FROM instrument_allowlist);
          DELETE FROM btst_latest WHERE symbol NOT IN (SELECT symbol FROM instrument_allowlist);
        `);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    counts() { return countBySegment.all(); },
    listUnmapped(segment, limit = 25) { return listUnmapped.all({ segment, limit }); },
    listMapped(segment, limit = 500) { return listMapped.all({ segment, limit }); },
    findMappedBySymbol(segment, symbol) { return findMappedBySymbol.get({ segment, symbol }); },
    findAllowlistedBySymbol(segment, symbol) { return findAllowlistedBySymbol.get({ segment, symbol }); },
    findCashUniverseSymbol(symbol) { return findAllowlistedCashUniverseBySymbol.get({ symbol }); },
    cashUniverse(limit = 2_000) { return listCashUniverse.all({ limit }); },
    watchlist(limit = 2_000) {
      return listWatchlist.all({ limit }).map((row) => ({
        symbol: row.symbol, displayName: row.display_name, businessTheme: row.business_theme, businessSpecialization: row.business_specialization,
        segment: row.segment, instrumentKey: row.instrument_key,
        lastPrice: fromPaise(row.last_price_paise), closePrice: fromPaise(row.close_price_paise), receivedAt: row.received_at_ms,
        cashSignal: row.cash_signal ?? null, cashScore: row.cash_score ?? null,
        fnoSignal: row.fno_signal ?? null, fnoConfidence: row.fno_confidence ?? null,
        btstSignal: row.btst_signal ?? null
      }));
    },
    searchCash(query, limit = 30) {
      const normalized = String(query ?? '').trim().toLowerCase();
      const rows = searchCash.all({ query: normalized, likeQuery: `%${normalized}%`, limit });
      return rows.map((row) => {
        const matches = [
          ['Symbol', row.symbol], ['Company', row.display_name], ['Sector', row.sector], ['Industry', row.industry],
          ['Basic industry', row.basic_industry], ['Theme', row.business_theme], ['Specialization', row.business_specialization], ['Ownership', row.ownership]
        ].filter(([, value]) => value?.toLowerCase().includes(normalized)).map(([label]) => label);
        return {
          symbol: row.symbol,
          displayName: row.display_name,
          sector: row.sector,
          industry: row.industry,
          basicIndustry: row.basic_industry,
          businessTheme: row.business_theme,
          businessSpecialization: row.business_specialization,
          ownership: row.ownership,
          segment: row.segment,
          instrumentKey: row.instrument_key,
          exchange: row.exchange,
          matchFields: matches
        };
      });
    },
    searchCashSymbols(query, limit = 10) {
      const normalized = String(query ?? '').trim().toLowerCase().replace(/[%_]/g, '');
      if (!normalized) return [];
      return searchCashSymbols.all({ query: normalized, prefix: `${normalized}%`, likeQuery: `%${normalized}%`, limit }).map((row) => ({
        symbol: row.symbol, displayName: row.display_name, segment: row.segment, instrumentKey: row.instrument_key
      }));
    },
    cashThemes(limit = 12) { return cashThemes.all({ limit }); },
    newsInstruments() { return listNewsInstruments.all().map((row) => row.instrument_key); },
    saveNewsArticles(rows, fetchedAt = Date.now()) {
      db.exec('BEGIN');
      try {
        for (const row of rows ?? []) putNewsArticle.run({ ...row, fetchedAt });
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    pruneNews(cutoff) { return pruneNewsArticles.run({ cutoff }).changes; },
    latestNews(query = '', limit = 100) {
      const normalized = String(query).trim().toLowerCase();
      return listNewsArticles.all({ query: normalized, likeQuery: `%${normalized}%`, limit }).map((row) => ({
        instrumentKey: row.instrument_key, articleLink: row.article_link, heading: row.heading, summary: row.summary,
        thumbnail: row.thumbnail, publishedAt: row.published_at_ms, fetchedAt: row.fetched_at_ms,
        symbol: row.symbol, displayName: row.display_name, segment: row.segment
      }));
    },
    recentNewsHeadlinesMap(cutoffMs = Date.now() - 3 * 86_400_000) {
      const map = new Map();
      for (const row of listRecentNewsByKey.all({ cutoff: cutoffMs })) {
        if (row.instrument_key && !map.has(row.instrument_key)) {
          map.set(row.instrument_key, { heading: row.heading, publishedAt: row.published_at_ms });
        }
      }
      return map;
    },
    high252Map(sinceDate = new Date(Date.now() - 370 * 86_400_000).toISOString().slice(0, 10)) {
      const map = new Map();
      for (const row of listHigh252ByKey.all({ sinceDate })) {
        const high = fromPaise(row.max_high_paise);
        if (row.instrument_key && high != null) map.set(row.instrument_key, high);
      }
      return map;
    },
    saveFiiDiiActivity(rows, fetchedAt = Date.now()) {
      db.exec('BEGIN');
      try {
        for (const row of rows ?? []) {
          putFiiDiiActivity.run({
            tradingDate: row.tradingDate,
            fiiBuyCrorePaise: row.fiiBuyCrore == null ? null : Math.round(Number(row.fiiBuyCrore) * 100),
            fiiSellCrorePaise: row.fiiSellCrore == null ? null : Math.round(Number(row.fiiSellCrore) * 100),
            diiBuyCrorePaise: row.diiBuyCrore == null ? null : Math.round(Number(row.diiBuyCrore) * 100),
            diiSellCrorePaise: row.diiSellCrore == null ? null : Math.round(Number(row.diiSellCrore) * 100),
            fetchedAt
          });
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    latestFiiDiiActivityDate() { return latestFiiDiiActivityDate.get()?.trading_date ?? null; },
    fiiDiiActivityRange() {
      const row = fiiDiiActivityRange.get();
      return { earliestDate: row.earliest_date ?? null, latestDate: row.latest_date ?? null, count: row.count ?? 0 };
    },
    fiiDiiSyncState() {
      const row = getFiiDiiSyncState.get();
      return { historyComplete: Boolean(row?.history_complete), completedAt: row?.completed_at_ms ?? null };
    },
    markFiiDiiHistoryComplete(completedAt = Date.now()) { putFiiDiiSyncState.run({ historyComplete: 1, completedAt }); },
    clearFiiDiiActivity() { return clearFiiDiiActivity.run().changes; },
    fiiDiiActivity(from = '2026-04-01') {
      return listFiiDiiActivity.all({ from }).map((row) => {
        const fiiBuy = row.fii_buy_crore_paise == null ? null : row.fii_buy_crore_paise / 100;
        const fiiSell = row.fii_sell_crore_paise == null ? null : row.fii_sell_crore_paise / 100;
        const diiBuy = row.dii_buy_crore_paise == null ? null : row.dii_buy_crore_paise / 100;
        const diiSell = row.dii_sell_crore_paise == null ? null : row.dii_sell_crore_paise / 100;
        return {
          tradingDate: row.trading_date,
          fiiBuy, fiiSell, diiBuy, diiSell,
          fiiNet: fiiBuy == null || fiiSell == null ? null : Math.round((fiiBuy - fiiSell) * 100) / 100,
          diiNet: diiBuy == null || diiSell == null ? null : Math.round((diiBuy - diiSell) * 100) / 100,
          fetchedAt: row.fetched_at_ms
        };
      });
    },
    saveMapping(mapping) { putMapping.run({ exchangeToken: null, ...mapping }); },
    exchangeTokenForSymbol(symbol) { return findExchangeTokenBySymbol.get({ symbol }) ?? null; },
    countMissingExchangeTokens() { return countMissingExchangeTokensStmt.get()?.missing ?? 0; },
    saveExchangeTokens(entries = []) {
      db.exec('BEGIN');
      try {
        for (const row of entries) {
          if ((row?.symbol || row?.instrumentKey) && row?.exchangeToken) {
            updateExchangeTokenBySymbol.run({
              symbol: row.symbol ?? '',
              instrumentKey: row.instrumentKey ?? null,
              exchangeToken: String(row.exchangeToken)
            });
          }
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    saveDailyHistory(instrumentKey, candles, refreshedAt = Date.now(), coveredFromDate = null) {
      const valid = (candles ?? []).filter((candle) => candle?.timestamp && [candle.open, candle.high, candle.low, candle.close].every((value) => toPaise(value) != null));
      db.exec('BEGIN');
      try {
        for (const candle of valid) {
          putDailyCandle.run({
            instrumentKey,
            tradingDate: String(candle.timestamp).slice(0, 10),
            openPaise: toPaise(candle.open), highPaise: toPaise(candle.high), lowPaise: toPaise(candle.low), closePaise: toPaise(candle.close),
            volume: Number.isFinite(Number(candle.volume)) ? Math.round(Number(candle.volume)) : null
          });
        }
        // Keep the total stored count, rather than replacing it with the size
        // of an incremental one-day response.
        const candleCount = dailyCandleCount.get({ instrumentKey }).count;
        putDailyHistoryState.run({ instrumentKey, refreshedAt, candleCount, coveredFromDate });
        syncSignalHistoryDayClosesStmt.run();
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return valid.length;
    },
    dailyHistoryState(instrumentKey) {
      const row = dailyHistoryState.get({ instrumentKey });
      if (!row) return null;
      return row.covered_from_date
        ? { refreshedAt: row.refreshed_at_ms, candleCount: row.candle_count, coveredFromDate: row.covered_from_date }
        : { refreshedAt: row.refreshed_at_ms, candleCount: row.candle_count };
    },
    listMappedDailyHistoryStates() {
      const byKey = new Map();
      for (const row of listMappedDailyHistoryStates.all()) {
        byKey.set(row.instrument_key, {
          earliestDate: row.earliest_date ?? null,
          latestDate: row.latest_date ?? null,
          refreshedAt: row.refreshed_at_ms ?? null,
          coveredFromDate: row.covered_from_date ?? null
        });
      }
      return byKey;
    },
    listMappedMomentumCache() {
      const byKey = new Map();
      for (const row of listMappedMomentumCache.all()) {
        let level = null;
        if (row.level_json) {
          try { level = JSON.parse(row.level_json); } catch { level = null; }
        }
        byKey.set(row.instrument_key, {
          latestDate: row.latest_date ?? null,
          historyDate: row.history_date ?? null,
          level
        });
      }
      return byKey;
    },
    dailyHistoryCoverage(instrumentKey) {
      const row = dailyHistoryCoverageForInstrument.get({ instrumentKey });
      return { earliestDate: row?.earliest_date ?? null, latestDate: row?.latest_date ?? null, count: row?.count ?? 0 };
    },
    cashHistoryCoverage(startDate = '0000-01-01') {
      const row = cashHistoryCoverage.get({ startDate });
      return {
        earliestDate: row?.earliest_date ?? null, latestDate: row?.latest_date ?? null,
        count: row?.count ?? 0, instruments: row?.instruments ?? 0, mapped: row?.mapped ?? 0,
        importedFromStart: row?.imported_from_start ?? 0, partial: row?.partial ?? 0, unmapped: row?.unmapped ?? 0
      };
    },
    setting(key) {
      const row = getAppSetting.get({ key });
      return row ? { value: row.setting_value, updatedAt: row.updated_at_ms } : null;
    },
    saveSetting(key, value, updatedAt = Date.now()) { putAppSetting.run({ key, value, updatedAt }); },
    touchDailyHistory(instrumentKey, refreshedAt = Date.now()) {
      touchDailyHistoryState.run({ instrumentKey, refreshedAt });
    },
    dailyCandles(instrumentKey, limit = 260) {
      return dailyCandlesForInstrument.all({ instrumentKey, limit }).reverse().map((candle) => ({
        timestamp: candle.trading_date,
        open: fromPaise(candle.open_paise), high: fromPaise(candle.high_paise), low: fromPaise(candle.low_paise), close: fromPaise(candle.close_paise), volume: candle.volume
      }));
    },
    ingestQuote({ instrumentKey, lastPrice, closePrice, lastTradedQuantity, cumulativeVolume, receivedAt = Date.now() }) {
      const lastPricePaise = toPaise(lastPrice);
      if (lastPricePaise == null) return;
      const closePricePaise = toPaise(closePrice);
      const bucketStart = Math.floor(receivedAt / 60_000) * 60_000;
      putQuote.run({ instrumentKey, lastPricePaise, closePricePaise, lastTradedQuantity: Number(lastTradedQuantity) || null, cumulativeVolume: Number(cumulativeVolume) || null, receivedAt });
      const candle = findCandle.get({ instrumentKey, bucketStart });
      if (!candle) {
        putCandle.run({ instrumentKey, bucketStart, openPaise: lastPricePaise, highPaise: lastPricePaise, lowPaise: lastPricePaise, closePaise: lastPricePaise, cumulativeVolume: Number(cumulativeVolume) || null });
      } else {
        updateCandle.run({ instrumentKey, bucketStart, highPaise: Math.max(candle.high_paise, lastPricePaise), lowPaise: Math.min(candle.low_paise, lastPricePaise), closePaise: lastPricePaise, cumulativeVolume: Number(cumulativeVolume) || null });
      }
    },
    latestQuotes(segment, limit = 500) {
      return latestQuotes.all({ segment, limit }).map((quote) => ({
        symbol: quote.symbol,
        instrumentKey: quote.instrument_key,
        lastPrice: fromPaise(quote.last_price_paise),
        closePrice: fromPaise(quote.close_price_paise),
        lastTradedQuantity: quote.last_traded_quantity,
        cumulativeVolume: quote.cumulative_volume,
        receivedAt: quote.received_at_ms
      }));
    },
    latestQuotesByInstrumentKeys(instrumentKeys) {
      return instrumentKeys.map((instrumentKey) => {
        const quote = latestQuoteByInstrumentKey.get({ instrumentKey });
        return quote ? {
          instrumentKey: quote.instrument_key,
          lastPrice: fromPaise(quote.last_price_paise),
          closePrice: fromPaise(quote.close_price_paise),
          lastTradedQuantity: quote.last_traded_quantity,
          cumulativeVolume: quote.cumulative_volume,
          receivedAt: quote.received_at_ms
        } : { instrumentKey, lastPrice: null, closePrice: null, lastTradedQuantity: null, cumulativeVolume: null, receivedAt: null };
      });
    },
    candlesForSymbol(segment, symbol, from) {
      return candlesForSymbol.all({ segment, symbol, from }).map((candle) => ({
        bucketStart: candle.bucket_start_ms,
        open: fromPaise(candle.open_paise),
        high: fromPaise(candle.high_paise),
        low: fromPaise(candle.low_paise),
        close: fromPaise(candle.close_paise),
        cumulativeVolume: candle.last_cumulative_volume,
        sampleCount: candle.sample_count
      }));
    },
    prune(retentionDays = 30) { return pruneCandles.run({ cutoff: Date.now() - retentionDays * 86_400_000 }).changes; },
    pruneUnmappedQuotes() { return pruneOrphanQuotes.run().changes; },
    clearSignals() { return clearSignals.run().changes; },
    clearBtst() { return clearBtst.run().changes; },
    clearCashSignals() { return clearCashSignals.run().changes; },
    cashMomentumLevel(instrumentKey) {
      const row = getCashMomentumLevel.get({ instrumentKey });
      if (!row) return null;
      try {
        return { historyDate: row.history_date, calculatedAt: row.calculated_at_ms, level: JSON.parse(row.level_json) };
      } catch {
        return null;
      }
    },
    saveCashMomentumLevel({ instrumentKey, historyDate, level, calculatedAt = Date.now() }) {
      if (!instrumentKey || !historyDate || !level?.available) return false;
      putCashMomentumLevel.run({ instrumentKey, historyDate, levelJson: JSON.stringify(level), calculatedAt });
      return true;
    },
    saveCashSignal(record) {
      const m = record.metrics ?? {};
      const detailsJson = m.strategyKey ? JSON.stringify({
        strategyKey: m.strategyKey,
        holdingPeriod: m.holdingPeriod ?? null,
        stopLoss: m.stopLoss ?? null,
        target: m.target ?? null,
        trailingStop: m.trailingStop ?? null,
        risk: m.risk ?? null,
        riskPct: m.riskPct ?? null,
        rsi14: m.rsi14 ?? null,
        atr14: m.atr14 ?? null,
        vwap: m.vwap ?? null,
        vwapSource: m.vwapSource ?? null,
        twentyDayReturn: m.twentyDayReturn ?? null,
        relativeFive: m.relativeFive ?? null,
        relativeTwenty: m.relativeTwenty ?? null,
        resultsCheckRequired: Boolean(m.resultsCheckRequired),
        maxHoldingCalendarDays: m.maxHoldingCalendarDays ?? 14,
        rankScore: record.rankScore ?? null
      }) : null;
      putCashSignal.run({
        symbol: record.symbol, displayName: record.displayName, instrumentKey: record.instrumentKey,
        businessTheme: record.businessTheme ?? '', businessSpecialization: record.businessSpecialization ?? '',
        signal: record.signal, confidence: record.confidence, score: record.score,
        closePaise: toPaise(m.close), dailyChangePct: m.dailyChange ?? null,
        volumeRatio: m.volumeRatio ?? null, closePositionPct: m.closePosition ?? null,
        breakoutLevelPaise: toPaise(m.breakoutLevel), medianTurnoverRupees: m.medianTurnover ?? null,
        themeBreadthPct: m.themeBreadth ?? null, returnFiveDayPct: m.fiveDayReturn ?? null,
        returnTenDayPct: m.tenDayReturn ?? null, compressionPct: m.compression ?? null,
        rankScore: record.rankScore ?? null, detailsJson,
        reason: record.reason, scannedAt: record.scannedAt
      });
    },
    saveCashSignals(records) {
      if (!records?.length) return 0;
      db.exec('BEGIN');
      try {
        for (const record of records) this.saveCashSignal(record);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return records.length;
    },
    latestCashSignals(limit = 40) {
      return listCashSignals.all({ limit }).map((row) => {
        let extra = null;
        if (row.details_json) {
          try { extra = JSON.parse(row.details_json); } catch { extra = null; }
        }
        return {
          symbol: row.symbol, displayName: row.display_name, instrumentKey: row.instrument_key,
          ...(row.exchange_token ? { exchangeToken: row.exchange_token } : {}),
          businessTheme: row.business_theme, businessSpecialization: row.business_specialization,
          signal: row.signal, confidence: row.confidence, score: row.score,
          close: fromPaise(row.close_paise), dailyChange: row.daily_change_pct, volumeRatio: row.volume_ratio,
          closePosition: row.close_position_pct, breakoutLevel: fromPaise(row.breakout_level_paise),
          medianTurnover: row.median_turnover_rupees, themeBreadth: row.theme_breadth_pct,
          fiveDayReturn: row.return_5d_pct, tenDayReturn: row.return_10d_pct, compression: row.compression_pct,
          ...(extra ?? {}),
          reason: row.reason, scannedAt: row.scanned_at_ms
        };
      });
    },
    saveCashIntraday(rows) {
      db.exec('BEGIN');
      try {
        clearCashIntraday.run();
        for (const row of rows ?? []) {
          putCashIntraday.run({
            symbol: row.symbol,
            displayName: row.displayName ?? row.symbol,
            instrumentKey: row.instrumentKey,
            businessTheme: row.businessTheme ?? '',
            businessSpecialization: row.businessSpecialization ?? '',
            side: row.side,
            signal: row.signal,
            strategy: row.strategy,
            confidence: row.confidence,
            score: row.score,
            rankScore: row.rankScore ?? 0,
            reason: row.reason ?? '',
            metricsJson: JSON.stringify(row.metrics ?? {}),
            scannedAt: row.scannedAt ?? Date.now()
          });
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return (rows ?? []).length;
    },
    latestCashIntraday(limit = 120) {
      return listCashIntraday.all({ limit }).map((row) => {
        let metrics = {};
        try { metrics = JSON.parse(row.metrics_json || '{}'); } catch { metrics = {}; }
        return {
          symbol: row.symbol,
          displayName: row.display_name,
          instrumentKey: row.instrument_key,
          ...(row.exchange_token ? { exchangeToken: row.exchange_token } : {}),
          businessTheme: row.business_theme,
          businessSpecialization: row.business_specialization,
          side: row.side,
          signal: row.signal,
          strategy: row.strategy,
          confidence: row.confidence,
          score: row.score,
          rankScore: row.rank_score,
          reason: row.reason,
          metrics,
          scannedAt: row.scanned_at_ms
        };
      });
    },
    saveSignal(record) {
      putSignal.run({
        symbol: record.symbol, displayName: record.displayName, instrumentKey: record.instrumentKey,
        isIndex: record.isIndex ? 1 : 0, signal: record.signal, confidence: record.confidence,
        score: record.score, chartBias: record.chartBias, optionBias: record.optionBias,
        spotPaise: toPaise(record.spot), pcr: record.pcr,
        supportStrikePaise: toPaise(record.supportStrike), resistanceStrikePaise: toPaise(record.resistanceStrike),
        expiry: record.expiry, chainRows: record.chainRows, rankScore: record.rankScore ?? null, scannedAt: record.scannedAt
      });
    },
    latestSignals(limit = 30) { return listSignals.all({ limit }).map((row) => ({ symbol: row.symbol, displayName: row.display_name, instrumentKey: row.instrument_key, ...(row.exchange_token ? { exchangeToken: row.exchange_token } : {}), isIndex: Boolean(row.is_index), signal: row.signal, confidence: row.confidence, score: row.score, chartBias: row.chart_bias, optionBias: row.option_bias, spot: fromPaise(row.spot_paise), pcr: row.pcr, supportStrike: fromPaise(row.support_strike_paise), resistanceStrike: fromPaise(row.resistance_strike_paise), expiry: row.expiry, chainRows: row.chain_rows, scannedAt: row.scanned_at_ms })); },
    saveBtst(record) {
      if (!record || record.headline === 'No setup' || !record.available) return;
      putBtst.run({
        symbol: record.symbol, displayName: record.displayName, instrumentKey: record.instrumentKey, isIndex: record.isIndex ? 1 : 0,
        signal: record.headline, confidence: record.confidence, checks: record.checks,
        spotPaise: toPaise(record.metrics?.spot), ema5Paise: null, threeDayReturn: null,
        pcr: record.metrics?.pcr, supportStrikePaise: toPaise(record.metrics?.support), resistanceStrikePaise: toPaise(record.metrics?.resistance),
        chainRows: record.chainRows ?? 0, oiBreadth: record.metrics?.callOiBreadth ?? 0, rankScore: record.rankScore ?? null, reason: record.reasons.filter((reason) => reason.pass).map((reason) => reason.text).join(' · '), scannedAt: record.scannedAt
      });
    },
    latestBtst(limit = 24) {
      const perDirection = Math.max(1, Math.ceil(limit / 2));
      const rows = ['CALL watch', 'PUT watch'].flatMap((signal) => listBtstByDirection.all({ signal, limit: perDirection }));
      return rows.map((row) => ({ symbol: row.symbol, displayName: row.display_name, instrumentKey: row.instrument_key, ...(row.exchange_token ? { exchangeToken: row.exchange_token } : {}), isIndex: Boolean(row.is_index), signal: row.signal, confidence: row.confidence, checks: row.checks, oiBreadth: row.oi_breadth, spot: fromPaise(row.spot_paise), pcr: row.pcr, supportStrike: fromPaise(row.support_strike_paise), resistanceStrike: fromPaise(row.resistance_strike_paise), chainRows: row.chain_rows, reason: row.reason, scannedAt: row.scanned_at_ms }));
    },
    latestMarketDataDate() {
      const row = latestMarketTimestamps.get() ?? {};
      const dailyDate = row.latest_daily_date ?? null;
      const timestamps = [row.latest_candle_ms, row.latest_quote_ms, row.latest_cash_signal_ms, row.latest_fno_signal_ms, row.latest_btst_ms]
        .filter((value) => Number.isFinite(value) && value > 0);
      if (!timestamps.length) return dailyDate;
      const latestMs = Math.max(...timestamps);
      const info = istDetails(latestMs);
      if (info.isLiveSession && (!dailyDate || info.istDate > dailyDate)) return info.istDate;
      return dailyDate ?? info.istDate;
    },
    signalFreshness(nowMs = Date.now()) {
      const dataDate = this.latestMarketDataDate();
      const summary = latestSignalSummary.get() ?? {};
      const cashScannedAt = summary.cash_scanned_at ?? null;
      const fnoScannedAt = summary.fno_scanned_at ?? null;
      const cashCount = summary.cash_count ?? 0;
      const fnoCount = summary.fno_count ?? 0;
      const cashSignalDate = cashScannedAt ? istDetails(cashScannedAt).sessionDate : null;
      const fnoSignalDate = fnoScannedAt ? istDetails(fnoScannedAt).sessionDate : null;
      const cashStale = Boolean(dataDate && (cashCount === 0 || !cashSignalDate || cashSignalDate < dataDate));
      const fnoStale = Boolean(dataDate && (fnoCount === 0 || !fnoSignalDate || fnoSignalDate < dataDate));
      const nowInfo = istDetails(nowMs);
      const duringMarketHours = nowInfo.isLiveSession && nowInfo.minutesOfDay <= 15 * 60 + 40;
      const fnoNeedsRefresh = fnoStale || (duringMarketHours && (!fnoScannedAt || nowMs - fnoScannedAt > 15 * 60_000));
      return {
        dataDate,
        cashSignalDate,
        fnoSignalDate,
        cashScannedAt,
        fnoScannedAt,
        cashCount,
        fnoCount,
        cashStale,
        fnoStale,
        fnoNeedsRefresh
      };
    },
    uniqueClassificationFields() {
      const sets = {
        sector: new Set(),
        industry: new Set(),
        basicIndustry: new Set(),
        businessTheme: new Set(),
        businessSpecialization: new Set(),
        ownership: new Set()
      };
      for (const row of listClassificationRows.all()) {
        const entries = [
          ['sector', row.sector],
          ['industry', row.industry],
          ['basicIndustry', row.basic_industry],
          ['businessTheme', row.business_theme],
          ['businessSpecialization', row.business_specialization],
          ['ownership', row.ownership]
        ];
        for (const [key, value] of entries) {
          const text = String(value ?? '').trim();
          if (text) sets[key].add(text);
        }
      }
      const sortAlpha = (values) => [...values].sort((left, right) => left.localeCompare(right, 'en', { sensitivity: 'base' }));
      return {
        sector: sortAlpha(sets.sector),
        industry: sortAlpha(sets.industry),
        basicIndustry: sortAlpha(sets.basicIndustry),
        businessTheme: sortAlpha(sets.businessTheme),
        businessSpecialization: sortAlpha(sets.businessSpecialization),
        ownership: sortAlpha(sets.ownership)
      };
    },
    addStock(input) {
      const symbol = String(input?.symbol ?? '').trim().toUpperCase();
      const displayName = String(input?.displayName ?? '').trim();
      const sector = String(input?.sector ?? '').trim();
      const industry = String(input?.industry ?? '').trim();
      const basicIndustry = String(input?.basicIndustry ?? '').trim();
      const businessTheme = String(input?.businessTheme ?? '').trim();
      const businessSpecialization = String(input?.businessSpecialization ?? '').trim();
      const ownership = String(input?.ownership ?? '').trim();
      const segment = String(input?.segment ?? 'CASH').trim().toUpperCase() === 'FNO' ? 'FNO' : 'CASH';
      if (!symbol || !/^[A-Z0-9&-]{1,30}$/.test(symbol)) {
        throw Object.assign(new Error('Symbol must be 1–30 uppercase letters, digits, & or -.'), { statusCode: 400, code: 'LOCAL400' });
      }
      if (!displayName) {
        throw Object.assign(new Error('Stock name is required.'), { statusCode: 400, code: 'LOCAL400' });
      }
      if (!sector || !industry) {
        throw Object.assign(new Error('Sector and industry are required.'), { statusCode: 400, code: 'LOCAL400' });
      }
      if (findAllowlistedCashUniverseBySymbol.get({ symbol })) {
        throw Object.assign(new Error(`${symbol} already exists in the database.`), { statusCode: 409, code: 'LOCAL409' });
      }
      putAllowlist.run({
        symbol,
        displayName,
        sector,
        industry,
        basicIndustry,
        businessTheme,
        businessSpecialization,
        ownership,
        segment,
        sourceRevision: 'manual',
        importedAt: Date.now()
      });
      return findAllowlistedCashUniverseBySymbol.get({ symbol });
    },
    deleteStock(symbolInput) {
      const symbol = String(symbolInput ?? '').trim().toUpperCase();
      if (!symbol) {
        throw Object.assign(new Error('symbol is required.'), { statusCode: 400, code: 'LOCAL400' });
      }
      const existing = findAllowlistedCashUniverseBySymbol.get({ symbol });
      if (!existing) {
        throw Object.assign(new Error(`${symbol} was not found in the database.`), { statusCode: 404, code: 'LOCAL404' });
      }
      const instrumentKey = existing.instrument_key ?? null;
      const removedRows = {};
      db.exec('BEGIN');
      try {
        if (instrumentKey) {
          removedRows.quotes = deleteQuoteByKey.run({ instrumentKey }).changes;
          removedRows.candles1m = deleteCandle1mByKey.run({ instrumentKey }).changes;
          removedRows.dailyCandles = deleteDailyCandleByKey.run({ instrumentKey }).changes;
          removedRows.dailyHistoryState = deleteDailyHistoryStateByKey.run({ instrumentKey }).changes;
          removedRows.cashMomentumLevels = deleteCashMomentumLevelByKey.run({ instrumentKey }).changes;
          removedRows.news = deleteNewsByKey.run({ instrumentKey }).changes;
        }
        removedRows.signals = deleteSignalBySymbolOrKey.run({ symbol, instrumentKey }).changes;
        removedRows.btst = deleteBtstBySymbolOrKey.run({ symbol, instrumentKey }).changes;
        removedRows.cashSignals = deleteCashSignalBySymbol.run({ symbol }).changes;
        removedRows.cashIntraday = deleteCashIntradayBySymbol.run({ symbol }).changes;
        removedRows.signalHistory = deleteSignalHistoryBySymbol.run({ symbol }).changes;
        removedRows.pins = deleteWatchlistPinStmt.run({ symbol }).changes;
        removedRows.mappings = deleteMappingBySymbol.run({ symbol }).changes;
        removedRows.allowlist = deleteAllowlistBySymbol.run({ symbol }).changes;
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return { deleted: true, symbol, displayName: existing.display_name, instrumentKey, removedRows };
    },
    listBreadthUniverse() {
      return listBreadthUniverseStmt.all().map((row) => {
        let level = null;
        if (row.level_json) {
          try { level = JSON.parse(row.level_json); } catch { level = null; }
        }
        const quoteLast = fromPaise(row.last_price_paise);
        const quotePrev = fromPaise(row.close_price_paise);
        const histPrev = Array.isArray(level?.recentCloses) && level.recentCloses.length >= 2
          ? level.recentCloses[level.recentCloses.length - 2]
          : null;
        return {
          symbol: row.symbol,
          displayName: row.display_name,
          sector: row.sector,
          industry: row.industry,
          businessTheme: row.business_theme,
          businessSpecialization: row.business_specialization,
          segment: row.segment,
          instrumentKey: row.instrument_key ?? null,
          ...(row.exchange_token ? { exchangeToken: row.exchange_token } : {}),
          lastPrice: quoteLast ?? level?.previousClose ?? null,
          previousClose: quotePrev ?? histPrev ?? level?.fiveSessionBase ?? null,
          fiveSessionBase: level?.fiveSessionBase ?? null,
          signal: row.signal ?? null,
          rankScore: row.rank_score ?? null
        };
      });
    },
    listMappedUniverse() {
      return listMappedUniverseStmt.all();
    },
    listDailyCandleSeriesSince(fromDate) {
      const series = new Map();
      for (const row of listDailyCandlesSinceStmt.all({ fromDate })) {
        const list = series.get(row.instrument_key) ?? [];
        list.push({
          timestamp: row.trading_date,
          open: fromPaise(row.open_paise),
          high: fromPaise(row.high_paise),
          low: fromPaise(row.low_paise),
          close: fromPaise(row.close_paise),
          volume: row.volume
        });
        series.set(row.instrument_key, list);
      }
      return series;
    },
    listDailyCandlesForKeys(instrumentKeys = [], fromDate = null) {
      const keys = [...new Set((instrumentKeys ?? []).filter(Boolean))];
      const series = new Map();
      if (!keys.length) return series;
      const sinceDate = fromDate ?? new Date(Date.now() - 120 * 86_400_000).toISOString().slice(0, 10);
      db.exec('BEGIN');
      try {
        db.exec('CREATE TEMP TABLE IF NOT EXISTS _candle_lookup_keys (instrument_key TEXT PRIMARY KEY) WITHOUT ROWID; DELETE FROM _candle_lookup_keys;');
        const stageKey = db.prepare('INSERT OR IGNORE INTO _candle_lookup_keys (instrument_key) VALUES (:instrumentKey)');
        for (const instrumentKey of keys) stageKey.run({ instrumentKey });
        const rows = db.prepare(`
          SELECT dc.instrument_key, dc.trading_date, dc.open_paise, dc.high_paise, dc.low_paise, dc.close_paise, dc.volume
          FROM daily_candle dc
          JOIN _candle_lookup_keys k ON k.instrument_key = dc.instrument_key
          WHERE dc.trading_date >= :sinceDate
          ORDER BY dc.instrument_key, dc.trading_date ASC
        `).all({ sinceDate });
        for (const row of rows) {
          let list = series.get(row.instrument_key);
          if (!list) {
            list = [];
            series.set(row.instrument_key, list);
          }
          list.push({
            timestamp: row.trading_date,
            open: fromPaise(row.open_paise),
            high: fromPaise(row.high_paise),
            low: fromPaise(row.low_paise),
            close: fromPaise(row.close_paise),
            volume: row.volume
          });
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return series;
    },
    latestIntradayOpensMap(nowMs = Date.now()) {
      const ist = istDetails(nowMs);
      if (!ist.isLiveSession) return new Map();
      const dayStartMs = Date.parse(`${ist.istDate}T09:15:00+05:30`);
      const map = new Map();
      if (!Number.isFinite(dayStartMs)) return map;
      for (const row of listTodayOpeningCandlesStmt.all({ dayStartMs })) {
        if (!map.has(row.instrument_key)) {
          map.set(row.instrument_key, { tradingDate: ist.istDate, open: fromPaise(row.open_paise), bucketStartMs: row.bucket_start_ms });
        }
      }
      return map;
    },
    syncSignalHistoryDayCloses() {
      return syncSignalHistoryDayClosesStmt.run().changes;
    },
    latestQuotesMap() {
      const map = new Map();
      for (const row of listAllQuotesStmt.all()) {
        map.set(row.instrument_key, {
          lastPrice: fromPaise(row.last_price_paise),
          closePrice: fromPaise(row.close_price_paise),
          receivedAt: row.received_at_ms
        });
      }
      return map;
    },
    saveSignalHistory(rows) {
      if (!rows?.length) return 0;
      db.exec('BEGIN');
      try {
        for (const row of rows) {
          upsertSignalHistoryStmt.run({
            strategy: row.strategy,
            sessionDate: row.sessionDate,
            symbol: row.symbol,
            displayName: row.displayName ?? row.symbol,
            instrumentKey: row.instrumentKey ?? null,
            signal: row.signal,
            direction: row.direction ?? 'BULL',
            confidence: row.confidence ?? null,
            score: row.score ?? null,
            rankScore: row.rankScore ?? null,
            entryPricePaise: toPaise(row.entryPrice),
            dayClosePaise: toPaise(row.dayClose ?? null),
            snapshotAt: row.snapshotAt ?? Date.now()
          });
        }
        syncSignalHistoryDayClosesStmt.run();
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return rows.length;
    },
    snapshotCurrentSignals(kind = 'all', { nowMs = Date.now() } = {}) {
      const records = [];
      const fallbackDate = istDetails(nowMs).sessionDate;
      if (kind === 'all' || kind === 'cash') {
        let nowCount = 0;
        let buildingCount = 0;
        const cashStrategyMap = {
          'Swing — Base Breakout': 'CASH_SWING_CONSOLIDATION',
          'BTST — Strong Close': 'CASH_BTST_BREAKOUT',
          'Pullback Buy — EMA Dip & Retest': 'CASH_EMA_PULLBACK',
          'BTST — Momentum Breakout': 'CASH_BTST_BREAKOUT',
          'Swing — Consolidation Breakout': 'CASH_SWING_CONSOLIDATION',
          'Ride the Trend — EMA Pullback': 'CASH_EMA_PULLBACK',
          'Breakout Retest': 'CASH_BREAKOUT_RETEST'
        };
        for (const row of listCashSignals.all({ limit: 60 })) {
          const mappedStrategy = cashStrategyMap[row.signal] ?? null;
          if (!mappedStrategy && row.signal !== 'Momentum now' && row.signal !== 'Momentum building') continue;
          if (row.signal === 'Momentum now') {
            if (nowCount >= 20) continue;
            nowCount += 1;
          } else if (row.signal === 'Momentum building') {
            if (buildingCount >= 20) continue;
            buildingCount += 1;
          }
          const entryPrice = fromPaise(row.close_paise);
          if (!entryPrice) continue;
          const strategy = mappedStrategy ?? (row.signal === 'Momentum now' ? 'CASH_MOMENTUM_NOW' : 'CASH_MOMENTUM_BUILDING');
          const sessionDate = row.scanned_at_ms ? istDetails(row.scanned_at_ms).sessionDate : fallbackDate;
          records.push({
            strategy,
            sessionDate,
            symbol: row.symbol,
            displayName: row.display_name,
            instrumentKey: row.instrument_key,
            signal: row.signal,
            direction: 'BULL',
            confidence: row.confidence,
            score: row.score,
            rankScore: row.rank_score ?? row.score,
            entryPrice,
            snapshotAt: row.scanned_at_ms ?? nowMs
          });
        }
      }
      if (kind === 'all' || kind === 'fno') {
        for (const row of listAllFnoSignalsForSnapshot.all()) {
          const entryPrice = fromPaise(row.spot_paise);
          if (!entryPrice) continue;
          const sessionDate = row.scanned_at_ms ? istDetails(row.scanned_at_ms).sessionDate : fallbackDate;
          records.push({
            strategy: 'FNO_COMBINED',
            sessionDate,
            symbol: row.symbol,
            displayName: row.display_name,
            instrumentKey: row.instrument_key,
            signal: row.signal,
            direction: String(row.signal).startsWith('Bearish') ? 'BEAR' : 'BULL',
            confidence: row.confidence,
            score: row.score,
            rankScore: row.rank_score ?? Math.abs(row.score ?? 0),
            entryPrice,
            snapshotAt: row.scanned_at_ms ?? nowMs
          });
        }
        for (const row of listAllBtstForSnapshot.all()) {
          const entryPrice = fromPaise(row.spot_paise);
          if (!entryPrice) continue;
          const sessionDate = row.scanned_at_ms ? istDetails(row.scanned_at_ms).sessionDate : fallbackDate;
          records.push({
            strategy: 'FNO_BTST',
            sessionDate,
            symbol: row.symbol,
            displayName: row.display_name,
            instrumentKey: row.instrument_key,
            signal: row.signal,
            direction: String(row.signal).startsWith('PUT') ? 'BEAR' : 'BULL',
            confidence: row.confidence,
            score: row.checks,
            rankScore: row.rank_score ?? row.checks,
            entryPrice,
            snapshotAt: row.scanned_at_ms ?? nowMs
          });
        }
      }
      const saved = this.saveSignalHistory(records);
      return { sessionDate: fallbackDate, saved };
    },
    clearSignalHistory() {
      const info = clearSignalHistoryStmt.run();
      return { deleted: Number(info?.changes ?? 0) };
    },
    signalHistory({ strategy = 'all', limit = 200 } = {}) {
      syncSignalHistoryDayClosesStmt.run();
      return listSignalHistoryStmt.all({ strategy, limit }).map((row) => ({
        strategy: row.strategy,
        sessionDate: row.session_date,
        symbol: row.symbol,
        displayName: row.display_name,
        instrumentKey: row.instrument_key,
        signal: row.signal,
        direction: row.direction,
        confidence: row.confidence,
        score: row.score,
        rankScore: row.rank_score,
        entryPrice: fromPaise(row.entry_price_paise),
        dayClose: fromPaise(row.day_close_paise),
        snapshotAt: row.snapshot_at_ms
      }));
    },
    signalHistoryRanked({ strategy = 'all', maxDays = 45 } = {}) {
      syncSignalHistoryDayClosesStmt.run();
      return listSignalHistoryRankedStmt.all({ strategy, maxDays }).map((row) => ({
        strategy: row.strategy,
        sessionDate: row.session_date,
        symbol: row.symbol,
        displayName: row.display_name,
        instrumentKey: row.instrument_key,
        signal: row.signal,
        direction: row.direction,
        confidence: row.confidence,
        score: row.score,
        rankScore: row.rank_score,
        entryPrice: fromPaise(row.entry_price_paise),
        dayClose: fromPaise(row.day_close_paise),
        snapshotAt: row.snapshot_at_ms,
        dayRank: row.day_rank,
        dayTotal: row.day_total
      }));
    },
    listPinnedWatchlist() {
      return listWatchlistPinsStmt.all().map((row) => ({
        symbol: row.symbol,
        displayName: row.display_name,
        segment: row.segment,
        businessTheme: row.business_theme,
        businessSpecialization: row.business_specialization,
        instrumentKey: row.instrument_key ?? null,
        lastPrice: fromPaise(row.last_price_paise),
        previousClose: fromPaise(row.close_price_paise),
        receivedAt: row.received_at_ms ?? null,
        cashSignal: row.cash_signal ?? null,
        cashScore: row.cash_score ?? null,
        fnoSignal: row.fno_signal ?? null,
        fnoConfidence: row.fno_confidence ?? null,
        btstSignal: row.btst_signal ?? null,
        note: row.note,
        pinnedAt: row.pinned_at_ms
      }));
    },
    listPinnedSymbols() {
      return listWatchlistPinsStmt.all().map((row) => row.symbol);
    },
    pinSymbol(symbolInput, note = '') {
      const symbol = String(symbolInput ?? '').trim().toUpperCase();
      if (!symbol) throw Object.assign(new Error('symbol is required.'), { statusCode: 400, code: 'LOCAL400' });
      const existing = findAllowlistedCashUniverseBySymbol.get({ symbol });
      if (!existing) throw Object.assign(new Error(`${symbol} was not found in the universe.`), { statusCode: 404, code: 'LOCAL404' });
      putWatchlistPinStmt.run({ symbol, note: String(note ?? '').trim(), pinnedAt: Date.now() });
      const items = this.listPinnedWatchlist();
      return { pinned: true, symbol, pins: items.map((item) => item.symbol), items };
    },
    unpinSymbol(symbolInput) {
      const symbol = String(symbolInput ?? '').trim().toUpperCase();
      if (!symbol) throw Object.assign(new Error('symbol is required.'), { statusCode: 400, code: 'LOCAL400' });
      deleteWatchlistPinStmt.run({ symbol });
      const items = this.listPinnedWatchlist();
      return { pinned: false, symbol, pins: items.map((item) => item.symbol), items };
    },
    close() { db.close(); }
  };
}
