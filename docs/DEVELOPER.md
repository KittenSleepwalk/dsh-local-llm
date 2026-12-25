# dsh-local-llm 开发者核对报告

> 本文件面向维护开发者。其他读者请见：
> - 使用者文档：../README.md
> - 执行契约：../AGENT.md
>
> 三者不要互相复制。

## 1. 设计约束

1. 全部加载判定在宿主侧用规则完成，判定路径不调用任何大语言模型。理由：判定发生在加载前，调用模型会引入二次显存竞争与不可预期的等待。
2. broker 与 llama-server 只监听回环地址，默认端口分别为 18923 与 18971。理由：两者都没有鉴权，限制在回环地址可避免把卸载接口与推理接口暴露到网络。
3. 运行期目录由 `DSH_LOCAL_LLM_DIR` 或 `DSH_HOME/local-llm` 推导，代码内不出现绝对路径常量。理由：包要能在不同用户环境安装，写死路径会在他人机器上立即失效。
4. 配置读取采用深合并，`models` 数组额外按 id 合并。理由：插件不预置模型，清单只由用户安装/移除产生，深合并要保留用户已安装的条目，同时允许对同 id 条目做覆盖式更新。
5. 同一时刻只驻留一个语言模型。理由：单卡显存容量限制，切换模型必须先停止旧进程再启动新进程。
6. 并发上限取 `model.parallel`，不使用全局常量。理由：llama-server 按 `--parallel` 划分槽位，超出槽位数的请求只能排队。
7. 空闲卸载时长随权重体积线性增长，并受上下限约束。理由：大模型重新装回的代价更高，闲置容忍度必须随之放大，同时避免无限增长导致显存长期占用。
8. `start` 复用同一个 starting Promise。理由：多个首请求同时到达时只允许启动一个进程，否则会出现多个 llama-server 争抢同一端口。
9. 关闭 flash-attn 回退时必须同时移除 `-ctk` 与 `-ctv`。理由：不带 `-fa` 的量化 KV 会让 llama.cpp 启动失败，回退分支必须成对移除。
10. 模型文件与 llama.cpp 二进制不进入 npm 包。理由：包体积与第三方二进制分发约束，模型由安装阶段就位或由注册工具在运行期下载。
11. 下载以 `.part` 文件承载中间状态并在完成后重命名。理由：断点续传与完整性校验都依赖稳定的中间文件名。
12. 判定与状态全部保存在内存，只有用户配置写回 `config.json`。理由：状态可由进程与端口重建，落盘会引入与真实进程不一致的陈旧状态。

## 2. 模块图

| 文件 | 负责 | 不负责 |
|---|---|---|
| `lib/config.js` | 默认配置、路径常量、深合并、配置读写、空闲时长与预算解析。 | 不做显存采样，不启动进程。 |
| `lib/index.js` | 插件的 apply 装配，注册 adapter、七个工具、工具执行钩子、技能、设置页 HTTP 路由、reconcile 定时器。 | 不实现判定与进程管理。 |
| `lib/broker.js` | 加载判定（只判定本次请求的那一个模型，不换模型）、按用户指定启动服务、槽位并发、空闲卸载、绘画让路与装回。 | 不解析 HTTP，不实现推理协议。 |
| `lib/adapter.js` | provider local 的模型清单、上下文窗口、消息转换、SSE 解析与 block 流、复核追加。 | 不决定加载哪个模型。 |
| `lib/llama.js` | llama-server 的启动、健康检查、端口占用清理、停止与状态快照。 | 不做显存判断，不选择模型。 |
| `lib/gpu.js` | `nvidia-smi` 采样、进程名翻译、门控判定与拒绝消息。 | 不读写模型文件。 |
| `lib/vram.js` | 调用 `llama-fit-params.exe` 估算显存、按预算反推上下文、结果缓存。 | 不做门控判定，不启动 llama-server。 |
| `lib/registry.js` | 模型注册、HTTP 下载、续传、字节数与 sha256 校验、取消、移除（允许把清单清空）。 | 不负责推理与显存判定。 |
| `lib/api.js` | broker 常驻 HTTP 服务与插件管理面路由、HTTP 错误码映射、webServer 挂载。 | 不实现业务判定。 |
| `lib/review.js` | 复核提示词、单轮远端调用、输出解析与格式化、远端模型清单。 | 不改写原回答，不重试失败复核。 |
| `lib/skill.js` | 读取并剥离 `SKILL.md` 的 frontmatter，提供兜底技能文本。 | 不注册技能，注册在 `lib/index.js`。 |
| `lib/client.js` | 设置页「本地语言模型」分区与会话头部按钮，只走宿主 HTTP。 | 不做显存判断，不直接调用 LLM。 |
| `tools/stop-llama.ps1` | 按端口找到并停止残留的 llama-server 进程。 | 不改配置文件。 |

