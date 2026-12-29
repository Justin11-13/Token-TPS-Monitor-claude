# AI Usage Monitor

在 Windows 上查看 **OpenAI Codex** 和 **Claude Code** 的本机用量。你可以按项目、模型和会话分析 Token 消耗，跟踪智能体活动，或比较模型的响应速度。日常监控直接读取本地日志，无需 API Key。

**[下载 Windows x64 版（EXE）](https://github.com/Justin11-13/Token-TPS-Monitor-claude/releases/latest/download/AI-Usage-Monitor.exe)** · [最新版本说明](https://github.com/Justin11-13/Token-TPS-Monitor-claude/releases/latest) · [从源码运行](#从源码运行) · [更新与升级](#更新与升级)

![中文概览页，显示今日 Token、近 14 天趋势、额度窗口和任务速度](docs/images/overview.png)

*截图来自 v0.2.0，使用合成数据。*

## 快速开始

1. 在 Windows 10 或 11 x64 上下载并双击 `AI-Usage-Monitor.exe`。无需安装 Python 或 Node.js。EXE 未签名，若系统策略禁止运行，可选择[源码版](#从源码运行)。
2. 应用会启动本地服务并打开面板。它优先使用 Chrome，其次是 Edge，两者都找不到时使用默认浏览器。首次导入历史日志期间，统计数字会陆续更新。
3. 点击顶部工具栏的 **中** 切换到简体中文，点击 **EN** 切回英文。在 **设置 → 外观 → AI** 选择 Codex、Claude 或两者。这个选项只改变显示范围，采集和已安排的测速会继续运行。

再次双击 EXE 可重新打开面板。最后一个监控窗口断开约 4 秒后，后台服务会自动退出，正在进行的测试也会取消。要手动停止服务，可在 EXE 所在目录打开 PowerShell，运行 `.\AI-Usage-Monitor.exe stop`。

## 功能一览

| 想了解的问题 | 打开页面 | 可以查看的内容 |
| --- | --- | --- |
| 今天用了多少 Token？ | 概览 | 今日用量、近期趋势、任务速度和可用的额度信息 |
| Token 主要用在哪里？ | 分析 | 分时段用量、Token 流向和智能体活动 |
| 哪个会话还在运行？ | 实时、会话 | 最近活动、请求记录和任务时间线 |
| 哪个模型响应更快？ | 模型、速度 | 真实任务的耗时与吞吐量，以及固定提示词下的首次输出时间和每秒 Token 数 |
| 同一模型的答题表现有变化吗？ | 题库、智能 | 浏览题目，按 24、60、120 或 300 题分档测试，在同一档内比较结果 |

<details>
<summary>查看 Token 分析和智能测试截图</summary>

![Token 分析页，按时间和服务商查看用量趋势](docs/images/analytics.png)

![智能测试页，选择题组、模型和推理强度](docs/images/intelligence.png)

</details>

**读懂统计数据。** 额度和剩余时间的估算仅供参考。缺少必要时间戳时，相关速度指标会显示 `N/A`。例如，Claude Code 的日常日志无法提供计算请求速度和生成速度所需的完整时间信息。比较模型时，尽量选择相同任务、推理强度和速度设置。

**主动测试会消耗模型额度。** 浏览题库和查看历史不会发起模型请求。速度测试、智能测试和定时测速通过本机 CLI 运行，需要登录并通过订阅检查。若 CLI 无法确认订阅状态，测试可能被阻止。智能测试允许使用工具和搜索。详见[测试方法、指标与 CLI 登录指南](docs/guide.md)。

## 更新与升级

打开 **设置（Settings）**，向下滚动至 **更新（Updates）**，开启 **检查新版本（Check for new versions）**。此功能默认关闭。

- 面板打开时，应用通常每 24 小时查询一次 GitHub 最新正式版。检查失败后，应用会在约一小时后重试。
- 点击 **立即检查（Check now）** 可手动查询。距上次检查不足 20 秒时，应用会复用上次结果。
- 发现新版时，页面顶部会显示版本号和发布链接。点击 **忽略** 只隐藏这一个版本的提醒。应用不会自动下载或安装。

**旧版没有更新开关？** 早期随仓库提供的 EXE 不支持更新检查。先手动升级一次，再开启提醒。

升级前请先退出应用。使用默认数据目录时，升级会保留本机历史记录。

| 当前安装方式 | 升级步骤 |
| --- | --- |
| EXE | [下载最新版 EXE](https://github.com/Justin11-13/Token-TPS-Monitor-claude/releases/latest/download/AI-Usage-Monitor.exe)，替换旧文件后双击启动。 |
| Git 克隆 | 在仓库根目录运行 `git pull --ff-only`，再运行下方安装命令。 |
| 源码 ZIP | 将新版源码解压到新目录，再运行下方安装命令。 |

## 从源码运行

已使用 EXE 的用户可跳过本节。首次安装需要联网。以下两种方式都获取 `main` 分支的源码，可能包含正式版之后的改动。

- **下载 ZIP**　[下载源码压缩包](https://github.com/Justin11-13/Token-TPS-Monitor-claude/archive/refs/heads/main.zip)，完整解压，在含有 `setup.ps1` 的目录打开 PowerShell。
- **使用 Git**　在 PowerShell 中运行以下两条命令。

```powershell
git clone https://github.com/Justin11-13/Token-TPS-Monitor-claude.git
cd Token-TPS-Monitor-claude
```

### 安装并启动

在项目根目录运行这条命令：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1
```

脚本优先使用兼容的 uv 和 Node.js，缺少时下载便携版并校验 SHA-256。uv 会按需安装 Python 3.12。随后脚本按锁文件安装依赖、构建前端并启动应用。无需手动填写 `.env`。只安装和构建时，在命令末尾追加 `-SetupOnly`。

### 日常启动和停止

安装完成后无需重复安装。每次只运行所需的命令。

| 操作 | 在项目根目录运行 |
| --- | --- |
| 启动 | `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start.ps1` |
| 停止 | `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\stop.ps1` |
| 创建或替换同名桌面快捷方式 | `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-shortcut.ps1` |

## 没有看到预期的用量？

1. 确认已在这台电脑上用 Codex 或 Claude Code 完成过会话。网页、云端和其他设备的活动如果没有写入本机日志，就无法计入。
2. 在 **设置 → 外观 → AI** 选择 **两者**，清除项目和模型筛选。若日期与预期不同，检查 **显示时区**，默认值为 `Asia/Kuala_Lumpur`。
3. 打开 **设置 → 数据源**，核对实际日志目录。应用会识别以下默认位置及环境变量。

| 来源 | 默认目录 | 自定义位置 |
| --- | --- | --- |
| Codex | `%USERPROFILE%\.codex\sessions` 和 `%USERPROFILE%\.codex\archived_sessions` | `CODEX_HOME` 下的 `sessions` 和 `archived_sessions` |
| Claude Code | `%USERPROFILE%\.claude\projects` | `CLAUDE_CONFIG_DIR` 下的 `projects` |

## 数据与隐私

- 应用只读原始用量日志。EXE 和源码版默认共用 `%LOCALAPPDATA%\AIUsageMonitor-CC\`。如需备份，先退出应用，再复制该目录。
- 本地 SQLite 数据库保存时间、模型、Token 计数、会话标识和工作目录等元数据，默认不保存提示词、代码正文或登录凭据。
- 服务仅监听本机回环地址。下载依赖、安装或登录 CLI、主动测试和更新检查需要联网。更新检查不发送用量记录，GitHub 可看到请求来源 IP。

## 开发与数据来源

后端使用 Python、FastAPI 和 SQLite，前端使用 React、TypeScript 和 Vite。参阅[开发与测试指南](docs/guide.md)和[日志字段与统计口径](docs/data-sources.md)。

智能测试使用 [AA-Omniscience Public v1.1](https://huggingface.co/datasets/ArtificialAnalysis/AA-Omniscience-Public-v1.1) 的公开题。相关文件见[数据集许可](backend/src/ai_usage_monitor/services/aa_public/LICENSE.txt)和[来源声明](backend/src/ai_usage_monitor/services/aa_public/NOTICE.txt)。本地测试成绩不能直接与官方 Intelligence Index 比较。
