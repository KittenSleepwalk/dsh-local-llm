---
name: dsh-local-llm
description: 本地语言模型插件（provider=local）的使用与排障说明。当需要选择本地模型、查看显存/显卡占用、手动释放显存、处理"本地模型加载失败/显卡被占用"、或让多个智能体共用同一台机器上的本地模型时使用。
whenToUse: 会话里要用 local 供应商的模型；本地模型加载失败或很慢；要看显卡被谁占着；要临时把显存让给游戏/绘画；多智能体并行时规划本地推理。
---

# dsh-local-llm 使用说明

一个把**本机 llama.cpp 语言模型**接进 DSH 的插件。插件**出厂不带任何模型**：清单 `models` 默认是空数组，
装哪个模型完全由用户决定（设置页「模型候选列表」点安装，或让助手调 `local_llm_register_model`）。
DSH 启动时只读 `state.json` 做探针，**不会自动拉起服务**；用户打开模型选择器左侧、紧贴模型列表的「本地模型」开关后，
broker 才启动（冷门端口，默认 18923；占用时 +1/-1 并先写 state.json 再监听），再按用户选中的那个模型拉起
`llama-server`（127.0.0.1:18971）加载 GGUF；只有服务在运行时，`provider: local` 模型才出现在模型列表。

## 1. 前置条件

- Windows + NVIDIA 显卡（用 `nvidia-smi` 读显存；没有 NVIDIA 卡时插件会降级为"不判断、直接尝试"）。
- 运行时目录 `%DSH_HOME%\local-llm\`：
  - `llama.cpp\llama-server.exe`（官方 CUDA 12.4 构建；`install.ps1` 会自动调用 `install-llama.ps1` 下载解压）
  - `models\*.gguf`（自己安装的模型文件；安装器不下载模型，插件也不预置任何模型）
  - `config.json`（可选，覆盖默认配置）
  - `state.json`（服务开关状态 / 实际端口 / pid；插件自动维护，不要手改）
  - `logs\llama-server.log`

## 2. 怎么用

1. **先装模型**：设置 → **本地语言模型** → 「模型候选列表」点某一档的「安装」（或让助手调 `local_llm_register_model`）。
   插件出厂一个模型都没有，不装就没有可加载的东西。
2. 再打开模型选择器左侧、紧贴模型列表的「本地模型」左右滑动开关（左灰=未启动，右绿=运行中）。
   打开时插件**先读已安装模型列表**：0 个 → 提示你去安装；1 个 → 直接加载它；多个 → 开关上方弹出小列表，
   由你点一个再加载。**没有默认模型，插件不会替你猜哪个优先。** 加载完成后模型列表里才出现运营商 **local**。
3. 在模型选择器里选刚加载的那个模型（例如候选列表装出来的 `spark-4b-q5km-8g-0.25m`）。服务没开时列表里没有 local，
   避免选中一个永远连不上的模型。
4. 也可以让它成为新会话默认：profile 的 `cordis.patch.yml` 加
   ```yaml
   - id: agent-default-model
config: { provider: local, model: spark-4b-q5km-8g-0.25m }
   ```
   注意：`model` 写你**已经安装**的模型 id；服务未启动时该模型会在请求时报 `LOCAL_LLM_NOT_STARTED`，需要先打开开关。
5. 设置页 → **本地语言模型** 分区：看状态、点「立即卸载（释放显存）」「立即加载」「刷新」。
6. 会话标题栏右侧的「释放显存」按钮：一键卸载（玩游戏前点一下）；卸载后输入框开关自动变灰。

**换模型**：关掉开关 → 重新打开，在弹出的列表里选另一个（或先去候选列表装新的）。
显存不够时插件**不会**自动换模型，只会报错——换哪个由用户决定。

## 3. 每次请求的规则判定（不调用任何大模型）

```
nvidia-smi 取 显存 free / 利用率 / 占用进程
  ├─ 读不到显卡        → 放行（degraded）
  ├─ 利用率 ≥ hardUtil(90%) → 判定 GPU 忙
  ├─ 差值可用（free + 可回收 − safety 1024MB）≥ 该模型需求 → 加载 / 继续用
  └─ 不够 → 本轮直接返回错误 finish（不再尝试别的模型）
