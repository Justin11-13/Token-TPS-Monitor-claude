# AI Usage Monitor 开发计划书

本项目面向 Windows，同时监控 OpenAI Codex 与 Anthropic Claude Code 的本地 Token 用量、请求速度、Session 和可观察额度。采用本地 Collector、独立 Web Dashboard 与系统托盘，保留原有 Desktop/CLI 使用方式。

本文定义目标架构、功能范围、阶段依赖与验收标准，不代表功能已经实现或真实环境已经验证。开发规则见 [AGENTS.md](AGENTS.md)。文档基准日期：2026-10-11；开始实现时重新核对官方文档、已安装版本与实际日志。

## 1. 产品范围与交付边界

### 1.1 定位

- 产品名称：`AI Usage Monitor`；GitHub 仓库：`Justin11-13/Token-TPS-Monitor`。
- 默认完全本地统计、无需 API Key，不修改两家的 Desktop 内部程序，不主动发起模型请求或产生费用。
- 只交付 Windows 桌面版，不设计手机 / 平板版本；Dashboard 在桌面窗口中使用，最小验收宽度 640 px。
- 同时显示原始处理 Token 总量、Input/Output、缓存分类、Reasoning 可用部分、数据质量和监控覆盖范围。
- 第一版先交付双平台只读用量、每日趋势、Session 分析和有证据支持的模型速度比较；增强 Telemetry、额度提醒、托盘和发布随后完成。
- 本轮文档工作只交付本文件与 `AGENTS.md`。工程初始化、真实日志调查、依赖安装和应用开发依据后续明确授权执行。

### 1.2 功能与数据条件

| 功能 | Codex Desktop / 本地 Codex 会话 | Claude Code / Desktop Code | 缺少证据时的行为 |
| --- | --- | --- | --- |
| 自动识别 Provider、Session、Project、Model ID | 从可观察事件解析 | 从可观察事件解析 | Unknown，保留来源和覆盖说明 |
| Input / Output Tokens | 最终请求记录优先，旧快照回退 | 最终 usage 或请求 Telemetry 优先 | 未确认记录标记 Partial，不冒充最终值 |
| Cache Read / Cache Write | Read 按版本语义；Write 仅有字段时 | 按可用缓存字段拆分 | 未提供的分类为 N/A |
| Reasoning Tokens | 独立可靠字段存在时展示 | 仅来源明确提供时展示 | N/A，不从正文估算 |
| 单任务、Session、项目与日/周/月统计 | 支持可观察记录 | 支持主会话与可发现的 Subagent | 展示未归属、待校验和未覆盖部分 |
| End-to-End / Request / Generation TPS | 依据可用时间边界 | JSONL 或启用后的 OTel | 按指标分别降级或 N/A |
| 实时输出 TPS | 需要真正增量 Token 事件 | 需要真正增量 Token 事件 | 显示最近完成请求速度，不伪装瞬时速度 |
| 模型比较、CSV / JSON 导出 | 动态 Model ID | 动态 Model ID | 保留质量、公式、筛选范围和样本数 |
| 额度与 Reset | 已观察的官方快照 | 已有可读快照或另行启用的 Status Line bridge | Stale 或 Unavailable |

普通 Claude Chat、Cowork、Cloud/Remote 和其他设备的会话不默认纳入覆盖。没有本地记录或支持的 Telemetry 时显示“未覆盖”；“未发现记录”与“已确认零用量”必须区分。

### 1.3 本地数据与安装的区别

运行时识别可执行程序和版本，但“安装成功”不等于“存在可解析日志”；有历史日志也不证明应用当前正在运行。诊断分别记录安装状态、路径状态、数据可读性、Adapter 能力与最近活动时间。

## 2. 数据源与 Phase 1 需要确认的事实

### 2.1 候选路径与只读发现

