<div align="center">

# dsh-local-llm

**把本机的 llama.cpp 语言模型直接接进 DSH 的模型选择器。**

把**本机 llama.cpp 语言模型**接进 DeepSeek Harness：模型列表里多一个运营商 `local`，DSH 启动时自动拉起常驻 broker（`127.0.0.1:18923`），按显存规则决定用默认模型还是兜底模型，闲了自动卸载，要用了自动装回。

<a href="https://github.com/KittenSleepwalk/dsh-local-llm/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/KittenSleepwalk/dsh-local-llm?style=flat-square"></a>
<a href="https://github.com/KittenSleepwalk/dsh-local-llm/issues"><img alt="GitHub issues" src="https://img.shields.io/github/issues/KittenSleepwalk/dsh-local-llm?style=flat-square"></a>
<a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-amber.svg?style=flat-square"></a>
<a href="https://github.com/KittenSleepwalk/dsh-local-llm"><img alt="DSH >= 0.2.0-rc.1" src="https://img.shields.io/badge/DSH-%3E%3D0.2.0--rc.1-4d6bfe?style=flat-square"></a>
<img alt="Node >= 20" src="https://img.shields.io/badge/Node-%3E%3D20-339933?style=flat-square">

[English](./README.md) · **简体中文**

</div>

