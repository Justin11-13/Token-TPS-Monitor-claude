# 数据源与 Adapter 契约

本文记录 Phase 1 对本机日志结构的只读、脱敏调查结论（2026-10-11），以及 Adapter 据此采用的计量语义。调查只统计字段名、类型、计数和少量枚举值，没有读取或保存 prompts、正文、代码或工具输出。新版本出现未知字段或语义变化时，先补充合成样本与测试，再修改 Adapter。

## Codex（Desktop / CLI，cli 0.145 – 0.162）

位置：`%USERPROFILE%\.codex\sessions\YYYY\MM\DD\rollout-*.jsonl` 与 `archived_sessions\`；设置 `CODEX_HOME` 时使用其下同名目录。每行 `{"timestamp","ordinal","type","payload"}`，事件类型位于行首 160 字节内，Collector 据此跳过大段正文行。

Codex Desktop 会把已关闭的会话就地替换为 zstd 压缩的 `rollout-*.jsonl.zst`（原 `.jsonl` 被删除；2026-10-15 本机观察到 1,510 个，覆盖 2026-07 至 2026-10-07 的会话）。Collector 同样发现与监听 `*.jsonl.zst`，只读地流式解压，内容与明文版逐行一致：

- checkpoint 的 `byte_offset` 对压缩文件表示解压后的字节偏移；压缩文件不会被追加，只会被整体替换，因此 size、mtime 或文件身份任一变化即从头重读，末行没有换行符时也无需等待写入者空闲。
- 去重键不含路径（`codex:resp:<response_id>`、`codex:tc:<session>:<累计值>`），会话从 `.jsonl` 变成 `.jsonl.zst` 后重读只会记为 duplicate，总量不变。原 `.jsonl` 消失属于正常的来源移除，不记为采集错误。
- 文件读到一半时被停止（重启、退出）会以 `partial` 状态保存 checkpoint，下次扫描从该偏移继续，而不是因 size/mtime 未变被跳过。
- 解压失败（文件损坏或替换中）只记录该文件的 `read_SourceDecodeError`，不影响其他文件。

| 事件 | 使用的字段 | 语义 |
| --- | --- | --- |
| `session_meta` | `id`、`session_id`、`cwd`、`originator`、`cli_version`、`forked_from_id`、`parent_thread_id`、`source.subagent` | 文件所属 thread；后续出现的其他 thread 的 meta 视为继承上下文 |
| `turn_context` | `turn_id`、`model`、`effort` | 该 turn 的模型与 Effort（模型归属只按 turn 作用域） |
| `event_msg/task_started`、`task_complete`、`turn_aborted` | `started_at`、`completed_at`（epoch 秒）、`duration_ms`、`time_to_first_token_ms`、`error` | 任务墙钟时长（Measured）与 turn 级 TTFT |
| `event_msg/thread_settings_applied` | `thread_settings.service_tier` | 速度档（`default` / `priority`），原值保存 |
| `token_usage_record` | `response_id`、`thread_id`、`turn_id`、`usage.*` | 逐响应最终用量；`turn_token_usage`、`thread_token_usage` 为累计值，不再相加 |
| `event_msg/token_count` | `info.total_token_usage`、`info.last_token_usage`、`rate_limits` | 累计快照与额度观察值 |
| `event_msg/item_completed` | `turn_id`、`item.type`、`started_at_ms`、`completed_at_ms`（epoch 毫秒，位于行尾） | Reasoning / AgentMessage 为模型流式输出；其他 item（命令、MCP、文件修改、用户消息）完成后才发出下一次请求 |
| `compacted` | — | 含上一条用量记录的副本，忽略 |

已验证：71,311 个 `response_id` 在全部 1,575 个文件中无重复；所有记录满足 `total = input + output`、`cached ⊆ input`、`reasoning ⊆ output`；`cache_write_input_tokens` 观察值恒为 0，非零值的语义未验证，出现时标记 Partial 且不推导 Fresh Input。

回退规则（无 `token_usage_record` 的旧版本 turn）：按同一文件内累计快照求差；重复快照不计；全零快照不计；文件首个快照若累计值大于 `last_token_usage`（fork 或续写文件继承的基线），只计 `last` 并标 Partial；累计值下降时以 `last` 记为待校验（pending），不进入正式总量。同一 turn（无 turn 时同一 thread）存在逐响应记录时，快照差值标为 superseded。

逐响应计时（Estimated）：同一 turn 内两条用量记录之间，首个模型 item 的 `started_at_ms` 是该响应第一个可见输出，用量记录行时间是响应完成时刻，二者之差为生成窗口（Generation TPS）；首个输出之前最晚完成的非模型 item（或 `task_started`）作为请求边界，得到每响应 TTFT 与 Request TPS。真实日志中 8,788 个响应的生成速度中位约 53 tok/s。只用 item 自身的起止时间会漏掉其后的工具参数生成（用量记录平均晚于最后一个 item 约 2.4 秒），因此不采用。生成窗口不足 300 ms 的响应受毫秒时间戳抖动支配，Benchmark 的 Generation TPS 将其排除并计入 `window_too_short`。

额度：`rate_limits.primary/secondary` 的 `window_minutes`（已见 300、10080、43200）、`used_percent`、`resets_at`（epoch 秒），按 `limit_id` + `plan_type` + 窗口区分。

## Claude Code（CLI 与 Claude Desktop Code，2.1.288 – 2.1.295）

位置：`%USERPROFILE%\.claude\projects\<project>\<sessionId>.jsonl`，Subagent 位于 `<sessionId>\subagents\*.jsonl`；设置 `CLAUDE_CONFIG_DIR` 时使用其下 `projects`。Desktop Code 会话（`entrypoint = claude-desktop`）写在同一位置。

| 字段 | 语义 |
| --- | --- |
| `type = assistant` 行的 `message.id`、`requestId` | 一次 API 响应的每个 content block 各写一行，共享 id 并重复携带 usage；按 `message.id` 取最佳修订，绝不相加 |
| `message.usage.input_tokens` | Fresh input（不含缓存） |
| `cache_read_input_tokens`、`cache_creation_input_tokens` | 缓存读取与写入，与 Fresh input 互不包含 |
| `output_tokens`、`output_tokens_details.thinking_tokens` | Output 与其中的 thinking（Reasoning 子集）；有 thinking 块的消息该值均 > 0 |
| `message.stop_reason` | 非空视为最终；为空的修订记为 Provisional / Partial |
| `message.model`、`effort`、`usage.speed` | 逐响应读取；`<synthetic>` 为客户端合成消息（如 429），不是模型调用 |
| `quotaLimits`（仅 429 合成消息） | `rateLimitType`、`status`、`resetsAt`：只能观察到“已触顶至某时”，没有百分比 |
| `isSidechain`、`agentId` | Subagent 请求，单独成为子会话，不加到父会话 |
| `promptId` | 用户 prompt 与该 turn 内所有 tool result 共享，作为 turn 键 |

已验证：恢复/复制的会话会在另一文件重复已有消息（22 个 `message.id` 跨文件出现），按 `message.id` 去重；输出 ≤ 2 的最终消息存在且有效，不能据此判为占位。JSONL 中没有请求级耗时或 TTFT：End-to-End TPS 用 prompt 行到 `end_turn` 行的时间戳估算（Estimated，含工具与审批等待）；Request / Generation TPS 无法从 JSONL 得到，只能来自 Speed Test；本地 OpenTelemetry 采集尚未实现。

## 主动测速（Speed Test）

只在用户点击或开启每日定时（默认关闭）时运行，用固定的合成提示词通过用户自己已登录的 CLI 发出一次真实请求，会消耗少量额度。生成文本只在测试期间推送到页面，不保存；数据库只存指标。

- Codex：启动一个独立的 `codex app-server`（stdio JSON-RPC，不连接 Codex Desktop 的实例），`initialize` → `thread/start`（只读沙箱、`approvalPolicy: never`）→ `turn/start`，读取 `item/agentMessage/delta`、`item/reasoning/*Delta`、`thread/tokenUsage/updated`、`turn/completed`。优先使用 Codex Desktop 自带的 CLI（`%LOCALAPPDATA%\OpenAI\Codex\bin\*\codex.exe`）；旧版独立 CLI 可能不被服务端接受新模型。`codex exec --json` 只在结束时输出整条消息，不能用于实时测速。
- Claude：`claude -p --output-format stream-json --verbose --include-partial-messages --tools "" --strict-mcp-config`，读取 `stream_event` 的 `content_block_delta`（`text_delta` / `thinking_delta`）与 `result.usage`。Claude Desktop 自带的 CLI 单独运行时没有登录凭据，需要用户自己登录一次（Settings → CLI setup、`scripts\login.bat` 或在终端运行 `claude auth login`）；登录过期且无法刷新时（`Failed to authenticate`）同样归类为 `claude_not_logged_in`，重新登录即可；`--bare` 只接受 API Key，不使用。
- 指标（同一时钟、同一次 attempt）：TTFT = 首个流式输出 − 请求发出；Streaming TPS = 回答 Token（输出 − 推理）÷ 回答首末增量间隔（Measured）；Generation TPS = 全部输出 ÷ 首末增量间隔（Estimated，推理可能先于首个可见增量完成）；End-to-End TPS = 输出 ÷ 请求到完成。流式中的实时读数是字符数 ÷ 4 的显示估计，结束后以 Provider 报告的 Token 数为准。

- 完成的测试也进入 Model Benchmark，作为单独的方法 `codex.speedtest` / `claude.speedtest`：Generation 使用 Generation TPS，Request 使用 End-to-End TPS（一次请求即整个任务）。它们是固定提示词，不与真实任务合并，也不进入 End-to-End 指标；CLI 为测试写下的会话按工作目录从真实任务排名中排除。

## 智能测试（Intelligence Test）

只在用户点击时运行。固定题库在 `services/intelligence_suite.py`（`SUITE_VERSION`），每题一次独立请求，通过与 Speed Test 相同的 CLI 驱动发出。题目或答案改变时必须提高 `SUITE_VERSION`；不同版本的结果不合并。

- 隔离：Codex 使用 ephemeral thread，关闭 web search、项目说明、shell、插件、MCP 等功能（`CODEX_ISOLATION`）；Claude 使用 `--safe-mode`、`--tools ""` 与 `--strict-mcp-config`，提示词经 stdin 传入。部分 Codex 模型保留一个无法关闭的内置代码工具：同一 turn 出现工具 item，或 `thread/tokenUsage/updated` 的 `last` 与 `total` 不同（说明发生了多次模型请求），该题记为 `tool_used`。
- 判分：读取最后一行 `ANSWER:`，规范化后与预期值比较，得到 `correct` / `wrong` / `no_answer`；`error`（超时、服务错误）与 `tool_used` 不计分。正确率 = 正确 ÷ 已计分，区间为 95% Wilson 区间。
- 模型归属：按请求的模型与 Effort 分组。请求别名（如 `opus`）或默认模型时记录实际响应的模型；请求的具体模型被换成另一个时仍归入请求的模型，并在详情中说明。
- 降智检查：最近一次测试前 24 小时内的测试为“最近”，其余为基线；若基线因此少于 2 次，则只把最新一次作为“最近”。每题的通过率由基线按 Jeffreys 先验 Beta(1/2, 1/2) 估计，最近答对题数的分布为各题 beta-binomial 之和，`p_value` 是在没有变化的前提下得到同样低或更低成绩的概率。p < 0.01 为 `likely_drop`，p < 0.05 为 `possible_drop`。基线少于 2 次时为 `baseline`，不下结论。
- 推理 Token 与耗时只作为线索并列显示，不参与判断。
- 存储：数据目录下独立的 `intelligence.sqlite3`，因为这些结果不能像用量数据库那样从日志重建。只保存结果、模型、Effort、CLI 版本、耗时与 Token 数，不保存回答内容。被停止或中断的测试会记录但不计分。

## 未覆盖

普通 Claude Chat（claude.ai / 桌面聊天）、Cowork、Cloud / Remote 会话以及其他设备的 Codex / Claude 会话没有本地记录，显示为“未覆盖”，不计为零。
