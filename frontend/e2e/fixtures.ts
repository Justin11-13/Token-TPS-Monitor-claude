import type { Page } from "@playwright/test";
import type {
  ActiveSession, Benchmark, BenchmarkGroup, CliLogins, CollectorStatus, Diagnostics, Health, IntelligenceBoard, IntelligenceCheck,
  IntelligenceRow, IntelligenceRun, IntelligenceStatus, Live, LiveRequest, LiveTurn, Overview,
  ProviderId, QuotaItem, RequestRow, Series, SessionDetail, SessionList, SessionSummary, SettingsResponse, SpeedTestRow,
  SpeedTestStatus, TokenAgg, TpsGroup, TurnDetail, UpdateStatus,
} from "../src/lib/types";

/* Synthetic data only: no value here comes from a real log. */

const TZ = "Asia/Kuala_Lumpur";
const PROVIDERS = ["codex", "claude"] as const;
const MODELS: Record<ProviderId, string[]> = {
  codex: ["qa-codex-large", "qa-codex-standard", "qa-codex-mini"],
  claude: ["qa-claude-large", "qa-claude-standard", "qa-claude-small"],
};
const PROJECTS = ["qa-dashboard", "qa-parser", "qa-research-notebook"];

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
/** Repeatable variation between 0 and 1. */
const wave = (n: number) => { const x = Math.sin(n * 12.9898) * 43758.5453; return x - Math.floor(x); };

export function agg(scale: number, provider: ProviderId | "all" = "all"): TokenAgg {
  const fresh = Math.round(scale * 0.09);
  const read = Math.round(scale * 0.86);
  const write = provider === "codex" ? null : Math.round(scale * 0.03);
  const output = Math.round(scale * 0.02);
  const input = fresh + read + (write ?? 0);
  return {
    facts: Math.round(scale / 90_000) + 1, requests: Math.round(scale / 90_000) + 1, processed_total: input + output,
    processed_input: input, input, fresh_input: fresh, cache_read: read, cache_write: write, output,
    reasoning: provider === "claude" ? null : Math.round(output * 0.4), missing: provider === "claude" ? { reasoning: 3 } : {},
    cache_hit_rate: read / input,
  };
}

function sum(parts: TokenAgg[]): TokenAgg {
  const add = (k: keyof TokenAgg) => {
    const known = parts.map((p) => p[k]).filter((v): v is number => typeof v === "number");
    return known.length ? known.reduce((a, b) => a + b, 0) : null;
  };
  const read = add("cache_read");
  const input = add("processed_input");
  return {
    facts: add("facts") ?? 0, requests: add("requests") ?? 0, processed_total: add("processed_total"), processed_input: input,
    input: add("input"), fresh_input: add("fresh_input"), cache_read: read, cache_write: add("cache_write"),
    output: add("output"), reasoning: add("reasoning"), missing: {}, cache_hit_rate: read !== null && input ? read / input : null,
  };
}

const inScope = (provider: string | null) => PROVIDERS.filter((p) => !provider || provider === "all" || p === provider);

function series(granularity: Series["granularity"], count: number, group: Series["group"], provider: string | null): Series {
  const step = { hour: 3600, day: 86_400, week: 604_800, month: 2_629_800 }[granularity];
  const keys = group === "provider" ? [...inScope(provider)] : inScope(provider).flatMap((p) => MODELS[p].map((m) => `${p}|${m}`));
  const buckets = Array.from({ length: count }, (_, i) => {
    const start = new Date(Date.now() - (count - 1 - i) * step * 1000).toISOString();
    const groups = Object.fromEntries(keys.map((k, n) => {
      const p = k.split("|")[0] as ProviderId;
      const quiet = granularity === "hour" && i % 24 < 7;
      return [k, agg(quiet ? 0 : (0.25 + wave(i * 7 + n * 3)) * (granularity === "hour" ? 6e6 : 9e7) / (group === "model" ? 2 : 1), p)];
    }));
    const label = granularity === "hour" ? start.slice(0, 13).replace("T", " ") + ":00" : granularity === "month" ? start.slice(0, 7) : start.slice(0, 10);
    return { label, start, end: start, groups, total: sum(Object.values(groups)) };
  });
  const totals = Object.fromEntries(keys.map((k) => [k, sum(buckets.map((b) => b.groups[k]))]));
  return {
    granularity, timezone: TZ, group, range: { first: buckets[0].start, last: buckets[count - 1].start, start: buckets[0].start, end: buckets[count - 1].end },
    keys, buckets, totals, total: sum(Object.values(totals)),
  };
}

