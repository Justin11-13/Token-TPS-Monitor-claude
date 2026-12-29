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

- Codex：启动一个独立的 `codex app-server`（stdio JSON-RPC，不连接 Codex Desktop 的实例），`initialize` → `thread/start`（只读沙箱、`approvalPolicy: never`）→ `turn/start`，读取 `item/agentMessage/delta`、`item/reasoning/*Delta`、`thread/tokenUsage/updated`、`turn/completed`。优先使用 npm 安装的原生 Codex CLI，其次查找 Codex Desktop 自带的 CLI。测速线程使用简短的 `baseInstructions`，关闭项目文档加载、搜索和可配置的工具。页面预选和定时测速均用 `low`，手动选择的档位会传入 `turn/start`。选择 CLI 默认档位时从 `thread/start` 响应读取可用的设置。成功时按服务端返回的模型记录，包含 `model/rerouted` 通知。`codex exec --json` 只在结束时输出整条消息，不能用于实时测速。
- Claude：`claude -p --output-format stream-json --verbose --include-partial-messages --tools "" --strict-mcp-config`，读取 `stream_event` 的 `content_block_delta`（`text_delta` / `thinking_delta`）与 `result.usage`。Claude Desktop 自带的 CLI 单独运行时没有登录凭据，需要用户自己登录一次（Settings → CLI setup、`scripts\login.bat` 或在终端运行 `claude auth login`）；登录过期且无法刷新时（`Failed to authenticate`）同样归类为 `claude_not_logged_in`，重新登录即可；`--bare` 只接受 API Key，不使用。
- Codex 的 CLI startup 从本机准备测速计到发出 `turn/start`，仅在当前测速界面展示。TTFT 和 First text 分别计到首个流式输出和首个正文片段，起点都是原始请求发出时间。发生重试时，这两项和端到端耗时包含等待重试的时间。每次重试清空待发送文字、用量与流式时间边界，成功后优先使用最后一次请求的用量。没有新的用量时 TPS 显示 N/A。
- 指标使用同一单调时钟。空增量不启动计时。Streaming TPS = 回答 Token（输出 − 推理）÷ 回答首末增量间隔，要求至少 20 个回答 Token 和 300 ms。Generation TPS = 全部输出 ÷ 首末增量间隔，质量为 Estimated。如果已知存在推理 Token 而流式窗口只覆盖正文，则这项读数不可用。历史查询和榜单都应用这条规则，保留原始记录。End-to-End TPS = 输出 ÷ 请求到完成。界面在首末正文片段间隔达到 300 ms 后按最近至多 1.5 秒的字符数除以 4 和窗口秒数估算 tok/s，标注 Live estimate。最终 tok/s 使用 CLI 报告的用量。缺少推理计数时正文和生成速度均为 N/A。读线程在解析前记录到达时刻。推理开始事件单列，不触发首个输出。分片可能包含多个 Token。工具调用或多个请求混入时不计成绩。
- 手动和定时测速只用 Standard 的 350 词 TCP 题。POST `/api/v1/speedtest/runs` 的 `profile` 可省略或填写 `standard`。旧 Quick 历史由 `meta` 的 `speedtest_profile:<run_id>` 识别，单独统计。

- 完成的测试也进入 Model Benchmark。历史 Quick 使用 `codex.quick.speedtest` / `claude.quick.speedtest`，Standard 使用 `codex.speedtest` / `claude.speedtest`。Generation 使用 Generation TPS，Request 使用 End-to-End TPS（一次请求即整个任务）。它们是固定提示词，不与真实任务合并，也不进入 End-to-End 指标；CLI 为测试写下的会话按工作目录从真实任务排名中排除。

## 智能测试（Intelligence Test）

题库参数 `suite` 适用于 GET `/api/v1/intelligence`、GET `/api/v1/intelligence/status` 和 POST `/api/v1/intelligence/runs`。默认 advanced（版本 10，60 题），standard（版本 8，24 题）兼容 combined，professional（版本 11，120 题），full（版本 12，300 题）。reasoning 和 knowledge 使用版本 7 和 9。运行期间状态接口返回实际在测题库。各档只共享相同题目的历史调度时长，成绩与基线独立。