```

- 需求估算：`weightsMb + KV + 运行时余量`（配置里每个模型的 `vramMb`，实测标定）。
- **只判定本次请求的那一个模型**：装不下就报错（`LOCAL_LLM_VRAM_LOW`），插件**绝不自动换别的模型顶上**；
  要换就在模型选择器/开关里自己换一个更小的。
- 有其它进程占用 ≥200MB 时额外加 `competitionFreeMb`(1500MB) 余量，避免把游戏挤爆。
- 失败时**聊天流里出现一条错误行**（不是弹窗、不写入上下文），形如：
  ```
  [local] 本地模型无法加载：显存不足（需要 5900MB，可用 3200MB）
  占用显卡：[游戏] 三角洲行动 (PID 1234, 8.2GB), chrome.exe (PID 5678, 1.1GB)
  ```
- 错误码（内部码）：`LOCAL_LLM_VRAM_LOW`、`LOCAL_LLM_GPU_BUSY`、`LOCAL_LLM_QUEUE_TIMEOUT`、
  `LOCAL_LLM_UNKNOWN_MODEL`、`LOCAL_LLM_LOAD_FAILED`、`LOCAL_LLM_HTTP_ERROR`、`LOCAL_LLM_EMPTY`，
  以及模型清单相关的三个：`LOCAL_LLM_NO_MODELS`（一个模型都没装）、
  `LOCAL_LLM_MODEL_REQUIRED`（装了多个、需要先选一个，错误体里带 `models` 列表）、
  `LOCAL_LLM_MODEL_FILE_MISSING`（清单里有、磁盘上没有这个 GGUF），
  以及用户中断的 `ABORTED`（终态为 `finish.reason.kind = aborted`）。
- 聊天流里给出的是 DSH 规范码，内部码已收窄：`LOCAL_LLM_VRAM_LOW`→`MODEL_UNSUPPORTED`、
  `LOCAL_LLM_GPU_BUSY`→`RATE_LIMIT`、`LOCAL_LLM_QUEUE_TIMEOUT`→`TIMEOUT`、
  `LOCAL_LLM_UNKNOWN_MODEL`→`UNKNOWN_MODEL`、`LOCAL_LLM_LOAD_FAILED`→`SERVER`、
  `LOCAL_LLM_UNREACHABLE`→`TRANSPORT`、`LOCAL_LLM_EMPTY`→`EMPTY_RESPONSE`、
  `LOCAL_LLM_STREAM_FAILED`→`STREAM_CLOSED`、`LOCAL_LLM_DISPOSED`→`REGISTRATION_DISPOSED`。
  `TRANSPORT`/`TIMEOUT`/`SERVER`/`RATE_LIMIT`/`EMPTY_RESPONSE` 允许宿主按退避重试，其余是终态。
  模型清单相关的三个：`LOCAL_LLM_NO_MODELS`→`INVALID_CONFIG`（一个都没装）、
  `LOCAL_LLM_MODEL_REQUIRED`→`INVALID_CONFIG`（装了多个，必须由用户指定加载哪个；HTTP 409 错误体里带 `models` 列表）、
  `LOCAL_LLM_MODEL_FILE_MISSING`→`MODEL_UNSUPPORTED`（清单里有、磁盘上没有）。它们的内部码同时出现在
  `local_llm_status` 输出与 `/dsh-local-llm/api/state` 里。

## 3.5 模型候选列表（推荐先装模型）

设置页「模型候选列表」固定六档，按「权重 + 显存档 + 总上下文」区分；每档一行，右侧是安装按钮，
装好后变成灰色禁用的「已安装」。`parallel` 固定 2，每槽 = 总上下文 ÷ 2。

| 模型 | 显存档 | 总上下文 | 每槽 |
| --- | --- | --- | --- |
| Spark 1.7B Q4_K_M | 16G | 1M | 512k |
| Spark 1.7B Q4_K_M | 8G | 0.5M | 256k |
| Spark 4B Q5_K_M | 16G | 0.5M | 256k |
| Spark 4B Q5_K_M | 8G | 0.25M | 128k |
| Spark 4B IQ4_XS | 16G | 0.5M | 256k |
| Spark 4B IQ4_XS | 8G | 0.25M | 128k |

**安装行为**

- 点「安装」→ `/dsh-local-llm/api/candidates/install` 后台下载并登记，按钮显示「下载中…」。
- 先走 Hugging Face 官方源；失败自动换 `hf-mirror.com`；两个源都失败会在当前设置页显示「安装提示词」，点「复制提示词」
  粘到会话里交给智能体继续（提示词里带 id、两个源、ctx/parallel 和 `local_llm_register_model` 调用参数）。
- 同一份权重文件已存在时直接本地登记，不重复下载；同一权重可以按 16G/8G 各注册一份（id 不同）。
- 已安装判定看模型 id；同文件名但 `ctx`/`parallel` 不同的条目不算已安装。

旧的「显存预算与上下文」设置页入口已由候选列表取代；`local_llm_set_budget` 工具和 `/plan`、`/apply`
HTTP 接口仍保留给脚本/高级用法，但不再出现在设置页。

## 3.6 注册新模型（给模型自己的接口，设置页没有输入框）

模型清单不再需要手工维护：助手可以自己下载 GGUF、校验、登记进清单，并用 `local_llm_download_status` 盯进度。
设置页只显示「模型下载（由助手发起）」的进度卡片，**不提供注册输入框**——这是刻意设计：下载源与 sha256 由模型判断。

| 工具 | 用途 |
| --- | --- |
| `local_llm_register_model {source, id?, name?, ctx?, parallel?, sha256?, overwrite?}` | `source` 是 http(s) 链接 → 后台下载并返回任务 id；是本机 `.gguf` 路径 → 直接登记。`ctx` 缺省时沿用清单里第一个模型的 ctx（清单为空时用 196608）。模型没有角色/优先级，登记进来就是清单里的一项 |
| `local_llm_download_status {taskId?, cancel?}` | 不带参数列出所有下载任务与已登记模型；带 `taskId` 看单任务；`cancel:true` 取消 |
| `local_llm_remove_model {modelId, deleteFile?}` | 从清单移除一个模型；默认保留 GGUF，`deleteFile:true` 连文件一起删。**可以删到 0 个**——清单没有默认/兜底之分，删空后开关会提示你先安装模型 |
| `local_llm_status` | 也会列出模型清单与正在下载的任务 |

**下载行为**

- 跟随 301/302/303/307/308 重定向；UA `dsh-local-llm/0.3`；写 `<id>.gguf.part`，完成后才 rename 成 `.gguf`。
- 断点续传：`.part` 已存在就发 `Range: bytes=N-`；进程重启后 `resumePending` 会把残留 `.part` 标成 `paused`，可再次注册同一 id 续传。
- 完整性：字节数必须等于 `content-length`（或 `content-range` 总长）；传了 `sha256` 就逐字节校验，不符**删除**半成品并报错；不传 sha256 也会在完成后算出并写进清单。
- 速度/ETA：每 500ms 采样；设置页进度卡片直接读 `/downloads`。
- `vramMb` 由 `llama-fit-params.exe` 在 192k 上下文下估算，失败回退「权重 + 1800MB」；`ctx` 缺省沿用清单里第一个模型的 ctx。

**示例（助手视角）**

```
1. 用户：把 https://hf-mirror.com/.../Foo-7B-Q4_K_M.gguf 加进来
2. 助手调 local_llm_register_model {source:'https://hf-mirror.com/.../Foo-7B-Q4_K_M.gguf', id:'foo-7b-q4'}
   → { taskId:'dl-1', state:'downloading', receivedBytes:0, totalBytes:... }