function quota(provider: ProviderId, limit_id: string, minutes: number, label: string, used: number | null, more: Partial<QuotaItem> = {}): QuotaItem {
  return {
    provider, limit_id, scope: "account", plan_type: provider === "codex" ? "plus" : null, window_minutes: minutes, window_label: label,
    used_percent: used, remaining_percent: used === null ? null : 100 - used, resets_at: ago(-minutes * 24), observed_at: ago(95), status: null,
    state: "Official/Observed", stale_reason: null, issues: [], source: "log", history: [], ...more,
  };
}

const collector: CollectorStatus = {
  state: "watching", paused: false, last_scan_at: ago(4), last_change_at: ago(21), files_total: 40, files_done: 40, bytes_total: 9e7, bytes_done: 9e7,
};

const speed = (provider: ProviderId, median: number, samples: number): TpsGroup => ({
  provider, method: provider === "codex" ? "codex.task_duration" : "claude.turn_timestamps",
  label: provider === "codex" ? "Measured task duration" : "Estimated from line timestamps", samples, excluded: 4,
  quality: provider === "codex" ? { Measured: samples } : { Estimated: samples }, median, avg: median * 1.08, p90: median * 1.7, weighted: median * 0.94,
  ttft_median_ms: provider === "codex" ? 1840 : null,
});

function overview(provider: string | null): Overview {
  const trend = series("day", 14, "provider", provider);
  const period = (days: number) => {
    const by = Object.fromEntries(PROVIDERS.map((p, n) => [p, agg(days * (n ? 7.4e7 : 5.1e7), p)])) as Record<ProviderId, TokenAgg>;
    return { start: ago(days * 86_400), end: ago(0), ...by, all: sum(Object.values(by)), pending: { facts: days > 1 ? 2 : 0, output: 900, processed_total: 41_000 } };
  };
  return {
    now: ago(0), timezone: TZ, periods: { today: period(1), "7d": period(7), "30d": period(30), month: period(23) },
    tps: {
      today: { metric: "end_to_end", groups: [speed("codex", 31.4, 48), speed("claude", 24.8, 61)] },
      "7d": { metric: "end_to_end", groups: [speed("codex", 28.9, 310), speed("claude", 26.2, 402)] },
    },
    trend, today_hourly: series("hour", 24, "provider", provider),
    top_models: inScope(provider).flatMap((p, n) => MODELS[p].map((model, i) => ({ provider: p, model, last_seen: ago(600), tokens: agg((6 - i * 1.7 - n * 0.6) * 1e8, p) })))
      .sort((a, b) => (b.tokens.processed_total ?? 0) - (a.tokens.processed_total ?? 0)),
    quotas: {
      now: ago(0), freshness_minutes: 30, notes: { codex: null, claude: "Local Claude Code logs carry no quota percentage." },
      providers: {
        codex: [quota("codex", "primary", 300, "5h", 42, {forecast: {
          start: ago(600), initial_remaining: 100, tokens: agg(420000), capacity: 1000000, historical: null,
          samples: 0, basis: "current", remaining: 580000, seconds: 750, until_reset: false, pace_seconds: 505,
          points: 42, fresh: true,
        }}), quota("codex", "secondary", 10_080, "7d", 78)],
        claude: [quota("claude", "five_hour", 300, "5h", null, { state: "Stale", stale_reason: "no_recent_observation", status: "allowed", observed_at: ago(9000) })],
      },
    },
    collector: { state: "watching", paused: false },
  };
}

