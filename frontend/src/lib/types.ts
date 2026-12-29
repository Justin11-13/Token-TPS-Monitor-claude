export type ProviderId = "codex" | "claude";
export type ProviderFilter = "all" | ProviderId;
export type Quality = "Measured" | "Estimated" | "Partial" | "Unavailable";

export type TokenField =
  | "processed_total"
  | "processed_input"
  | "input"
  | "fresh_input"
  | "cache_read"
  | "cache_write"
  | "output"
  | "reasoning";

export interface TokenAgg {
  facts: number;
  requests: number;
  processed_total: number | null;
  processed_input: number | null;
  input: number | null;
  fresh_input: number | null;
  cache_read: number | null;
  cache_write: number | null;
  output: number | null;
  reasoning: number | null;
  missing: Partial<Record<TokenField, number>>;
  cache_hit_rate: number | null;
}

export interface Pending {
  facts: number;
  output: number | null;
  processed_total: number | null;
}

export interface Period {
  start: string;
  end: string;
  all: TokenAgg;
  codex: TokenAgg;
  claude: TokenAgg;
  pending: Pending;
}

export interface TpsGroup {
  provider: ProviderId;
  method: string;
  label: string;
  samples: number;
  excluded: number;
  quality: Partial<Record<Quality, number>>;
  median: number | null;
  avg: number | null;
  p90: number | null;
  weighted: number | null;
  ttft_median_ms: number | null;
}

export interface SeriesBucket {
  label: string;
  start: string;
  end: string;
  groups: Record<string, TokenAgg>;
  total: TokenAgg;
}

export interface Series {
  granularity: "hour" | "day" | "week" | "month";
  timezone: string;
  group: "provider" | "model";
  range: { first: string; last: string; start: string; end: string };
  keys: string[];
  buckets: SeriesBucket[];
  totals: Record<string, TokenAgg>;
  total: TokenAgg;
}

export interface ModelUsage {
  provider: ProviderId;
  model: string | null;
  last_seen: string | null;
  tokens: TokenAgg;
}

export interface QuotaItem {
  forecast?: {start:string; initial_remaining:number;tokens:TokenAgg|null;capacity:number|null;
    historical:number|null;samples:number;basis:string;remaining:number|null;seconds:number|null;
    until_reset:boolean;pace_seconds:number;points:number;fresh:boolean}|null;
  provider: ProviderId;
  limit_id: string;
  scope: string;
  plan_type: string | null;
  window_minutes: number | null;
  window_label: string | null;
  used_percent: number | null;
  remaining_percent: number | null;
  resets_at: string | null;
  observed_at: string;
  status: string | null;
  state: "Official/Observed" | "Stale" | "Unavailable";
  stale_reason: string | null;
  issues: string[];
  source: string;
  history: { observed_at: string; used_percent: number | null }[];
}

export interface Quotas {
  now: string;
  freshness_minutes: number;
  providers: Record<ProviderId, QuotaItem[]>;
  notes: Record<ProviderId, string | null>;
}

export interface Overview {
  now: string;
  timezone: string;
  periods: Record<"today" | "7d" | "30d" | "month", Period>;
  tps: Record<"today" | "7d", { metric: string; groups: TpsGroup[] }>;
  trend: Series;
  today_hourly: Series;
  top_models: ModelUsage[];
  quotas: Quotas;
  collector: { state: string; paused: boolean };
}

export interface CollectorStatus {
  state: string;
  paused: boolean;
  last_scan_at: string | null;
  last_change_at: string | null;
  files_total: number;
  files_done: number;
  bytes_total: number;
  bytes_done: number;
}

export interface LiveRequest {
  ts: string;
  provider: ProviderId;
  model: string | null;
  effort: string | null;
  speed: string | null;
  output: number | null;
  processed_total: number | null;
  cache_read: number | null;
  reasoning: number | null;
  quality: Quality;
  finality: string;
  session_key: string;
  project_name: string | null;
  is_subagent: boolean;
}

