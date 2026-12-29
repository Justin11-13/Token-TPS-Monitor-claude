# AI Usage Monitor

Windows 本地监控 OpenAI Codex 与 Anthropic Claude Code 的 Token 用量、TPS、模型对比和可观察额度。只有 Windows 桌面版，没有手机版本。只读本机日志，默认无需 API Key、不联网、不保存 prompts / 代码 / 凭据。设计与验收标准见 [DEVELOPMENT_PLAN.md](DEVELOPMENT_PLAN.md)，开发规则见 [AGENTS.md](AGENTS.md)，日志字段契约见 [docs/data-sources.md](docs/data-sources.md)。

**下载了源码 ZIP 或使用 git clone？** 请按[从源码运行](#从源码运行)中的一条命令安装并启动当前源码。

![Overview 页面，图中为合成的演示数据](docs/images/overview.png)

## 下载即用（.exe）

适用于 64 位 Windows 10 / 11（在 Windows 11 上实测），不需要安装 Python 或 Node.js。

1. 下载 [AI-Usage-Monitor.exe](release/AI-Usage-Monitor.exe)（约 16 MB），放到任意文件夹。
2. 双击运行。几秒后后端在后台启动，Dashboard 自动打开（依次选择 Chrome、Edge、默认浏览器）。
3. 首次运行会导入本机已有的 Codex / Claude Code 日志，完成前数字会持续增加。
4. 还没有安装或登录 Codex / Claude Code 时，Overview 顶部会显示 **Get started**，按里面的步骤完成即可，详见[安装并登录 CLI](#安装并登录-cli)。

| 操作 | 方法 |
| --- | --- |
| 再次打开 Dashboard | 再双击一次；已在运行时只打开页面，不会重复启动 |
| 完全退出 | 在 .exe 所在文件夹打开终端，运行 `.\AI-Usage-Monitor.exe stop`；也可直接关闭最后一个监控窗口 |
| 升级 | 先完全退出，等几秒后用新文件覆盖旧文件；数据保留 |
| 卸载 | 先完全退出，再删除 .exe；不需要历史数据时再删除 `%LOCALAPPDATA%\AIUsageMonitor-CC\` |

.exe 与源码版共用同一个数据目录，同一时间只会有一个后端运行。

**Windows 的安全提示：** 这个 .exe 没有代码签名。SmartScreen 提示“Windows 已保护你的电脑”时，确认文件来自本仓库后可选“更多信息 → 仍要运行”。如果系统开启了“智能应用控制”，未签名程序可能被直接阻止且不能单独放行，请改用下面的源码方式运行。

## 结构

```text
backend/    Python 3.12 · FastAPI · SQLite (WAL) · watchdog   采集、去重、统计、REST/WebSocket
frontend/   React · TypeScript · Vite · Tailwind CSS · Radix UI · Recharts   七页面 Dashboard
tests/fixtures/golden/   合成 Golden Dataset（JSONL）与人工计算的 expected.json
docs/       数据源与 Adapter 契约
scripts/    启动、停止、快捷方式、CLI 登录与 .exe 构建脚本
packaging/  PyInstaller 打包配置
release/    已构建的 AI-Usage-Monitor.exe
```

数据流：Provider JSONL →（只读、按字节 offset 增量读取）Adapter → Normalization（去重 / 修订 / 来源优先级）→ SQLite（事实 + 来源映射 + checkpoint 同一事务）→ Analytics → FastAPI → Dashboard。WebSocket 只推送已提交的 revision，页面通过 REST 重新读取，断线重连不会重复累计。

## Dashboard

提供 Overview、Live Monitor、Token Analytics、Model Benchmark、Speed Test、Sessions 和 Settings 七个页面，使用液态玻璃界面：顶部横向玻璃导航（宽度 1000 px 及以下移到底部）、右上角悬浮工具栏、每页一个主图区。

在「设置 → 外观 → AI」选择 Codex、Claude 或 Both（两者，默认）。选择保存在当前浏览器的 aium.ai 中。单选后，顶部只显示选定的 AI，重置筛选不会切换 AI。切回 Both 可恢复顶部临时筛选。切换显示范围不会删除历史、停止日志采集或取消已安排的测速。

首次打开默认浅色，主题（`aium.theme`）保存在本机浏览器；切换主题或页面都保留 Provider / Project / Model 筛选。支持键盘焦点、Skip to content 与 reduced motion，适配 640 px 及以上的窗口宽度，包括 Windows 半屏分屏。

页面代码在 `frontend/src/glass/`，数据处理在 `frontend/src/lib/` 和 `frontend/src/hooks/`：

- 液态玻璃由 `liquid.ts` 按每个面板的实际尺寸生成位移贴图，通过 SVG filter 折射背后的内容。只有 Chromium（Chrome、Edge）支持，其他浏览器显示磨砂玻璃；系统开启“减少透明度”时改为不透明面板。
- 动效使用 CSS、Web Animations 与 View Transitions，没有新增依赖。系统开启“减少动态效果”时直接到达结果，不播放移动。
- 蓝色只代表 Codex，琥珀色只代表 Claude；控件使用中性色，数据质量用填充程度表示。

统计结果按已提交 revision、设置和筛选条件复用，最多保留 30 秒；相同请求合并计算，重统计串行执行；连续 revision 的重算间隔至少 2 秒，等待后读取最新版本，期间先显示最近一次有效结果并自动补齐；Live / 项目列表使用独立队列。Live 缓存最多 1 秒。实时通知合并为约 2.5 秒一次的后台刷新，当前请求完成后再补齐期间发生的更新；页面切换保留已有数据，返回窗口不会触发全量重查。数据库仍是事实来源，不改变 Token / TPS 计算或启用额外采集。

## 从源码运行

Windows 10 / 11 x64 首次安装需要联网。解压 GitHub 的 **Download ZIP**，或用 Git 克隆仓库。在含有 `setup.ps1` 的项目根目录打开 PowerShell，运行一条命令：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1
```

脚本优先复用兼容的 uv 和 Node.js。缺少时会下载官方便携版到 `%LOCALAPPDATA%\AIUsageMonitor-CC\tools` 并校验 SHA-256，无需管理员权限，也不永久修改 PATH。uv 会按需下载 Python 3.12。脚本按锁文件安装后端和前端依赖、构建 Dashboard，再启动并打开页面。无需配置 `.env` 或 API Key。查看用量需要本机有对应的 Codex 或 Claude Code 日志。

只安装和构建可追加 `-SetupOnly`。源码更新后先停止旧实例，再重跑安装命令。日常启动和停止无需重新安装：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start.ps1
powershell -ExecutionPolicy Bypass -File scripts\stop.ps1
```

桌面快捷方式（双击不出现任何 PowerShell / 终端窗口）：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-shortcut.ps1
```

它在桌面创建（或替换同名的）`AI Usage Monitor.lnk`，目标是 `backend\.venv\Scripts\pythonw.exe -m ai_usage_monitor launch --browser auto`，图标为 `frontend\public\app.ico`。快捷方式与 `start.ps1` 自动选择浏览器。CLI 的 `launch --browser auto` 按 Chrome、Edge、默认浏览器依次选择，`--browser edge` 可指定 Edge。每次打开携带构建标识与本次导航标识，HTML 禁止缓存，避免复用仍显示旧界面的页面。

`launch` 没有控制台：实例已在运行（身份校验通过）时只打开 Dashboard，否则在 8000–8020 中选空闲端口后台启动后端；出错时用消息框提示。

`start.ps1` 先通过 `instance.json` + `/api/v1/health` 确认本应用实例是否已在运行，是则只打开 Dashboard；否则在后台启动后端并自动打开 Dashboard。端口 8000 被其他程序占用且未指定 `-Port` 时自动改用 8001–8020 中的空闲端口。最后一个 Dashboard 窗口断开 4 秒后自动停止采集、取消进行中的测试并退出后台。刷新后及时重连会取消退出，最小化不影响采集。`stop.ps1` 校验实例身份后通过 API 完整退出；两个脚本都不会按 PID 或端口结束任何进程。Dashboard 右上角状态菜单与 Settings 提供 **Restart backend**：先停止采集并提交 checkpoint、释放实例锁，再用相同参数启动新进程。

```bash
cd backend
uv sync
uv run python -m ai_usage_monitor serve
```

默认监听 `127.0.0.1:8000`，数据库与运行数据写入 `%LOCALAPPDATA%\AIUsageMonitor-CC\`（`--data-dir` 可改；升级继续使用既有数据目录）。已构建的前端（`frontend/dist`）会由后端同源提供。

若 Windows 应用程序控制策略阻止 uv 托管的 Python（导入 `_ssl` 失败），改用已签名的系统 Python 创建环境：`uv venv --python <python.org 的 python.exe>` 后再 `uv sync`。

开发前端（Vite 代理 `/api` 到后端）：

```bash
cd backend
uv run python -m ai_usage_monitor --data-dir .data serve --port 8710 --dev-origin http://127.0.0.1:5710
```

```bash
cd frontend
npm install
npm run dev
```

一次性导入（不启动服务）：`uv run python -m ai_usage_monitor scan`。

## 构建 .exe

前置条件与源码运行相同：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-exe.ps1
```

脚本先构建前端，再用 PyInstaller（`backend/pyproject.toml` 的 `build` 依赖组，版本固定在 `uv.lock`）生成单文件 `dist\AI-Usage-Monitor.exe`。`build/` 与 `dist/` 不提交；验证后再把要分发的文件复制到 `release/`。包内只有程序、前端页面和 `scripts/login.bat`，不含本机的用量数据、日志或设置。

.exe 不带参数时等同 `launch`，也接受源码版的其他子命令，例如 `AI-Usage-Monitor.exe launch --browser edge`。它没有控制台，所以不显示命令行输出。运行时会解压到 `%TEMP%\_MEI*`，正常退出后自动删除。

## 检查

| 检查 | 命令 |
| --- | --- |
| 后端测试 | `cd backend && uv run pytest` |
| 后端 lint / 格式 | `uv run ruff check .`、`uv run ruff format --check .` |
| 后端类型 | `uv run mypy` |
| 前端单元测试 | `cd frontend && npx vitest run` |
| 前端浏览器回归 | `npm run e2e` |
| 前端 lint / 类型 / 构建 | `npm run lint`、`npm run typecheck`、`npm run build` |

Playwright 自动启动独立的 Loopback 后端与 Vite，使用 `backend/.data-ui-qa` 空数据库并传入 `--no-collect`，不读取真实日志、不运行实际模型测速。回归覆盖 640、768、1024、1440 px 的窗口宽度、两种主题及导航 / 筛选 / 键盘操作。`glass.spec.ts` 使用 `e2e/fixtures.ts` 的合成数据检查各页面，包括折射和每类控件的动效；`intelligence.spec.ts` 检查智能测试；`navigation.spec.ts` 检查空数据库下的页面。

可用环境变量调整：`AIUM_E2E_CHANNEL=chrome`（或 `msedge`）使用已安装的浏览器，不需下载 Playwright 自带的浏览器；`AIUM_E2E_PORT`、`AIUM_E2E_API_PORT` 与 `AIUM_E2E_DATA_DIR` 让多组测试同时运行，每组需使用不同的端口和数据目录。

Golden Dataset 修改方法：编辑 `tests/fixtures/golden/build_fixtures.py` 后运行它重新生成 JSONL，并手工更新 `expected.json`（期望值不能由被测实现生成）。

## 模型排行榜

Model Benchmark 页按所选指标排列模型：

| 指标 | 来自真实任务日志 | 来自 Speed Test |
| --- | --- | --- |
| Generation / Request | Codex | Codex、Claude |
| End-to-End | Codex、Claude | — |
| Intelligence | — | —（见下一节） |

Claude Code 的日志只记录任务何时开始和结束，没有首 Token 时间和请求耗时，因此真实任务无法计算 Generation / Request TPS。筛选 Claude 时默认显示 End-to-End；运行 Speed Test 后，结果以单独的 “Claude · Speed Test” 分组进入另外两个指标，不与真实任务合并。

## 智能测试（Intelligence Test）

在 **Library（题库）** 可按档位、领域或关键词浏览原题。浏览不消耗额度，前往智能测试会带入所选档位，搜索和领域筛选只影响浏览。

打开 **Intelligence Test**，默认选择 **Advanced · 60**。Standard 24 题沿用原综合测试的题目。前三档每档推理与知识各半，12 个领域各有 2、5、10 道题，大档包含小档的固定题目。Professional 120 题用于深度评测。Full 仅测全部 300 道公开知识题，按原始领域分布。每题单独请求，点击 Test 才消耗额度。各档分别排名和建立基线。每题占比按所有题目均可计分计算。

知识题从 [Artificial Analysis AA-Omniscience Public v1.1](https://huggingface.co/datasets/ArtificialAnalysis/AA-Omniscience-Public-v1.1) 的 300 道公开题中固定选取。科学、软件工程、金融、健康、人文社科和法律分别配有原子、代码块、金币、心电图、翻书和法槌动画。题目原文与参考答案随应用离线提供，按 Apache 2.0 授权。程序对短答案做本地匹配，可能拒绝同义表述，未回答计入分母。本地分数不能直接对照官方 Intelligence Index。

- **排名**：正确率及其 95% 区间。区间重叠的模型，先后顺序并不确定。
- **降智检查**：把最近 24 小时内的测试与同一模型、同一 Effort 更早的测试逐题比较。假设能力没有变化，若出现这么低成绩的概率低于 5%，显示 Possible drop；低于 1% 显示 Likely drop。
- 至少有 2 次更早的测试才会检查。趁模型表现正常时在不同日期多测几次，更容易发现较小的下降。
- 模型可检索网页、解释解法并引用资料，Codex 还可在只读沙箱中运行计算。按最终答案计分。工具可能增加耗时和额度消耗。旧版闭卷记录保留在数据库中，不参与新版排名或基线。超时和服务错误不计分。
- 固定题组可用于观察同一模型的变化，不代表模型的全部能力；一次低分可能是偶然，应重测确认。

结果保存在数据目录的 `intelligence.sqlite3`，不保存回答内容。细节见 [docs/data-sources.md](docs/data-sources.md#智能测试intelligence-test)。

Codex 智能测试先逐道发送，连续两次请求成功后最多同时处理两题。有足够的同型号、同档位历史数据时，先用短题确认服务正常，再优先安排预计耗时较长的题。题号与成绩仍按题库顺序显示，每题都有独立的 CLI 进程与会话。普通请求错误会让后续调度退回单题，恢复后再并行。遇到限流会停止派题并取消在途请求。并行可以缩短整轮等待，也可能更快触及限流。Claude 保持逐题运行。

智能测试开始后，每道进行中的题都有独立计时和机器人动画。当前题面、等待或回复阶段、计时和判题结果跟随本机测试状态更新。机器人会按题型按计算器、拨算盘、权衡图形、敲键盘、换杯、掷骰子、描路线或装箱。动作是示意动画。点击 **Stop** 可停止测试。系统开启减少动态效果时保留静态插图和实时状态。

## Speed Test

Dashboard 的 Speed Test 页面在你点击时（或开启默认关闭的每日定时后）通过本机已登录的 Codex / Claude CLI 发送一个固定的合成提示词，实时显示流式输出并测量 TTFT、Streaming / Generation / End-to-End TPS。每次测试会消耗少量额度；生成文本不保存。

测速只使用 **Standard**，让模型写约 350 词的 TCP 拥塞控制说明。Codex 按四个阶段直接写，篇幅取近似值。旧短文结果保留在历史列表，标为 Archived，不参与默认读数。建议在相同模型和推理档位下多次观察。

进入 Speed Test 后自动检查 CLI 登录。只有已确认登录的 CLI 可以测速。手动启动时只核对最近 30 秒内同一 CLI 的自检结果，登录窗口打开、状态未知或过期时不发起测速。定时测速在任务开始前自检。测速和智能测试还会核对 CLI 返回的套餐信息。Codex 只读取 account/read 报告的付费套餐，不刷新令牌。Claude 的本地 Pro 标签可能在过期后保留，只有明确的订阅有效信号才会放行。如 CLI 不提供该信号，续费后也可能继续显示订阅未确认。此检查无法核实实时账单或剩余额度。

Codex 手动测速预选 `low`，每日定时测速也用 `low`。在 **Codex effort** 里可改选 `medium`、`high`、`xhigh`，或用 **Default effort** 跟随本机 CLI。更高的推理档位可能增加首个输出前的等待。测速会单独精简 Codex 的上下文，保留原来的固定题目，日常 Codex 和 Intelligence Test 的推理设置保持不变。

Codex 本次测速的 **CLI startup** 显示本地准备耗时。**First output** 从发送请求计到首次流式输出，可能包含推理片段。**Reasoning started** 仅表示收到推理开始事件。**First text** 从同一时刻计到正文开始。比较等待时间时请选用相同模型和推理档位。当模型报告了推理 Token，但可计时窗口只覆盖正文时，页面显示推理 Token 数，Generation TPS 为 N/A。此时正文速度和包含等待的端到端速度仍可用。

接收时显示估算的 tok/s，标注 Live estimate。完成后用 CLI 报告的正文 Token 和首末正文片段的时间差计算 tok/s，列出公式、词数和片段数。光点按速率重放，无法还原逐 Token 到达时间。开启减少动态效果时只显示静止画面。

细节见 [docs/data-sources.md](docs/data-sources.md#主动测速speed-test)。

### 安装并登录 CLI

首次打开时，如果有 CLI 未安装或未登录，Overview 顶部的 **Get started** 会给出下一步。只用其中一个时按 **Hide** 关闭；两个都连接后不再出现。同样的步骤一直保留在 **Settings → CLI setup**。

**1. 安装。** 从开始菜单打开 PowerShell，粘贴对应的一行并按 Enter（页面上有 **Copy** 按钮）。这是官方文档给出的 Windows 命令，应用只显示，不会代为执行：

```powershell
powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"
```

```powershell
irm https://claude.ai/install.ps1 | iex
```

第一行安装 [Codex CLI](https://github.com/openai/codex)，第二行安装 [Claude Code](https://code.claude.com/docs/en/setup)。安装完成后页面会自动识别，不需要重启应用。

**2. 登录。** 测速使用 CLI 自己的登录；Claude Desktop 的登录不会共享给独立 CLI，登录过期后需重新登录。任选一种方式：

- 按页面上的 **Sign in**：会打开一个小窗口和浏览器，在官方页面登录后窗口自动关闭，页面随即更新。Speed Test 页在未登录时也有同一个按钮。
- 在 PowerShell 运行页面显示的命令，通常是 `codex login` 或 `claude auth login`。刚安装完、PATH 还没有生效时，页面会给出带完整路径的命令。
- 双击 `scripts\login.bat`，按 1（Codex）或 2（Claude Code）。

`login.bat` 只启动官方命令 `codex login` 或 `claude auth login`，凭据由 CLI 自己保存。本应用不接触密码或 Token，只向 CLI 查询“是否已登录”（`codex login status`、`claude auth status`）。

## 更新提醒

默认关闭。在 **Settings → Updates** 打开 **Check for new versions** 后，后端会在 Dashboard 打开期间每天向 GitHub 查询一次最新 Release；失败后最多每小时重试一次，也可以按 **Check now** 立即检查。有更高版本时，每个页面顶部显示版本号和 Release 链接，按 **Dismiss** 只隐藏这一版。程序不会自动下载或安装。

请求不含用量数据、当前版本或设备标识；和访问任何网站一样，GitHub 能看到你的 IP 地址。关闭时不发送任何请求。查询的仓库必须公开且至少有一个正式 Release，否则显示“No published version was found on GitHub”。

源码版更新方法：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\stop.ps1
git pull
cd backend; uv sync; cd ..
cd frontend; npm install; npm run build; cd ..
powershell -ExecutionPolicy Bypass -File scripts\start.ps1
```

### 发布新版本

1. 把 `backend/pyproject.toml`、`backend/src/ai_usage_monitor/api/app.py` 的 `APP_VERSION` 和 `frontend/package.json` 改成同一个版本号，再运行 `uv lock` 与 `npm install` 更新两个 lockfile；后端测试会检查三处是否一致。
2. 提交并推送，在 GitHub 创建 tag 为 `v<版本号>`（如 `v0.2.0`）的 Release，并写明变更。草稿、Pre-release 和 `v1.0.0-beta` 这类标签不会触发提醒。
3. 仓库改名或迁移时，同步修改 `backend/src/ai_usage_monitor/services/updates.py` 的 `REPOSITORY`。

## 隐私与安全

- 只读取已知产品目录（`~/.codex/sessions`、`~/.codex/archived_sessions`、`~/.claude/projects`，或 `CODEX_HOME` / `CLAUDE_CONFIG_DIR` 指定位置）中的 `*.jsonl` 与 Codex 压缩归档 `*.jsonl.zst`，不修改、不删除原始日志。
- 数据库只保存白名单元数据：ID、时间、模型 / Effort / speed、Token 计数、工作目录（仅本机使用；导出不含路径）。
- 默认不访问互联网。只有你运行 Speed Test 或 Intelligence Test（包括你开启的每日定时测速）、安装或登录 CLI，或打开更新提醒时才会联网。
- 服务只绑定 Loopback，校验 Host / Origin；修改类请求需要 Dashboard 自定义请求头；错误记录只含类别和行号。