export const activeSessions: ActiveSession[] = [
  { session_key: "codex:qa-live-1", provider: "codex", project_name: PROJECTS[0], is_subagent: false, agent_role: null, last_event_at: ago(3), last_model: MODELS.codex[0], recent_output: 18_400, recent_requests: 22, running_turn: { turn_key: "t1", started_at: ago(94), elapsed_s: 94, model: MODELS.codex[0], effort: "high" } },
  { session_key: "claude:qa-live-2", provider: "claude", project_name: PROJECTS[1], is_subagent: false, agent_role: null, last_event_at: ago(12), last_model: MODELS.claude[0], recent_output: 9200, recent_requests: 14, running_turn: { turn_key: "t2", started_at: ago(41), elapsed_s: 41, model: MODELS.claude[0], effort: null } },
  { session_key: "claude:qa-live-3", provider: "claude", project_name: PROJECTS[1], is_subagent: true, agent_role: "explorer", last_event_at: ago(260), last_model: MODELS.claude[2], recent_output: 2100, recent_requests: 6, running_turn: null },
];

const liveRequests: LiveRequest[] = Array.from({ length: 16 }, (_, i) => {
  const provider = PROVIDERS[i % 2];
  return { ts: ago(8 + i * 37), provider, model: MODELS[provider][i % 3], effort: provider === "codex" ? "high" : null, speed: null, output: 140 + Math.round(wave(i) * 2600), processed_total: 60_000 + Math.round(wave(i + 9) * 1.4e5), cache_read: 50_000, reasoning: null, quality: provider === "codex" ? "Measured" : "Estimated", finality: "final", session_key: `${provider}:qa-live-${i % 3}`, project_name: PROJECTS[i % 3], is_subagent: false };
});

const liveTurns: LiveTurn[] = Array.from({ length: 12 }, (_, i) => {
  const provider = PROVIDERS[i % 2];
  return { turn_key: `qa-turn-${i}`, provider, model: MODELS[provider][i % 3], model_mixed: i === 5, effort: null, tps: 14 + wave(i) * 40, quality: provider === "codex" ? "Measured" : "Estimated", method: "", output: 800 + i * 310, seconds: 32 + i * 9, ttft_ms: provider === "codex" ? 1500 + i * 70 : null, ended_at: ago(40 + i * 210), session_key: `${provider}:qa-live-1` };
});

export function live(provider: string | null): Live {
  const shown = inScope(provider);
  const keep = <T extends { provider: ProviderId }>(items: T[]) => items.filter((x) => shown.includes(x.provider));
  return {
    now: ago(0), window_minutes: 15, active_sessions: keep(activeSessions), recent_requests: keep(liveRequests), recent_turns: keep(liveTurns), collector,
    output_per_minute: Array.from({ length: 60 }, (_, i) => ({ t: ago((59 - i) * 60), codex: shown.includes("codex") ? Math.round(wave(i) * 2600) : 0, claude: shown.includes("claude") && i % 5 ? Math.round(wave(i + 70) * 2100) : 0 })),
    realtime_tps: { status: "Unavailable", note: "Neither local source writes per-token events, so a real-time output speed cannot be shown." },
  };
}