3. 助手调 local_llm_download_status {taskId:'dl-1'} → percent 42.3 / speedBps / etaMs
4. 完成后再调 local_llm_status 确认「模型清单」里有 foo-7b-q4（无需重启）
5. 要真正用它：让用户打开「本地模型」开关，装了多个时在弹出列表里选 foo-7b-q4
   （或直接 POST /dsh-local-llm/api/service/start {model:'foo-7b-q4'}）
```

**注意**

- 下载会占磁盘（模型体积 = 文件大小），不占显存；**下载期间不加载模型**，只有真正被选中/预加载时才吃显存。
- 每个模型都要能装进当前可用显存：先用设置页「计算上下文」看当前预算能否容纳它；装不下就先关游戏/降预算，或换更小的模型。
- 想删除模型：用 `local_llm_remove_model {modelId, deleteFile:true}`（或 `POST /api/models/remove`）；只删文件不解除注册会让清单里留一条「文件缺失」。
- 远程服务器 404/断流会保留 `.part` 并报错，不会把坏文件登记进清单。

## 3.7 API 复核（把回答交给远端大模型检查）

本地小模型答完，可以立刻送给远端大模型看一遍——由用户决定开关，**默认关**。

| 入口 | 用法 |
| --- | --- |
| 设置页「本地语言模型」→ API 复核 | 选择自动或手动复核；下拉里选 provider + 模型（列表实时从 `/review/models` 拉，**local 不会出现在这里**，因为自己复核自己没有意义）；「保存」立刻生效，不用重启 |
| 每条回答下方的「复核」按钮 | 在「在新对话中分支」图标右侧；点一下把这条回答发给已选的远端模型，结果用小弹层显示（结论 / 问题清单 / 修正版），不刷新页面、不改原回答 |
| 工具 `local_llm_review {text?, question?, sessionId?, messageId?, provider?, model?}` | 助手自己写完可以自查；`text` 直接给文本，`sessionId`+`messageId` 从会话里取 |
| `POST /dsh-local-llm/api/review` · `/review/models` · `/review/config` | HTTP 等价入口 |

**方案（为什么这么做）**

- **整段一次发**，不按节点拆分：拆成 N 段就是 N 倍延迟与 N 倍费用，而且相邻节点缺上下文更容易误判。
- **单轮直连**，不开子智能体、不带工具、不带历史：复核只需要「问题 + 回答」，给多了反而让小模型把校验当成新任务。
- **返回结构化结果**：`verdict`（ok / needs_fix / wrong）+ `issues`（最多 3 条）+ `corrected`；JSON 解析失败时按关键词兜底并标记 `degraded`。
- 自动复核的结果会作为一段**追加文本**出现在回答末尾（`🔎 API 复核 · provider/model · 结论`），不改写原文；手动复核只弹层展示。
- 复核调用失败（没配模型、网络错、超时）只记日志，**绝不影响原回答**；`target.provider === 'local'` 直接拒绝。

**风险与边界**

- 远端大模型也会错，尤其是代码/数学细节；它给的是「第二意见」，不是判决书。
- 复核要把问题与回答发到远端，**涉密内容别开自动复核**；只想手动复核就保持开关关闭。
- 自动复核会让每轮多一次远端调用（费用与延迟），长回答还会被截到 8000 字符。
- 不要指望「开了复核小模型就更准」：小模型的正确率取决于 agent 设计与工具约束，复核只能提示、不能替代验证（测试、编译、跑一遍）。

## 4. 服务生命周期（手动开关，不再自动起）

- **DSH 启动**：不 spawn 任何进程，只读 `~/.dsh/local-llm/state.json`，探 `127.0.0.1:<port>/health` 与 `/props`。
  - 进程活着、`model_path` 对得上已知 GGUF → 接管（开关变绿、`local` 出现在列表）。
  - pid 已死 / 端口无响应 → 把 state 标记为 stopped，开关保持灰色，并清掉残留的旧 pid。
- **打开开关**：先按已安装列表决定加载哪个模型（0 个→提示去安装；1 个→直接加载；多个→弹出列表让用户选）→ 选端口（默认 18923，占用则 +1/-1…）→ **先写 state.json** → 再启动 broker 并按该模型 spawn `llama-server`（默认 18971）；失败则回滚成灰色并给出错误。
- **关闭开关**：杀掉 `llama-server`（`taskkill /T /F`），state 写 stopped，`local` 从模型列表消失；之后普通请求不会再自动拉起服务，报 `LOCAL_LLM_NOT_STARTED`。
- **旧自动模式**（`manualStart: false`，仅测试/旧配置）才保留空闲卸载：`idle = clamp(base + weightsGB × perGb, min, max)`；手动开关打开时模型常驻，不会被空闲卸载。
- **绘画让路**：开关打开的前提下，本地 ComfyUI 显存不够时临时卸模型，画完自动装回；如果用户在这期间关了开关，则不再装回。
- 日志在 `logs\llama-server.log`；`state.json` 里能看到 `running/status/pid/port/modelId`。

## 5. 停止服务 / 释放显存（四种）

| 方式 | 位置 | 说明 |
| --- | --- | --- |
| 输入框开关 | 模型选择器左侧、紧贴模型列表的左右滑动开关；DS Bot 输入框里在麦克风/语音按钮左侧，是紧凑圆形图标按钮 | 拨到左边（或点圆形按钮）即停止服务并卸载，开关变灰，模型列表里的 local 消失 |
| 设置页按钮 | 设置 → 本地语言模型 → 「立即卸载（释放显存）」 | 立即可用，有活动请求时最多等 5 秒 |
| 标题栏按钮 | 会话右上「释放显存」 | 同上，少点两次 |
| 工具调用 | 让助手调 `local_llm_unload` | 对话里说"把本地模型卸了"即可 |

> **标题栏按钮只会有一个。** 本地显存可能被多个插件共用，复用该按钮的插件必须共用插槽 `conversation.session.header.actions` 与 id `local-gpu-unload-ks`：已有同 id 按钮时不重复注册；控件所属插件被禁用/卸载后，只要本插件仍在运行，会自动检测并补挂。不要另起 id 或在别处再画一个「释放显存」。旧 id `local-llm-unload` 只做过渡期兼容检测，新代码不要再用。
>
> **共享释放总线：** 标题栏按钮通过页面的 `window.__DSH_VRAM_RELEASE__`（`version: 1`）统一释放显存：各插件用 `register(id, handler)` 注册自己的卸载处理器（本插件是 `local-llm`，视觉插件 `dsh-vision-generation` 是 `vision-generation`），点按钮调用 `bus.release(timeoutMs)` 并行执行全部处理器，单插件 12 秒超时，互不影响。因此点标题栏按钮会一起卸载本地语言模型、图像/视频模型；视觉插件在设置页也有独立的「释放显存」按钮（`POST /dsh-vision-generation/api/vram/release`）。没有总线时回退到 `POST /dsh-local-llm/api/unload`。

停止后普通对话请求**不会**自动把服务拉起来；要再使用就再打开输入框开关。`local_llm_unload` 是显式例外，它只卸载不启动。

再看状态用 `local_llm_status`（对话里说"看下本地模型状态"），或 `GET /dsh-local-llm/api/state`。
改预算用 `local_llm_set_budget`（见 3.5）。

## 6. 绘画让路（只对本地绘图模型生效）

- 钩子挂在 `tools/execute` 上，命中图像工具名（默认 `generate_image` / `generate_variants` / `generate_from_brief`）。
- 仅当图像插件用的是**本地 ComfyUI**（`comfy.mode != 'remote'` 且 baseUrl 是本机）且 `free < comfyVramMb(11000)` 时，
  先把语言模型整个卸掉 → 执行绘画 → 结束后立刻按原模型 id 装回。
- 只调远程绘图（豆包等）时**不会**卸载语言模型。
- 绘画进行中如果来了语言请求，broker 会等绘画结束再装回，不会两边抢显存。

## 7. 多智能体并行：一个模型、多个槽位

结论：**不新开第二个 llama-server**（显存不够，再开一份等于翻倍）。
做法是同一个进程开 `--parallel N`（默认 2）+ `--cont-batching`，broker 用 FIFO 队列发槽位：

- 同一时刻最多 N 个请求在 GPU 上并行解码（连续批处理批到一起），第 N+1 个排队；
- 排队超时 `queueTimeoutMs`（默认 120s）报 `LOCAL_LLM_QUEUE_TIMEOUT`；
- 所有请求共享同一份权重，显存只占一份。

智能体团队里的引入规则（建议，写进团队提示词）：

1. **只有 captain 选 `local` 模型**；子智能体默认沿用同一 provider/model，不再各自加载模型。
2. 团队规模 ≤ `parallel`(2) 时可以直接并行；超过就按依赖 DAG 串成阶段，避免长排队。
3. 本地模型每槽位可用 **96k token**（总计 192k ÷ 2 槽，`-ctk/-ctv q8_0` 把 KV 显存压到约 7.5GB）。DSH 桌面版的系统提示+工具 schema 本身约 60k token，所以别把它当长上下文模型用：子智能体任务描述要短、要自包含，超长任务改用远程模型。压缩插件 `compaction-basic` 默认 thresholdRatio 0.8（约 78k 触发），若 profile 里没有这一行，安装脚本会补 0.72。
4. 需要 GPU 密集（绘画/游戏）时，captain 先调 `local_llm_unload` 再派活，结束后下一轮自然重载。
5. 不要给每个子智能体配不同本地模型——切换模型会触发卸载+重载，代价远大于收益。
6. 团队里如需强制队长与队员都走本地，把 captain 的模型设为你已安装的本地模型（`local/<模型 id>`）即可，队员继承。

## 8. 配置（`%USERPROFILE%\.dsh\local-llm\config.json`，可选）

```json
{
  "manualStart": true,
  "broker": { "port": 18923, "host": "127.0.0.1" },
  "llama": { "port": 18971, "exe": "", "kvType": "q8_0", "extraArgs": [] },
  "models": [
    { "id": "spark-4b-q5km-8g-0.25m", "name": "Spark 4B Q5_K_M",
      "path": "%USERPROFILE%\\.dsh\\local-llm\\models\\Spark-X2.6-4B-abliterated-FIT-QUALITY-3G-Q5_K_M.gguf",
      "ctx": 196608, "parallel": 2, "weightsMb": 2863, "vramMb": 7800 },
    { "id": "spark-4b-iq4xs-8g-0.25m", "name": "Spark 4B IQ4_XS",
      "path": "%USERPROFILE%\\.dsh\\local-llm\\models\\Spark-X2.6-4B-abliterated-FIT-COMPACT-2G-IQ4_XS.gguf",
      "ctx": 196608, "parallel": 2, "weightsMb": 2266, "vramMb": 7300 }
  ],
  "gpu": { "utilCeiling": 70, "hardUtil": 90, "safetyMb": 1024, "competitionFreeMb": 1500 },
  "idle": { "baseMs": 120000, "perGbMs": 120000, "minMs": 120000, "maxMs": 1800000 },
  "image": { "enabled": true, "comfyVramMb": 11000, "configFile": "~/.dsh-image-generation-ks/config.json",
             "tools": ["generate_image", "generate_variants", "generate_from_brief"] },
  "context": { "vramBudgetMb": 0, "reserveMb": 512, "minSlotCtx": 65536, "auto": true },
  "queueTimeoutMs": 120000
}
```

## 9. HTTP 接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `http://127.0.0.1:18923/health` | broker 存活（端口以 state.json 为准） |
| GET | `/v1/models` | OpenAI 兼容模型清单 |
| POST | `/v1/chat/completions` | OpenAI 兼容流式对话（外部工具也可直接用） |
| GET | `/admin/status` | 状态（模型/显存/最近判定） |
| POST | `/admin/unload` / `/admin/load` | 停止服务 / 启动服务（管理员接口） |
| GET | `http://127.0.0.1:8890/dsh-local-llm/api/state` | DSH 内部 API（端口随 Web GUI） |
| GET | `/dsh-local-llm/api/service/state` | 开关状态（running/status/pid/port/modelId，先探针再返回） |
| POST | `/dsh-local-llm/api/service/start` | 手动启动服务（`{model?}`），含端口选择与 state 落盘 |
| POST | `/dsh-local-llm/api/service/stop` | 手动停止服务并卸载模型 |
| GET | `/dsh-local-llm/api/plan?budgetMb=8192` | 只算：这个预算能开多长上下文、预计占多少显存 |
| POST | `/dsh-local-llm/api/apply` | 保存预算并立即按新上下文重载 |
| GET | `/dsh-local-llm/api/models` | 已登记模型 + 下载任务 |
| GET | `/dsh-local-llm/api/downloads?taskId=` | 下载进度（不传 taskId = 全部） |
| POST | `/dsh-local-llm/api/models/register` | 注册/下载模型（`{source,id,name,ctx,parallel,sha256,overwrite}`） |
| POST | `/dsh-local-llm/api/downloads/cancel` | 取消下载（`{taskId}`） |
| POST | `/dsh-local-llm/api/models/remove` | 移除模型（`{modelId, deleteFile?}`） |
| GET | `/dsh-local-llm/api/review/models` | 可作复核的远端模型（已排除 local） |
| POST | `/dsh-local-llm/api/review` | 复核（`{sessionId,messageId}` 或 `{text,question}`） |
| POST | `/dsh-local-llm/api/review/config` | 保存复核开关与目标模型（`{auto,provider,model}`） |

