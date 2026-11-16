---
name: dsh-local-llm
description: 本地语言模型插件（provider=local）的使用与排障说明。当需要选择本地模型、查看显存/显卡占用、手动释放显存、处理"本地模型加载失败/显卡被占用"、或让多个智能体共用同一台机器上的本地模型时使用。
whenToUse: 会话里要用 local 供应商的模型；本地模型加载失败或很慢；要看显卡被谁占着；要临时把显存让给游戏/绘画；多智能体并行时规划本地推理。
---

# dsh-local-llm 使用说明

一个把**本机 llama.cpp 语言模型**接进 DSH 的插件：DSH 启动时拉起常驻 broker（127.0.0.1:18923），
broker 按需拉起 `llama-server`（127.0.0.1:18924）加载 GGUF；模型在模型列表里以 `provider: local` 出现。

## 1. 前置条件

- Windows + NVIDIA 显卡（用 `nvidia-smi` 读显存；没有 NVIDIA 卡时插件会降级为"不判断、直接尝试"）。
- 运行时目录 `%USERPROFILE%\.dsh\local-llm\`：
  - `llama.cpp\llama-server.exe`（CUDA 版，安装脚本从 `local-llm\backend` 复制）
  - `models\*.gguf`（主模型 + 兜底模型）
  - `config.json`（可选，覆盖默认配置）
  - `logs\llama-server.log`

## 2. 怎么用

1. 重启 DSH 后，在会话的模型选择器里选运营商 **local**，模型选 `spark-4b-q5km`（主）或 `spark-4b-iq4xs`（兜底）。
2. 也可以让它成为新会话默认：profile 的 `cordis.patch.yml` 加
   ```yaml
   - id: agent-default-model
     config: { provider: local, model: spark-4b-q5km }
   ```
3. 设置页 → **本地语言模型** 分区：看状态、点「立即卸载（释放显存）」「立即加载」「刷新」。
4. 会话标题栏右侧的「释放显存」按钮：一键卸载（玩游戏前点一下）。

## 3. 每次请求的规则判定（不调用任何大模型）

```
nvidia-smi 取 显存 free / 利用率 / 占用进程
  ├─ 读不到显卡        → 放行（degraded）
  ├─ 利用率 ≥ hardUtil(90%) → 判定 GPU 忙
  ├─ 差值可用（free + 可回收 − safety 1024MB）≥ 模型需求 → 用当前模型
  └─ 不够 → 按显存需求升序试其它模型（主模型 → 兜底）
        └─ 都不行 → 本轮直接返回错误 finish