export function benchmark(params: URLSearchParams): Benchmark {
  const grouping = params.get("grouping") ?? "model_effort_speed";
  const generation = (params.get("metric") ?? "generation") === "generation";
  const qualities = (params.get("quality") ?? "Measured,Estimated").split(",") as Benchmark["qualities"];
  const groups = inScope(params.get("provider")).flatMap((provider, n) => MODELS[provider].flatMap((model, i) =>
    (grouping === "model" ? [undefined] : ["medium", "high", ...(i ? [] : ["xhigh"])]).map((effort, e): BenchmarkGroup => {
      const median = (generation ? 82 : 34) - i * -14 - e * 11 - n * 9;
      const samples = i === 2 && e === 1 ? 7 : 40 + e * 30 + i * 11;
      return {
        provider, model, model_mixed: false, method: provider === "codex" ? "codex.item_stream" : "claude.turn_timestamps", effort,
        speed: grouping === "model_effort_speed" ? "normal" : undefined, samples, excluded: { turn_aborted: 2 }, quality: { [n ? "Estimated" : "Measured"]: samples },
        tps: { median, avg: median * 1.07, p90: median * 1.6, weighted: median * 0.93 }, ttft_ms: { avg: 1900, median: n ? null : 1640, samples: n ? 0 : samples },
        avg_duration_s: 48 + i * 12, output_tokens: 48_000 * (i + 1), output_tokens_median: 500 + i * 420 + e * 640, requests: samples * 6, cache_hit_rate: 0.9 - i * 0.05, low_sample: samples < 20,
      };
    })));
  return {
    metric: params.get("metric") ?? "generation", grouping, qualities, min_samples: 20, quantile_method: "type-7", groups,
    availability: {
      codex: { generation: { quality: "Estimated", note: "From item stream timestamps." }, end_to_end: { quality: "Measured", note: "Explicit task duration." } },
      claude: { generation: { quality: "Unavailable", note: "No per-request timing in local logs." }, end_to_end: { quality: "Estimated", note: "From line timestamps." } },
    },
    caveat: "Synthetic mixed tasks, not a controlled ranking.",
  };
}

function session(i: number): SessionSummary {
  const provider = PROVIDERS[i % 2];
  return {
    session_key: `${provider}:qa-session-${String(i).padStart(4, "0")}-abcdef`, provider, project_name: i === 6 ? null : PROJECTS[i % 3], originator: provider === "codex" ? "Codex Desktop" : "claude-code",
    client_version: "1.2.3", is_subagent: i % 5 === 3, agent_role: i % 5 === 3 ? "explorer" : null, parent_session_key: null, forked_from: i === 4 ? "codex:qa-origin" : null,
    started_at: ago(9000 + i * 4000), last_event_at: ago(200 + i * 3900), models: MODELS[provider].slice(0, 1 + (i % 3)), turns: 4 + i, children: i % 4 === 0 ? 2 : 0, pending_facts: i === 2 ? 1 : 0,
    tokens: agg((60 - i) * 1.3e6, provider),
  };
}

function sessions(params: URLSearchParams): SessionList {
  const page = Number(params.get("page") ?? 1);
  const size = Number(params.get("page_size") ?? 25);
  const shown = inScope(params.get("provider"));
  let all = Array.from({ length: 60 }, (_, i) => session(i)).filter((s) => shown.includes(s.provider) && (params.get("include_subagents") !== "false" || !s.is_subagent));
  if (params.get("sort") === "output") all = all.reverse();
  return { total: all.length, page, page_size: size, sort: params.get("sort") ?? "recent", items: all.slice((page - 1) * size, page * size) };
}

function detail(key: string): SessionDetail {
  const provider = key.startsWith("claude") ? "claude" : "codex";
  const turns = Array.from({ length: 6 }, (_, i): TurnDetail => ({
    turn_key: `${key}#${i}`, started_at: ago(4000 - i * 600), ended_at: ago(3900 - i * 600), duration_ms: i === 2 ? null : 64_000 + i * 9000, ttft_ms: provider === "codex" ? 1700 : null,
    status: i === 2 ? "aborted" : i === 5 ? "running" : "completed", model: MODELS[provider][0], models: i === 3 ? MODELS[provider].slice(0, 2) : [MODELS[provider][0]], effort: "high", timing_source: null, tokens: agg(2e6 + i * 4e5, provider),
    tps: i === 2 ? { value: null, quality: "Unavailable", reason: "turn_aborted", method: null, seconds: null, mixed_models: false } : { value: 21 + i * 4, quality: provider === "codex" ? "Measured" : "Estimated", reason: null, method: provider === "codex" ? "codex.task_duration" : "claude.turn_timestamps", seconds: 64 + i * 9, mixed_models: i === 3 },
  }));
  return {
    session: { session_key: key, provider, project_name: PROJECTS[0], originator: "Codex Desktop", client_version: "1.2.3", is_subagent: false, agent_role: null, forked_from: null, coverage: "complete", started_at: ago(5000), last_event_at: ago(200) },
    parent: null, tokens: sum(turns.map((t) => t.tokens)), turns,
    children: [{ session_key: `${provider}:qa-child-0001-abcdef`, agent_role: "explorer", started_at: ago(3000), last_event_at: ago(2000), tokens: agg(8e5, provider) }],
    by_model: MODELS[provider].slice(0, 2).map((model, i) => ({ model, effort: "high", speed: i ? null : "normal", tokens: agg(5e6 / (i + 1), provider) })),
    pending: [],
  };
}