安装与卸载脚本属于使用者文档的事实范围，路径为 `install.ps1`、`install-llama.ps1`、`uninstall.ps1`，本报告只登记其产物目录。

## 3. 关键生命周期

### 3.1 一次带判定的加载

1. 宿主调用 `adapter.stream`，adapter 先调用 `broker.ensureForRequest(model)`。
2. `config.enabled` 为 false 时直接返回 `LOCAL_LLM_DISABLED`，生命周期终止。
3. `drawingDepth` 大于 0 时先执行 `waitDrawingDone`，轮询间隔 300 毫秒，等待上限为 `image.restoreTimeoutMs` 默认 120000 毫秒。
4. `decide` 只取用户请求的那一个模型（没有兜底候选）。目标模型已加载且 id 相同时直接复用，不进入门控。
5. `planForLoad` 采样显卡并计算可用显存，再按 `modelBudgetMb` 取上限。`context.auto` 为 false 或估算器不可用时走静态计划，`ctxTotal` 取 `model.ctx`，`totalMb` 取 `model.vramMb`。
6. `judgeFits` 按第 4.1 节顺序判定，判定对象只有本次请求的那一个模型；换模型时把已加载模型的 `vramMb` 计入可回收显存。判定不通过时累加 `stats.rejects` 并返回 `formatUnavailableMessage` 的文本；插件不会改用清单里的其它模型，换模型由用户自己选。
7. 判定通过后，目标与已加载模型不同时先执行 `server.stop({reason:'switch-model'})`，再执行 `server.start(target,{ctx:plan.ctxTotal})`。
8. `server.start` 内依次校验二进制与模型文件，清理端口残留监听，按 `[true, false]` 顺序尝试 flash-attn，每 400 毫秒轮询 `/health`，上限为 `llama.startTimeoutMs` 默认 180000 毫秒。启动成功后校验端口占用进程号等于子进程号，不符时终止该进程并重试。
9. 启动失败时 broker 返回 `LOCAL_LLM_LOAD_FAILED`，`lastError` 保留最后一次失败原因，`model` 保持为空，不产生残留子进程。
10. 启动成功后 broker 记录 `model`、调用 `touch()` 更新 `lastUsed`、执行 `scheduleIdleUnload()`，然后 `acquire()` 占槽。
11. adapter 向 `${baseUrl}/v1/chat/completions` 发起流式请求，逐行解析 `data:`，依次产出 block-start、text-delta、finish 等块。
12. 流结束或异常时 adapter 在 `finally` 中调用 `release()` 释放槽位并移除 abort 监听。槽位归零时重新执行 `scheduleIdleUnload()`。

### 3.2 空闲卸载

1. 每次 `release()` 后 `scheduleIdleUnload` 用 `idleTimeoutMs` 重排定时器。
2. 定时器到点时检查 `active`、`queue`、`drawingDepth`。任一不为空时重新排定，不执行卸载。
3. 全部为空时调用 `unload`，停止 llama-server 并累加 `stats.unloads`。
4. 手动 `unloadNow` 先最多等待 5000 毫秒，每 200 毫秒检查 `active` 与队列长度，随后执行同一卸载路径。

### 3.3 绘画让路与装回

1. `ctx.on('tools/execute')` 命中 `config.image.tools` 时，插件调用 `broker.yieldToDrawing(toolName)`。
2. 后端为远程时直接返回 skipped，不卸载语言模型。
3. 后端为本机时采样显存。空闲显存小于 `image.comfyVramMb` 默认 11000 MB 时才停止语言模型，`drawingSaved` 记录首个 `{modelId, wasLoaded}`。
4. `drawingDepth` 自增后放行原工具。原工具的 `finally` 调用 `finishDrawing`。
5. 深度归零后按 `drawingSaved.modelId` 调用 `ensureForRequest` 装回模型。装回失败只记录日志，不改变原工具的返回值。

