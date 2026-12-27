# AGENTS.md

## 项目与授权范围

本项目为 **AI Usage Monitor**，监控 OpenAI Codex 与 Anthropic Claude Code 的可观察本地用量。GitHub 仓库为 `Justin11-13/Token-TPS-Monitor`。完整目标、阶段与验收见 [DEVELOPMENT_PLAN.md](DEVELOPMENT_PLAN.md)。

- 采用 Windows 本地 Collector、SQLite、FastAPI、独立 React Web Dashboard 与系统托盘；不使用 Electron，不依赖远程数据库或商业 Tracking 服务。
- 只做 Windows 桌面版：不开发或设计手机 / 平板版本（原生 App、PWA、手机布局或手机尺寸测试）。Dashboard 只适配桌面窗口，最小验收宽度 640 px，即 1080p 屏幕在 150% 缩放下的半屏窗口。
- 默认完全本地、无需 API Key，保留用户原有 Codex Desktop 与 Claude 工作方式。
- 本文和开发计划不是执行授权。用户只要求文档、讨论或暂停时，不开始实现、安装、真实日志扫描、服务启动或发布。获得开发授权后，自主完成授权范围内的调查、实现、测试、修复和复测。
- 普通 Claude Chat、Cowork、Cloud/Remote 以及其他设备的会话，只有存在支持的数据源时才计入覆盖范围；缺失数据不能显示为零用量。

## 开工与协作

- 开工阅读适用的 `AGENTS.md`、`CLAUDE.md`、`README`、开发计划、包配置和 lockfile；不存在的文件不得假设已存在。较近目录的规则优先，并尊重用户当前授权。
- 运行 `git status`，识别并保护用户原有未提交改动与并行工作。优先使用 `rg` 搜索；只修改任务相关文件，沿用现有架构、风格与包管理。
- 不随意重构、引入依赖或改变技术选型。交付完整、模块化、可维护的实现；不得用伪代码、占位逻辑、静默 TODO 或模拟数据充当真实功能。
- 仅用户或适用规则明确要求时使用子代理；多人修改时明确文件归属，不能撤销他人改动。
- 用中文简洁汇报，代码、命令、路径、Model ID 和 UI labels 保留原样。每次只提出一个关键问题；常规可逆实现自主处理，仅阻塞或需授权操作时提问。

## 技术与模块边界

- 目标栈：Python 3.12+ / FastAPI / SQLite WAL / watchdog；React / TypeScript / Vite / Tailwind CSS / shadcn/ui / Recharts；Windows pystray 与 PowerShell Launcher；pytest / Vitest / Playwright。
- 首次工程初始化时确定兼容版本与包管理并固定 lockfile；以后从项目配置读取真实命令，不能把计划中的候选命令声称为已运行检查。
- Provider adapters 只负责解析与能力识别；Collectors 负责增量读取和接收；Normalization 负责语义与来源合并；Repository 负责事务和持久化；Analytics 统一计算；API 与 UI 不重复实现统计公式。
- SQLite 是持久事实来源；通知在事务提交后发送。WebSocket 只提示更新，断线重连后通过 REST 补齐，不凭消息重复累计 Tokens。
- UTC 保存时间，按配置时区分桶和展示；默认显示时区为 `Asia/Kuala_Lumpur`。所有时间单位、区间边界和分页排序必须明确。

## 采集、去重与隐私

- 原始 Codex/Claude 日志只读，禁止修改、删除、截断或重写。扫描范围限定在已发现或用户指定的数据目录，不搜索登录凭据、浏览器资料或无关文件。
- 默认不保存或导出 prompts、聊天正文、代码、工具参数/输出、登录数据或原始 JSONL/OTLP payload。使用明确的字段 allowlist；诊断只保存脱敏元数据与错误分类。
- 每个用量事实保存 Provider、来源类型、来源时间、Adapter/schema 版本、来源定位、去重键、质量以及可确认的 Session/Turn/Request 关联。
- 可确认的唯一 Request/Response ID 优先；旧快照按明确的累计范围求差。累计下降、模型切换、恢复/分叉、Subagent、复制文件与双数据源必须有固定样本验证。
- File offset 是字节偏移。只提交完整行；事件、去重结果与 checkpoint 原子提交。处理半行、非法 JSON、UTF-8、多写入者、轮换、截断及同路径文件替换。
- 父 Session 与 Subagent 各记录请求事实；项目总量不能再次累加父级汇总。继承的分叉历史不能算作新调用。
- JSONL、OTLP Logs 与 Traces 对同一请求进行关联和来源优先级合并，不能各加一次。关联证据不足时标记冲突/待校验，不能猜测合并或默认重复相加。
- 单个文件或事件异常不能停止全部 Collector；保留可恢复状态、有限重试、健康状态和不含敏感内容的错误记录。

## Token、TPS 与额度的硬性规则

