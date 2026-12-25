<div align="center">

# dsh-local-llm

**把本机的 llama.cpp 语言模型直接接进 DSH 的模型选择器。**

把**本机 llama.cpp 语言模型**接进 DeepSeek Harness：模型列表里多一个运营商 `local`。插件**出厂不带任何模型**（`DEFAULT_CONFIG.models` 是空数组）：要哪些模型由你自己装（设置页候选列表点安装），装好后再打开模型选择器左侧、紧贴模型列表的「本地模型」开关——装了 1 个就直接加载它，装了多个会弹出小列表让你选，一个都没装就提示先去安装。**没有默认模型、也没有兜底模型**：显存规则只判定你这次请求的那一个模型，装不下就报错，绝不会偷偷换个模型顶上。DSH 启动只做探针，不再自动起服务；开关状态与端口写在 `~/.dsh/local-llm/state.json`，DSH 重启后能探针接管仍然存活的进程。

<a href="https://github.com/KittenSleepwalk/dsh-local-llm/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/KittenSleepwalk/dsh-local-llm?style=flat-square"></a>
<a href="https://github.com/KittenSleepwalk/dsh-local-llm/issues"><img alt="GitHub issues" src="https://img.shields.io/github/issues/KittenSleepwalk/dsh-local-llm?style=flat-square"></a>
<a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-amber.svg?style=flat-square"></a>
<a href="https://github.com/KittenSleepwalk/dsh-local-llm"><img alt="DSH >= 0.3.0-rc.1" src="https://img.shields.io/badge/DSH-%3E%3D0.3.0--rc.1-4d6bfe?style=flat-square"></a>
<img alt="Node >= 20" src="https://img.shields.io/badge/Node-%3E%3D20-339933?style=flat-square">

[English](./README.md) · **简体中文**

</div>