### 3.4 下载生命周期

1. `register` 校验 `source`。本机路径直接登记；http(s) 链接在 `registry.enabled` 为 true 时创建任务，任务 id 形如 `dl-<序号>`。
2. `#pump` 串行执行任务，一次只有一个任务处于活动状态。
3. `#download` 对已存在的 `.part` 发起带 Range 的请求。返回 206 时按 `content-range` 取总字节数，返回 200 时从头写入，返回 416 时视为已完成。
4. 进度每 500 毫秒更新一次 `receivedBytes` 与 `speedBps`。连接中断时任务置为 error 并保留 `.part`。
5. 字节数不符时抛错并保留 `.part`。`sha256` 不符时删除 `.part` 并抛错。两者都不登记模型。
6. 校验通过后重命名为 `.gguf`，再进入 `#registerFile`。`#registerFile` 计算 `weightsMb`、`vramMb`、`ctx`、`parallel`，写入 `config.models` 并调用 `save({models})`。
7. 任务置为 done 或 cancelled 后释放，下一个排队任务开始。

## 4. 判定语义

### 4.1 显存门控

`judgeFits(sample, needMb, config, {reclaimMb, selfPids})` 的判定顺序固定，任一分支命中即返回。

| 顺序 | 条件 | 结果 |
|---|---|---|
| 1 | 采样不可用 | 通过，`degraded` 为 true |
| 2 | `util >= gpu.hardUtil`，默认 90 | 拒绝，`LOCAL_LLM_GPU_BUSY` |
| 3 | `free + reclaimMb < needMb + safetyMb + 竞争余量`，竞争余量取 `gpu.competitionFreeMb` 默认 1500 MB | 拒绝，`LOCAL_LLM_VRAM_LOW` |
| 4 | 存在竞争者且 `util > gpu.utilCeiling` 默认 70 且 `free - requiredMb < safetyMb` | 拒绝，`LOCAL_LLM_GPU_BUSY` |
| 5 | 以上都不命中 | 通过 |

参数取值：`gpu.safetyMb` 默认 1024 MB；`gpu.competitionFreeMb` 默认 1500 MB；`gpu.sampleTimeoutMs` 默认 4000 毫秒。竞争者定义为进程号不在 `selfPids` 内且 `usedMb` 大于或等于 200 MB。拒绝消息最多列出 3 个占用进程，内部阻塞者列表最多保留 4 项。

### 4.2 可用显存与预算

`planForLoad` 的计算口径如下。

1. `reserve = context.reserveMb`，默认 512 MB。
2. `reclaimMb` 在已加载模型与目标不同时取已加载模型的 `vramMb`，否则取 0。
3. `availableMb = max(0, free + reclaimMb - gpu.safetyMb - reserve - 竞争余量)`。
4. `modelBudgetMb` 有值时，`budgetMb = min(availableMb, modelBudgetMb)`，否则 `budgetMb = availableMb`。
5. `context.auto` 为 false 时使用静态计划。估算失败或返回 `FIT_UNAVAILABLE` 时同样退回静态计划。

### 4.3 上下文反推

`fitContextToBudget` 的参数与常量如下。

| 项 | 取值 |
|---|---|
| `minSlotCtx` | 调用方传入，默认 8192；`planForModel` 传 `context.minSlotCtx` 默认 65536 |
| `maxCtx` | 调用方传入，`planForModel` 传 `model.ctx` 默认 196608 |
| 对齐粒度 | 256 token，向下取整 |
| 收敛容差 | 64 MB |
| 迭代上限 | 5 次割线迭代 |
| 估算缓存有效期 | 600000 毫秒 |

失败原因取值为 `BUDGET_INVALID`（预算小于或等于 0）、`FIT_UNAVAILABLE`（估算器缺失或输出无法解析）、`BUDGET_TOO_SMALL`（最小上下文仍超预算，返回 `minimumMb`）。估算命令参数为 `-m <path> -c <ctx> --parallel <n> -ngl <ngl>` 加 `-fa on -fitp on`，`kvType` 有值时追加 `-ctk` 与 `-ctv`，最后追加 `extraArgs`，超时 20000 毫秒。