function requests(turn: string): { items: RequestRow[] } {
  return { items: Array.from({ length: 4 }, (_, i) => ({ fact_key: `${turn}/${i}`, request_key: null, ts: ago(900 - i * 40), model: MODELS.codex[0], effort: "high", speed: null, input: 92_000 + i * 4000, fresh_input: 4000, cache_read: 88_000, cache_write: null, output: 420 + i * 300, reasoning: 120, processed_total: 96_000, quality: "Measured" as const, finality: "final", status: "active", source_kind: "jsonl", note: null })) };
}

const settings: SettingsResponse = {
  values: { display_timezone: TZ, quota_freshness_minutes: 30, benchmark_min_samples: 20, live_window_minutes: 15, quota_alert_threshold_percent: 90, quota_alerts_enabled: false, speedtest_daily_enabled: false, speedtest_daily_time: "09:00", speedtest_daily_codex: true, speedtest_daily_claude: false, speedtest_codex_model: "", speedtest_claude_model: "", update_check_enabled: false },
  roots: [], data_dir: "C:/synthetic/ai-usage-monitor", telemetry: { enabled: false, state: "off" },
};

const diagnostics: Diagnostics = {
  schema_version: 7, adapters: [], files: {}, per_provider: {}, client_versions: [],
  roots: [
    { provider: "codex", kind: "codex.sessions", path: "C:/synthetic/codex/sessions", exists: true, files: 128 },
    { provider: "codex", kind: "codex.archived_sessions", path: "C:/synthetic/codex/archived_sessions", exists: false, files: 0 },
    { provider: "claude", kind: "claude.projects", path: "C:/synthetic/claude/projects", exists: true, files: 311 },
  ],
  errors: [{ category: "invalid_json", count: 2, last_at: ago(86_000) }],
  capabilities: PROVIDERS.flatMap((provider) => [
    { provider, capability: "Token usage", status: "Supported" as const, evidence: "4,210 confirmed records" },
    { provider, capability: "TTFT", status: provider === "codex" ? "Partial" as const : "Unverified" as const, evidence: "310 turn-level values" },
    { provider, capability: "Request / Generation TPS", status: "Unavailable" as const, evidence: "No per-response duration in this source" },
  ]),
  coverage: [
    { surface: "Codex Desktop and CLI", provider: "codex", status: "covered", note: "Local rollout logs" },
    { surface: "Claude Code", provider: "claude", status: "covered", note: "Local project logs" },
    { surface: "Claude Chat and Cowork", provider: "claude", status: "not_covered", note: "No supported local source" },
  ],
  storage: { data_dir: "C:/synthetic/ai-usage-monitor", db_path: "C:/synthetic/ai-usage-monitor/usage.db", db_bytes: 48_000_000 },
  privacy: { stored: "Token counts, times, model names and project folder names.", not_stored: "Prompts, answers, code, tool arguments or credentials." },
};

const health: Health = {
  status: "ok", app: "ai-usage-monitor", version: "0.1.0", instance_id: "fixture-0001", started_at: ago(7200), schema_version: 7, revision: 5,
  collector: { ...collector, roots: [], last_error: null }, paused: false, error_count: 2, ws_clients: 1,
};