> [!WARNING]
> **只在一台机器上验证过，不保证完全安全。**
>
> - 在作者本机运行一切正常；沙盒验证（[`@kittensleepwalk/dsh-sandbox-gate`](https://github.com/KittenSleepwalk/dsh-sandbox-gate)）也已通过。
> - 但**只试验了这一台机器**，没有在第二台机器、也没有在其它 DSH 版本上验证过。
> - 本插件会拉起本地进程、读写显存与 `~/.dsh/local-llm`，风险面比纯 UI 插件大。
>   **安装前务必备份** `~/.dsh`（至少备份 `~/.dsh/profiles/<你的profile>`），出问题直接整目录回滚。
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
pnpm pack    # 产出 kittensleepwalk-dsh-local-llm-0.4.2.tgz
pnpm add ./kittensleepwalk-dsh-local-llm-0.4.2.tgz
```

本包自带 `cordis.patch.yml`，装好后把包名 `@kittensleepwalk/dsh-local-llm`
加进 DSH profile 的 `dsh.profile.bundles` 即可，不需要手写 entry；重启 DSH 生效。

要求：Node.js ≥ 20，DSH ≥ 0.2.0-rc.1。下文的 `%USERPROFILE%` 是占位符，按自己的环境替换。

## ✨ 功能一览

> 所有判断都是阈值规则（`nvidia-smi` + 固定算法），**不调用任何大模型**。

| 能力 | 实现 |
| --- | --- |
| 本地模型进模型列表 | `provider: local`，模型 `spark-4b-q5km`（默认）/ `spark-4b-iq4xs`（兜底），`ctx.llm.registerAdapter` + `listModels` |
| 启动即就绪 | 插件加载时 broker 监听 `127.0.0.1:18923`；首次请求按需 spawn `llama-server`（`127.0.0.1:18924`）。端口可在 `config.json` 改 |
| 显卡门控 | 每次请求前采样显存/利用率/占用进程；不够 → 按显存升序换兜底（兜底可以有多个、随时增删）；都不行 → 本轮 error finish（聊天里显示、不进上下文） |
| 占用进程提示 | `nvidia-smi --query-compute-apps` + 进程名映射，输出如 `[游戏] 三角洲行动`、`chrome.exe` |
| 空闲卸载 | `idle = clamp(120s + 权重GB × 120s, 120s, 1800s)`，模型越大留得越久 |
| 手动卸载 | 设置页按钮 / 会话标题栏「释放显存」/ 工具 `local_llm_unload` / `POST /admin/unload` |
| 绘画让路 | `tools/execute` 环绕钩子：本地 ComfyUI 且显存会不够 → 先卸语言模型，绘画结束后立刻装回；纯远程绘图不卸 |
| 多智能体 | 同一个 `llama-server` 开 `--parallel 2 --cont-batching`，FIFO 队列复用一份权重，不新开模型进程 |
| 长上下文 | `-c 196608 --parallel 2 -ctk q8_0 -ctv q8_0` → 每槽 96k、KV 只占约 7.5GB |
| 模型注册（给模型用） | 工具 `local_llm_register_model` / `local_llm_download_status`：模型自己下载 GGUF、断点续传、sha256 校验、写进清单，设置页只显示进度卡片（不放输入框）；`/api/models`、`/api/downloads`、`/api/models/register` |
| 模型角色 | 不再有「主模型」标签：只有「兜底模型」；兜底集合可动态变动，用 `local_llm_register_model role=fallback` 加、`local_llm_remove_model` 删 |
| API 复核 | 把本地模型的回答交给远端大模型复核（对错 / 问题清单 / 修正版）。物理开关在设置页（`review.auto`），也可点每条回答下方的「复核」按钮或调工具 `local_llm_review`；只发「问题 + 整段回答」单轮调用，不开子智能体、不带工具、不进上下文 |
| 显存预算 → 上下文 | **每个模型各自一份**预算：填「这个模型允许占多少显存」，用 `llama-fit-params.exe` 反推 ctx 上限（权重+KV+计算），设置页逐模型一行 / 工具 `local_llm_set_budget {modelId,budgetMb}` / `POST /api/apply`；不足则明确报「最少需要多少 MB」，没加载的模型只保存 |

## 📊 实测（RTX 4070 Ti SUPER 16GB / 驱动 621.01）

| 项目 | 默认模型 Q5_K_M | 兜底 IQ4_XS |
| --- | --- | --- |
| 模型文件 | 3,001,768,704 B | 2,376,047,104 B |
| 冷启动 / 热启动 | 1765 / 1715 ms | 1345 / 1529 ms |
| 显存增量（96k/槽 + q8_0 KV） | ~7.5 GB | ~7.0 GB |
| 生成速度 | 95–109 tok/s | 116–141 tok/s |
| 并发 2 请求 | 墙钟 ≈ 较慢那条（连续批处理） | 同左 |

预算 → 上下文实测（q8_0 KV，parallel 2）：4–5GB 都放不下（主模型最小 6062MB）；6GB → 主 134400 / 兜底 160256；
8GB → 两者都顶到 196608（主 7574MB、兜底 6977MB）。**10M token 上下文需要 142–351GB 显存**（见 SKILL 3.5 的表）。

实测用的 `llama-server` 是 0.9.0-dev build 12110（CUDA 12.4 预编译包）。注意新版 `--flash-attn`
要带值，插件统一写 `-fa on`；`-c` 是**总**上下文，`--parallel 2` 时每槽减半。

## 🧰 安装（官方 dsh 命令）

```powershell
# 默认 profile=desktop；跑 web 的机器把 -ProfileName 换成实际 profile
powershell -ExecutionPolicy Bypass -File .\install.ps1 -ProfileName desktop

# 运行时（llama.cpp + 模型）已经在 %USERPROFILE%\.dsh\local-llm 下时，只接线：
powershell -ExecutionPolicy Bypass -File .\install.ps1 -ProfileName desktop -SkipRuntime
```

脚本做五件事：备份 profile 配置 → 复制/校验运行时 → 写技能文件 → 调
`dsh plugin --profile <name> add <插件目录>` → 检查 `dsh.profile.bundles` / `compaction-basic` / 默认模型。

`dsh` 会把包 link 进 profile 并把包名追加到 `dsh.profile.bundles`（因为 `package.json` 里有
`dsh.bundle.patch`）；`cordis.patch.yml` 提供插件 entry。装完**重启 DSH**，模型选择器里就有 `local`。

运行时目录：

```
%USERPROFILE%\.dsh\local-llm\
  llama.cpp\llama-server.exe     ← 从 local-llm\backend 复制（含 cudart/cublas DLL）
  models\*.gguf                  ← 两个 GGUF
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
覆盖回 `%USERPROFILE%\.dsh\profiles\<name>\`，重启 DSH 即可回到安装前。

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
    llama.js             llama-server 子进程生命周期（残留进程回收、health 状态码）
    broker.js            规则决策、空闲卸载、并发槽位、绘画让路
    adapter.js           LlmAdapter 实现（OpenAI 兼容 SSE 解析）
    api.js               broker 常驻 HTTP + 插件 HTTP API
    client.js            设置页 + 标题栏按钮（web 客户端 bundle）
    skill.js             技能内容（读 SKILL.md）
    vram.js              显存预算 → 上下文（调 llama-fit-params，线性求解 + 256 对齐）
    registry.js          模型注册/下载（重定向、Range 续传、sha256、role 顶替）
  tests/                 node:test 单测（82 例）
  tests-live/            真机联调脚本（broker-live / budget-live / api-live）
  SKILL.md               使用说明书（同时装到 ~/.dsh/skills/dsh-local-llm/）
  install.ps1/.cmd      安装与回退备份
  uninstall.ps1/.cmd    卸载
```

## 🧪 开发与测试

```bash
cd plugin
node --test tests/*.test.mjs     # 82 pass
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