### 4.4 空闲卸载时长

`idleTimeoutMs = clamp(baseMs + weightsGb * perGbMs, minMs, maxMs)`。默认 `baseMs` 为 120000，`perGbMs` 为 120000，`minMs` 为 120000，`maxMs` 为 1800000，`weightsGb` 取 `model.weightsMb / 1024`。

### 4.5 并发与队列

槽位上限为 `model.parallel`，默认 2。排队采用先进先出。等待上限为 `concurrency.queueTimeoutMs` 默认 180000 毫秒，超时返回 `LOCAL_LLM_QUEUE_TIMEOUT`。插件卸载时队列内所有等待者收到 `LOCAL_LLM_DISPOSED`。

### 4.6 复核语义

`reviewTargetOf` 在 `provider` 或 `model` 为空、或 `provider` 为 local 时返回 null，其余情况返回 `{provider, model, auto, maxAnswerChars, timeoutMs, maxTokens}`，缺省值分别为 8000、60000、1200。复核结论取值集合为 `ok`、`needs_fix`、`wrong`。解析失败时按关键词兜底并置 `degraded` 为 true。复核输出最多保留 3 条问题。复核单轮调用 `temperature` 为 0。

### 4.7 注册与下载判定

`id` 必须匹配 `^[a-z0-9][a-z0-9._-]{0,47}$`。模型条目**没有 `role`**：不再区分 primary / fallback，清单就是用户安装的模型列表，登记即追加，同 id 时按 id 覆盖。`ctx` 缺省取 `max(2048, 清单里第一个模型的 ctx 或 196608)`。`parallel` 缺省为 2 且最小为 1。`maxTokens` 缺省为 2048 且最小为 256。`thinking` 仅在显式为 true 时开启。`remove` 只拒绝未知 id（`MODEL_NOT_FOUND`），允许把清单删到 0 个，`deleteFile` 缺省为 false。

### 4.8 流结束与错误码

`finish` 的原因映射为 `stop` 至 stop、`length` 至 max-tokens、`tool_calls` 与 `function_call` 至 tool-calls。用户取消不再用 `error`，而是规范里的 `{kind:'aborted', failure:{code:'ABORTED'}}`。上游 HTTP 非 2xx 时按状态码分流：5xx 归 `SERVER`，4xx 归 `HTTP_<status>`。

`failure.code` 必须是 `@deepseek-ai/dsh-llm` 的 `LLM_FAILURE_CODES` 之一。broker / gpu / 队列层的 `LOCAL_LLM_*` 是插件内部码（仍原样出现在 `/api/state` 的 `decision.error.code` 与 HTTP 错误体里），adapter 在出口处按 `FAILURE_CODE_MAP` 收窄后再交给宿主，未登记的私有码一律落到 `UNKNOWN`。对应关系：

| 内部码 | `failure.code` |
|---|---|
| `LOCAL_LLM_DISABLED` | `INVALID_CONFIG` |
| `LOCAL_LLM_UNKNOWN_MODEL` | `UNKNOWN_MODEL` |
| `LOCAL_LLM_NO_MODELS` | `INVALID_CONFIG` |
| `LOCAL_LLM_MODEL_REQUIRED` | `INVALID_CONFIG` |
| `LOCAL_LLM_MODEL_FILE_MISSING` | `MODEL_UNSUPPORTED` |
| `LOCAL_LLM_VRAM_LOW` | `MODEL_UNSUPPORTED` |
| `LOCAL_LLM_GPU_BUSY` | `RATE_LIMIT` |
| `LOCAL_LLM_PLAN_FAILED` | `INVALID_CONFIG` |
| `LOCAL_LLM_LOAD_FAILED` | `SERVER` |
| `LOCAL_LLM_QUEUE_TIMEOUT` | `TIMEOUT` |
| `LOCAL_LLM_UNREACHABLE` | `TRANSPORT` |
| `LOCAL_LLM_EMPTY` | `EMPTY_RESPONSE` |
| `LOCAL_LLM_STREAM_FAILED` | `STREAM_CLOSED` |
| `LOCAL_LLM_DISPOSED` | `REGISTRATION_DISPOSED` |