## 10. FAQ

- **模型列表里没有 local？** 先看模型选择器左侧的开关是不是灰的——服务没启动时列表里本来就不显示 local；打开开关等它变绿。还不行再检查 profile `package.json` 的 `dsh.profile.bundles` 是否有 `dsh-local-llm`，重启 DSH。
- **开关是灰的、点不动？** 看提示文字：`busy` 时正在启动/停止；`locked` 表示有活动请求，等几秒；若提示启动失败，展开错误看端口/显存。
- **DSH 重启后开关自己变绿？** 说明上一次的 `llama-server` 还活着，探针按 `state.json` 的 pid/port 接管了，这是预期行为；要停就关开关。
- **一直提示显存不足？** `local_llm_status` 看占用进程；关掉游戏/浏览器硬件加速，或调小 `ctx`／换一个更小的模型（插件不会自动换）。
- **加载很慢？** 冷启动受磁盘与显存带宽影响，约 5–20 秒；手动开关不会在 DSH 启动时预热，第一次打开会等完整加载。
- **卸载后显存没降？** `taskkill` 有 1–2 秒延迟；仍有残留就重启 DSH（插件在 dispose 时会杀子进程）。
- **上下文太短、一句话就超？** 说明预算给少了：设置页看「每槽」是否 ≥ 64k；桌面版系统提示约 60k token，建议预算 ≥ 6GB。
- **填了 8GB 却报「只有 5GB 可分配」？** 显卡正被别的程序占着（游戏/渲染），先关掉；预算只是上限，不能凭空变出显存。
- **10M 上下文能开吗？** 不能，见 3.5 的实测表：需要 142–351GB 显存。
- **能跑更大的模型吗？** 换 `models[].path` 指向更大的 GGUF 并实测 `vramMb`；8GB 卡建议 ≤6GB 模型。
- **设置页「本地语言模型」白屏？** 客户端组件渲染时抛异常（0.4.0 曾因样式变量作用域写错）。刷新页面（Ctrl+R）即可重载修好的客户端；仍白屏就重启 DSH。0.4.1 起客户端测试会深度渲染每个子组件，同类问题不会再逃过单测。
- **下载卡住/失败？** `local_llm_download_status` 看 `error`；断流会保留 `.part`，用同一个 id 再注册一次即续传。
- **模型下载完但列表里没有？** 看返回的 `state` 是否 `done`；sha256 不符的文件会被删除并报错。

## 11. 不做的事

- 不代理/转发远程模型；不修改 DSH 全局模型设置；不在非 NVIDIA 环境给显存结论（只降级放行）。
- 不把"无法加载"写进对话上下文——它只是本轮 turn 的 error 结束原因。