export interface LiveTurn {
  turn_key: string;
  provider: ProviderId;
  model: string | null;
  model_mixed: boolean;
  effort: string | null;
  tps: number;
  quality: Quality;
  method: string;
  output: number | null;
  seconds: number | null;
  ttft_ms: number | null;
  ended_at: string | null;
  session_key: string;
}

export interface ActiveSession {
  session_key: string;
  provider: ProviderId;
  project_name: string | null;
  is_subagent: boolean;
  agent_role: string | null;
  last_event_at: string;
  last_model: string | null;
  recent_output: number | null;
  recent_requests: number;
  running_turn: {
    turn_key: string;
    started_at: string;
    elapsed_s: number;
    model: string | null;
    effort: string | null;
  } | null;
}

export interface Live {
  now: string;
  window_minutes: number;
  active_sessions: ActiveSession[];
  recent_requests: LiveRequest[];
  recent_turns: LiveTurn[];
  output_per_minute: { t: string; codex: number; claude: number }[];
  realtime_tps: { status: string; note: string };
  collector: CollectorStatus;
}

export interface BenchmarkGroup {
  provider: ProviderId;
  model: string | null;
  model_mixed: boolean;
  method: string;
  effort?: string | null;
  speed?: string | null;
  samples: number;
  excluded: Record<string, number>;
  quality: Partial<Record<Quality, number>>;
  tps: { avg: number | null; median: number | null; p90: number | null; weighted: number | null };
  ttft_ms: { avg: number | null; median: number | null; samples: number };
  avg_duration_s: number | null;
  output_tokens: number;
  output_tokens_median: number | null;
  requests: number;
  cache_hit_rate: number | null;
  low_sample: boolean;
}

export interface Benchmark {
  metric: string;
  grouping: string;
  qualities: Quality[];
  min_samples: number;
  quantile_method: string;
  groups: BenchmarkGroup[];
  availability: Record<ProviderId, Record<string, { quality: Quality; note: string }>>;
  caveat: string;
}

export interface SessionSummary {
  session_key: string;
  provider: ProviderId;
  project_name: string | null;
  originator: string | null;
  client_version: string | null;
  is_subagent: boolean;
  agent_role: string | null;
  parent_session_key: string | null;
  forked_from: string | null;
  started_at: string | null;
  last_event_at: string | null;
  models: string[];
  turns: number;
  children: number;
  pending_facts: number;
  tokens: TokenAgg;
}

export interface SessionList {
  total: number;
  page: number;
  page_size: number;
  sort: string;
  items: SessionSummary[];
}

export interface TurnDetail {
  turn_key: string;
  started_at: string | null;
  ended_at: string | null;
  duration_ms: number | null;
  ttft_ms: number | null;
  status: string | null;
  model: string | null;
  models: string[];
  effort: string | null;
  timing_source: string | null;
  tokens: TokenAgg;
  tps: {
    value: number | null;
    quality: Quality;
    reason: string | null;
    method: string | null;
    seconds: number | null;
    mixed_models: boolean;
  };
}

export interface SessionDetail {
  session: {
    session_key: string;
    provider: ProviderId;
    project_name: string | null;
    originator: string | null;
    client_version: string | null;
    is_subagent: boolean;
    agent_role: string | null;
    forked_from: string | null;
    coverage: string;
    started_at: string | null;
    last_event_at: string | null;
  };
  parent: { session_key: string; known: boolean } | null;
  tokens: TokenAgg;
  children: { session_key: string; agent_role: string | null; started_at: string | null; last_event_at: string | null; tokens: TokenAgg }[];
  by_model: { model: string | null; effort: string | null; speed: string | null; tokens: TokenAgg }[];
  turns: TurnDetail[];
  pending: { fact_key: string; ts: string; output: number | null; note: string | null }[];
}

