-- AI Usage Monitor schema v1. All *_at / ts columns are UTC epoch seconds (REAL).
-- Unknown values are NULL; CHECK constraints reject negative counters.

CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    session_key        TEXT PRIMARY KEY,
    provider           TEXT NOT NULL CHECK (provider IN ('codex', 'claude')),
    root_session_key   TEXT,
    parent_session_key TEXT,
    forked_from        TEXT,
    project_path       TEXT,
    project_name       TEXT,
    originator         TEXT,
    client_version     TEXT,
    is_subagent        INTEGER NOT NULL DEFAULT 0,
    agent_role         TEXT,
    coverage           TEXT NOT NULL DEFAULT 'local',
    started_at         REAL,
    last_event_at      REAL
);
CREATE INDEX IF NOT EXISTS ix_sessions_provider_last ON sessions (provider, last_event_at);
CREATE INDEX IF NOT EXISTS ix_sessions_parent ON sessions (parent_session_key);
CREATE INDEX IF NOT EXISTS ix_sessions_project ON sessions (project_name);

CREATE TABLE IF NOT EXISTS turns (
    turn_key      TEXT PRIMARY KEY,
    provider      TEXT NOT NULL,
    session_key   TEXT NOT NULL,
    started_at    REAL,
    ended_at      REAL,
    duration_ms   INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
    ttft_ms       INTEGER CHECK (ttft_ms IS NULL OR ttft_ms >= 0),
    status        TEXT,
    model         TEXT,
    effort        TEXT,
    timing_source TEXT,
    task_category TEXT
);
CREATE INDEX IF NOT EXISTS ix_turns_session ON turns (session_key);
CREATE INDEX IF NOT EXISTS ix_turns_ended ON turns (ended_at);

CREATE TABLE IF NOT EXISTS requests (
    request_key       TEXT PRIMARY KEY,
    provider          TEXT NOT NULL,
    identity          TEXT NOT NULL,
    source_request_id TEXT,
    session_key       TEXT NOT NULL,
    turn_key          TEXT,
    attempt           INTEGER,
    model             TEXT,
    effort            TEXT,
    speed             TEXT,
    started_at        REAL,
    first_output_at   REAL,
    ended_at          REAL,
    ttft_ms           INTEGER CHECK (ttft_ms IS NULL OR ttft_ms >= 0),
    duration_ms       INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
    generation_ms     INTEGER CHECK (generation_ms IS NULL OR generation_ms > 0),
    success           INTEGER,
    streaming         INTEGER,
    includes_retries  INTEGER,
    timing_scope      TEXT,
    timing_quality    TEXT NOT NULL DEFAULT 'Unavailable',
    status            TEXT
);
CREATE INDEX IF NOT EXISTS ix_requests_source_id ON requests (source_request_id);
CREATE INDEX IF NOT EXISTS ix_requests_session ON requests (session_key);
CREATE INDEX IF NOT EXISTS ix_requests_turn ON requests (turn_key);