`providerRetryPolicy` 仍返回 undefined，即沿用宿主默认策略：`TRANSPORT`、`TIMEOUT`、`SERVER`、`RATE_LIMIT`、`EMPTY_RESPONSE` 这些带 `retryChoice` 的码按退避重试，`MODEL_UNSUPPORTED`、`INVALID_CONFIG` 等终态码不重试。`usage` 在终态 `finish` 之前无条件发一次（本地服务没报用量时为 0/0）。`imageRequestTarget` 返回 `{width, height, maxImageBytes, imageTargetBytes}` 四字段，缺字段会让宿主的请求序列化拿到 undefined 预算。

## 5. 数据格式

### 5.1 `RUNTIME_DIR/config.json`

顶层键全部可选，缺省值来自 `DEFAULT_CONFIG`。深合并按对象递归，数组整体替换，`models` 数组按 `id` 合并。

| 键 | 类型 | 取值范围与缺省 |
|---|---|---|
| `enabled` | boolean | 缺省 true。 |
| `broker.host` / `broker.port` | string / number | 缺省 127.0.0.1 / 18923。 |
| `llama.host` / `llama.port` | string / number | 缺省 127.0.0.1 / 18971。 |
| `llama.bin` | string | 缺省 `RUNTIME_DIR/llama.cpp/llama-server.exe`。 |
| `llama.fitBin` | string | 缺省 `RUNTIME_DIR/llama.cpp/llama-fit-params.exe`。 |
| `llama.kvType` | string | 缺省 q8_0，关闭 flash-attn 时不生效。 |
| `llama.extraArgs` | string[] | 缺省空数组，追加在参数末尾。 |
| `llama.startTimeoutMs` / `llama.stopTimeoutMs` | number | 缺省 180000 / 15000。 |
| `models` | array | 缺省空数组：插件不预置任何模型，条目只由用户安装（设置页候选列表或 `local_llm_register_model`）与移除产生。 |
| `models[].id` | string | 必填，须匹配 `ID_PATTERN`。 |
| `models[].path` | string | GGUF 绝对路径。 |
| `models[].weightsMb` | number | 权重体积。 |
| `models[].vramMb` | number | 预计显存占用，用于门控。 |
| `models[].ctx` | number | 缺省 196608。 |
| `models[].parallel` | number | 缺省 2，最小 1。 |
| `models[].ngl` | number | 缺省 99。 |
| `models[].maxTokens` | number | 缺省 2048。 |
| `models[].thinking` | boolean | 缺省 false。 |
| `gpu.utilCeiling` / `gpu.hardUtil` | number | 缺省 70 / 90。 |
| `gpu.safetyMb` / `gpu.competitionFreeMb` | number | 缺省 1024 / 1500。 |
| `idle.baseMs` / `idle.perGbMs` / `idle.minMs` / `idle.maxMs` | number | 缺省 120000 / 120000 / 120000 / 1800000。 |
| `image.enabled` | boolean | 缺省 true。 |
| `image.tools` | string[] | 缺省含 generate_image、generate_variants、generate_from_brief。 |
| `image.comfyVramMb` | number | 缺省 11000。 |
| `image.yieldTimeoutMs` / `image.restoreTimeoutMs` | number | 缺省 20000 / 120000。 |
| `image.configFile` | string | 缺省 `~/.dsh-image-generation-ks/config.json`。 |
| `context.vramBudgetMb` | number | 缺省 0，表示自动。 |
| `context.budgets` | object | 键为模型 id，值为 MB，缺省空对象。 |
| `context.reserveMb` | number | 缺省 512。 |
| `context.minSlotCtx` | number | 缺省 65536。 |
| `context.auto` | boolean | 缺省 true。 |
| `concurrency.queueTimeoutMs` | number | 缺省 180000。 |
| `registry.enabled` / `registry.resumePending` | boolean | 缺省 true / true。 |
| `review.auto` | boolean | 缺省 false。 |
| `review.provider` / `review.model` | string | 缺省空字符串。 |
| `review.maxAnswerChars` / `review.timeoutMs` / `review.maxTokens` | number | 缺省 8000 / 60000 / 1200。 |
| `warmupOnStart` | boolean | 缺省 false。 |

### 5.2 状态响应