| 数据源 | 候选位置 / 入口 | 发现规则 |
| --- | --- | --- |
| Codex Sessions | `%USERPROFILE%\.codex\sessions\`；已设置 `CODEX_HOME` 时考虑对应目录 | 环境变量只读，不自动新建或修改；确认文件和内部 Session 元数据 |
| Codex 历史归档 | 当前版本存在的 archive 目录 | 确认格式后纳入，不能与原位置重复累计 |
| Claude Code | `%USERPROFILE%\.claude\projects\`；已设置 `CLAUDE_CONFIG_DIR` 时检查对应目录 | 识别主 Session 与实际存在的 Subagent 布局 |
| Claude Desktop Code | 当前安装版本实际产生的本地代理会话目录 | Phase 1 验证；不硬编码一个未经确认的通用路径 |
| Claude OTel | 用户启用后的 Loopback OTLP HTTP endpoint | Phase 3 才接入，默认关闭 |
| Claude Status Line | 用户已有的可读取输出，或授权后的本地 bridge | 不能假设 Status Line 输入自动持久化成外部可读文件 |

默认只发现已知产品目录，允许用户补充路径。不遍历整个磁盘，不读取认证文件，不上传目录或日志。项目路径仅为本机元数据，导出时可改为别名。

### 2.2 官方资料与真实日志的关系

OpenAI 官方 App Server 文档定义了 `thread/tokenUsage/updated` 与额度结构，但通知本身不能证明当前 Desktop 的 JSONL 一定保存同样的请求级字段。本应用第一版不连接或接管 Desktop 的 App Server，不为获取额度读取认证数据；本地记录能力由 Phase 1 证据决定。参考：[OpenAI Codex App Server](https://developers.openai.com/codex/app-server)。

Claude 官方 Monitoring 文档描述请求用量事件及可用的 Trace 时间属性，可作为增强测速的契约参考。具体字段、出口、版本和计时语义仍需验证；Collector 必须过滤所有正文类属性。参考：[Claude Code Monitoring](https://code.claude.com/docs/en/monitoring-usage)。

Claude Status Line 文档提供适用账户下的额度字段，但可用性受账户、版本和运行环境影响。外部监控器不能凭文档假设自己能直接读取这些输入。参考：[Claude Code Status Line](https://code.claude.com/docs/en/statusline)。

### 2.3 诊断输出与能力矩阵

Phase 1 产出脱敏诊断报告，记录产品版本（可得时）、实际路径、样本覆盖时间、事件类型、schema/Adapter 版本、Model ID、最终用量字段、ID 关联、时间边界和额度字段的可用性。不得包含聊天、代码、工具输出或完整原始事件。

每个能力分别使用 `Supported`、`Partial`、`Unavailable`、`Unverified`。未检查的功能不能判为 Unsupported；单条完整样本不能证明全部历史版本都兼容。新增格式先建立样本与 Adapter 测试，再计入正式统计。

## 3. 目标技术栈与架构

| 部分 | 目标方案 | 约束 |
| --- | --- | --- |
| Backend | Python 3.12+ / FastAPI | API 与 Collector 同一受控应用实例 |
| Frontend | React / TypeScript / Vite | 独立 Web Dashboard，发布版由 Backend 提供构建产物 |
| UI | Tailwind CSS / shadcn/ui | 清晰的信息层级，适配桌面窗口与窄窗口 |
| Charts | Recharts | 零值、缺失值、Partial 区间分别表达 |
| Storage | SQLite WAL | 单一受控写入队列，事务、索引与 schema 版本 |
| 文件监听 | watchdog + 周期性 reconciliation | Watcher 是提示；重扫与 checkpoint 保证正确性 |
| Telemetry | 本机 OTLP HTTP Receiver | 初步设计 `/v1/logs` 与 `/v1/traces`；仅启用后开放 |
| 实时更新 | REST + WebSocket | REST 提供事实，WebSocket 提供提交后的更新通知 |
| Windows | pystray / PowerShell Launcher | Edge/Chrome App Mode；可回退普通浏览器 |
| 测试 | pytest / Vitest / Playwright | 固定 Golden Dataset 与授权后的真实日志验收 |

首次工程初始化时选择兼容依赖版本，建议采用 Python `uv` 与 Frontend `npm`，固定 `uv.lock`、`package-lock.json`。现有项目若已确定其他包管理，以实际配置为准；不为写文档安装这些工具。

```mermaid
flowchart LR
    Codex[Codex 本地 JSONL] --> Files[历史与增量 File Collector]
    Claude[Claude 本地 JSONL / Subagents] --> Files
    OTel[用户启用的 Claude OTLP] --> Receiver[Loopback Receiver]
    Files --> Adapters[Provider / Version Adapters]
    Receiver --> Adapters
    Adapters --> Normalize[语义规范化 / 去重 / 来源合并]
    Normalize --> DB[(SQLite WAL)]
    DB --> Analytics[Token / TPS / Quota Analytics]
    Analytics --> API[FastAPI REST / WebSocket]
    API --> Dashboard[React 六页面 Dashboard]
    Analytics --> Alerts[本地提醒 / Windows Tray]
    Launcher[PowerShell Launcher] --> Runtime[单实例与完整退出]
    Runtime --> Files
    Runtime --> Receiver
```

### 3.1 建议模块布局

以下为目标结构，尚未创建。职责独立，避免把解析、数据库、API 与窗口生命周期写进单个脚本。

```text
backend/
  pyproject.toml
  src/ai_usage_monitor/
    adapters/          # Codex / Claude / schema 能力与事件解析
    collectors/        # 文件读取、checkpoint、OTLP 接收
    domain/            # 标准事件、来源、质量、关联与验证
    repositories/      # SQLite schema、事务、查询
    analytics/         # Token、TPS、benchmark、quota
    api/               # REST、WebSocket、输入校验
    services/          # 采集调度、通知、配置生命周期
    windows/           # 实例身份、托盘、受控退出
  tests/
frontend/
  package.json
  src/
    pages/             # Overview / Live / Analytics / Benchmark / Sessions / Settings
    components/
    api/
    types/
  tests/
tests/
  fixtures/            # 合成/脱敏 JSONL 与 OTLP Golden Dataset
  e2e/
scripts/
  start.ps1
  stop.ps1