```

- 需求估算：`weightsMb + KV + 运行时余量`（配置里每个模型的 `vramMb`，实测标定）。
- 有其它进程占用 ≥200MB 时额外加 `competitionFreeMb`(1500MB) 余量，避免把游戏挤爆。
- 失败时**聊天流里出现一条错误行**（不是弹窗、不写入上下文），形如：
  ```
  [local] 本地模型无法加载：显存不足（需要 5900MB，可用 3200MB）
  占用显卡：[游戏] 三角洲行动 (PID 1234, 8.2GB), chrome.exe (PID 5678, 1.1GB)
  ```
- 错误码：`LOCAL_LLM_VRAM_LOW`、`LOCAL_LLM_GPU_BUSY`、`LOCAL_LLM_QUEUE_TIMEOUT`、
  `LOCAL_LLM_MODEL_NOT_FOUND`、`LOCAL_LLM_START_FAILED`、`LOCAL_LLM_HTTP_ERROR`、`LOCAL_LLM_EMPTY`、
  `ABORTED`（用户中断）。这些 code 不在重试白名单里，一次失败就是终态，不会偷偷重试。

## 3.5 显存预算 → 上下文上限（推荐先设这个）

显存不是越大越好地给上下文：**模型权重 + KV cache + 计算缓冲**要一起放得下。
本插件用 llama.cpp 自带的 `llama-fit-params.exe`（读 GGUF 元数据 + 本机显卡，0.3–2 秒，不调用大模型）
直接估算三段占用，再反推「这个预算最多能开多长上下文」。

**每个模型各自一份预算**：主模型和兜底模型权重大小不同，同一个 GB 数换来的上下文长度也不同
（同预算 6GB：主模型 134400，兜底 160256），所以预算按模型 id 分开存，互不影响。

**入口（三个，等价）**

| 方式 | 用法 |
| --- | --- |
| 设置页 | 「显存预算与上下文（每个模型各自一份）」→ 每个模型一行，填 GB → 「计算上下文」预览 → 「应用并重载」 |
| 工具 | 说「把兜底模型的显存预算设成 6GB」，助手调 `local_llm_set_budget {modelId:'spark-4b-iq4xs', budgetMb: 6144}`（modelId 留空=当前加载/主模型；budgetMb 0 = 该模型自动） |
| HTTP | `GET /dsh-local-llm/api/plan?budgetMb=6144&modelId=spark-4b-iq4xs`（只算）、`POST /dsh-local-llm/api/apply {modelId, budgetMb}`（保存；该模型正在显存里才立即重载） |

**规则**

- 预算 = **硬上限**：实际给模型的显存不会超过你填的数；填 0/留空 = 该模型自动（空闲 + 可回收 − 安全余量 − 预留）。
- 模型没在显存里时只保存预算并提示「下次用到时按新预算加载」，不会为了应用预算而先加载它。
- 当前可用显存比预算还少时，按「可用」算，并在报错里同时给出两个数，别误以为预算被忽略。
- 每槽最小上下文默认 **65536 token**（配置 `context.minSlotCtx`）。桌面版 DSH 的系统提示 + 工具 schema
  本身约 60k token，低于这个值「装得下也用不了」，所以会直接报 `BUDGET_TOO_SMALL` 并告诉你最少需要多少 MB。
  工具很少的 profile 可以把它调小（如 16384）。
- 上下文向下对齐 256 token；每槽 = 总上下文 ÷ `parallel`（默认 2）。

**本机实测（4070 Ti SUPER 16GB，Q5_K_M，q8_0 KV，parallel 2）**

| 预算 | 总上下文 | 每槽 | 预计占用 | 结果 |
| --- | --- | --- | --- | --- |
| 4GB / 5GB | — | — | 最小需要 6062MB | 拒绝（每槽不足 64k） |
| 6GB | 134400 | 67200 | 6144MB | 可用 |
| 8GB | 196608（配置上限） | 98304 | 7574MB | 可用，顶到上限 |
| 10GB / 16GB | 196608 | 98304 | 7574MB | 同上，剩余显存空着 |

**同一预算下两个模型的结果不同**（预算按模型各自计算的意义）：

| 预算 | 主模型 Q5_K_M | 兜底 IQ4_XS |
| --- | --- | --- |
| 5.5GB | 拒绝（最小 6062MB） | 138240（每槽 69120，5630MB） |
| 6GB | 134400（67200，6144MB） | 160256（80128，6138MB） |
| 8GB | 196608（98304，7574MB） | 196608（98304，6977MB） |

**10M token 上下文要多少显存？**（同一模型，fit-params 估算）

| KV 精度 | 估算显存 | 说明 |
| --- | --- | --- |
| q8_0 | 233760 MiB ≈ **228 GiB** | 权重 2857 + 上下文 186899 + 计算 44004 |
| q4_0 | 145812 MiB ≈ **142 GiB** | KV 再压一半也不够 |
| f16 | 359618 MiB ≈ **351 GiB** | 默认精度 |

结论：**10M 上下文在 16GB 卡上不可能**（差 9–22 倍），而且远超这个模型的训练上限 1,048,576 token。
参考：1M token（f16）就要 40535 MiB ≈ 40 GiB。本机现实上限就是每槽 96k（总 192k）。
想要更长：改 `models[].ctx` 并配 `parallel: 1`，但 16GB 卡最多约 13 万 token/单槽（f16 更少）。

## 3.6 注册新模型（给模型自己的接口，设置页没有输入框）

模型清单不再需要手工维护：助手可以自己下载 GGUF、校验、登记进清单，并用 `local_llm_download_status` 盯进度。
设置页只显示「模型下载（由助手发起）」的进度卡片，**不提供注册输入框**——这是刻意设计：下载源、sha256、角色由模型判断。

| 工具 | 用途 |
| --- | --- |
| `local_llm_register_model {source, id?, name?, role?, ctx?, parallel?, sha256?, overwrite?}` | `source` 是 http(s) 链接 → 后台下载并返回任务 id；是本机 `.gguf` 路径 → 直接登记。`role=primary` 会把原来的默认模型降为兜底；`role=fallback` 追加为兜底 |
| `local_llm_download_status {taskId?, cancel?}` | 不带参数列出所有下载任务与已登记模型；带 `taskId` 看单任务；`cancel:true` 取消 |
| `local_llm_remove_model {modelId, deleteFile?}` | 从清单移除一个模型（兜底模型会随模型更新而变动）；默认保留 GGUF，`deleteFile:true` 连文件一起删；最后一个模型不允许删 |
| `local_llm_status` | 也会列出模型清单与正在下载的任务 |

**下载行为**

- 跟随 301/302/303/307/308 重定向；UA `dsh-local-llm/0.3`；写 `<id>.gguf.part`，完成后才 rename 成 `.gguf`。
- 断点续传：`.part` 已存在就发 `Range: bytes=N-`；进程重启后 `resumePending` 会把残留 `.part` 标成 `paused`，可再次注册同一 id 续传。
- 完整性：字节数必须等于 `content-length`（或 `content-range` 总长）；传了 `sha256` 就逐字节校验，不符**删除**半成品并报错；不传 sha256 也会在完成后算出并写进清单。
- 速度/ETA：每 500ms 采样；设置页进度卡片直接读 `/downloads`。
- `vramMb` 由 `llama-fit-params.exe` 在 192k 上下文下估算，失败回退「权重 + 1800MB」；`ctx` 默认沿用当前主模型。

**示例（助手视角）**

```
1. 用户：把 https://hf-mirror.com/.../Foo-7B-Q4_K_M.gguf 加进来，当兜底
2. 助手调 local_llm_register_model {source:'https://hf-mirror.com/.../Foo-7B-Q4_K_M.gguf', id:'foo-7b-q4', role:'fallback'}
   → { taskId:'dl-1', state:'downloading', receivedBytes:0, totalBytes:... }