GET `/dsh-local-llm/api/state` 返回 `broker.status()` 的字段并附加 `gpu`、`config`、`models`、`downloads`。`broker.status()` 的字段为：`enabled`、`server`、`active`、`queued`、`drawing`、`drawingSaved`、`idleUnloadAt`、`idleMs`、`decision`、`budget`、`stats`。`server` 字段为 `status`、`modelId`、`pid`、`ctx`、`loadMs`、`lastUsed`、`lastError`、`baseUrl`。`budget` 字段为 `vramBudgetMb`、`budgets`、`modelId`、`modelBudgetMb`、`reserveMb`、`ctxTotal`、`ctxSlot`。`stats` 字段为 `requests`、`unloads`、`rejects`、`drawingYields`、`startedAt`。

### 5.3 下载任务

`registry.task(id)` 返回 `taskId`、`id`、`name`、`source`、`file`、`state`、`receivedBytes`、`totalBytes`、`percent`、`speedBps`、`etaMs`、`error`、`sha256`、`createdAt`、`finishedAt`。`state` 取值集合为 queued、downloading、paused、done、cancelled、error。`percent` 保留 1 位小数。任务 id 形如 `dl-<序号>` 或 `part-<序号>`。

### 5.4 adapter 输出块

`stream` 产出的事件类型为 block-start、text-delta、block-end、finish。`finish.reason` 结构为 `{kind, failure?}` 或 `{kind:'stop', usage}`。`failure` 含 `message` 与 `code`。`usage` 取上游 `payload.usage` 或 `payload.timings` 的 `prompt_n` 与 `predicted_n`。

### 5.5 复核结果

`runReview` 返回 `ok`、`verdict`、`issues`、`corrected`、`label`、`degraded`、`provider`、`model`、`ms`。错误码为 `NO_LLM`、`NOT_CONFIGURED`、`TIMEOUT`、`FAILED`。

## 6. 扩展点

### 6.1 新增一个模型候选（安装档位）

插件出厂不预置模型，`lib/config.js` 的 `DEFAULT_CONFIG.models` 必须保持空数组；设置页可安装的档位来自 `lib/candidates.js` 的 `MODEL_CANDIDATES`（`candidatesFor` 生成候选列表，`candidateInstallSpec` / `candidateInstallPrompt` / `candidateFilePath` 生成安装参数与落盘路径，`candidateInstalled` 判断是否已装）。新增档位时在 `MODEL_CANDIDATES` 里给出唯一 `id`、文件名、`weightsMb`、`vramMb`、`ctx`、`parallel` 与下载源，并同步更新 `README.md` 的能力表与 `README.zh-CN.md` 的对应表格。

回归清单：`node --test tests/rules.test.mjs` 验证深合并与按 id 覆盖；`node --test tests/plugin-api.test.mjs` 验证模型清单接口与候选列表；`AGENT.md` 第 3 节的 `id` 约束保持不变。

### 6.2 新增一条门控规则

改动 `lib/gpu.js` 的 `judgeFits`，把新规则插入第 4.1 节表格的对应顺序位，并为其定义新的错误码。改动 `lib/broker.js` 的 `evaluate` 仅在需要新的降级分支时修改。

回归清单：`node --test tests/rules.test.mjs` 覆盖门控顺序与降级放行；`node --test tests/broker.test.mjs` 覆盖显存不足时只报错、不换模型的路径；`AGENT.md` 第 4 节与第 5 节、本文件第 4.1 节必须同时更新阈值与动作。

### 6.3 新增一个工具

在 `lib/index.js` 的 `registerOperationTools` 中按既有结构追加 `{name, description, parameters, output, execute, render}`。`parameters` 必须给出 `type`、`properties`、`required`、`additionalProperties`。`output.schema` 统一为 `{type:'object',properties:{text:{type:'string'}}}`。

回归清单：`node --test tests/plugin-api.test.mjs`；本文件第 2 节模块图；`AGENT.md` 第 3 节工具契约表；协议第 4 节变更协同矩阵要求 A 与 D 同步。

### 6.4 新增一个测试项

单元测试放入 `tests/`，文件名以 `.test.mjs` 结尾，`node --test tests/*.test.mjs` 自动纳入。需要真实显卡或真实运行时的用例放入 `tests-live/`。

回归清单：`node --test tests/*.test.mjs` 全绿；`AGENT.md` 第 5 节的通过判定集合与本文件第 4 节保持同一组错误码与阈值。

