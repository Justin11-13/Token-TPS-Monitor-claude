# 开发与测试指南

[返回首页](../README.md)

## 构建 .exe

请先将 uv、Node.js 和 npm 加入 PATH，在仓库根目录运行以下命令。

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

结果保存在数据目录的 `intelligence.sqlite3`，不保存回答内容。细节见 [docs/data-sources.md](data-sources.md#智能测试intelligence-test)。

Codex 智能测试先逐道发送，连续两次请求成功后最多同时处理两题。有足够的同型号、同档位历史数据时，先用短题确认服务正常，再优先安排预计耗时较长的题。题号与成绩仍按题库顺序显示，每题都有独立的 CLI 进程与会话。普通请求错误会让后续调度退回单题，恢复后再并行。遇到限流会停止派题并取消在途请求。并行可以缩短整轮等待，也可能更快触及限流。Claude 保持逐题运行。

智能测试开始后，每道进行中的题都有独立计时和机器人动画。当前题面、等待或回复阶段、计时和判题结果跟随本机测试状态更新。机器人会按题型按计算器、拨算盘、权衡图形、敲键盘、换杯、掷骰子、描路线或装箱。动作是示意动画。点击 **Stop** 可停止测试。系统开启减少动态效果时保留静态插图和实时状态。

## Speed Test

Dashboard 的 Speed Test 页面在你点击时（或开启默认关闭的每日定时后）通过本机已登录的 Codex / Claude CLI 发送一个固定的合成提示词，实时显示流式输出并测量 TTFT、Streaming / Generation / End-to-End TPS。每次测试会消耗少量额度；生成文本不保存。

测速只使用 **Standard**，让模型写约 350 词的 TCP 拥塞控制说明。Codex 按四个阶段直接写，篇幅取近似值。旧短文结果保留在历史列表，标为 Archived，不参与默认读数。建议在相同模型和推理档位下多次观察。

进入 Speed Test 后自动检查 CLI 登录。只有已确认登录的 CLI 可以测速。手动启动时只核对最近 30 秒内同一 CLI 的自检结果，登录窗口打开、状态未知或过期时不发起测速。定时测速在任务开始前自检。测速和智能测试还会核对 CLI 返回的套餐信息。Codex 只读取 account/read 报告的付费套餐，不刷新令牌。Claude 的本地 Pro 标签可能在过期后保留，只有明确的订阅有效信号才会放行。如 CLI 不提供该信号，续费后也可能继续显示订阅未确认。此检查无法核实实时账单或剩余额度。

Codex 手动测速预选 `low`，每日定时测速也用 `low`。在 **Codex effort** 里可改选 `medium`、`high`、`xhigh`，或用 **Default effort** 跟随本机 CLI。更高的推理档位可能增加首个输出前的等待。测速会单独精简 Codex 的上下文，保留原来的固定题目，日常 Codex 和 Intelligence Test 的推理设置保持不变。

Codex 本次测速的 **CLI startup** 显示本地准备耗时。**First output** 从发送请求计到首次流式输出，可能包含推理片段。**Reasoning started** 仅表示收到推理开始事件。**First text** 从同一时刻计到正文开始。比较等待时间时请选用相同模型和推理档位。当模型报告了推理 Token，但可计时窗口只覆盖正文时，页面显示推理 Token 数，Generation TPS 为 N/A。此时正文速度和包含等待的端到端速度仍可用。

接收时显示估算的 tok/s，标注 Live estimate。完成后用 CLI 报告的正文 Token 和首末正文片段的时间差计算 tok/s，列出公式、词数和片段数。光点按速率重放，无法还原逐 Token 到达时间。开启减少动态效果时只显示静止画面。

细节见 [docs/data-sources.md](data-sources.md#主动测速speed-test)。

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