```

运行数据目标位置为 `%LOCALAPPDATA%\AIUsageMonitor\`，包含 SQLite、自己的配置、脱敏运行日志与实例信息；不得混入 Git 仓库或 Provider 原始数据目录。配置与导出支持用户选择路径，创建或变更遵守当前授权。

## 4. 双平台 Collector 与数据一致性

### 4.1 Codex Adapter

- 优先识别明确的最终请求用量和可确认的唯一 Response/Request ID；当前格式没有这些字段时，保留该限制，不能造 ID 来宣称精确请求计量。
- 回退 `token_count` 时区分累计快照与最近一次用量。相同累计范围按差值计算，不能把每次 total 快照直接累加，也不能同时累计差值与对应的请求事实。
- 恢复、分叉、历史重放、compaction 与累计重置分别识别。累计下降不生成负数，不自动把下降后的全量当新消费；证据不足则标记未分配或待校验。
- 根据事件时刻与明确作用域关联 Model ID、Effort、speed 和 Turn；跨模型的累计差值无法拆分时保持 Unknown，不套用最新模型。
- 可读额度快照独立存储，保留 bucket/window 与来源时间，不主动调用需要登录的接口。

### 4.2 Claude Adapter

- 识别主 Session、恢复会话、assistant 消息/分块、父子关系与 Subagent 请求。usage 记录需保留事件完整性和版本信息。
- 初步用量、重复消息和最终 usage 采用来源优先级修订同一事实。`output_tokens` 很小并不能单独证明是占位值；必须结合最终标记、同 ID 后续修订或可信请求事件验证。
- JSONL 时间戳间隔通常不能直接证明单次模型耗时。缺少明确边界时只提供有说明的任务级估算，不伪造 Request/Generation TPS。
- 父 Session 汇总与子请求不能重复相加。子日志缺失时明确 Partial，父级摘要不能自动当作完整子请求清单。

### 4.3 文件增量与事务

1. 发现文件后识别文件身份，读取已保存 checkpoint，以字节偏移读取新增内容。
2. 仅消费完整行；未完成的 UTF-8/JSONL 行保留到下一轮。启动历史导入也不能把暂时半行判为最终损坏。
3. Adapter 提取白名单字段并验证类型，Normalize 决定新事实、修订、重复或冲突。
4. 在同一事务中提交事实、来源关系与 checkpoint；成功后发送 UI 通知。
5. 文件截断、轮换、替换或移动时重新识别身份与读取起点，依靠业务去重防止重放累计。
6. 非法完整行跳过并记录脱敏错误类别/定位；超长行采用有界处理，不能无限占用内存或卡住所有采集。

Windows 文件锁、短暂 Permission Error 与路径离线采用有限重试和退避；一个源失败不影响其他源。后台 reconciliation 发现 Watcher 遗漏、新目录和归档迁移。

### 4.4 去重与跨来源关联

区分“来源记录身份”和“模型请求身份”。文件路径/offset 只能定位一次读取，不能作为跨复制文件、恢复和分叉的唯一业务去重依据。

- 优先使用 Provider + 可确认的 Request/Response ID，并保存 Session/Turn/attempt 关联证据。
- 没有稳定 ID 时使用已验证的事件作用域和脱敏元数据生成确定性标识；不能只凭相同时间、Token 数或 Model 合并两个请求。
- 相同请求同时存在 JSONL、OTLP Logs、Traces 时，合并 Token 与时间证据；Trace 提供时间不意味着再加一份用量。
- 来源优先级初步为：可信最终请求记录、已确认最终 JSONL、可靠累计差值、未确认快照。具体选择按 Adapter 和字段质量决定，不能简单“最新记录永远胜出”。
- 无法确认两条记录是否同一请求时保留来源与冲突标记：正式总量只纳入可确认的不重复事实，其余另列待校验用量；不能默认合并，也不能把两个来源直接相加。
- checkpoint、事件去重键与业务请求键均有唯一约束；重复导入与重启前后保持总量不变。统计修订可重复计算，不在 UI 中做一次性加法。

## 5. 核心数据模型

以下是最低目标 schema，精确 DDL 与首次初始化由实现阶段完成。已有数据库迁移须另行取得授权。

| Table | 核心字段与责任 |
| --- | --- |
| `sessions` | Provider、source session ID、parent session ID、Project、local/remote coverage、start/end、status、质量 |
| `turns` | Session FK、source turn ID、start/end、duration、status、task category；未知分类独立保留 |
| `requests` | Provider、Request/Response ID、Session/Turn FK、attempt、Model ID、Effort、speed、start/end、TTFT、duration、timing scope、status |
| `token_usage` | Canonical fact/request FK、input raw/fresh、output、cache read/write、reasoning、processed total、quality、finality、active/conflict 状态 |
| `tps_measurements` | request/turn FK、metric kind、numerator、denominator、formula version、TPS、quality、sample_count、排除原因；单请求与聚合分开 |
| `rate_limit_snapshots` | Provider、已观察的 account/host scope、limit/bucket ID、window、used percent、reset、observed at、source、freshness policy |
| `file_checkpoints` | path、file identity、generation、byte offset、last complete event、scan time、状态 |
| `settings` | paths、display timezone、features、alerts、自己的配置版本；无 Provider 凭据 |
| `price_catalog` | Provider、真实 Model ID、input/output/cache rate、币种、单位、effective date、source；初版可为空 |
| `source_events` | 白名单元数据、source type、Adapter/schema version、时间、dedup key、定位、quality；不保存原始 payload |
| `request_sources` | canonical request/fact 与来源事件的映射、关联方法、置信度、优先级与冲突原因 |
| `notification_state` | alert rule、bucket、触发/恢复状态、最近通知时间，防止重启后重复提醒 |

每条 Token 事实可追溯到 Provider、记录类型、来源时间、去重键和来源定位；没有 Request/Turn 时关联可为空，同时标明原因。数据库约束拒绝负数和类型非法值；缺失值保持 `null`，不能入库时补零。

UTC 保存时间，默认按 `Asia/Kuala_Lumpur` 展示和统计。日/周/月查询使用明确的本地边界转换成 UTC `[start, end)`；周从星期一开始。展示时区变化只改变分桶，不重写来源事实。

价格属于独立的可选估算能力：没有有据可查的费率就显示 N/A；API 单价推算不能被展示成订阅账单、真实付款或额度。不得为填充 `price_catalog` 自动联网抓价。

## 6. Token Accounting 与 TPS 引擎

### 6.1 两平台 Token 定义

Adapter 在确认当前版本的字段语义后统一计算：

| 项目 | Codex | Claude |
| --- | --- | --- |
| Processed Input | 已包含 Cache Read 的 Input | Fresh Input + Cache Read + Cache Creation |
| Processed Total | Input + Output | Fresh Input + Cache Read + Cache Creation + Output |
| Fresh Input | Input − Cache Read，仅子集语义确认且数据有效时 | 明确排除缓存的 Input 字段 |
| Reasoning | 若为 Output 子集，只展示分类，不再次加到 Total | 只有独立可靠字段时展示，不猜测数量 |
| Cache Hit Rate | Cache Read / Processed Input | Cache Read / Processed Input |

这是统一统计契约，不是对所有旧日志的格式保证。缓存关系越界、总量不一致或字段缺失需标记质量问题；分母为零或未知时 Cache Hit Rate 为 N/A。

跨平台 Total 是“处理过的 Token 总量”，不是“新输入 Tokens”，也不是严格可比的成本。部分分类缺失时保留已知值、缺失字段与覆盖计数；不能把 `null` 加成零得到看似完整的总量。

### 6.2 三种 TPS

| 指标 | 公式 | 必要条件与含义 |
| --- | --- | --- |
| End-to-End TPS | Output / 任务墙钟秒数 | 任务输出与 start/end 同作用域；可能包含工具、等待和多个请求 |
| Request TPS | Output / 单次请求秒数 | 最终 Output 与同一次请求耗时；表示请求级有效吞吐 |
| Generation TPS | Output / 首 Token 后生成秒数 | 同一次成功流式 attempt 的可靠首 Token 和结束边界；近似生成阶段平均速度 |

仅在可靠语义下可用 `generation_duration = request_duration - TTFT`。若 duration 包含重试/退避、TTFT 来自不同 attempt、非流式 fallback、结束边界包含额外处理或 Output 仍未完成，不能标为 Measured Generation TPS。保留 attempt 和 timing scope，必要时仅提供 Estimated 或 N/A。当前 Claude Trace 文档说明部分 duration 可包括重试，必须在 Adapter 中处理。参考：[Claude Code Monitoring](https://code.claude.com/docs/en/monitoring-usage)。

公式样例（合成数据）：Output 2,400，Request 45 秒，TTFT 5 秒；Request TPS = 53.333…，在满足上述同 attempt 条件时 Generation TPS = 60。示例不得显示在真实 Dashboard 的统计卡片中。

时间单位统一成秒计算；`duration <= 0`、`TTFT < 0`、`TTFT >= duration`、未知结束时间或不一致时拒绝计算，并返回原因。未知 Output 为 N/A；已确认零 Output 且有效时长允许 TPS = 0。

### 6.3 质量与统计口径

| Quality | 语义 | 默认参与 Benchmark |
| --- | --- | --- |
| `Measured` | 当前指标的最终用量与对应边界有明确可信证据 | 是，按相同 metric/method 分组 |
| `Estimated` | 输入有依据，但时间或作用域包含明确估算 | 仅用户选择相同估算方法时 |
| `Partial` | 已知部分数据，但完整性、关联或最终性不足 | 否，另列可观察值 |
| `Unavailable` | 无法有效计算 | 否，返回 N/A 和原因 |

Token quality、timing quality 与 TPS quality 分别记录。Telemetry 来源不能自动获得 Measured；质量按证据决定。请求耗时精确但包含工具/重试时，名称和计时范围仍需说明，不能宣称纯模型流式速度。

- Benchmark 按请求样本计算 Average（算术平均）、Median/P50、P90。分位数使用固定线性插值规则（Type 7）并写入测试。
- 另列 `ΣOutput / ΣRequestDuration` 作为加权有效吞吐，不能替代平均值；并行请求的时长之和不等于整段任务墙钟时间。
- Cache Hit Rate 用汇总 Cache Read / 汇总 Processed Input，不能简单平均每个请求的百分比。
- 每种指标显示有效样本数、排除数、质量组成、时间范围、公式/方法和计时作用域；TTFT 与 Request Count 的样本数可能不同。
- 初步将 20 个有效同组样本作为可配置的比较提醒门槛，不把它宣称为统计显著性保证。低样本显示警示，未知任务类别和混合任务单列。
- 动态读取真实 Model ID，不写死 Sol/Astra/Opus/Sonnet、Effort 支持表或 speed。缺失 speed 为 Unknown；同模型、不同 Effort/Fast 模式分组。
- 任务类别默认手动标注或 Unknown，不读取 prompts 来自动分类。跨模型任务的 End-to-End 指标只归任务，不凭 Output 比例拆成各模型的时长。

## 7. 六个正式 Dashboard 页面

全局筛选包含 All/Codex/Claude、日期范围、Project、Model ID 和数据质量；默认只查询已确认的 canonical facts。真实数据为空时显示来源状态和空态；Demo 只能是显式独立模式，不能写入正式统计库。

| 页面 | 必须实现的功能 |
| --- | --- |
| Overview | 今日/周期处理 Tokens、Output、缓存率、分方法 TPS；双平台趋势、Collector 健康、覆盖范围、额度更新时间 |
| Live Monitor | 可观察活跃 Session/Turn、最近请求、模型与质量、最后事件时间；将 Running 与仅“最近活动”区分，无逐 Token 数据时明确说明速度范围 |
| Token Analytics | 日/周/月趋势，Provider/Project/Model 分类；Input、Fresh、Cache Read/Write、Output、Reasoning 已知部分；UTC 与本地分桶说明 |
| Model Benchmark | Average/Median/P90 TPS、Average TTFT、Total Output、Request Count、Average Request Duration、Cache Hit Rate、Effort、speed、样本数与准确度；同方法同类别筛选 |
| Sessions | 按项目、Session、Turn、请求查看元数据与用量，父子/Subagent 关系，混合模型、恢复/分叉、未归属与待校验记录；支持分页 |
| Settings | 路径与诊断、显示时区、采集状态、Telemetry opt-in、额度过期策略、提醒、导出与隐私；外部配置变动展示精确预览 |

图表不把未知区间填成零。总量卡片显示统计范围与 Partial 覆盖；不以动画跳动的数字伪装实时 Token 流。页面所有计算依赖 Backend 的统一契约，Frontend 只负责展示与交互。

### 7.1 实时通讯与导出

- WebSocket 在事务提交后发出带 revision/sequence 的范围更新通知；Frontend 去重、节流并通过 REST 重新读取对应数据。
- 断线重连、浏览器休眠、Collector 重启和遗漏 revision 都可以补齐；多窗口不能重复增加统计值。
- CSV/JSON 导出与页面使用同一筛选与事实来源，包含 Provider、Model、时间区间/时区、各 Token 分类、来源质量、TPS 方法、样本数和缺失说明。
- CSV 防止项目名等文本字段触发表格公式注入；JSON 保留 `null`，CSV 未知值留空并提供 quality/reason 字段。
- 导出仅写用户选择的本地目标，默认排除完整项目路径、来源绝对路径和正文；对外发送需单独授权。

## 8. API 与本地安全设计

以下为候选契约，实施前固定类型与响应模型。正式 API 统一使用 `/api/v1`；Collector 的 OTLP 协议路径独立。统计日期、时区、Provider、Model、quality、metric/method、task category 与分页参数都须验证。

| Endpoint | 责任 |
| --- | --- |
| `GET /api/v1/health` | 应用实例 ID、schema、Collector 状态、最近成功采集与脱敏错误计数 |
| `GET /api/v1/diagnostics` | 安装/路径/Adapter 能力与覆盖说明，无原始日志 |
| `GET /api/v1/overview` | 汇总、方法分组、质量与覆盖 |
| `GET /api/v1/live` | 活跃状态与最近请求；不伪造 Token 流 |
| `GET /api/v1/analytics/usage` | 统一日/周/月用量序列 |
| `GET /api/v1/benchmarks` | 依筛选输出指标、样本、排除原因和方法 |
| `GET /api/v1/sessions` / `GET /api/v1/sessions/{id}` | 稳定排序分页与可追溯详情 |
| `GET /api/v1/quotas` | 各 bucket/window 的官方观察值与 freshness |
| `GET /api/v1/settings` / `PATCH /api/v1/settings` | 本应用设置；不能借此静默写 Provider 外部配置 |
| `POST /api/v1/telemetry/preview` | 检查能力并生成精确 diff、endpoint 与备份/恢复方案 |
| `POST /api/v1/telemetry/enable` / `POST /api/v1/telemetry/disable` | 对应用户明确确认的配置版本，拒绝过期预览 |
| `GET /api/v1/exports/usage.csv` / `GET /api/v1/exports/usage.json` | 同口径脱敏导出 |
| `WS /api/v1/events` | 已提交事实的更新通知与 revision |
| `POST /v1/logs` / `POST /v1/traces` | 启用后的 OTLP HTTP 接收，按协议返回，默认不接收 |

### 8.1 安全边界

- Backend 默认 `127.0.0.1:8000`；Collector 候选 `127.0.0.1:4318`，可配置。端口冲突不结束未知进程，不自动转为 `0.0.0.0`。
- 发布版 Dashboard 与 API 同源；开发时只允许明确的本机 Vite Origin。校验 Host/Origin，不能使用任意 Origin 或宽松 CORS；阻止网页跨源发起配置修改和 OTLP 写入。
- 仅接收 Loopback 连接；限制 Content-Type、body、解压后大小、嵌套深度、单批事件数和解析时间。初步 body 上限 4 MiB，Phase 3 根据合成批次测量后固定并测试边界。
- OTLP 至少支持当前 Claude 版本实际使用的 HTTP encoding；若提供 JSON 与 protobuf 两种，分别建立协议测试。不能把一个随意 JSON POST 宣称为完整 OTLP 实现。
- Receiver 只提取用量与时间白名单；unknown/content attributes 不入库、不写运行日志。默认不配置 prompts、tool details、详细 beta tracing 或远端 exporter。
- 运行日志有容量上限与脱敏策略；自动删除/轮换涉及删除文件时先取得用户对相应保留策略的明确授权。

### 8.2 Telemetry 配置的可恢复性

默认关闭，只读模式完整可用。先生成配置预览，不自动改 `.claude` 配置、环境变量或用户 Status Line。优先提供只影响该 Claude 启动进程的设置方案；持久设置必须说明作用域。

启用流程：确认当前版本支持的本机出口 → 展示精确写入与备份 → 用户明确启用 → 验证 Loopback Receiver → 写入本应用拥有的字段 → 检查实际事件。端口或出口能力不满足时保持关闭，不退回远端发送。

停用恢复前比较当前值与本应用最后写入值。仍相同时恢复原状态；用户已改过的字段保留并显示冲突，不静默覆盖或删除原有环境变量。记录“原来缺失”与“原来为空”的区别，备份和 manifest 不包含认证信息。

没有可用的安全 TTFT 出口时，Generation TPS 保持 N/A；不为了显示这个指标自动启用具有额外隐私影响的 beta 配置。

## 9. 额度、提醒与 Windows 生命周期

### 9.1 额度模型

额度不可由固定 Token 上限反推。显示已观察的真实窗口与 bucket；5 小时/7 天只是常见目标，不写死所有 Provider 都有相同窗口。保留来源中的 scope，无法确认是否同账户时不合并两个 scope。

| 状态 | 规则 |
| --- | --- |
| `Official/Observed` | 来自可确认的官方来源快照，仍在设定 freshness 范围内；展示来源与 observed time |
| `Stale` | 已有快照，但超过 freshness 阈值或采集源失联；冻结旧值，并展示过期时间 |
| `Unavailable` | 没有快照、字段缺失或范围不可确认；显示原因而非 0% |

剩余额度为 `100 − used_percent`，仅对有效且语义明确的官方百分比计算，显示限制在合理范围；非法值标记问题，不能悄悄变成看似正常值。`reset_at` 是服务端观察的时间，倒计时结束不证明额度恢复；只有新快照确认降低或恢复时才改变状态。

支持按 bucket/window 配置阈值、迟滞、冷却、静默时间和恢复提醒；只对新鲜且可确认的状态触发。通知状态持久化防止重启重复弹出，不对 Stale 数据重复通知。通知仅使用本机 Tray/Windows 能力，不自动发邮件或外部消息。

### 9.2 启动与退出

- PowerShell Launcher 先验证本应用单实例锁/Windows named mutex，结合实例 ID、启动时间、可执行路径和健康握手确认身份；端口占用或 PID 文件不足以证明是自己的 Backend。
- 存在健康实例时只打开现有 Dashboard。并发双击启动必须只产生一个 Collector/Backend；陈旧实例信息或 PID 复用不导致误杀其他应用。
- Backend 提供静态构建产物，Edge/Chrome App Mode 优先，找不到浏览器时回退可用的默认浏览器。关闭页面/窗口后 Collector 继续运行。
- Tray 显示本机采集状态、可观察额度与健康；菜单至少包含 Open Dashboard、Pause/Resume Collection、完整退出。
- 暂停停止新增采集，保留 checkpoint；恢复追读未消费记录。完整退出停止接收、排空已接收队列、提交事务、关闭 Watcher/WS/DB 并释放实例锁，只影响本应用。
- 后台异常记录脱敏错误并恢复可恢复的 Collector；数据库损坏等不能安全恢复的问题显示明确降级状态，不能删除数据库或重建成空库来假装成功。
- 开机自启与安装为可选功能，写 Registry/Task Scheduler/Startup 或系统级位置前展示并取得授权；不默认安装 Windows Service。

## 10. 六阶段开发与验收门槛

先做只读版本的依赖顺序为 **Phase 1 → Phase 2 → Phase 4A**；之后 **Phase 3 → Phase 4B → Phase 5 → Phase 6**。六阶段保留原编号，Dashboard 可先于增强 Telemetry 交付，避免为了测速阻塞真实用量统计。阶段验收描述目标，不充当完成日志。

### Phase 1 — 环境检测与数据验证

**输入：** 用户授权的本机只读调查、已知候选路径、实际安装与版本。

**实现：** 路径与安装检测、有限采样、事件/schema 分类、最终 Token/ID/模型/时间/额度字段验证、数据覆盖能力矩阵。只创建脱敏诊断元数据；固定样本采用合成或明确脱敏版本。

**通过门槛：** 每个支持功能可指向字段与样本证据；未发现 Claude 数据时如实标为未覆盖。最终请求记录不可得、旧快照范围不清或 Desktop Code 路径不明均显式降级，不承诺精确能力。

### Phase 2 — 双平台 Token Collector

**输入：** Phase 1 确认的 schema 与 Golden Dataset。

**实现：** 工程初始化、初始 SQLite schema、独立 Codex/Claude adapters、历史导入、增量监听、checkpoint、canonical facts、恢复/分叉/Subagent 和跨来源关联框架；只读查询 API。

**通过门槛：** 固定总量与人工答案一致；重复文件、重复事件、恢复/分叉、主子会话汇总、重启重扫均不重复计数；模型归属与未知值正确；半行/坏行/轮换/崩溃恢复不遗漏可观察完整事件。

### Phase 3 — TPS 与 Claude Telemetry

**输入：** 可靠用量事实、已验证计时语义，用户对需要的外部配置变动明确 opt-in。

**实现：** 三种 TPS、质量与排除原因、Loopback OTLP Receiver、Logs/Traces 请求关联、配置预览/备份/停用恢复、请求大小与来源校验。没有安全 TTFT 来源时只完成 Request TPS，不伪造 Generation TPS。

**通过门槛：** 公式与边界样本通过；Trace/Logs/JSONL 同请求只算一次；重试、非流式与部分计时不被标为精确生成速度；Collector 未启用时不采集；配置恢复不覆盖后续用户变动。

### Phase 4 — Dashboard 与模型分析

**Phase 4A：** 六个页面的只读能力、真实 Token 趋势、Session/请求详情、动态 Model ID、来源/质量/覆盖、可得的 End-to-End 或 Request 统计、CSV/JSON 导出、实时通知和正确空态。Telemetry 设置只展示能力和默认关闭状态，不伪装可用增强测速。

**Phase 4B：** 接入 Phase 3 的请求指标、TTFT、Generation TPS、同方法/任务类别/Effort/speed 的 Benchmark，样本数、Median/P90 和比较门槛。

**通过门槛：** 页面总量与 API/SQLite 的同筛选结果一致；导出口径一致；断线重连无重复累计；关键 Playwright 流程通过；未知值、错误、少样本、无数据和 Partial 都可理解。

### Phase 5 — 额度与通知

**输入：** 已有可读额度快照；若需 Claude Status Line bridge，另有明确配置授权。

**实现：** 动态窗口/bucket、freshness、Reset 展示、阈值/恢复提醒、去重通知状态和 Windows Tray。已有 Status Line 保留，只修改明确归本应用的集成字段。

**通过门槛：** Stale 值冻结、无数据非零值、Reset 到时不自行恢复；仅新鲜官方观察值触发通知；多 bucket、重启、静默时间与恢复提醒样本通过；无 Claude 额度来源时其余功能仍可用。

### Phase 6 — Windows 发布与完整测试

**输入：** Phase 2–5 的功能与检查通过；实际 Windows 生命周期验收授权。

**实现：** Launcher 单实例、浏览器 App Mode、托盘生命周期、暂停/追读/完整退出、发布构建与可复现本地启动。第一步交付便携启动方式，之后根据授权提供安装包与可选开机自启。

**通过门槛：** 并发启动没有重复 Backend；关闭页面仍采集；PID 复用不误杀；正常/异常退出恢复正确；中文与空格路径可用；实际 Codex/Claude 日志核对通过或明确未覆盖。生成发布产物不等于获得对外发布许可。

## 11. Golden Dataset 与验收测试

### 11.1 固定样本与人工答案

Fixtures 保存允许的计量元数据和人工确认的 expected 结果，标注 Adapter/schema 版本。禁止提交实际 prompts、代码、工具输出和凭据；人工答案不能由待测实现生成。

基础 Token 示例：

| 合成请求 | Input / Fresh Input | Cache Read | Cache Write | Output | Reasoning | Processed Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Codex A | 1,000（包含 Read） | 600 | 未提供 | 200 | 80（Output 子集） | 1,200 |
| Codex B | 800（包含 Read） | 500 | 未提供 | 100 | 40（Output 子集） | 900 |
| Claude A | 300（Fresh） | 1,000 | 200 | 400 | 未提供 | 1,900 |
| Claude B | 100（Fresh） | 200 | 0 | 200 | 未提供 | 500 |

人工确认：Codex Total = 2,100，Claude Total = 2,400，双平台 Processed Total = 4,500，Output = 900。已知 Reasoning = 120，但 Claude Reasoning 未知，不能宣称完整 Reasoning Total 为 120。Codex Fresh Input = 700，Claude Fresh Input = 400。重复导入任意来源后这些已确认总量不变。

补充 TPS 样本固定 2,400 Output / 45 秒 / 5 秒 TTFT，验证 Request = 53.333…、满足条件的 Generation = 60；同值但 duration 含重试的样本必须采用不同质量或 N/A。

### 11.2 验收矩阵

| 测试 | 合格条件 | 主要层级 |
| --- | --- | --- |
| Codex 最终用量与旧累计快照 | 与人工有效记录一致，两个表示不同时累计 | pytest unit/integration |
| Claude 初步/最终 usage 修订 | 小 Output 不凭数值误判，最终来源修订而非相加 | pytest unit/integration |
| Token 语义与未知值 | Cache/Reasoning 不重复加，非法值拒绝，缺失不补零 | pytest / Vitest 展示 |
| TPS 与计时作用域 | 单位、公式、零时长、TTFT、重试、fallback、未知结束均正确 | pytest |
| 多 Session / Subagent | 不遗漏可观察请求，不叠加父级汇总 | pytest integration |
| 恢复 / 分叉 / 复制 / 重放 | 继承历史不算新调用，不同真实请求不因相同 Tokens 合并 | pytest integration |
| 模型 / Effort / speed 切换 | 实际请求归属正确，缺失为 Unknown | pytest / API / Playwright |
| 重启与事务故障 | checkpoint 与用量原子性；恢复后无丢失与双计 | pytest integration |
| 半行、UTF-8、坏行与大文件 | 有界增量读取，异常不阻塞健康来源 | pytest integration / 性能样本 |
| 轮换、截断、同路径替换 | 文件身份与业务去重正确 | pytest integration |
| OTLP Logs / Traces / JSONL 合并 | 同请求只计一次；弱关联显示待校验 | pytest integration |
| OTLP 默认关闭与输入边界 | 默认拒绝采集；错误格式、过大/解压数据、非法来源受限 | pytest integration |
| Telemetry 配置与恢复 | 未确认不写；原值准确恢复；并行用户改动不覆盖 | pytest integration / 授权后的本机验收 |
| 时区 / 周月边界 / 排序分页 | UTC 保存、本地 `[start,end)` 正确，不重复漏项 | pytest / Vitest |
| Benchmark Average / P50 / P90 | 固定统计规则、样本数和方法隔离，Unknown 单列 | pytest / Vitest |
| Dashboard 与断线重连 | 所有页面关键流程、REST/WS 更新、空态/Partial、导出一致 | Playwright |
| 额度过期与 Reset | 旧值冻结，Reset 到点不自动归零，通知不重复 | pytest / Vitest / Windows 验收 |
| Backend 错误与恢复 | 可恢复采集隔离；严重故障明确显示，不删除历史库 | pytest integration |
| Launcher / Tray / 浏览器生命周期 | 双击单实例、窗口关闭继续采集、完整退出、暂停追读、身份验证 | Windows 集成/手工验收 |
| 隐私与网络行为 | 无正文/凭据落库或导出；默认无外发；Telemetry 只到 Loopback | fixture sentinel 检查 / 本机网络验收 |
| 真实 Codex / Claude 用量 | 授权后与本机实际产生的有效最终记录逐项核对 | 实际日志验收 |

### 11.3 检查命令与证据标准

当前文档阶段没有 `pyproject.toml`、`package.json`、lockfile 或应用代码，因此不执行 pytest/Vitest/Playwright，也不安装依赖。当前检查是 Markdown 文件、链接、结构、敏感信息、规则与计划的一致性和 Git diff。

工程初始化时应固定以下候选命令及真实 scripts，然后以仓库配置为准：

| 检查 | 候选命令与目录 | 启用条件 |
| --- | --- | --- |
| Backend tests | 在 `backend` 执行 `uv run pytest` | pytest 已在项目配置中定义 |
| Backend lint | 在 `backend` 执行 `uv run ruff check .` | Ruff 已纳入开发依赖与配置 |
| Backend typecheck | 在 `backend` 执行 `uv run mypy src` | 类型工具与规则已配置 |
| Frontend unit | 在 `frontend` 执行 `npm run test -- --run` | script 使用 Vitest |
| Frontend lint / typecheck | 在 `frontend` 执行 `npm run lint`、`npm run typecheck` | scripts 实际存在 |
| Frontend build | 在 `frontend` 执行 `npm run build` | Vite build 与类型检查已配置 |
| E2E | 按最终测试目录执行 `npx playwright test` | Playwright、测试服务与 fixtures 已配置 |
| Windows 生命周期 | 授权后用实际 `scripts/start.ps1` / `scripts/stop.ps1` 与托盘操作验收 | 相关模块已实现，不能误杀其他进程 |

每次交付报告实际命令、结果、未执行原因和证据层级。Golden Dataset 通过不等于当前 Desktop 版本已实测；浏览器模拟通过不等于托盘/开机启动已验证。

真实环境验收只在获得本机调查授权后进行，不为增加样本主动购买、调用模型或发送聊天内容。缺少某个平台的真实数据时，可交付其 Adapter 的固定样本验证，但必须保留真实环境验证缺口。

## 12. 性能、可靠性与范围控制

- 大日志使用有界分块与持久 checkpoint，日常增量不得重新读取全文件；历史导入可后台执行并展示进度与错误计数。
- 为 Provider、时间、Session、Model 与业务去重键建立索引；SQLite 使用忙等待/有限重试，读写隔离，避免 WS 广播持有长事务。
- 性能目标初步为：完整事件到达并被读取后，普通本机负载下 P95 Dashboard 更新在 2 秒内；不把 Provider 尚未刷盘的延迟算作 Collector 延迟。Phase 1–2 固定机器、文件数和合成数据规模后制定可重复预算。
- 用至少 100 MiB 合成历史及多文件持续写入做性能样本；记录导入速度、增量读取量、CPU、内存和 UI 延迟。目标不达标时优化相关路径，不牺牲正确性或扩大读取权限。
- 不无限保存重复 OTLP payload，不为每次页面访问重算全部历史；聚合可缓存但必须随 canonical fact 修订失效。
- unknown schema 不静默按已知格式处理；诊断升级 Adapter 后可从原始只读日志重建事实，涉及删除旧库或迁移先取得授权。
- 第一版不包含远程同步、账号登录、自动抓价、订阅账单推算、普通 Chat/Cowork 全覆盖或主动跑分请求。后续扩展必须有新的数据来源、隐私边界和验收依据。

## 13. 关键风险与处理原则

| 风险 | 处理与可接受降级 |
| --- | --- |
| Provider 日志格式变化 | Adapter/version 能力矩阵与 Golden Dataset；未知格式隔离并标明 |
| 请求 ID / 最终性不足 | 保留可靠 Session 统计和未归属用量；不宣称精确 Request Count/TPS |
| 累计快照无法跨模型拆分 | Unknown attribution 与 Partial；不把差值全部归末次模型 |
| Claude Desktop Code 路径不可读 | 设置支持用户提供路径；无法取得数据时明确未覆盖 |
| Claude JSONL 不完整 | 最终来源优先，OTel 可选；没有增强来源时保留 Partial |
| Trace duration 含重试或非流式 | timing scope/attempt 明确；Generation TPS 降级或 N/A |
| JSONL / Logs / Traces 关联不足 | 冲突待校验区与保守总量；禁止猜测关联与重复相加 |
| 额度来源缺失 / 过期 | Unavailable / Stale，不从 Tokens 外推，不到点自行恢复 |
| 并行启动 / PID 复用 | named mutex 与实例健康身份；不根据单一 PID/端口杀进程 |
| 本机隐私泄露 | 白名单、合成 fixtures、导出脱敏、Loopback、无原始 payload |
| Windows 打包兼容 | 便携 Launcher 先验收，安装包与开机自启按授权补充实测 |

## 14. 参考资料与重新核对要求

这些资料帮助确认契约，不能代替本机实际日志与版本验证。实现前重新打开相关官方资料；Provider 适配以可观察字段为准，不把社区示例当作完整格式保证。

- [OpenAI Codex App Server](https://developers.openai.com/codex/app-server)：用量更新通知与额度字段契约；不保证本地 JSONL 同步拥有全部字段。
- [OpenAI Codex Configuration Reference](https://developers.openai.com/codex/config-reference)：配置与环境作用域参考；本应用不因此获得修改 Provider 配置的授权。
- [Claude Code Monitoring](https://code.claude.com/docs/en/monitoring-usage)：请求计量与可用时间证据的参考；具体出口、版本、重试和隐私设置需实测。
- [Claude Code Status Line](https://code.claude.com/docs/en/statusline)：适用额度字段的参考；外部读取与 bridge 配置需单独确认。

最终验收以 Token Accounting 正确、不重复累计、来源与测量等级明确、覆盖边界诚实、原始日志只读和 Windows 生命周期可运行为准；页面能够打开只是其中一项。