3. 助手调 local_llm_download_status {taskId:'dl-1'} → percent 42.3 / speedBps / etaMs
4. 完成后再调 local_llm_status 确认「模型清单」里有 foo-7b-q4；模型选择器无需重启即可看到（内存清单已就地更新）
```

**注意**

- 下载会占磁盘（模型体积 = 文件大小），不占显存；**下载期间不加载模型**，只有真正被选中/预加载时才吃显存。
- 主模型需要 ≥6GB 预算才装得下；新增的大模型先用设置页「计算上下文」看该预算能否容纳。
- 想删除模型：用 `local_llm_remove_model {modelId, deleteFile:true}`（或 `POST /api/models/remove`）；只删文件不解除注册会让清单里留一条「文件缺失」。
- 远程服务器 404/断流会保留 `.part` 并报错，不会把坏文件登记进清单。

## 3.7 API 复核（把回答交给远端大模型检查）

本地小模型答完，可以立刻送给远端大模型看一遍——由用户决定开关，**默认关**。

| 入口 | 用法 |
| --- | --- |
| 设置页「本地模型 (local)」→ API 复核卡片 | 勾选「本地模型答完自动送 API 复核」；下拉里选 provider + 模型（列表实时从 `/review/models` 拉，**local 不会出现在这里**，因为自己复核自己没有意义）；「保存」立刻生效，不用重启 |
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

## 4. 空闲自动卸载

- 公式：`idle = clamp(base + weightsGB × perGb, min, max)`
  默认 `base=120s, perGb=120s, min=120s, max=1800s` → 3GB 模型约 8 分钟、1.3GB 约 4 分钟。
- 每次请求成功/token 流结束都会 `touch()`，倒计时重来；卸载时 `taskkill /T /F`，显存立刻归还。
- 下一次请求会自动重新加载（冷启动，几秒到十几秒），日志在 `logs\llama-server.log`。

## 5. 手动卸载（三种）

| 方式 | 位置 | 说明 |
| --- | --- | --- |
| 设置页按钮 | 设置 → 本地语言模型 → 「立即卸载（释放显存）」 | 立即可用，有活动请求时最多等 5 秒 |
| 标题栏按钮 | 会话右上「释放显存」 | 同上，少点两次 |
| 工具调用 | 让助手调 `local_llm_unload` | 对话里说"把本地模型卸了"即可 |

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
6. 团队里如需强制队长与队员都走本地，把 captain 的默认模型设为 `local/spark-4b-q5km` 即可，队员继承。

## 8. 配置（`%USERPROFILE%\.dsh\local-llm\config.json`，可选）

```json
{
  "broker": { "port": 18923, "host": "127.0.0.1" },
  "llama": { "port": 18924, "exe": "", "kvType": "q8_0", "extraArgs": [] },
  "models": [
    { "id": "spark-4b-q5km", "name": "Spark 4B Q5_K_M", "role": "primary",
      "file": "Spark-X2.6-4B-abliterated-FIT-QUALITY-3G-Q5_K_M.gguf",
      "ctx": 196608, "parallel": 2, "weightsMb": 2863, "vramMb": 7800 },
    { "id": "spark-4b-iq4xs", "name": "Spark 4B IQ4_XS (fallback)", "role": "fallback",
      "file": "Spark-X2.6-4B-abliterated-FIT-COMPACT-2G-IQ4_XS.gguf",
      "ctx": 196608, "parallel": 2, "weightsMb": 2266, "vramMb": 7300 }
  ],
  "gpu": { "utilCeiling": 70, "hardUtil": 90, "safetyMb": 1024, "competitionFreeMb": 1500 },
  "idle": { "baseMs": 120000, "perGbMs": 120000, "minMs": 120000, "maxMs": 1800000 },
  "image": { "enabled": true, "comfyVramMb": 11000, "configFile": "~/.dsh-image-generation-ks/config.json",
             "tools": ["generate_image", "generate_variants", "generate_from_brief"] },
  "context": { "vramBudgetMb": 0, "reserveMb": 512, "minSlotCtx": 65536, "auto": true },
  "queueTimeoutMs": 120000,
  "warmupOnStart": false
}
```

## 9. HTTP 接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `http://127.0.0.1:18923/health` | broker 存活 |
| GET | `/v1/models` | OpenAI 兼容模型清单 |
| POST | `/v1/chat/completions` | OpenAI 兼容流式对话（外部工具也可直接用） |
| GET | `/admin/status` | 状态（模型/显存/最近判定） |
| POST | `/admin/unload` / `/admin/load` | 卸载 / 预加载 |
| GET | `http://127.0.0.1:8890/dsh-local-llm/api/state` | DSH 内部 API（端口随 Web GUI） |
| GET | `/dsh-local-llm/api/plan?budgetMb=8192` | 只算：这个预算能开多长上下文、预计占多少显存 |
| POST | `/dsh-local-llm/api/apply` | 保存预算并立即按新上下文重载 |
| GET | `/dsh-local-llm/api/models` | 已登记模型 + 下载任务 |
| GET | `/dsh-local-llm/api/downloads?taskId=` | 下载进度（不传 taskId = 全部） |
| POST | `/dsh-local-llm/api/models/register` | 注册/下载模型（`{source,id,role,...}`） |
| POST | `/dsh-local-llm/api/downloads/cancel` | 取消下载（`{taskId}`） |
| POST | `/dsh-local-llm/api/models/remove` | 移除模型（`{modelId, deleteFile?}`） |
| GET | `/dsh-local-llm/api/review/models` | 可作复核的远端模型（已排除 local） |
| POST | `/dsh-local-llm/api/review` | 复核（`{sessionId,messageId}` 或 `{text,question}`） |
| POST | `/dsh-local-llm/api/review/config` | 保存复核开关与目标模型（`{auto,provider,model}`） |