> [!WARNING]
> **只在一台机器上验证过，不保证完全安全。**
>
> - 在作者本机运行一切正常；沙盒验证（[`@kittensleepwalk/dsh-sandbox-gate`](https://github.com/KittenSleepwalk/dsh-sandbox-gate)）也已通过。
> - 但**只试验了这一台机器**，没有在第二台机器、也没有在其它 DSH 版本上验证过。
> - 本插件会拉起本地进程、读写显存与 `~/.dsh/local-llm`，风险面比纯 UI 插件大。
>   **安装前务必备份** `~/.dsh`（至少备份其中的 `profiles` 目录），出问题直接整目录回滚。
>
> **推荐先安装 [`@kittensleepwalk/dsh-sandbox-gate`](https://github.com/KittenSleepwalk/dsh-sandbox-gate)**：它会先把每个待装插件放进一次性
> 沙盒副本里跑一遍（启动、冷重启、session、其它插件、硬件占用），过了才允许装进主机。
>
> ```bash
> pnpm add github:KittenSleepwalk/dsh-sandbox-gate
> ```

---

## 🚀 安装

```bash
# 方式一：直接从 GitHub 装（仓库根就是包根）
pnpm add github:KittenSleepwalk/dsh-local-llm

# 方式二：本地 tarball
pnpm pack    # 产出 kittensleepwalk-dsh-local-llm-0.5.0.tgz
pnpm add ./kittensleepwalk-dsh-local-llm-0.5.0.tgz
```

本包自带 `cordis.patch.yml`，装好后把包名 `@kittensleepwalk/dsh-local-llm`
加进 DSH profile 的 `dsh.profile.bundles` 即可，不需要手写 entry；重启 DSH 生效。

要求：Node.js ≥ 20，DSH ≥ 0.3.0-rc.1（`finish` 规范码、`aborted` 终态、四字段 `ImageRequestTarget` 由该版本起提供）。下文的 `%USERPROFILE%` 是占位符，按自己的环境替换。

## ✨ 功能一览

> 所有判断都是阈值规则（`nvidia-smi` + 固定算法），**不调用任何大模型**。

| 能力 | 实现 |
| --- | --- |
| 本地模型进模型列表 | `provider: local`，列表里是你**自己安装**的模型（出厂一个都没有），`ctx.llm.registerAdapter` + `listModels`；服务未启动时列表里不出现 |
| 手动服务开关 | 模型选择器左侧（`conversation.input.right`，紧贴模型选择器）的左右滑动开关：左灰=停止，右绿=运行。DS Bot 重构输入框后，开关自动排到麦克风/语音按钮左侧，改为紧凑的 28px 圆形图标按钮（常规界面不变）。启动即 spawn `llama-server`，停止即杀掉；开关决定 `local` 模型是否出现在模型列表 |
| 端口选择 | 冷门默认端口 `18923`；被占用时尝试 `+1/-1…`，**先把新端口写进 `state.json` 再监听**。`llama-server` 默认 `127.0.0.1:18971`，可在 `config.json` 改 |
| 重启安全 | DSH 启动绝不 spawn llama.cpp：读 `state.json`，探 `/health` 与 `/props`；进程活着且 `model_path` 能对上已知 GGUF 就接管，pid 死了就把开关置灰 |
| 显卡门控 | 每次请求前采样显存/利用率/占用进程，**只判定这次请求的那一个模型**；不够 → 本轮 error finish（聊天里显示、不进上下文）。插件不会换模型：换成更小的模型或调低该模型的预算都由你来定 |
| 占用进程提示 | `nvidia-smi --query-compute-apps` + 进程名映射，输出如 `[游戏] 三角洲行动`、`chrome.exe` |
| 空闲卸载 | 仅旧自动模式（`manualStart: false`）生效：`idle = clamp(120s + 权重GB × 120s, 120s, 1800s)`。手动开关打开时模型常驻，直到你关掉开关 |
| 手动卸载 | 关掉输入框开关（推荐）/ 设置页按钮 / 会话标题栏「释放显存」/ 工具 `local_llm_unload` / `POST /admin/unload`。关掉后开关变灰、`local` 从模型列表消失，下一次请求**不会**偷偷把服务再拉起来 |
| 绘画让路 | `tools/execute` 环绕钩子：本地 ComfyUI 且显存会不够 → 先卸语言模型，绘画结束后立刻装回；纯远程绘图不卸 |
| 多智能体 | 同一个 `llama-server` 开 `--parallel 2 --cont-batching`，FIFO 队列复用一份权重，不新开模型进程 |
| 长上下文 | `-c 196608 --parallel 2 -ctk q8_0 -ctv q8_0` → 每槽 96k、KV 只占约 7.5GB |
| 模型注册（给模型用） | 工具 `local_llm_register_model` / `local_llm_download_status`：模型自己下载 GGUF、断点续传、sha256 校验、写进清单，设置页只显示进度卡片（不放输入框）；`/api/models`、`/api/downloads`、`/api/models/register` |
| 没有模型角色 | 清单里就是你安装的模型列表，没有主模型/兜底模型、也没有 `role` 字段（`publicConfig().models[i]` 用 `installed: true/false` 表示文件在不在）。用 `local_llm_register_model` 加（没有 `role` 参数），用 `local_llm_remove_model` 删，**允许删到 0 个** |
| API 复核 | 把本地模型的回答交给远端大模型复核（对错 / 问题清单 / 修正版）。物理开关在设置页（`review.auto`），也可点每条回答下方的「复核」按钮或调工具 `local_llm_review`；只发「问题 + 整段回答」单轮调用，不开子智能体、不带工具、不进上下文 |
| 模型候选列表 | 设置页固定六档「权重 + 显存档 + 总上下文」：Spark 1.7B Q4_K_M 16G 1M / 8G 0.5M，Spark 4B Q5_K_M 16G 0.5M / 8G 0.25M，Spark 4B IQ4_XS 16G 0.5M / 8G 0.25M；点安装自动下载并注册，已安装显示灰色按钮。下载先走 Hugging Face 官方源，失败自动切 hf-mirror；两边都失败就在当前设置页显示可复制的安装提示词，交给会话里的智能体继续 |

### 会话标题栏「释放显存」按钮的复用约定

本地显存有限，这个按钮可能被多个插件复用（例如本地绘画插件）。页面同一时间只会渲染一个可见按钮：

- 按钮使用插槽 `conversation.session.header.actions` 与固定 id `local-gpu-unload-ks`；复用方不要另起 id 或另画一个按钮。旧 id `local-llm-unload` 仅在过渡期内用于兼容检测（存在旧按钮时不再重复添加），新代码不要再用。
- 复用方可以在声明客户端模块依赖后调用本插件导出的 `mountVramReleaseButton(ctx)`（来自 `@kittensleepwalk/dsh-local-llm/client`），或复制同一套检测逻辑：先用 `ctx.slots.entriesOfSlot()` 判断同一 id 的按钮是否已存在，已有就不再注册；订阅该插槽变化，并在插件存活期间每 2 秒兜底检查，原来提供按钮的插件被禁用/卸载后自动补挂；自身清理时取消订阅、清除定时器并移除自己的注册。
- 如果按钮由其他复用插件先提供、之后该插件被禁用或卸载，只要本插件仍在运行，会自动接管并恢复按钮；本插件自身被禁用时，本地服务及其 API 也会停止，按钮随属预期消失。
- 共享释放总线：页面上的 `window.__DSH_VRAM_RELEASE__`（`version: 1`）提供 `register(id, handler)`：每个插件注册自己的卸载处理器（本地语言模型为 `local-llm`，视觉插件为 `vision-generation`），处理器返回 `{ ok, message }`。标题栏按钮点击时调用 `bus.release(timeoutMs)`：并行执行所有处理器、单插件 12 秒超时，返回 `{ ok, results: [{ id, ok, message, error? }] }`；没有总线时回退到各自接口（`POST /dsh-local-llm/api/unload`）。`local-llm` 的按钮文案优先展示自己的结果，若自己成功而其他插件失败则显示「部分失败」与原因。

## 📊 实测（RTX 4070 Ti SUPER 16GB / 驱动 621.01）

| 项目 | Q5_K_M（示例） | IQ4_XS（示例） |
| --- | --- | --- |
| 模型文件 | 3,001,768,704 B | 2,376,047,104 B |
| 冷启动 / 热启动 | 1765 / 1715 ms | 1345 / 1529 ms |
| 显存增量（96k/槽 + q8_0 KV） | ~7.5 GB | ~7.0 GB |
| 生成速度 | 95–109 tok/s | 116–141 tok/s |
| 并发 2 请求 | 墙钟 ≈ 较慢那条（连续批处理） | 同左 |

预算 → 上下文实测（q8_0 KV，parallel 2）：4–5GB 都放不下（Q5_K_M 最小要 6062MB）；6GB → Q5_K_M 134400 / IQ4_XS 160256；
8GB → 两者都顶到 196608（Q5_K_M 7574MB、IQ4_XS 6977MB）。**10M token 上下文需要 142–351GB 显存**（见 SKILL 3.5 的表）。

实测用的 `llama-server` 是 0.9.0-dev build 12110（CUDA 12.4 预编译包）。注意新版 `--flash-attn`
要带值，插件统一写 `-fa on`；`-c` 是**总**上下文，`--parallel 2` 时每槽减半。

## 🧰 安装（官方 dsh 命令）

```powershell
# 默认 profile=desktop；跑 web 的机器把 -ProfileName 换成实际 profile
# 首次安装会自动下载官方 llama.cpp Windows CUDA 12.4 构建（约 770 MB）
powershell -ExecutionPolicy Bypass -File .\install.ps1 -ProfileName desktop

# 没有 NVIDIA 显卡 / 只想先跑起来：装 CPU 构建（约 25 MB）
powershell -ExecutionPolicy Bypass -File .\install.ps1 -ProfileName desktop -Cpu

# 运行时（llama.cpp + 模型）已经在 $env:DSH_HOME\local-llm 下时，只接线：
powershell -ExecutionPolicy Bypass -File .\install.ps1 -ProfileName desktop -SkipRuntime

# 已有离线运行时包（backend\llama.cpp + backend\models）时，从本地复制，不联网：
powershell -ExecutionPolicy Bypass -File .\install.ps1 -ProfileName desktop -RuntimeSource D:\path\to\backend
```

脚本做六件事：备份 profile 配置 → 下载/复制/校验 llama.cpp → 写技能文件 → 调
`dsh plugin --profile <name> add <插件目录>` → 检查 `dsh.profile.bundles` / `compaction-basic` / 默认模型。

> 下载走 GitHub Releases。国内网络直连较慢时，可先设置代理再运行：
> `$env:HTTPS_PROXY='http://127.0.0.1:7897'`（按本机代理端口改）。
> 也可以单独运行 `install-llama.ps1 -Release b13171` 只装/重装运行时。

`dsh` 会把包 link 进 profile 并把包名追加到 `dsh.profile.bundles`（因为 `package.json` 里有
`dsh.bundle.patch`）；`cordis.patch.yml` 提供插件 entry。装完**重启 DSH**，模型选择器里就有 `local`。

运行时目录：

```
%DSH_HOME%\local-llm\
  llama.cpp\llama-server.exe     ← install-llama.ps1 从官方 release 解压（含 cudart/cublas DLL）
  models\*.gguf                  ← 你安装的模型文件；插件不预置、安装器也不下载，用候选列表或助手注册
  config.json                    ← 可选，覆盖默认配置
  logs\llama-server.log          ← 每次加载的日志
  backup\<timestamp>\            ← 安装前的 profile 配置备份
```

## ♻️ 回退 / 卸载

```powershell
# 官方命令卸载 + 移除 bundle 条目 + 移除技能文件（保留模型与配置）
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1 -ProfileName desktop

# 连运行时一起删
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1 -ProfileName desktop -PurgeRuntime
```

装坏了：把 `%USERPROFILE%\.dsh\local-llm\backup\<timestamp>\` 下的 `package.json`、`cordis.patch.yml`
覆盖回 `%USERPROFILE%` 下的 DSH profile 目录（即 `profiles/<name>`），重启 DSH 即可回到安装前。

> 本机只能运行 exe：以上是 `.ps1`，双击同目录的 `install.cmd` / `uninstall.cmd` 即可（内部调 PowerShell）。

## 📁 目录

```
plugin/
  package.json           dsh.bundle.patch / dsh.client 声明
  cordis.patch.yml       插入 local-llm entry
  lib/
    index.js             apply：注册 adapter / 工具 / 技能 / HTTP / 绘画钩子
    config.js            默认配置 + 读取 $DSH_HOME/local-llm/config.json
    gpu.js               nvidia-smi 采样 + judgeFits 规则 + 进程名映射
    llama.js             llama-server 子进程生命周期（接管/释放、残留进程回收、health 状态码）
    service.js           state.json / 探针 / 接管 / 端口选择 / 残留 pid 清理
    broker.js            手动开关、规则决策、并发槽位、绘画让路
    adapter.js           LlmAdapter 实现（OpenAI 兼容 SSE 解析）
    api.js               broker 常驻 HTTP + 插件 HTTP API
    client.js            输入框服务开关 + 设置页 + 标题栏按钮（web 客户端 bundle）
    skill.js             技能内容（读 SKILL.md）
    vram.js              显存预算 → 上下文（调 llama-fit-params，线性求解 + 256 对齐）
    registry.js          模型注册/下载（重定向、Range 续传、sha256、按 id 顶替）
    candidates.js        六档固定模型候选 + 安装参数 / 提示词
  tests/                 node:test 单测
  tests-live/            真机联调脚本（broker-live / budget-live / api-live）
  SKILL.md               使用说明书（同时装到 ~/.dsh/skills/dsh-local-llm/）
  install.ps1/.cmd      安装与回退备份
  install-llama.ps1     下载官方 llama.cpp Windows 构建（CUDA 12.4 / CPU）
  uninstall.ps1/.cmd    卸载
```

## 🧪 开发与测试

```bash
cd plugin
node --test tests/*.test.mjs
node tests-live/broker-live.mjs  # 真机：加载 / 并发 / 空闲卸载 / 显存释放
node tests-live/broker-live.mjs gate   # 真机：显存不足时的规则判定文案
node tests-live/budget-live.mjs  # 真机：预算 → ctx → 传给 llama-server 的 -c（不真占显存）
node tests-live/api-live.mjs     # 真机：/plan 与 /apply 两条 HTTP 路由
node tests-live/registry-live.mjs # 真机：用本机已有 GGUF 走一遍注册（不写真实配置）
node tests-live/fake-review-server.mjs  # 本地假远端模型（OpenAI SSE），配合复核真机验证
```

沙盒端到端记录见 `../docs/sandbox-test.md`。

## 📄 License

[MIT](./LICENSE) © 2026 KittenSleepwalk