const speedRuns: SpeedTestRow[] = Array.from({ length: 14 }, (_, i) => {
  const provider = PROVIDERS[i % 2];
  const failed = i === 3;
  return {
    run_id: `qa-run-${i}`, profile: "standard", provider, model: MODELS[provider][i % 3], effort: i % 3 ? "high" : null, trigger: i % 4 === 1 ? "scheduled" : "manual", client: "1.2.3", started_at: Date.now() / 1000 - 5000 - i * 80_000,
    status: failed ? "error" : "done", error_category: failed ? "rate_limited" : null, error_message: failed ? "Synthetic limit" : null, ttft_ms: failed ? null : 900 + wave(i) * 1500, answer_ttft_ms: null, stream_ms: 9000, generation_ms: 10_000, total_ms: 12_000,
    input_tokens: 400, cached_input_tokens: 0, output_tokens: failed ? null : 820, reasoning_tokens: 90, answer_tokens: 730, stream_tps: failed ? null : 48 + wave(i + 4) * 50, generation_tps: 70, end_to_end_tps: 52, stream_quality: "Measured", generation_quality: "Estimated",
  };
});

export const speedStatus: SpeedTestStatus = {
  clis: { codex: { available: true, source: "codex-npm", note: null }, claude: { available: true, source: "path", note: null, logged_in: false, login_command: "claude auth login" } },
  active: null, prompt: "Synthetic prompt text for the interface checks.",
};

/** Codex is signed in, Claude is not. */
const cliLogins = (): CliLogins => ({
  script: "C:/synthetic/app/scripts/login.bat",
  clis: {
    codex: { available: true, source: "codex-npm", signed_in: true, subscription: "active", window_open: false },
    claude: { available: true, source: "path", signed_in: false, window_open: false },
  },
});

export const speedEvents = (() => {
  const words = "A glass surface bends light where it curves and lets it pass where it is flat. ".repeat(6).match(/.{1,8}/g) ?? [];
  return [
    { type: "phase", seq: 0, phase: "waiting", startup_ms: 390, elapsed_ms: 0 },
    { type: "phase", seq: 1, phase: "streaming", model: MODELS.codex[0] },
    ...words.map((text, i) => ({ type: "progress", seq: i + 2, elapsed_ms: 1200 + i * 115, ttft_ms: 1180, answer_chars: i * 8, reasoning_chars: 0, est_tokens: i * 9, live_tps_estimate: 40 + wave(i) * 30, text })),
    { type: "result", seq: 90, model: MODELS.codex[0], ttft_ms: 1180, reasoning_started_ms: 920, answer_chunks: 405, answer_words: 345, answer_ttft_ms: 1530, stream_ms: 7300, generation_ms: 7650, total_ms: 9000, input_tokens: 410, cached_input_tokens: 0, output_tokens: 532, reasoning_tokens: 20, answer_tokens: 512, stream_tps: 70.1, generation_tps: 69.5, end_to_end_tps: 59.1, stream_quality: "Measured", generation_quality: "Estimated" },
    { type: "phase", seq: 91, phase: "done" },
  ];
})();

const SKILLS = ["Calculation", "Counting", "Logic", "Code tracing", "State tracking", "Planning"];
const QUESTIONS = SKILLS.flatMap((category, i) => ["one", "two"].map((n) => ({ id: `qa-${i}-${n}`, title: `Synthetic ${category.toLowerCase()} ${n}`, category })));

const noCheck: IntelligenceCheck = {
  status: "baseline", recent_runs: 1, baseline_runs: 0, runs_needed: 2, p_value: null, recent_score: null, baseline_score: null, alert_score: null,
  recent_reasoning_tokens: 900, baseline_reasoning_tokens: null, recent_output_tokens: 960, baseline_output_tokens: null, recent_duration_ms: 14_000, baseline_duration_ms: null,
};

