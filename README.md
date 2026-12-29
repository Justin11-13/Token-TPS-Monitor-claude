# AI Usage Monitor

在 Windows 上查看 **OpenAI Codex** 和 **Claude Code** 的本机用量。按项目、会话和模型追踪 Token 消耗，查看 Agent 活动，比较响应速度和测试成绩。日常监控无需 API Key。

**[下载 Windows x64 版](https://github.com/Justin11-13/Token-TPS-Monitor-claude/releases/latest/download/AI-Usage-Monitor.exe)** · [版本说明](https://github.com/Justin11-13/Token-TPS-Monitor-claude/releases/latest) · [源码安装](#从源码运行) · [指标与测试说明](docs/guide.md)

![AI Usage Monitor 用量总览，使用合成演示数据](docs/images/overview.png)

## 第一次使用

1. 在 Windows 10 或 11 x64 上下载 `AI-Usage-Monitor.exe`，保存到常用目录并双击。无需安装 Python 或 Node.js。程序未签名，若系统策略禁止运行，可使用下方源码版。
2. 应用在本机启动服务，依次尝试 Chrome、Edge 和默认浏览器。首次导入历史记录需要一点时间，统计数字会随导入进度变化。
3. 在设置里选择 Codex、Claude 或两者，同时可切换中文和英文。若没有数据，先在本机用对应工具完成一次会话，再检查日志目录。

再次双击可打开已有实例。关闭最后一个监控窗口约 4 秒后，后台服务会退出并取消正在进行的测试。也可以在程序所在目录运行 `.\AI-Usage-Monitor.exe stop`。

## 可以看什么

| 想了解的问题 | 在哪里看 |
| --- | --- |
| 今天用了多少 Token，哪个项目用得最多？ | 在总览和用量分析中切换时间、项目、模型，查看输入、缓存和输出构成。 |
| 哪些会话和 Agent 正在运行？ | 在实时监控中查看活动，再到会话页追踪任务时间线。 |
| 不同模型的速度差在哪？ | 在模型排行中分别比较端到端、请求和生成速度。日志缺少必要时间戳时显示 N/A。 |
| 同一模型最近是否变慢或答题表现下降？ | 用 Speed Test 对比首次输出和 tok/s，或在 Intelligence Test 中用同一档题组复测。 |

<details>
<summary>查看更多 v0.2.0 界面截图（合成数据）</summary>

![Token 分析与用量趋势](docs/images/analytics.png)

![智能测试与题组选择](docs/images/intelligence.png)

</details>

额度估算仅供参考。没有本地日志的网页、云端或其他设备活动可能不会计入。Claude Code 日常日志无法提供精确的生成速度。

**主动测试会消耗模型额度。** 浏览题库和查看历史不会发起模型请求。手动测试和已开启的定时测速通过本机 CLI 运行，需要登录并通过订阅检查。若 CLI 无法确认订阅状态，测试可能被阻止。智能测试允许使用工具和搜索，各档独立排名，结果仅用于本地比较。

## 更新提醒与升级

> **找不到更新开关？** 早期随仓库提供的 EXE 没有更新检查功能。请先退出旧版，手动[下载最新版 EXE](https://github.com/Justin11-13/Token-TPS-Monitor-claude/releases/latest/download/AI-Usage-Monitor.exe) 并替换旧文件，再开启后续提醒。

在 **Settings → Updates** 打开 **Check for new versions**，点击 **Check now** 可立即检查。此功能默认关闭。开启后，应用在面板打开期间每天检查一次 GitHub 正式版，失败后约一小时重试。

发现更高版本时，页面顶部会出现版本号和发布链接。忽略只对该版本生效。应用不会自动下载或安装更新。

- **EXE 版**　退出应用后，用新版替换旧 EXE。历史数据保留。
- **Git 克隆版**　退出应用后，在项目根目录运行 `git pull --ff-only`，再运行下面的安装命令。
- **源码 ZIP 版**　解压新版到新目录，运行同一条安装命令。

## 从源码运行

下载并解压 [源码 ZIP](https://github.com/Justin11-13/Token-TPS-Monitor-claude/archive/refs/heads/main.zip)，或运行 `git clone https://github.com/Justin11-13/Token-TPS-Monitor-claude.git`。在含有 `setup.ps1` 的目录打开 PowerShell，运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1
```

首次安装需要联网。脚本复用兼容的 uv 和 Node.js，缺少时下载并校验便携版。uv 按需安装 Python 3.12。脚本按锁文件安装依赖、构建前端并打开应用。无需管理员权限、永久修改 PATH 或填写 `.env`。只想安装和构建时追加 `-SetupOnly`。

日常使用任选下列命令，无需反复安装。

```powershell
# 启动
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start.ps1
# 停止
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\stop.ps1
# 可选，创建或替换同名桌面快捷方式
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-shortcut.ps1
```

## 数据和隐私

- 应用只读本机日志。默认查找 `~/.codex/sessions`、`~/.codex/archived_sessions` 和 `~/.claude/projects`，也识别 `CODEX_HOME` 与 `CLAUDE_CONFIG_DIR`。
- EXE 和源码版共用 `%LOCALAPPDATA%\AIUsageMonitor-CC\`。备份前请关闭应用。SQLite 数据库保存统计所需的时间、模型、用量、会话标识和工作目录等元数据，默认不保存提示词、代码正文或登录凭据。
- 服务仅监听本机回环地址。日常日志监控在本机完成。下载依赖、安装或登录 CLI、主动测试和更新检查需要联网。更新请求不包含用量记录，GitHub 可看到请求来源 IP。

## 开发和数据来源

后端使用 Python、FastAPI 和 SQLite，前端使用 React、TypeScript 和 Vite。详细说明见[开发与测试指南](docs/guide.md)和[日志字段与统计口径](docs/data-sources.md)。

智能测试包含 [AA-Omniscience Public v1.1](https://huggingface.co/datasets/ArtificialAnalysis/AA-Omniscience-Public-v1.1) 公开题，详见[数据集许可](backend/src/ai_usage_monitor/services/aa_public/LICENSE.txt)及[来源声明](backend/src/ai_usage_monitor/services/aa_public/NOTICE.txt)。本地成绩不能直接与官方 Intelligence Index 比较。