### 6.5 新增一个绘画工具名

改动 `lib/config.js` 的 `DEFAULT_CONFIG.image.tools`，把工具名加入数组。

回归清单：`node --test tests/broker.test.mjs` 覆盖绘画让路与远程跳过；`AGENT.md` 第 4 节第 1 条列出的工具名必须同步。

## 7. 调试

### 7.1 命令

```powershell
cd <插件包根目录>
node --test tests/*.test.mjs
node --test tests/broker.test.mjs
Invoke-RestMethod http://127.0.0.1:18923/health
Invoke-RestMethod http://127.0.0.1:18923/admin/status
Invoke-RestMethod http://127.0.0.1:18923/v1/models
Get-Content "$env:DSH_HOME\local-llm\logs\llama-server.log" -Tail 80
nvidia-smi --query-gpu=name,memory.total,memory.used,memory.free,utilization.gpu --format=csv,noheader,nounits
Get-Content "$env:DSH_HOME\local-llm\config.json"
```

插件管理面位于宿主地址下的 `/dsh-local-llm/api`，调试时先设置宿主地址变量再调用。

```powershell
$dshOrigin = "http://127.0.0.1:8089"  # 替换为当前 DSH Web GUI 地址
Invoke-RestMethod "$dshOrigin/dsh-local-llm/api/state"
Invoke-RestMethod -Method Post "$dshOrigin/dsh-local-llm/api/unload" -Body '{}' -ContentType 'application/json'
```

需要真实运行时的用例单独执行，执行前确认显卡空闲。

```powershell
node tests-live/broker-live.mjs
node tests-live/api-live.mjs
node tests-live/registry-live.mjs
node tests-live/budget-live.mjs
```

### 7.2 故障定位顺序

1. `GET /health` 无响应时，先读 `logs/llama-server.log` 尾部，再确认 `llama.bin` 与 `models[].path` 存在。
2. 判定拒绝时，读 `GET /admin/status` 的 `decision` 字段，按第 4.1 节顺序核对 `util`、`free`、`reclaimMb` 与竞争者列表。
3. 生成成功但内容被截断时，读 `state.budget.ctxSlot`，与 `context.minSlotCtx` 及模型 `ctx` 对比。
4. 状态显示已加载但端口无进程时，等待 60000 毫秒的 reconcile 把状态收敛为 stopped，再复取状态。
5. 设置页显示「插件接口不可用」时，确认运行中的插件版本与 `cordis.patch.yml` 一致，重启 DSH 后重试。
6. 下载任务停在 paused 时，确认 `.part` 文件存在，再以同一 `source` 重新注册。

## 8. 已知取舍

1. 用规则替代语义判断。放弃了对未知占用程序的语义识别，代价是新程序只能落入通用标签，误判风险由保守阈值承担。
2. 单模型驻留。放弃了多模型并行驻留，代价是切换模型必须承担一次完整启动耗时。
3. 静态计划兜底。放弃了估算失败时的精确上下文，代价是 `ctxTotal` 退回模型默认值，显存占用预估随之失去精度。
4. 端口固定默认值。放弃了同机多实例并行，代价是第二个实例只能依赖 `config.json` 改端口，且 broker 端口占用时管理面静默降级为 null。
5. 安装阶段下载 llama.cpp、不下载模型。放弃了完全离线的安装包，代价是首次安装依赖 GitHub Releases（约 770 MB），慢网需自备代理或 `-RuntimeSource`；模型仍由使用者选择后放入或注册。
6. 状态只存内存。放弃了跨进程的状态文件，代价是 DSH 重启后 `stats` 归零，`config.js` 中声明的 `STATE_FILE` 未被使用。
7. 设置页每 4000 毫秒轮询。放弃了服务端推送，代价是状态显示存在最多 4000 毫秒的延迟。
8. 复核只做单轮远端调用。放弃了多轮审校与自动改写，代价是复核失败时原回答不带任何修正。
9. 管理接口不做鉴权。放弃了远程可管理能力，代价是接口只能在回环地址使用。
10. 绘画让路只在空闲显存低于 `image.comfyVramMb` 时触发。放弃了提前让路，代价是部分场景会先卸一次再装回，产生额外启动耗时。