/** One leaderboard row: the first `failed` questions were wrong in the newest run, and all of them were right before it. */
function ranked(rank: number, provider: ProviderId, model: string, effort: string | null, runs: number, failed: number, check: Partial<IntelligenceCheck>): IntelligenceRow {
  const graded = runs * 12;
  const correct = graded - failed;
  const share = correct / graded;
  const questions = QUESTIONS.map((q, i) => ({ ...q, recent: { correct: i < failed ? 0 : 1, graded: 1 }, earlier: { correct: runs - 1, graded: runs - 1 } }));
  return {
    rank, provider, model, effort, runs, graded, correct, ungraded: 0, score: share, interval: [Math.max(0, share - 0.12), Math.min(1, share + 0.06)],
    categories: SKILLS.map((category) => {
      const own = questions.filter((q) => q.category === category);
      return { category, graded: runs * 2, correct: own.reduce((n, q) => n + q.recent.correct + q.earlier.correct, 0) };
    }),
    questions, check: { ...noCheck, ...check },
    history: Array.from({ length: runs }, (_, i) => ({ run_id: `qa-iq-${rank}-${i}`, started_at: Date.now() / 1000 - (runs - 1 - i) * 90_000, duration_s: 190, client_version: "1.2.3", other_models: [], graded: 12, correct: i === runs - 1 ? 12 - failed : 12 })),
  };
}

export function intelligence(provider: string | null): IntelligenceBoard {
  const compared = { baseline_runs: 4, runs_needed: 0, baseline_score: 1, alert_score: 0.67, baseline_reasoning_tokens: 1800, baseline_output_tokens: 1900, baseline_duration_ms: 21_000 };
  const rows = [
    ranked(1, "codex", MODELS.codex[0], "high", 5, 0, { ...compared, status: "no_drop", p_value: 0.94, recent_score: 1, recent_reasoning_tokens: 1780 }),
    ranked(2, "codex", MODELS.codex[2], "low", 5, 4, { ...compared, status: "possible_drop", p_value: 0.031, recent_score: 0.67 }),
    ranked(3, "claude", MODELS.claude[0], null, 1, 1, {}),
    ranked(4, "claude", MODELS.claude[1], "high", 5, 6, { ...compared, status: "likely_drop", p_value: 0.0004, recent_score: 0.5, recent_reasoning_tokens: 700 }),
  ];
  return { suite_version: 1, min_baseline_runs: 2, rows: rows.filter((x) => inScope(provider).includes(x.provider)) };
}

/** As the backend answers: nothing is known while the check is off. */
function updates(enabled: boolean): UpdateStatus {
  const known = { latest: "9.9.0", update_available: true, url: "https://example.test/releases/tag/v9.9.0", checked_at: ago(1) };
  return { enabled, current: health.version, latest: null, update_available: false, url: null, checked_at: null, error: null, ...(enabled ? known : {}) };
}

