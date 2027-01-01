/**
 * The tables of the usage index. Bump `USAGE_INDEX_FORMAT_VERSION` with any change of the tables
 * or of the parser state that they keep, so the index rebuilds from the native history.
 */
export const USAGE_INDEX_FORMAT_VERSION = 11;

/** The lookup indexes of units. A read that fills an empty unit table builds them after it. */
export const USAGE_INDEX_UNIT_INDEXES = `
CREATE INDEX IF NOT EXISTS unit_by_key ON unit (unit_key);
CREATE INDEX IF NOT EXISTS unit_by_time ON unit (occurred_at_ms);
`;

export const USAGE_INDEX_DROP_UNIT_INDEXES = `
DROP INDEX IF EXISTS unit_by_key;
DROP INDEX IF EXISTS unit_by_time;
`;

export const USAGE_INDEX_SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
-- The JSON text of the last downloaded rate catalog.
CREATE TABLE IF NOT EXISTS rate_catalog (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  fetched_at_ms INTEGER NOT NULL,
  etag TEXT,
  document TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS source (
  id INTEGER PRIMARY KEY,
  runtime TEXT NOT NULL,
  usage_source_id TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  size INTEGER NOT NULL,
  modified_at_ms REAL NOT NULL,
  file_id TEXT NOT NULL,
  resume_offset INTEGER,
  resume_digest TEXT,
  parser_state TEXT,
  issue_code TEXT,
  issue_first_ms INTEGER,
  issue_last_ms INTEGER
);
CREATE TABLE IF NOT EXISTS name (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  UNIQUE (kind, value)
);
CREATE TABLE IF NOT EXISTS unit (
  source_id INTEGER NOT NULL,
  unit_key INTEGER NOT NULL,
  runtime TEXT NOT NULL,
  usage_source_id TEXT NOT NULL,
  occurred_at_ms INTEGER NOT NULL,
  session_id INTEGER NOT NULL,
  provider_id INTEGER NOT NULL,
  model_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  tier_id INTEGER NOT NULL,
  input INTEGER,
  cache_read INTEGER,
  cache_write_5m INTEGER,
  cache_write_1h INTEGER,
  output INTEGER,
  -- A database source holds the fork copies of a request, one for each session.
  PRIMARY KEY (source_id, unit_key, session_id)
) WITHOUT ROWID;
${USAGE_INDEX_UNIT_INDEXES}
CREATE TABLE IF NOT EXISTS day (
  local_date TEXT NOT NULL,
  runtime TEXT NOT NULL,
  usage_source_id TEXT NOT NULL,
  session_id INTEGER NOT NULL,
  provider_id INTEGER NOT NULL,
  model_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  input INTEGER NOT NULL,
  cache_read INTEGER NOT NULL,
  cache_write INTEGER NOT NULL,
  output INTEGER NOT NULL,
  unmeasured INTEGER NOT NULL,
  unpriced_tokens INTEGER NOT NULL,
  cost_usd REAL NOT NULL,
  PRIMARY KEY (local_date, runtime, usage_source_id, session_id, provider_id, model_id, project_id)
) WITHOUT ROWID;
`;

export const USAGE_INDEX_DROP_TABLES = `
DROP TABLE IF EXISTS day;
DROP TABLE IF EXISTS unit;
DROP TABLE IF EXISTS name;
DROP TABLE IF EXISTS source;
DROP TABLE IF EXISTS meta;
DROP TABLE IF EXISTS rate_catalog;
`;

export const USAGE_INDEX_TEMP_TABLES = `
CREATE TEMP TABLE IF NOT EXISTS touched (unit_key INTEGER PRIMARY KEY);
CREATE TEMP TABLE IF NOT EXISTS target (start_ms INTEGER PRIMARY KEY, end_ms INTEGER NOT NULL, local_date TEXT NOT NULL);
CREATE TEMP TABLE IF NOT EXISTS copied (unit_key INTEGER PRIMARY KEY);
CREATE TEMP TABLE IF NOT EXISTS merged (
  occurred_at_ms INTEGER NOT NULL, runtime TEXT NOT NULL, usage_source_id TEXT NOT NULL, session_id INTEGER NOT NULL,
  provider_id INTEGER NOT NULL, model_id INTEGER NOT NULL, project_id INTEGER NOT NULL, tier_id INTEGER NOT NULL, copy INTEGER NOT NULL,
  input INTEGER, cache_read INTEGER, cache_write_5m INTEGER, cache_write_1h INTEGER, output INTEGER
);
CREATE INDEX IF NOT EXISTS temp.merged_by_time ON merged (occurred_at_ms);
CREATE TEMP TABLE IF NOT EXISTS price (
  provider_id INTEGER NOT NULL, model_id INTEGER NOT NULL, tier_id INTEGER NOT NULL, min_prompt INTEGER NOT NULL,
  -- 1 for the rates of a listed prefix, which only Antigravity requests take.
  variant INTEGER NOT NULL,
  input REAL NOT NULL, cache_read REAL NOT NULL, cache_write_5m REAL NOT NULL, cache_write_1h REAL NOT NULL, output REAL NOT NULL,
  PRIMARY KEY (provider_id, model_id, tier_id, min_prompt)
) WITHOUT ROWID;
CREATE TEMP TABLE IF NOT EXISTS project_group (project_id INTEGER PRIMARY KEY, group_key TEXT NOT NULL);
CREATE TEMP TABLE IF NOT EXISTS report_period (idx INTEGER PRIMARY KEY, start TEXT NOT NULL, end TEXT NOT NULL);
`;

/** The requests with more than one copy, for a rollup of all dates. */
export const USAGE_INDEX_ALL_COPIED_SQL = `
INSERT INTO copied (unit_key)
SELECT unit_key FROM unit INDEXED BY unit_by_key GROUP BY unit_key HAVING COUNT(*) > 1
`;

/** The requests of the target dates with more than one copy. */
export const USAGE_INDEX_TARGET_COPIED_SQL = `
INSERT OR IGNORE INTO copied (unit_key)
SELECT u.unit_key FROM target t
CROSS JOIN unit u INDEXED BY unit_by_time
  ON u.occurred_at_ms >= t.start_ms AND u.occurred_at_ms < t.end_ms
WHERE (SELECT COUNT(*) FROM unit c INDEXED BY unit_by_key WHERE c.unit_key = u.unit_key) > 1
`;

/**
 * Merges the copies of each `copied` request. Copies share a unit key. Tokens count once, with the
 * maximum of each field, at copy 1: the copy whose source path sorts first. Few requests have
 * copies, so only these pay for the sort.
 */
export const USAGE_INDEX_MERGE_SQL = `
INSERT INTO merged
SELECT u.occurred_at_ms, u.runtime, u.usage_source_id, u.session_id, u.provider_id, u.model_id, u.project_id, u.tier_id,
  ROW_NUMBER() OVER (PARTITION BY u.unit_key ORDER BY s.path, u.source_id),
  MAX(u.input) OVER w, MAX(u.cache_read) OVER w, MAX(u.cache_write_5m) OVER w,
  MAX(u.cache_write_1h) OVER w, MAX(u.output) OVER w
FROM copied k CROSS JOIN unit u INDEXED BY unit_by_key ON u.unit_key = k.unit_key
JOIN source s ON s.id = u.source_id
WINDOW w AS (PARTITION BY u.unit_key)
`;

/**
 * Recomputes the rollup of the target dates, from the requests with one copy and the `merged`
 * copies of the others. Every copy counts as activity of its own session.
 */
export const USAGE_INDEX_ROLLUP_SQL = `
INSERT INTO day (local_date, runtime, usage_source_id, session_id, provider_id, model_id, project_id,
  input, cache_read, cache_write, output, unmeasured, unpriced_tokens, cost_usd)
WITH copies AS (
  SELECT t.local_date, u.runtime, u.usage_source_id, u.session_id, u.provider_id, u.model_id, u.project_id, u.tier_id,
    1 AS copy, u.input, u.cache_read, u.cache_write_5m, u.cache_write_1h, u.output
  FROM target t
  CROSS JOIN unit u INDEXED BY unit_by_time
    ON u.occurred_at_ms >= t.start_ms AND u.occurred_at_ms < t.end_ms
  WHERE u.unit_key NOT IN (SELECT unit_key FROM copied)
  UNION ALL
  SELECT t.local_date, m.runtime, m.usage_source_id, m.session_id, m.provider_id, m.model_id, m.project_id, m.tier_id,
    m.copy, m.input, m.cache_read, m.cache_write_5m, m.cache_write_1h, m.output
  FROM target t
  CROSS JOIN merged m INDEXED BY merged_by_time
    ON m.occurred_at_ms >= t.start_ms AND m.occurred_at_ms < t.end_ms
),
sized AS (
  SELECT *, input + cache_read + cache_write_5m + cache_write_1h AS prompt,
    input IS NOT NULL AND cache_read IS NOT NULL AND cache_write_5m IS NOT NULL
      AND cache_write_1h IS NOT NULL AND output IS NOT NULL AS measured
  FROM copies
),
counted AS (
  SELECT c.*, c.copy = 1 AND c.measured AS tokens, c.copy = 1 AND NOT c.measured AS unmeasured,
    c.copy = 1 AND c.measured AND p.provider_id IS NOT NULL AS priced,
    p.input AS r_input, p.cache_read AS r_cache_read, p.cache_write_5m AS r_cache_write_5m,
    p.cache_write_1h AS r_cache_write_1h, p.output AS r_output
  FROM sized c
  -- The rate step of the largest prompt size below the prompt of the request. The join does not
  -- test if the request is measured: SQLite before 3.50 then drops the count of the unmeasured requests.
  LEFT JOIN price p ON c.copy = 1
    AND p.provider_id = c.provider_id AND p.model_id = c.model_id AND p.tier_id = c.tier_id
    AND (p.variant = 0 OR c.runtime = 'antigravity')
    AND p.min_prompt = (SELECT MAX(q.min_prompt) FROM price q
      WHERE q.provider_id = c.provider_id AND q.model_id = c.model_id AND q.tier_id = c.tier_id
        AND (q.min_prompt = 0 OR c.prompt > q.min_prompt))
)
SELECT local_date, runtime, usage_source_id, session_id, provider_id, model_id, project_id,
  SUM(CASE WHEN tokens THEN input ELSE 0 END),
  SUM(CASE WHEN tokens THEN cache_read ELSE 0 END),
  SUM(CASE WHEN tokens THEN cache_write_5m + cache_write_1h ELSE 0 END),
  SUM(CASE WHEN tokens THEN output ELSE 0 END),
  SUM(unmeasured),
  SUM(CASE WHEN tokens AND NOT priced THEN prompt + output ELSE 0 END),
  TOTAL(CASE WHEN priced THEN (input * r_input + cache_read * r_cache_read
    + cache_write_5m * r_cache_write_5m + cache_write_1h * r_cache_write_1h
    + output * r_output) / 1000000.0 ELSE 0 END)
FROM counted
GROUP BY local_date, runtime, usage_source_id, session_id, provider_id, model_id, project_id
`;
