# Antigravity 实时汉化工具 v1.0.0（适配 Antigravity 2.42.0）

轻量、安全、非侵入式的 Antigravity 界面实时汉化方案。不修改 Antigravity 任何安装文件，纯本地运行，仅通过本机 `127.0.0.1` CDP 调试接口注入 DOM 翻译脚本。

同时内置**上下文窗口与 Token 速度小组件**：在对话输入框底部原生嵌入轻量指示器，实时显示上下文占用与 Token 生成速度（`tok/s`），点击可展开详情卡片查看缓存命中率、新增输入与调用轨迹明细，支持切换窗口容量基准与「完整 / TPS」底栏样式（兼容 Antigravity 2.38+ 原生上下文指示器）。

---

## 快速安装（macOS）

> **环境要求**：macOS、Antigravity 2.34+（当前已适配至 **2.42.0**）、Python 3.8+（系统自带 `/usr/bin/python3` 即可，纯标准库实现，**无需任何 `pip` 或 `npm` 依赖**）。

### 1. 获取项目代码

使用 Git 克隆仓库（或从 [Releases](https://github.com/bamurengh/antigravity-zh-live/releases) 下载压缩包并解压）：

```bash
git clone https://github.com/bamurengh/antigravity-zh-live.git
cd antigravity-zh-live
```

### 2. 运行一键部署脚本

```bash
bash deploy_to_launchagent.sh
```

部署脚本会自动完成以下操作：
1. 将词典、翻译引擎与守护进程同步到 `~/.antigravity-zh`（已有旧版时自动备份并最多保留最近 3 份；首次安装不生成空备份目录）。
2. 自动生成并注册低功耗 macOS 后台服务 `~/Library/LaunchAgents/local.antigravity-zh.plist`（启用 `Background` 调度与 `LowPriorityIO`，优先运行在能效核）。
3. 清理可能残留的旧进程，立即启动或热升级后台守护进程并输出运行状态与日志尾部。

> **首次安装提示**：如果 macOS 弹窗提示后台项目权限，请前往 **系统设置 → 通用 → 登录项**，确保允许该后台项目运行。

### 3. 启动 Antigravity

双击项目目录下的 **`启动Antigravity（汉化）.command`**（Antigravity 2.34+ 需带 `--remote-debugging-port=0` 参数开启本机调试端口，直接点 Dock 启动不会生效）。后台守护进程会在数秒内自动完成汉化注入。

---

## 核心特性

- **非侵入式实时汉化**
  - 不修改 `/Applications/Antigravity.app` 任何文件，升级客户端无需重新打补丁。
  - 内置 **4800+ 条**适配 Antigravity 2.42.0 的精选词典，支持空白归一化、大小写兜底、高频前缀与计数后缀直配、首字符索引动态正则、短语逐词翻译及 React 属性变更（`placeholder` / `title` / `aria-label` / `data-tooltip`）自动重译；模型名称与思考档位（`Minimal` / `Low` / `Medium` / `High` / `Extra High` / `xHigh` / `Max`）默认保持英文原样。
  - 严格防误翻：纯 JS DOM 游标子树剪枝 + 祖先链保护，彻底跳过代码块、输入框、SVG、路径与 URL，对短词与纯小写斜杠命令启用防拆句保护，严格杜绝中英混杂。
- **轻量化与低系统占用**
  - **前端极速低开销**：采用 `Object.setPrototypeOf(DICT, null)` `O(1)` 零循环抗原型污染建表、惰性 `dictLower`、高频前缀与计数后缀直配表、首字符分桶无 ReDoS 动态正则及有界 `Map` 缓存；单一可中断游标队列（单帧 `12ms` 预算）+ 原生 `querySelectorAll` 精准属性提取，路由与可见性事件驱动彻底消除定时轮询，流式测速采用零数组分配双变量滑动累加器。
  - **后台零轮询低功耗**：基于 macOS `kqueue` 内核事件驱动监听 `transcript.jsonl` 写入与 CDP WebSocket（`Page.enable` 实时感知页面刷新与 SPA 路由切换）；`transcript.jsonl` 采用防符号链接 `os.pread` 零缓冲精确读取、整块解码与真 `O(1)` 零拷贝增量状态机，单份载荷无冗余序列化推送，配合 `LaunchAgent` 能效核调度，空闲期几乎零唤醒零负担。
- **内嵌上下文与 Token 速度小组件**
  - 采用 Shadow DOM 样式隔离，原生融入底部工具栏并自动适配亮 / 暗主题；支持「完整 / TPS」底栏样式切换（兼容 2.38+ 原生上下文指示器）、自动同步 2.40+ 模型动态上下文窗口档位（`data-context-window`）、窄屏真实可用空间自适应（优先保留 TPS，无法完整显示时自动隐藏杜绝截断）与 `[data-testid="model-selector-trigger"]` 稳定锚定。
  - 基于三态 DOM 检测实时展示上下文占用（蓝 / 黄 / 红三档）与模型生成速率，点击可查看缓存命中率、单步明细、一键填入 `/compact` 快捷按钮，并在弹窗右上角原地免刷新切换 **`中 / EN`**（热升级自动保留当前切换状态）。
- **免重启热升级与运维工具**
  - 修改 `dict.json` 或 `observer_plus.js` 后，执行部署脚本即可自动备份并在运行中的窗口热替换，**无需重启 Antigravity**；运行日志自动按大小轮转。
  - 提供可双击的 `.command` 快捷入口与命令行开关 `agyzh.sh`，以及只读 8 项链路体检工具 `doctor.py`。

---

## 日常使用指南

### 1. 启动 Antigravity（关键）

从 Antigravity 2.34 起，CDP 调试端口需要显式开启。请**双击项目目录下的**：

- **`启动Antigravity（汉化）.command`**

> - 如果之前直接从 Dock 打开了普通模式，双击该脚本会自动正常退出 Antigravity，并以 `--remote-debugging-port=0`（随机端口，仅监听 `127.0.0.1`）重新启动。
> - 后台守护进程会在几秒内检测到调试端口并自动完成汉化注入。

### 2. 暂停 / 恢复汉化（中英一键切换）

支持两种切换方式：

- **原地免刷新切换（推荐）**：点击输入框底部小组件展开详情卡片，点击右上角的 **`中` / `EN`** 按钮即可在当前页面即时切换中英文。
- **彻底停止/恢复后台注入**：
  - **切回纯英文**：双击 **`暂停汉化.command`**，然后在 Antigravity 窗口按 `Cmd+R` 刷新即可。
  - **恢复中文**：双击 **`恢复汉化.command`**，然后在 Antigravity 窗口按 `Cmd+R` 刷新即可。

也可以使用命令行等效操作：

```bash
bash agyzh.sh status   # 查看后台服务状态、期望开关与词典条数
bash agyzh.sh off      # 暂停汉化（切回英文）
bash agyzh.sh on       # 恢复汉化（切回中文）
bash agyzh.sh toggle   # 中英状态切换
```

### 3. 内嵌上下文窗口与 Token 速度小组件

在默认模式或 `--metrics-only` 模式下（包括原地切换至 `EN` 时），对话输入框底部模型选择器右侧会自动嵌入一个原生风格的轻量指示器：

- **上下文窗口占用**：实时显示当前对话已用 Token、容量上限与占用百分比，并按负载自动变色（`<65%` 蓝、`65%~85%` 黄、`>=85%` 红）；窗口或分屏缩窄时按真实可用宽度沿 `完整 → 精简 → 完整 TPS → 精简 TPS → 隐藏` 阶梯自适应，优先保留 TPS，若连最精简 TPS 也无法完整显示则自动隐藏并收起弹窗（拉宽后自动恢复）；切换至非对话页面时自动隐藏。
- **Token 生成速度**：
  - **工作时**：发送消息后约 `100ms` 即刻亮起蓝点，流式输出期按需启动 `250ms` 实时估算（`工作中 XX tok/s`），空闲期输入或打开菜单绝不误唤醒。
  - **空闲时**：对话结束约 `250ms` 内自动停止定时器（空闲 0 唤醒），并定格显示上一轮模型均速（`上次平均 XX tok/s`）。
- **交互功能**：
  - **点击指示器**：在上方弹出详情卡片，查看新增输入、缓存命中率、上次模型均速（悬停提示含工具全程均速）/ 最近单步 / 会话均速、调用轨迹明细（默认展示最近 3 次，可一键展开查看单会话最多 500 步）；上下文占用 `≥ 50%` 时会提示一键填入 `/compact` 压缩历史；支持切换窗口容量基准（`自动 / 1M / 512K / 272K / 256K / 200K`）、底栏样式（`完整 / TPS`，便于与 Antigravity 2.38+ 原生上下文指示器互补共存）与右上角 **`中 / EN`** 原地免刷新中英切换。
  - **解耦模式**：支持 `--no-metrics`（纯汉化、不挂载小组件且不读日志）或 `--metrics-only`（英文原版 + 仅开监测小组件），二者互斥。

---

## 自定义词典与高级用法

### 修改词典或引擎（免重启热更新）

直接编辑项目目录中的 `dict.json`（按 `"英文原文": "中文译文"` 格式增改）或 `observer_plus.js`，建议先运行质量自检脚本校验词典与语法，再执行部署脚本自动同步并热升级运行中的窗口（**无需重启 Antigravity**）：

```bash
# 在项目根目录下执行
python3 check_project.py        # 词典质量、版本一致性、JS/Python/Bash 语法与目录自检
bash deploy_to_launchagent.sh   # 自动备份并热升级运行中的窗口
```

### 手动运行守护进程（调试 / 临时使用）

如果不使用 LaunchAgent，也可以直接在前台手动运行注入器：

```bash
python3 run_observer_plus.py                # 前台常驻运行（汉化 + 模型监测，Ctrl+C 停止）
python3 run_observer_plus.py --no-metrics   # 仅启用界面汉化，不挂载小组件且不读取本地日志
python3 run_observer_plus.py --metrics-only # 仅启用上下文与速度小组件，保持原始英文界面
python3 run_observer_plus.py --once         # 仅注入当前页面一次后退出
python3 run_observer_plus.py --log /tmp/agy_zh.log  # 将运行日志写入指定文件
```

> 部署脚本同样支持解耦模式：`bash deploy_to_launchagent.sh --no-metrics` 或 `bash deploy_to_launchagent.sh --metrics-only`（二者互斥）；重新运行部署脚本时会自动清理残留的手动守护进程，避免重复注入。开发调试也可传入 `--source-dict <路径>` 监听外部词典自动热重载。

---

## 诊断与常见问题

### 健康体检工具

若遇到未汉化、连接异常或想查看当前界面汉化覆盖率，可运行只读诊断工具：

```bash
python3 doctor.py          # 完整 8 项链路体检（含环境、端口、CDP、注入状态与覆盖率）
python3 doctor.py --json   # 以 JSON 格式输出诊断结果
```

### 常见问题

<details>
<summary><b>1. 从 Dock 直接打开 Antigravity 后没有汉化？</b></summary>

Antigravity 2.34 起默认不开启 CDP 调试端口。请改用双击 **`启动Antigravity（汉化）.command`** 启动（若已在普通模式运行，双击它会自动重启并带参开启端口）。
</details>

<details>
<summary><b>2. 双击「恢复汉化.command」提示 launchctl 被系统拦截？</b></summary>

这是 macOS 后台权限或 TCC 限制所致，可按以下任一方式处理：
1. 前往 **系统设置 → 通用 → 登录项**，允许后台服务运行。
2. 前往 **系统设置 → 隐私与安全性 → 完全磁盘访问权限**，勾选「终端」后完全退出终端重开，再重新执行脚本。
</details>

<details>
<summary><b>3. 暂停汉化后页面上还有部分中文？</b></summary>

停止后台注入后，页面内存中已注入的脚本需随页面重载清除。在 Antigravity 窗口按 **`Cmd+R`** 刷新一次，即可恢复 100% 纯英文界面。
</details>

<details>
<summary><b>4. 为什么模型名称和思考程度档位保持英文？</b></summary>

为便于识别模型版本与对照官方文档，模型名称及思考档位（`Minimal`、`Low`、`Medium`、`High`、`Extra High`、`xHigh`、`Max`）按默认不翻译原则保留英文原样。
</details>

<details>
<summary><b>5. 如何升级到新版本？</b></summary>

在项目目录下拉取最新代码并重新执行部署脚本即可完成热升级，**无需重启 Antigravity**：

```bash
git pull && bash deploy_to_launchagent.sh
```
</details>

<details>
<summary><b>6. 如何彻底卸载？</b></summary>

运行项目根目录的一键卸载脚本即可（Antigravity 本体未被修改，无需重装；脚本会校验未知参数防止误删）：

```bash
bash uninstall.sh               # 停止后台服务、清理页面注入并删除部署目录与 plist
bash uninstall.sh --keep-dict   # 卸载前自动把 dict.json 备份到桌面
```

卸载后完全退出（`Cmd+Q`）并从 Dock 正常重启 Antigravity，即可关闭 CDP 调试端口。
</details>

---

## 目录结构

```text
antigravity-zh-live/
├── 启动Antigravity（汉化）.command  # 日常入口：以开启 CDP 端口的汉化模式启动 Antigravity
├── 暂停汉化.command                 # 快捷脚本：一键暂停汉化（切回英文）
├── 恢复汉化.command                 # 快捷脚本：一键恢复汉化（切回中文）
├── agyzh.sh                        # 命令行开关：toggle / on / off / status（支持 --wait 供 .command 复用）
├── deploy_to_launchagent.sh        # 一键安装、自动备份（保留最近 3 份）与 LaunchAgent 热更新脚本
├── uninstall.sh                    # 一键完整卸载脚本（支持 --keep-dict 保留词典备份）
├── run_observer_plus.py            # 后台注入守护进程（kqueue 事件驱动、持久 WS、签名短路、O(1) 增量解析与日志轮转）
├── observer_plus.js                # DOM 翻译引擎与 Shadow DOM 上下文/Token 小组件
├── dict.json                       # 汉化词典（适配 Antigravity 2.42.0，4800+ 条）
├── doctor.py                       # 只读健康诊断工具（同时提供 MiniWS 与页面过滤供注入器复用）
├── check_project.py                # 词典质量、版本一致性、安全边界、增量解析与 JS 注入包回归自检工具
├── .gitignore                      # Git 忽略规则（排除系统临时文件、运行状态与日志）
├── LICENSE                         # MIT 开源协议
└── README.md                       # 项目说明文档
```

---

## 安全、隐私与指标计算说明

- **零文件篡改**：不修改 `/Applications/Antigravity.app` 任何文件。
- **纯本地运行与严格边界隔离**：不访问任何外网地址，仅连接本机回环地址（`127.0.0.1` / `localhost` / `[::1]`）的 CDP 调试端口；`urlsplit` 严格校验 `/json/version` 与目标页面协议/主机（杜绝外部网站及伪造域名被注入）；`MiniWS` 强制仅回环连接、路径防 CRLF 走私、完整校验 RFC 6455 `Sec-WebSocket-Accept` 与帧上限。
- **渲染防 XSS 与文件/进程加固**：HUD 全部动态字段严格 HTML 转义与数值校验；JS 注入打包转义 `\u2028`/`\u2029`/`</` 且词典无原型防污染；读取端口与会话日志启用 `O_NOFOLLOW` + `S_ISREG` + 32MB 上限防符号链接/FIFO/OOM；部署目录与日志锁定 `0700`/`0600` 权限，运维脚本 `pgrep`/`pkill` 强制按当前 UID 精确路径匹配。
- **隐私零采集**：模型监测仅增量读取当前活跃会话的 Token 数值与时间戳，**绝不读取或传输任何用户聊天正文内容**；使用 `--no-metrics` 时彻底不读取本地会话目录。
- **零第三方依赖**：仅依赖 macOS Python 3.8+ 标准库与原生浏览器 DOM API。
- **指标计算口径**：
  - **上下文窗口占用**：`input_tokens`（新增输入）+ `cache_read_tokens`（缓存命中），二者经实测互斥无重复；自动基准优先同步模型选择器当前选中的动态上下文窗口（`data-context-window`），未指定时默认 `Claude / Opus / Sonnet / Haiku` 为 `200K`、`Flash` 为 `256K`、`GPT` 为 `272K`、`Neon` 为 `512K`，其余 `1M`（可在弹窗手动覆盖）。
  - **速度指标**：流式输出期基于主对话区 DOM 增量字符实时估算（自动排除输入框与弹窗）；完成后主值展示**模型生成均速**（纯模型生成耗时），鼠标悬停可查看**含工具全程均速**。

---

## 更新日志

> 本更新日志仅保留 **v0.4.0 及以后** 的引擎与程序变更记录（不含词典增量更新）；更早的历史版本可在 [Releases](https://github.com/bamurengh/antigravity-zh-live/releases) 中查看。

### v1.0.0（2026-12-19）

- **1.0.0 正式版发布：完整适配 Antigravity 2.42.0 动态模板与官方中文兼容（`observer_plus.js`）**：
  - 扩展前端动态规则，全面支持 2.41/2.42 新增的电脑/浏览器使用状态（`Using browser / computer`）、配额具体重置时间点（`resets at/on` 与 `this model`）、升级自动恢复中断提示、本地与远程环境运行时设置说明、自动化任务创建、插件更新与选中项计数、远程配对取消、连接与导入统计、消息待发送排队等动态句式，并在 `check_project.py` 中补齐对应自动化回归用例。
  - 扩展 `PERM_RE` 运行态正则以兼容官方内置简体中文权限按钮文案，确保后续切换至官方内置中文后，底部上下文与 Token 速度小组件仍能稳定运行并准确感知智能体工作状态。

### v0.5.2（2026-12-14）

- **适配 Antigravity 2.40.0 动态上下文窗口与新增动态文案（`observer_plus.js`）**：
  - 小组件「自动」窗口基准新增解析模型选择器 `data-context-window` 属性，并监听属性变更实时刷新底栏与弹窗，确保在支持多上下文窗口切换的模型（如 200K / 1M）中与原生上下文指示器保持一致；手动固定基准仍优先尊重用户选择。
  - 扩展前端高频动态模板规则，支持 2.40.0 带工具摘要的 `Ran command: <summary> (\`<cmd>\`)`、只读态模型选择器 `Model:`、多模型选中计数、模式态、延后提示、快捷键录制及环境切换等动态文案，并在 `check_project.py` 中补齐对应自动化回归用例。

### v0.5.1（2026-12-10）

- **小组件窄屏防截断与 TPS 优先自适应（`observer_plus.js`）**：
  - 彻底修复分屏或窄窗口下底部工具栏空间不足时小组件被挤压截断（如仅剩半个圆环）的问题：改为基于单元素底栏 `ResizeObserver` 与真实几何宽度探测，按 `完整 → 精简 → 完整 TPS → 精简 TPS → 隐藏` 阶梯自适应，空间不足时优先保留 TPS，若连最精简 TPS 也无法完整显示则自动隐藏并收起弹窗（拉宽后自动恢复）。
  - 宿主容器启用 `flex: 0 999 auto` 优先让渡空间，不挤压原生模型选择器；`check_project.py` 补齐窄屏降级、自动隐藏与恢复自动化回归用例。

### v0.5.0（2026-12-09）

- **全链路安全漏洞清零**：
  - 修复页面过滤 `is_antigravity_page` 允许含 `"Antigravity"` 标题的外部网站或 `127.0.0.1.evil.com` 伪造域名被注入脚本与遥测数据的高危漏洞，改为 `urlsplit` 严格校验本地协议与回环主机。
  - 根除 HUD 弹窗 `innerHTML` 未转义字段导致的 Electron 渲染进程 XSS 风险，全字段统一 HTML 转义并校验有限数值；后端消毒 `model` 控制字符与非整型 `step_index`，打包转义 `\u2028`/`\u2029`/`</`。
  - 加固 `MiniWS`（仅回环连接、端口范围校验、路径防 CRLF 走私、RFC 6455 `Sec-WebSocket-Accept` SHA1 校验、控制帧与分片合规及 `drain_events` 128 轮上限防 DoS）。
  - 端口与日志文件读取全面启用 `O_NOFOLLOW` + `S_ISREG` + 32MB 单次上限防符号链接/FIFO/OOM；部署目录、脚本、备份词典与运行日志锁定 `0700`/`0600` 权限，全部运维脚本进程匹配按 UID 与完整路径精准隔离。
- **架构重构（代码净削减 80%，体积大幅下降）与历史性能优化自生开销清理**：
  - **前端引擎（`observer_plus.js`）**：`Object.setPrototypeOf(DICT, null)` 实现 `O(1)` 零循环建表；移除万级节点 `singleWordTrie`、70 行正则词法解析器、手写 `charCodeAt` 扫描器、三套重复 DOM 遍历、5 秒定时轮询、过期 DOM 按钮缓存、常驻主题监听、`ResizeObserver` 全兄弟节点回流测量与流式测速数组频繁分配；引入高频前缀与计数后缀直配表、极简首字符分桶与零分配双变量流式累加器，注入包由 328 KB 降至 242 KB。
  - **后台守护进程（`run_observer_plus.py` / `doctor.py`）**：消除 8 个冗余微缓存、4 个前端未消费死指标、历史遗留 `step_end_ts` 256 槽字典及每次推送把 500 步遥测序列化发送两遍的隐藏开销；改用 `os.pread` 零缓冲精确读取 + 整块解码 + 真 `O(1)` 零拷贝增量状态机，移除 `logging` 常驻模块改用 3 行原生日志轮转；合并 `_agyzh_action.sh` 至 `agyzh.sh --wait`，`uninstall.sh` 复用守护进程 `--uninstall`。

### v0.4.3（2026-12-09）

- **小组件弹窗精简与完整调用轨迹展开**：精简弹窗排版与冗余说明，将底栏样式切换（`完整` / `TPS`）移至弹窗顶部；「调用轨迹明细」默认仅展示最近 3 次，其余可点击一键展开查看全量步骤（支持滚动浏览，单会话最多保留 500 步）。

### v0.4.2（2026-12-07）

- **前端引擎深层缺陷修复（`observer_plus.js`）**：
  - 修复 React 拆句容器中仅更新纯数字子文本节点（如 `"Show " + "3" + " earlier steps"` 中 `"3" → "4"`）因不含字母提前早退导致界面残留旧数字错位的问题；为拆句匹配补齐纯小写斜杠命令保护（防止拆分后的 `compact` 等命令名被误翻）。
  - 修复多对话 SPA 切页时旧页签隐藏的 `input-cancel-button` 命中缓存导致新页签运行态漏检的 Bug；修复 `restoreEnglish()` 在框架移除或改写元素属性/文本后误复活旧属性或覆写框架新内容的问题；补全 `processElementAttrs` 属性移除时的缓存清理与 `boot()` 热卸载竞态取消。
  - 修复双字符正则桶 `key2` 移位碰撞风险、`/i` 正则分桶兼容性、`isBlankStr` Unicode 空白完整性、换行中文间距清理及续扫游标越界保护。
- **后台守护进程与传输层加固（`run_observer_plus.py` / `doctor.py`）**：
  - 修复 macOS `kqueue` 返回 `KQ_EV_ERROR` 时可能将失效 fd 误判为可读/写入导致空转的隐藏隐患；新建对话尚无 `transcript.jsonl` 时逐级向上挂载父目录监听并收敛超时，确保首轮回复秒出遥测。
  - 修复 `WSPool._connect` 吞掉传输层断线异常将脏连接放入连接池、以及 `parse_transcript_metrics` 半行后截断覆写落入 `(offset, old_size)` 区间时错位续读的问题；`MiniWS` 改用 RFC 6455 严格 `101` 状态码校验并在调用后恢复默认 socket 超时；支持 IPv6 `[::1]` 宿主地址与 UTF-8 BOM 词典解析。
- **运维脚本与回归测试完善**：`uninstall.sh` 补齐 CDP `/json/version` 归属校验与连接 `finally` 释放；`deploy_to_launchagent.sh` 改用 `cp -fp` + `chmod u+w` 防止只读源二次部署失败并检测重复手动进程；启动脚本增加启动失败即时报错与交互停留提示；`check_project.py` 新增前端/后端边界行为自动化回归套件。

### v0.4.1（2026-12-06）

- **前端引擎极致性能优化（`observer_plus.js`，功能 100% 等价）**：
  - **匹配与缓存引擎重构**：词典改用 `Object.create(null)` 无原型哈希表，惰性构建 `dictLower` 与单字前缀 Trie（彻底消除冷启动排序）；`PATTERNS` 升级为双字符键 + 静态字面前缀索引桶，99% 未命中文本 1 次查表直接跳过正则；引入 4096 槽有界翻译结果缓存与严格模式零数组分配流式扫描器，大幅加速重复 UI 与高频流式英文处理。
  - **零回调 DOM 遍历与原生批量属性提取**：以纯 JS `firstChild`/`nextSibling` 指针游标替代 `TreeWalker` + `acceptNode` 跨界回调，以原生 `querySelectorAll('[placeholder],[title],[aria-label],[data-tooltip]')` 替代全页逐元素 `getAttribute()`（减少 90%+ 属性读取与 100% 重复 `closest()` 祖先爬树）。
  - **消除日常重扫与强制回流**：`rescan()` 改为仅在路由切换 / 可见性恢复 / 60 秒长周期安全兜底时巡检（日常轻微 DOM 变动 0 全页遍历、0 回流）；修复非对话页周期性重复搜索模型选择器的问题；缓存运行态按钮引用、批内合并流式测速检测并将 `streamEvents` 改为 `O(1)` 头指针队列。
- **后台守护进程内核事件驱动与 `O(1)` 增量解析（`run_observer_plus.py` / `doctor.py`）**：
  - **`O(1)` 增量状态机**：`parse_transcript_metrics` 仅保存已定稿聚合快照与极短尾部记录，彻底消除长对话每次追加 1 行就 `O(N)` 重算全部历史的问题，配合单次 `read()` 字节直解析与按日缓存 ISO8601 时间戳解析，内存与 CPU 同步骤降。
  - **macOS `kqueue` + CDP `Page.enable` 零轮询事件驱动**：空闲期沉睡于内核 `kqueue`，实时监听 WebSocket 事件（页面刷新、`Page.navigatedWithinDocument` SPA 对话切换）与 `transcript.jsonl` 写入，响应延迟由百毫秒~秒级降至亚毫秒级（`< 1ms`），并对日志写入/路由变更启用免 `probe()` 极速推送路径；同时将 `/json/list` 改为 HTTP Keep-Alive 持久复用，端口与源词典路径启用 `stat` 签名缓存。

### v0.4.0（2026-12-06）

- **修复对话结束后小组件仍显示「工作中」与实时测速**：修复 React 复用权限/操作按钮节点时 `attrOrigins` 残留旧运行态 `aria-label` 导致的 DOM 运行态误判；重构为三态 DOM 检测（`working` / `idle` / `unknown`），前端明确检测到空闲时优先切回「上次平均」而不被后端日志兜底窗口覆盖，同时修正 `GENERIC` 工具返回记录的完结判定并新增 `120ms` 事件驱动运行态防抖检测。
- **前端渲染与内存深度轻量化（`observer_plus.js`）**：修正 `tryCompactTime` 先触发布局读取再匹配正则导致的全页强制同步回流（Layout Thrashing）；`rescan()` 改为纯 `domDirty` 驱动（空闲期零布局读取、零全页重扫）并采用动态水位清理脱离节点；`recordStreamingMutation` 在空闲期直接跳过并排除输入框/弹窗区域，杜绝打字或开菜单误唤醒 `250ms` 定时器；`translatePhrase()` 增加严格模式早停、`tryTranslate()` 前置纯中文/无字母拦截与按需空白归一化；缓存 Shadow DOM 静态节点与主题状态、`rAF` 合批 resize、消除双重渲染、原地更新统计对象并释放原始 `DICT` 闭包引用。
- **前端隐蔽缺陷修复与模型选择器加固**：修复 `restoreEnglish()` 未调用 `observer.takeRecords()` 导致的 `MutationObserver` 微任务竞态；修复 9 条动态正则边界字符类误写（`[\s$]` → `(?:\s|$)`）；同步更新 `textOrigins` 最新英文原文；移除过时的启动期全页 `repairCjkSpacing()` 遍历；优先通过 `[data-testid="model-selector-trigger"]` 精准锚定小组件并保护其内部多节点不走跨节点拆句改写；修复 `fillCompactCommand` 在 `INPUT` 上的 setter 异常；`__agy_zh_uninstall` 彻底清理全局钩子。
- **守护进程与传输层降耗加固（`run_observer_plus.py` / `doctor.py`）**：指标推送改用轻量元数据签名短路（无变化零 `json.dumps`/SHA256）；后台轮询与 `/json/list` 刷新按活跃/空闲/窗口隐藏动态退避（最高 `8s` / `30s`），端口失效自动回收连接池；`MAX_CACHE_CONVS` 收敛至 `16` 并限制 `_STEP_END_TS` 上限；单点复用 `doctor.is_antigravity_page` 消除重复代码，修复同字节数覆写文件漏重读，补齐 `minimal`/`max` 档位与 `opus`/`sonnet`/`haiku` 窗口上限；修复 `MiniWS` 握手异常 socket 泄漏、`bytearray` 缓冲读、`TCP_NODELAY`、整体 `deadline` 超时保护与零拷贝 `sendall`；修复 `doctor.py` 覆盖率统计漏算纯中文已汉化文案/属性的问题。
- **Shell 脚本防呆与能效核调度**：`deploy_to_launchagent.sh` 为 LaunchAgent plist 启用 `ProcessType=Background`、`LowPriorityIO`、`Nice=10`、`ThrottleInterval=5`，增加互斥参数校验、按需创建备份目录与残留进程兜底清理；`uninstall.sh` 拦截未知参数防止拼错 `--keep-dict` 误删词典；启停脚本改用短间隔轮询替代固定死等。

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