/** Answers every API call of the dashboard with synthetic data. */
export async function mockApi(page: Page) {
  const state = { paused: false, values: { ...settings.values }, logins: cliLogins(), polls: 0, quiz: null as IntelligenceRun | null };
  await page.routeWebSocket("**/api/v1/events", (socket) => { socket.send(JSON.stringify({ type: "hello", revision: 5, instance_id: health.instance_id })); });
  await page.route("**/api/v1/**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const params = url.searchParams;
    const path = url.pathname.replace("/api/v1/", "");
    const provider = params.get("provider");
    const json = (body: unknown) => route.fulfill({ json: body });
    if (request.method() === "PATCH" && path === "settings") {
      Object.assign(state.values, request.postDataJSON());
      return json({ values: state.values });
    }
    if (path === "collector/pause" || path === "collector/resume") {
      state.paused = path.endsWith("pause");
      return json({ paused: state.paused });
    }
    if (path === "speedtest/runs" && request.method() === "POST") {
      return json({ run_id: "qa-new", profile: request.postDataJSON().profile, provider: request.postDataJSON().provider, model: null, effort: request.postDataJSON().effort, trigger: "manual", status: "running", started_at: Date.now() / 1000, finished: false });
    }
    if (path === "intelligence/runs") {
      const { provider: asked, model, effort } = request.postDataJSON();
      state.quiz = { run_id: "qa-iq-new", provider: asked, model, effort, status: "running", started_at: Date.now() / 1000, answers: [], error_category: null, error_message: null };
      return json(state.quiz);
    }
    if (path === "intelligence/runs/qa-iq-new/cancel") {
      Object.assign(state.quiz!, { status: "cancelled", error_category: "cancelled" });
      return json({ cancelled: true });
    }
    if (path === "intelligence/status") {
      // Four more questions are answered at every look; the fifth answer is wrong.
      if (state.quiz?.status === "running") {
        const next = QUESTIONS.slice(state.quiz.answers.length, state.quiz.answers.length + 4);
        state.quiz.answers.push(...next.map((q) => ({ question_id: q.id, outcome: q.id === QUESTIONS[4].id ? "wrong" as const : "correct" as const })));
        const active = QUESTIONS[state.quiz.answers.length];
        state.quiz.activity = active ? {
          question_id: active.id, phase: "writing", elapsed_ms: 2400, body: "Find the missing value in the sequence.",
        } : null;
        if (!next.length) state.quiz.status = "done";
      }
      return json({ running: state.quiz?.status === "running", run: state.quiz, suite_version: 1, questions: QUESTIONS } satisfies IntelligenceStatus);
    }
    if (path.startsWith("cli-login/")) {
      const target = path.slice(10) as ProviderId;
      state.logins.clis[target].window_open = true;
      state.polls = 0;
      return json({ provider: target, window_open: true });
    }
    if (path === "cli-login") {
      // The person finishes signing in between the first and the second look at the open window.
      if (params.get("refresh") && ++state.polls > 1) {
        for (const cli of Object.values(state.logins.clis)) if (cli.window_open) Object.assign(cli, { window_open: false, signed_in: true, subscription: "active" });
      }
      return json(state.logins);
    }
    if (path.endsWith("/events")) {
      return route.fulfill({ contentType: "text/event-stream", body: speedEvents.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") });
    }
    switch (path) {
      case "health": return json({ ...health, paused: state.paused });
      case "overview": return json(overview(provider));
      case "live": return json(live(provider));
      case "analytics/usage": {
        const granularity = (params.get("granularity") ?? "day") as Series["granularity"];
        const days = (Date.parse(params.get("end") ?? ago(0)) - Date.parse(params.get("start") ?? ago(0))) / 86_400_000 + 1;
        const count = Math.max(1, Math.round(granularity === "hour" ? days * 24 : days / { day: 1, week: 7, month: 30.4 }[granularity]));
        return json(series(granularity, count, (params.get("group") ?? "provider") as Series["group"], provider));
      }
      case "analytics/agents": return json({ agents: [], count: 0, flows: [], groups: [], roles: [], total: agg(0), peak: null, share: null });
      case "codex/models": return json({ items: [] });
      case "analytics/models": return json({ items: overview(provider).top_models });
      case "analytics/projects": return json({ items: PROJECTS.map((project) => ({ project, sessions: 5, last_event_at: ago(500) })) });
      case "benchmarks": return json(benchmark(params));
      case "intelligence": return json(intelligence(provider));
      case "sessions": return json(sessions(params));
      case "sessions/detail": return json(detail(params.get("key") ?? ""));
      case "turns/requests": return json(requests(params.get("turn_key") ?? ""));
      case "settings": return json({ ...settings, values: state.values });
      case "updates": return json(updates(state.values.update_check_enabled));
      case "diagnostics": return json(diagnostics);
      case "speedtest/status": return json(speedStatus);
      case "speedtest/runs": return json({ items: speedRuns });
      default: return route.fulfill({ status: 404, json: { detail: `No fixture for ${path}` } });
    }
  });
}