## 10. FAQ

- **模型列表里没有 local？** 插件未加载：检查 profile `package.json` 的 `dsh.profile.bundles` 是否有 `dsh-local-llm`，重启 DSH。
- **一直提示显存不足？** `local_llm_status` 看占用进程；关掉游戏/浏览器硬件加速，或调小 `ctx`/换兜底模型。
- **加载很慢？** 冷启动受磁盘与显存带宽影响，约 5–20 秒；`warmupOnStart: true` 可在启动时预热。
- **卸载后显存没降？** `taskkill` 有 1–2 秒延迟；仍有残留就重启 DSH（插件在 dispose 时会杀子进程）。
- **上下文太短、一句话就超？** 说明预算给少了：设置页看「每槽」是否 ≥ 64k；桌面版系统提示约 60k token，建议预算 ≥ 6GB。
- **填了 8GB 却报「只有 5GB 可分配」？** 显卡正被别的程序占着（游戏/渲染），先关掉；预算只是上限，不能凭空变出显存。
- **10M 上下文能开吗？** 不能，见 3.5 的实测表：需要 142–351GB 显存。
- **能跑更大的模型吗？** 换 `models[].file` 并实测 `vramMb`；8GB 卡建议 ≤6GB 模型。
- **设置页「本地模型 (local)」白屏？** 客户端组件渲染时抛异常（0.4.0 曾因样式变量作用域写错）。刷新页面（Ctrl+R）即可重载修好的客户端；仍白屏就重启 DSH。0.4.1 起客户端测试会深度渲染每个子组件，同类问题不会再逃过单测。
- **下载卡住/失败？** `local_llm_download_status` 看 `error`；断流会保留 `.part`，用同一个 id 再注册一次即续传。
- **模型下载完但列表里没有？** 看返回的 `state` 是否 `done`；sha256 不符的文件会被删除并报错。

## 11. 不做的事

- 不代理/转发远程模型；不修改 DSH 全局模型设置；不在非 NVIDIA 环境给显存结论（只降级放行）。
- 不把"无法加载"写进对话上下文——它只是本轮 turn 的 error 结束原因。