CREATE TABLE IF NOT EXISTS token_usage (
    id               INTEGER PRIMARY KEY,
    fact_key         TEXT NOT NULL UNIQUE,
    provider         TEXT NOT NULL,
    request_key      TEXT,
    session_key      TEXT NOT NULL,
    turn_key         TEXT,
    ts               REAL NOT NULL,
    model            TEXT,
    effort           TEXT,
    speed            TEXT,
    input_tokens     INTEGER CHECK (input_tokens IS NULL OR input_tokens >= 0),
    fresh_input      INTEGER CHECK (fresh_input IS NULL OR fresh_input >= 0),
    cache_read       INTEGER CHECK (cache_read IS NULL OR cache_read >= 0),
    cache_write      INTEGER CHECK (cache_write IS NULL OR cache_write >= 0),
    output_tokens    INTEGER CHECK (output_tokens IS NULL OR output_tokens >= 0),
    reasoning_tokens INTEGER CHECK (reasoning_tokens IS NULL OR reasoning_tokens >= 0),
    processed_input  INTEGER CHECK (processed_input IS NULL OR processed_input >= 0),
    processed_total  INTEGER CHECK (processed_total IS NULL OR processed_total >= 0),
    token_quality    TEXT NOT NULL CHECK (token_quality IN ('Measured', 'Estimated', 'Partial', 'Unavailable')),
    finality         TEXT NOT NULL,
    status           TEXT NOT NULL CHECK (status IN ('active', 'shadow', 'superseded', 'pending', 'excluded')),
    source_kind      TEXT NOT NULL,
    revision_rank    TEXT NOT NULL,
    revision         INTEGER NOT NULL DEFAULT 0,
    note             TEXT,
    updated_at       REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_usage_status_ts ON token_usage (status, ts);
CREATE INDEX IF NOT EXISTS ix_usage_provider_ts ON token_usage (provider, ts);
CREATE INDEX IF NOT EXISTS ix_usage_session ON token_usage (session_key);
CREATE INDEX IF NOT EXISTS ix_usage_turn ON token_usage (turn_key);
CREATE INDEX IF NOT EXISTS ix_usage_model ON token_usage (model);
CREATE INDEX IF NOT EXISTS ix_usage_request ON token_usage (request_key);

-- Source records (allowlisted metadata only; never raw payloads).
CREATE TABLE IF NOT EXISTS source_events (
    id              INTEGER PRIMARY KEY,
    file_id         INTEGER NOT NULL,
    byte_offset     INTEGER NOT NULL,
    line_no         INTEGER NOT NULL,
    provider        TEXT NOT NULL,
    source_type     TEXT NOT NULL,
    event_ts        REAL,
    dedup_key       TEXT NOT NULL,
    adapter_version TEXT NOT NULL,
    UNIQUE (file_id, byte_offset)
);
CREATE INDEX IF NOT EXISTS ix_source_events_key ON source_events (dedup_key);

CREATE TABLE IF NOT EXISTS request_sources (
    fact_key        TEXT NOT NULL,
    source_event_id INTEGER NOT NULL,
    method          TEXT NOT NULL,
    accepted        INTEGER NOT NULL,
    reason          TEXT,
    PRIMARY KEY (fact_key, source_event_id)
);

CREATE TABLE IF NOT EXISTS tps_measurements (
    id              INTEGER PRIMARY KEY,
    scope           TEXT NOT NULL CHECK (scope IN ('turn', 'request')),
    subject_key     TEXT NOT NULL,
    provider        TEXT NOT NULL,
    session_key     TEXT,
    metric          TEXT NOT NULL CHECK (metric IN ('end_to_end', 'request', 'generation')),
    method          TEXT NOT NULL,
    output_tokens   INTEGER,
    seconds         REAL,
    tps             REAL,
    ttft_ms         INTEGER,
    quality         TEXT NOT NULL,
    reason          TEXT,
    formula_version INTEGER NOT NULL,
    model           TEXT,
    model_mixed     INTEGER NOT NULL DEFAULT 0,
    effort          TEXT,
    speed           TEXT,
    task_category   TEXT,
    request_count   INTEGER,
    ts              REAL,
    UNIQUE (scope, subject_key, metric)
);
CREATE INDEX IF NOT EXISTS ix_tps_metric_ts ON tps_measurements (metric, ts);

CREATE TABLE IF NOT EXISTS rate_limit_snapshots (
    id             INTEGER PRIMARY KEY,
    provider       TEXT NOT NULL,
    limit_id       TEXT NOT NULL,
    scope          TEXT NOT NULL,
    window_minutes INTEGER,
    used_percent   REAL,
    resets_at      REAL,
    status         TEXT,
    plan_type      TEXT,
    observed_at    REAL NOT NULL,
    source         TEXT NOT NULL,
    UNIQUE (provider, limit_id, scope, window_minutes, observed_at)
);

CREATE TABLE IF NOT EXISTS rate_limit_current (
    provider         TEXT NOT NULL,
    limit_id         TEXT NOT NULL,
    scope            TEXT NOT NULL,
    window_minutes   INTEGER NOT NULL DEFAULT -1,
    used_percent     REAL,
    resets_at        REAL,
    status           TEXT,
    plan_type        TEXT,
    observed_at      REAL NOT NULL,
    source           TEXT NOT NULL,
    PRIMARY KEY (provider, limit_id, scope, window_minutes)
);

CREATE TABLE IF NOT EXISTS file_checkpoints (
    id            INTEGER PRIMARY KEY,
    path          TEXT NOT NULL UNIQUE,
    provider      TEXT NOT NULL,
    identity      TEXT,
    head_sig      TEXT,
    generation    INTEGER NOT NULL DEFAULT 0,
    byte_offset   INTEGER NOT NULL DEFAULT 0,
    line_no       INTEGER NOT NULL DEFAULT 0,
    size          INTEGER,
    mtime_ns      INTEGER,
    adapter_state TEXT,
    last_event_at REAL,
    scanned_at    REAL,
    status        TEXT NOT NULL DEFAULT 'pending'
);

CREATE TABLE IF NOT EXISTS collector_errors (
    id          INTEGER PRIMARY KEY,
    source      TEXT NOT NULL,
    category    TEXT NOT NULL,
    location    TEXT NOT NULL,
    count       INTEGER NOT NULL DEFAULT 1,
    first_at    REAL NOT NULL,
    last_at     REAL NOT NULL,
    UNIQUE (source, category, location)
);

CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS price_catalog (
    id             INTEGER PRIMARY KEY,
    provider       TEXT NOT NULL,
    model          TEXT NOT NULL,
    input_rate     REAL,
    output_rate    REAL,
    cache_read_rate  REAL,
    cache_write_rate REAL,
    currency       TEXT NOT NULL,
    unit           TEXT NOT NULL,
    effective_date TEXT NOT NULL,
    source         TEXT NOT NULL
);

-- Active speed tests started by the user (or the opt-in daily schedule). Metrics only, never text.
CREATE TABLE IF NOT EXISTS speed_tests (
    run_id             TEXT PRIMARY KEY,
    provider           TEXT NOT NULL,
    model              TEXT,
    effort             TEXT,
    trigger            TEXT NOT NULL,
    client             TEXT,
    started_at         REAL NOT NULL,
    status             TEXT NOT NULL,
    error_category     TEXT,
    error_message      TEXT,
    retries            INTEGER,
    ttft_ms            INTEGER,
    answer_ttft_ms     INTEGER,
    stream_ms          INTEGER,
    generation_ms      INTEGER,
    total_ms           INTEGER,
    input_tokens       INTEGER,
    cached_input_tokens INTEGER,
    output_tokens      INTEGER,
    reasoning_tokens   INTEGER,
    answer_tokens      INTEGER,
    stream_tps         REAL,
    generation_tps     REAL,
    end_to_end_tps     REAL,
    stream_quality     TEXT,
    generation_quality TEXT
);
CREATE INDEX IF NOT EXISTS ix_speed_tests_started ON speed_tests (started_at);

CREATE TABLE IF NOT EXISTS notification_state (
    rule_key         TEXT PRIMARY KEY,
    state            TEXT NOT NULL,
    last_notified_at REAL,
    last_value       REAL
);