- 缺失值用 `null` / `N/A`；已知零才用 `0`。Token 数必须为有效的非负整数，时长和时间戳必须通过单位与范围验证。
- Codex 的 Cached Input 在适配器确认语义后视为 Input 子集，Reasoning Output 视为 Output 子集，不能重复相加。
- Claude 的 Fresh Input、Cache Read、Cache Creation 按已验证的来源定义合并；Reasoning 没有独立可靠字段时显示未知，不估算。
- 不盲信 Claude JSONL 的初步 usage；不能仅因 `output_tokens` 为 1–2 就判为无效，也不能把它直接当最终真实用量。采用版本、事件完整性及最终来源证据。
- `End-to-End TPS = output_tokens / task_duration_seconds`；`Request TPS = output_tokens / request_duration_seconds`；`Generation TPS = output_tokens / generation_duration_seconds`。
- 只有同一次成功流式 attempt 的最终用量和可靠时间边界才能计算 Generation TPS。`duration - TTFT` 必须同一时间基准且不混入重试；不满足时降级或显示 `N/A`。
- 使用 `Measured`、`Estimated`、`Partial`、`Unavailable`，分别保存 Token 与 timing 质量；TPS 不能高于最弱输入的质量。请求级有效吞吐不能标为纯流式生成速度。
- 没有逐 Token/增量 Token 事件时，不显示实时输出 TPS；Live Monitor 可以显示采集状态、已观察用量和最近完成的请求速度。
- 模型、Effort、Fast/Normal 从事件读取，缺失为 Unknown；不得把 Session 末次模型套到全部历史请求，不把缺失 speed 当 Normal。
- Benchmark 按测量方法、质量、Provider、Model ID、Effort、speed 与任务类别筛选；显示样本数，未知类别单列，不能宣称杂乱任务的 TPS 是严格性能排名。
- 额度不从 Token 总数推算。保留真实 window/limit bucket、来源、最后更新时间；`Official/Observed`、`Stale`、`Unavailable` 独立于 TPS 质量。过期值冻结，时间到 Reset 不自动归零或宣称恢复。

## 外部配置与服务生命周期

- 后端、Dashboard 与 OTLP Receiver 默认只绑定 Loopback；限制请求大小、解析深度和解压后大小，校验 Host/Origin，严格 CORS；不得自动开放 LAN、公网、Tunnel 或防火墙。
- Claude Telemetry 默认关闭。启用前展示精确的文件/字段/环境变量变更、endpoint 和备份位置，取得明确同意；不得自动启用 prompts 或工具详情采集、远端 exporter 或 beta 外传功能。
- 只拥有并修改本应用配置的字段；停用按备份与当前值核对恢复，不覆盖用户后续改动，不自动删除原有环境变量或替换用户的 Status Line。
- 不读取、存储或显示 API Key、OAuth Token、认证文件和证书。发现泄露只报告位置，并提醒补充 `.gitignore`，不展示秘密。
- Launcher 必须验证实例身份，避免重复 Backend；不能只看 PID 或端口就终止进程。浏览器关闭后 Collector 继续运行，完整退出只关闭本应用进程。
- 开机自启为可选功能，写入 Registry/Task Scheduler/Startup 前取得同意；不得自动安装后台服务。
- 执行前必须征得同意：删除文件/目录/数据、不可逆操作、数据库迁移或破坏性 schema 修改、生产部署/配置/基础设施/CI/CD 变更、认证/权限/支付/凭证修改、破坏性 API 变更、大版本或大范围依赖升级、对外发送/发布、真实资金或其他外部影响操作。

## 测试、文档与 Git

- 从当前包配置确定检查命令，实际执行相关测试、构建和 lint；失败先修复再复测，区分原有失败。未经执行不能声称通过。
- 统计和去重使用人工确认的 Golden Dataset；覆盖恢复/分叉、Subagent、模型切换、重复来源、重启、异常时间和额度过期。Fixtures 使用合成或明确脱敏数据，不能提交真实日志内容。
- 修改 UI 且项目有 Playwright 时验证关键流程。区分单元/集成、浏览器模拟、真实本机日志、Windows 生命周期与发布环境证据。
- 仅 Markdown 文档变更做链接、结构、敏感信息和内容一致性检查；未有工程配置时不安装依赖或伪造测试/构建结果。不做无意义 SHA-256/checksum。
- 文档只在架构、API、行为、安装、配置或重要设计变化时更新，描述当前事实或明确标注目标设计；不创建进度日志、任务历史、完成清单或重复 changelog。
- Git 记录变更历史。任务完整且相关检查通过后自动 commit，无需再次确认；提交前检查 `git status`、`git diff --staged` 和敏感信息，只按明确路径暂存本任务改动。
- 禁用 `git add -A` / `git add .`；不提交 `.env`、密钥、证书、令牌、凭证、本地敏感配置和用户原有改动。同文件不能安全隔离时不提交；测试失败、阻塞或实现不完整时保留改动并说明。
- 遵循已有提交风格，否则用简洁祈使句。不默认 push、切换/创建分支或 `git init`；仅明确授权后才执行相应操作。
- 禁止 force push、`reset --hard`、`clean`、rebase、amend、`--no-verify`、覆盖未提交改动的 restore/checkout、`stash drop`；不改 Git 配置、hooks 或 remote。
- 结束按顺序报告：①改动文件及用途；②实际检查命令、结果及未执行原因；③commit hash 和信息或未提交原因；④遗留问题与验证边界。