[AA-Omniscience Public v1.1](https://huggingface.co/datasets/ArtificialAnalysis/AA-Omniscience-Public-v1.1) 公开 CSV 与许可证在 `services/aa_public`。Standard 知识题号为 56、23、109、88、154、156、209、205、224、244、285、259。Advanced 和 Professional 分别含 30、60 道固定知识题及同量推理题，Full 使用完整公开集。使用原文加本地短答格式，UNKNOWN 记作未作答，按既有正确率计分。原始题库仅后端读取，浏览器不接收答案。综合模式优先用两道知识题做初始检查，再调度长题，缺少时长时可使用两个单项模式相同模型和档位的同题时长。不会混入其他模式的成绩。

题面动画使用当前固定题目、CLI 可观测阶段和单调时钟计时。接口的 `run.activities` 列出全部在途题目，`run.activity` 保留第一道在途题供旧客户端使用。两者都不含标准答案、回复文本或推理内容。用户启动测试后，动画随答题进度自动播放。固定题库在 `services/intelligence_suite.py`（`SUITE_VERSION`），每题一次独立请求，通过与 Speed Test 相同的 CLI 驱动发出。题目或答案改变时必须提高 `SUITE_VERSION`；不同版本的结果不合并。

- 调度规则为 Codex 连续两次请求成功后最多并行两题，Claude 始终串行。每题独立启动进程。Codex 按同题库版本、同模型、同档位最近五轮的逐题耗时中位数安排顺序。已中断轮次仅提供已完成题目的时间，不计入评分。实际模型不匹配和错误样本均排除。有效时间至少覆盖剩余题目的一半且不少于三道时，先用较短的题完成串行检查，并行阶段长题优先。未知耗时用已知题目的中位数排队，综合模式的未知知识题按短题处理。历史不足时单项模式保持题库顺序。按题号展示和存储判分结果，允许后发先到。限流或手动停止时取消在途请求，整轮不计分。每题时间仍单独计量。并行时各题耗时相加可能大于整轮墙钟耗时。
- 智能测试允许模型使用工具和解释。Codex 使用只读沙箱、实时搜索和命令行计算，Claude 使用安全模式并开放 WebSearch、WebFetch。检索可能向外部服务发送题目相关查询。实际工具可用性取决于 CLI、模型与网络。旧版闭卷记录保留，独立于新版成绩和耗时。
- 判分优先提取最后一个明确标注的答案，否则取末尾非空行。规范化后与参考答案匹配，得到 `correct` / `wrong` / `no_answer`。工具使用不影响计分，超时和服务错误不计分。正确率 = 正确 ÷ 已计分，区间为 95% Wilson 区间。
- 模型归属：按请求的模型与 Effort 分组。请求别名（如 `opus`）或默认模型时记录实际响应的模型；请求的具体模型被换成另一个时仍归入请求的模型，并在详情中说明。
- 降智检查：最近一次测试前 24 小时内的测试为“最近”，其余为基线；若基线因此少于 2 次，则只把最新一次作为“最近”。每题的通过率由基线按 Jeffreys 先验 Beta(1/2, 1/2) 估计，最近答对题数的分布为各题 beta-binomial 之和，`p_value` 是在没有变化的前提下得到同样低或更低成绩的概率。p < 0.01 为 `likely_drop`，p < 0.05 为 `possible_drop`。基线少于 2 次时为 `baseline`，不下结论。
- 推理 Token 与耗时只作为线索并列显示，不参与判断。
- 存储：数据目录下独立的 `intelligence.sqlite3`，因为这些结果不能像用量数据库那样从日志重建。只保存结果、模型、Effort、CLI 版本、耗时与 Token 数，不保存回答内容。被停止或中断的测试会记录但不计分。

## 未覆盖

普通 Claude Chat（claude.ai / 桌面聊天）、Cowork、Cloud / Remote 会话以及其他设备的 Codex / Claude 会话没有本地记录，显示为“未覆盖”，不计为零。