export interface RequestRow {
  fact_key: string;
  request_key: string | null;
  ts: string;
  model: string | null;
  effort: string | null;
  speed: string | null;
  input: number | null;
  fresh_input: number | null;
  cache_read: number | null;
  cache_write: number | null;
  output: number | null;
  reasoning: number | null;
  processed_total: number | null;
  quality: Quality;
  finality: string;
  status: string;
  source_kind: string;
  note: string | null;
}

export interface Capability {
  provider: ProviderId;
  capability: string;
  status: "Supported" | "Partial" | "Unavailable" | "Unverified";
  evidence: string;
}

export interface Diagnostics {
  schema_version: number;
  adapters: { provider: ProviderId; version: string }[];
  roots: { provider: ProviderId; kind: string; path: string; exists: boolean; files: number }[];
  files: Record<string, number>;
  per_provider: Record<string, { files: number; bytes_read: number; last_event_at: string | null }>;
  client_versions: { provider: ProviderId; client_version: string; sessions: number }[];
  errors: { category: string; count: number; last_at: string | null }[];
  capabilities: Capability[];
  coverage: { surface: string; provider: ProviderId; status: "covered" | "not_covered"; note: string }[];
  storage: { data_dir: string; db_path: string; db_bytes: number | null };
  privacy: { stored: string; not_stored: string };
}

export interface SettingsValues {
  display_timezone: string;
  quota_freshness_minutes: number;
  benchmark_min_samples: number;
  live_window_minutes: number;
  quota_alert_threshold_percent: number;
  quota_alerts_enabled: boolean;
  speedtest_daily_enabled: boolean;
  speedtest_daily_time: string;
  speedtest_daily_codex: boolean;
  speedtest_daily_claude: boolean;
  speedtest_codex_model: string;
  speedtest_claude_model: string;
  update_check_enabled: boolean;
}

export interface UpdateStatus {
  enabled: boolean;
  /** The running version. */
  current: string;
  latest: string | null;
  update_available: boolean;
  url: string | null;
  checked_at: string | null;
  /** Why the last check gave no answer. An earlier answer is kept. */
  error: "not_published" | "rate_limited" | "unreachable" | "unreadable" | null;
}

export interface SettingsResponse {
  values: SettingsValues;
  roots: { provider: ProviderId; kind: string; path: string; exists: boolean; env_var: string | null }[];
  data_dir: string;
  telemetry: { enabled: boolean; state: string };
}

export interface Health {
  status: string;
  app: string;
  version: string;
  instance_id: string;
  started_at: string;
  schema_version: number;
  revision: number;
  collector: CollectorStatus & { roots: unknown[]; last_error: string | null };
  paused: boolean;
  error_count: number;
  ws_clients: number;
}

export interface ProjectItem {
  project: string;
  sessions: number;
  last_event_at: string | null;
}

export type SpeedProfile = "quick" | "standard";

export interface SpeedRunSummary {
  profile?: SpeedProfile;
  run_id: string;
  provider: ProviderId;
  model: string | null;
  effort: string | null;
  trigger: string;
  status: string;
  started_at: number;
  finished: boolean;
}

export interface SpeedTestStatus {
  codex_login?: CliLogin;
  clis: Record<ProviderId, { available: boolean; source: string | null; note: string | null; logged_in?: boolean | null; login_command?: string }>;
  active: SpeedRunSummary | null;
  prompt: string;
}

export type IntelligenceOutcome = "correct" | "wrong" | "no_answer" | "error" | "tool_used";

export interface PuzzleActivity {
  question_id: string;
  body: string;
  phase: string;
  elapsed_ms: number;
}

export interface IntelligenceRun {
  activity?: PuzzleActivity | null;
  activities?: PuzzleActivity[];
  run_id: string;
  provider: ProviderId;
  model: string | null;
  effort: string | null;
  status: string;
  started_at: number;
  /** Empty for a run from before the backend was restarted. */
  answers: { question_id: string; outcome: IntelligenceOutcome }[];
  error_category: string | null;
  error_message: string | null;
}

export type QuizSuite = "standard" | "advanced" | "professional" | "full";

export interface IntelligenceStatus {
  suite?: QuizSuite;
  running: boolean;
  run: IntelligenceRun | null;
  suite_version: number;
  questions: { id: string; title: string; category: string }[];
}

interface Tally { correct: number; graded: number }

export interface IntelligenceCheck {
  status: "baseline" | "no_drop" | "possible_drop" | "likely_drop";
  recent_runs: number;
  baseline_runs: number;
  runs_needed: number;
  p_value: number | null;
  recent_score: number | null;
  baseline_score: number | null;
  alert_score: number | null;
  recent_reasoning_tokens: number | null;
  baseline_reasoning_tokens: number | null;
  recent_output_tokens: number | null;
  baseline_output_tokens: number | null;
  recent_duration_ms: number | null;
  baseline_duration_ms: number | null;
}

export interface IntelligenceRow extends Tally {
  rank: number | null;
  provider: ProviderId;
  model: string | null;
  effort: string | null;
  runs: number;
  ungraded: number;
  score: number | null;
  /** 95 % interval of the score. */
  interval: [number, number] | null;
  categories: ({ category: string } & Tally)[];
  questions: { id: string; title: string; category: string; recent: Tally; earlier: Tally }[];
  check: IntelligenceCheck;
  history: ({ run_id: string; started_at: number; duration_s: number; client_version: string | null; other_models: string[] } & Tally)[];
}

export interface IntelligenceBoard {
  suite_version: number;
  min_baseline_runs: number;
  rows: IntelligenceRow[];
}

export interface CliLogin {
  subscription?: "active" | "plan" | "inactive" | "unknown";
  available: boolean;
  source: string | null;
  /** null: the CLI did not give a clear answer. */
  signed_in: boolean | null;
  window_open: boolean;
  /** The same sign-in as a line for PowerShell. Absent when the running backend is older than the page. */
  login_command?: string | null;
  /** Set in the browser: the window closed and the CLI is still not signed in. */
  unfinished?: boolean;
}

export interface CliLogins {
  /** The file the Sign in button runs. */
  script: string;
  clis: Record<ProviderId, CliLogin>;
}

export interface SpeedResult {
  reasoning_started_ms?: number | null;
  answer_chunks?: number;
  answer_words?: number;
  model?: string | null;
  ttft_ms: number | null;
  answer_ttft_ms: number | null;
  stream_ms: number | null;
  generation_ms: number | null;
  total_ms: number | null;
  input_tokens: number | null;
  cached_input_tokens: number | null;
  output_tokens: number | null;
  reasoning_tokens: number | null;
  answer_tokens: number | null;
  stream_tps: number | null;
  generation_tps: number | null;
  end_to_end_tps: number | null;
  stream_quality: Quality;
  generation_quality: Quality;
  retries?: number | null;
}

export interface SpeedTestRow extends SpeedResult {
  profile?: SpeedProfile;
  run_id: string;
  provider: ProviderId;
  model: string | null;
  effort: string | null;
  trigger: string;
  client: string | null;
  started_at: number;
  status: string;
  error_category: string | null;
  error_message: string | null;
}

export type SpeedEvent =
  | { type: "phase"; seq: number; phase: string; elapsed_ms?: number; startup_ms?: number; effort?: string | null; model?: string | null; client?: string | null }
  | {
      type: "progress";
      seq: number;
      elapsed_ms: number | null;
      ttft_ms: number | null;
      answer_ttft_ms?: number | null;
      answer_chars: number;
      reasoning_chars: number;
      reasoning_started_ms?: number | null;
      est_tokens: number;
      live_tps_estimate: number | null;
      text: string;
    }
  | ({ type: "result"; seq: number } & SpeedResult)
  | { type: "retry"; seq: number; attempt: number; message: string }
  | { type: "error"; seq: number; category: string; message: string };