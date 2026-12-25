# dsh-local-llm 操作契约

> 本文件面向执行智能体。其他读者请见：
> - 使用者文档：README.md
> - 实现说明与判定语义：docs/DEVELOPER.md
>
> 执行智能体不得把本文件的内容转述给用户当作使用说明。

## 0. 一句话门禁

执行智能体在触发本地模型生成之前，必须同时满足三项条件：provider 选择为 local；`local_llm_status` 输出的「最近判定」行不含任何 `LOCAL_LLM_` 前缀错误码；目标模型的预算方案返回 `ok` 为 true。三项条件中任意一项不成立时，门禁判定为不通过，执行智能体必须停止本次加载并执行第 5 节的对应处置动作。

执行智能体不得把本地模型的回答当作已复核结论。执行智能体不得在 `config.review.provider` 为空时声明完成 API 复核。执行智能体不得在未获用户明示同意时执行带 `deleteFile=true` 的 `local_llm_remove_model`。

## 1. 硬规则

| 编号 | 规则 | 违反后果 |
|---|---|---|
| R1 | 执行智能体依赖加载状态、槽位与预算的动作之前，必须先调用 `local_llm_status`。 | 执行智能体在过期状态上判定，会对已加载模型重复触发起进程，或按旧上下文计算预算。 |
| R2 | 执行智能体对同一请求的重试不得超过两次，且每次重试前必须复取状态。 | 反复拉起 llama-server 会占满显存，后续请求被判定为 `LOCAL_LLM_GPU_BUSY`。 |
| R3 | 执行智能体不得把 `review.provider` 或 `review.model` 设为 local。 | 服务端 `/review/config` 返回 400，复核结论来自被复核模型自身，结论无效。 |
| R4 | 执行智能体执行 `local_llm_remove_model` 时，`deleteFile` 必须保持默认值 false，除非用户明示要求删除文件。 | GGUF 文件被物理删除且不可恢复，用户需重新下载 2.3 GB 至 3.0 GB 的数据。 |
| R5 | 执行智能体只允许读写 `RUNTIME_DIR` 之内的插件文件，`RUNTIME_DIR` 由 `DSH_LOCAL_LLM_DIR` 或 `DSH_HOME/local-llm` 决定。 | 用户其它目录被污染，`uninstall.ps1` 无法依据目录约定完成清理。 |
| R6 | 执行智能体不得声称模型文件或 llama.cpp 二进制随包分发。 | 用户按包体积判断安装失败原因，误判为安装损坏。 |
| R7 | 执行智能体不得把 HTTP 409 与 HTTP 429 当作网络故障。 | 409 是判定不通过，429 是队列超时，无效重试会放大排队并使后续请求继续超时。 |
| R8 | 绘画让路进行时，执行智能体不得调用 `local_llm_unload` 或 `local_llm_set_budget`。 | broker 的装回流程被中断，绘画结束后语言模型不再自动恢复。 |
| R9 | 执行智能体提交 `budgetMb` 时必须使用大于或等于 0 的整数。 | HTTP 层返回 400，配置不写入，调用方按成功处理时判定与实际预算不符。 |
| R10 | 执行智能体只允许引用源码存在的配置项与环境变量 `DSH_HOME`、`DSH_LOCAL_LLM_DIR`、`DSH_NVIDIA_SMI`。 | 编造的键名被配置深合并静默忽略，排查方向错误。 |
| R11 | 执行智能体不得替用户在多个已安装模型中选择加载哪一个，也不得在显存不足时自行换模型重试。 | 插件本身没有默认模型：多个模型时返回 `LOCAL_LLM_MODEL_REQUIRED`（带 `models` 列表），执行智能体必须把清单交给用户选；显存不足返回 `LOCAL_LLM_VRAM_LOW`，由用户换更小的模型或降低预算，自动换模型会绕过用户的显存决定。 |

## 2. 调用顺序

### 2.1 正常路径

1. 执行智能体调用 `local_llm_status`，读取模型状态、最近判定、活动与排队数量、每槽上下文与预算。
2. 执行智能体检查 `server.status`。状态为 ready 且 `modelId` 与目标一致时，执行智能体进入第 5 步。
3. 状态为 stopped 或 `modelId` 与目标不一致时：`manualStart` 为 true（默认）须由用户在输入框下方打开「本地模型」开关，装了多个时由用户在弹出的列表里选一个；执行智能体不得替用户拉起服务。服务就绪后按需调用 `local_llm_set_budget` 固定目标模型的显存预算，省略该步时插件使用自动预算。
4. 执行智能体向 provider local 发送消息。宿主 adapter 在 `ensureForRequest` 内完成判定、按需停止旧模型、按用户指定的模型启动 llama-server 与槽位排队；`manualStart` 为 true 且服务未启动时直接返回 `LOCAL_LLM_NOT_STARTED`，插件不会自动拉起。
5. 执行智能体读取返回的 block 流。流以 `finish` 结束，`finish.reason.kind` 取值为 stop、max-tokens、tool-calls、aborted 或 error。aborted 表示调用方取消，不是错误。

### 2.2 跳过条件

1. `server.status` 为 ready 且 `modelId` 与目标一致时，执行智能体跳过预算计算与加载动作。
2. `config.review.auto` 为 false 时，执行智能体跳过自动复核，仅在用户要求时调用 `local_llm_review`。
3. `config.image.enabled` 为 false 时，执行智能体跳过绘画让路检查。

### 2.3 失败路径

1. 执行智能体收到 error finish 时，读取 `failure.code` 与 `failure.message`。
2. 执行智能体按第 5 节表格执行一次处置动作。
3. 处置完成后，执行智能体必须重新调用 `local_llm_status` 复取状态，不得沿用失败前的状态。

### 2.4 用户中断路径

1. 用户在设置页点击「立即卸载」时，客户端调用 POST `/dsh-local-llm/api/unload`，broker 最多等待 5000 毫秒，每 200 毫秒检查活动与排队，随后停止 llama-server。
2. 进行中的生成收到连接中断，adapter 产出 `failure.code` 为 `TRANSPORT`（内部码 `LOCAL_LLM_UNREACHABLE`）；请求已被取消时 adapter 产出 `finish.reason.kind` 为 aborted、`failure.code` 为 `ABORTED` 的终态。
3. 执行智能体收到 aborted 或 `ABORTED` 时不得重试，必须向用户确认是否继续。
4. 执行智能体收到 `TRANSPORT` 时必须先调用 `local_llm_status`，确认 `status` 为 stopped 后再重试一次。

### 2.5 恢复路径

1. llama-server 进程非正常退出后，60000 毫秒的 reconcile 定时器把 `status` 置为 stopped 并清空 `modelId`。
2. 执行智能体发现 `status` 为 stopped 时，不得自己拉起服务：`manualStart` 为 true（默认）须请用户打开「本地模型」开关（装了多个时由用户选一个）后再重新发送消息；`manualStart` 为 false 的旧自动模式下，重新发送消息即触发加载。
3. DSH 重启后 broker 的 `stats` 归零，已注册模型从 `config.json` 恢复，未完成的下载由 `registry.resumePending` 登记为 paused。
4. 执行智能体调用 `local_llm_download_status` 读取 paused 任务，再以同一 `source` 重新调用 `local_llm_register_model`，下载按 `.part` 文件续传。

## 3. 工具契约

| 工具名 | 参数与可选性 | 返回要点 |
|---|---|---|
| `local_llm_status` | 无参数，`additionalProperties` 为 false。 | text 单块，含 broker 地址、模型状态、绘画让路、活动与排队数量、每槽与总上下文、该模型预算、各模型预算、空闲卸载剩余秒数、显存已用与总量与利用率、占用进程、模型清单、下载任务、复核开关与目标、最近判定。 |
| `local_llm_unload` | 无参数。 | text 单块。重复卸载返回「本来就没有加载」。 |
| `local_llm_set_budget` | `modelId` 必填 string，schema 的 `required` 含该字段，参数描述允许留空：运行时依次解析为当前已加载模型，其次清单里第一个已安装模型；`budgetMb` 必填 number，0 表示该模型回到自动预算。 | text 单块。预算预检失败时返回该模型放不下的原因；未加载时只保存，已加载时按新预算卸载后重载。 |
| `local_llm_register_model` | `source` 必填，取 http(s) GGUF 链接或本机 .gguf 绝对路径；`id` 可选，须匹配 `^[a-z0-9][a-z0-9._-]{0,47}$`；`name` 可选；`ctx` 可选，缺省沿用清单里第一个模型的 ctx（清单为空时 196608）；`parallel` 可选，默认 2；`sha256` 可选；`overwrite` 可选。**没有 `role` 参数**。 | 完成时返回模型 id、名称、`vramMb`、ctx 与每槽上下文；未完成时返回 taskId 与进度，进度用 `local_llm_download_status` 查询。 |
| `local_llm_download_status` | `taskId` 可选；`cancel` 可选 boolean。 | 无 `taskId` 时列出已注册模型与全部任务；带 `taskId` 且 `cancel` 为 true 时取消该任务。 |
| `local_llm_remove_model` | `modelId` 必填；`deleteFile` 可选，默认 false。 | text 单块，含移除结果与剩余模型；未知 id 被拒绝（`MODEL_NOT_FOUND`）。**允许删到 0 个模型**（不再有 `LAST_MODEL` 限制），删空后启动服务返回 `LOCAL_LLM_NO_MODELS`。 |
| `local_llm_review` | `text`、`question`、`sessionId`、`messageId`、`provider`、`model` 全部可选。 | text 单块，含复核结论标签、问题清单与修正版回答；失败时返回错误码与消息。 |

HTTP 控制面。执行智能体在工具不可用时允许直接调用以下三个路由：POST `/dsh-local-llm/api/load`、POST `/dsh-local-llm/api/unload`、POST `/dsh-local-llm/api/apply`，请求体为 JSON，`/apply` 的请求体含 `budgetMb` 与 `modelId`。注意 `/api/load` 就是手动开关的「启动」动作，同样走第 4 节第 8 条启动守卫，只有用户明确要求启动本地模型时才允许调用（多个模型时须由用户指定 id）。执行智能体只读状态时使用 GET `/dsh-local-llm/api/state`。

## 4. 拦截与守卫

1. 工具执行钩子。`config.image.tools` 默认含 `generate_image`、`generate_variants`、`generate_from_brief`。宿主触发 `tools/execute` 时，插件先执行 `yieldToDrawing`，再放行原工具，原工具结束后执行 `finishDrawing`。
2. 绘画让路条件。后端判定为远程时跳过让路。后端判定为本机且显存空闲量小于 `image.comfyVramMb`（默认 11000 MB）时，插件停止语言模型并记录 `drawingSaved`。绘画期间的语言模型请求等待 `image.restoreTimeoutMs`（默认 120000 毫秒）。
3. 显存门控。判定顺序固定：`nvidia-smi` 采样不可用时放行并标记 degraded；利用率大于或等于 `gpu.hardUtil`（默认 90）时拒绝，错误码 `LOCAL_LLM_GPU_BUSY`；空闲显存加可回收显存小于需求量加 `gpu.safetyMb`（默认 1024 MB）加竞争者余量 `gpu.competitionFreeMb`（默认 1500 MB）时拒绝，错误码 `LOCAL_LLM_VRAM_LOW`；存在竞争者且利用率大于 `gpu.utilCeiling`（默认 70）时拒绝，错误码 `LOCAL_LLM_GPU_BUSY`。竞争者指进程号不等于自身 llama-server 且占用显存大于或等于 200 MB 的进程。门控只判定本次请求的那一个模型：装不下就拒绝，插件不会改用其它模型，换模型由用户决定。
4. 并发守卫。槽位上限定为 `model.parallel`（默认 2）。超出上限的请求进入先进先出队列，等待上限为 `concurrency.queueTimeoutMs`（默认 180000 毫秒），超时返回 `LOCAL_LLM_QUEUE_TIMEOUT`。
5. 预算守卫。HTTP 层要求 `budgetMb` 为大于或等于 0 的整数，否则返回 400。`budgetMb` 大于 0 时先调用显存估算器反推上下文，估算器不可用时退回静态计划。
6. 复核守卫。`/review/config` 收到 provider 为 local 时返回 400。provider 与 model 必须同时提供或同时为空，否则返回 400。复核服务未就绪返回 503，没有可复核回答返回 400，未配置复核目标返回 409，远端调用失败返回 502。
7. 注册守卫。`registry.enabled` 为 false 时 HTTP 下载返回 DISABLED。`id` 不匹配 `ID_PATTERN` 时返回 BAD_ID。同 id 已存在且未带 `overwrite` 时返回 ID_EXISTS。`remove` 只拒绝未知 id（MODEL_NOT_FOUND），允许删到 0 个模型。
8. 启动守卫。`POST /service/start`（以及 `/load`）不带 `model` 时：已安装模型为 0 个返回 `LOCAL_LLM_NO_MODELS`；恰好 1 个时自动加载它；多个时返回 `LOCAL_LLM_MODEL_REQUIRED`，错误体带 `models` 列表（HTTP 409）。显式传了 id 但不在清单里返回 `LOCAL_LLM_UNKNOWN_MODEL`；清单里有但磁盘上没有 GGUF 返回 `LOCAL_LLM_MODEL_FILE_MISSING`。`installed` 的判定是清单里有这条且 `path` 指向的文件确实存在。
9. 端口守卫。broker 端口默认 18923，llama-server 端口默认 18971，宿主均为 127.0.0.1。broker 端口被占用时 `startBrokerServer` 返回 null 并记录日志，模型调用不受影响，执行智能体不得据此判定插件损坏。

## 5. 判定与失败处理

通过判定为以下四项同时成立：`decision` 不带错误码；预算方案 `ok` 为 true，或判定为复用已加载模型；`server.status` 为 ready；`finish.reason.kind` 取值属于 stop、max-tokens、tool-calls。

失败时先读 `finish.reason.failure.code`：它是 `@deepseek-ai/dsh-llm` 的规范码（`LLM_FAILURE_CODES`）。下表左列是插件内部码，仍出现在 `/api/state` 的 `decision.error.code`、HTTP 错误体与 `local_llm_status` 输出里；括号内是同一个失败在聊天流里对应的规范码。两个入口按同一行处置。

| 失败状态 | 触发条件 | 执行智能体动作 |
|---|---|---|
| `LOCAL_LLM_DISABLED`（`INVALID_CONFIG`） | `config.enabled` 为 false。 | 停止加载，向用户报告插件被禁用，不重试。 |
| `LOCAL_LLM_NOT_STARTED`（收窄为 `INVALID_CONFIG`） | `manualStart` 为 true 且服务未启动就问 provider local。 | 提示用户先打开输入框下方的「本地模型」开关（装了多个时请用户选一个），再重新发送请求；不得由执行智能体自己拉起服务。 |
| `LOCAL_LLM_UNKNOWN_MODEL`（`UNKNOWN_MODEL`） | 请求的模型 id 不在 `config.models`。 | 调用 `local_llm_status` 取模型清单，改用清单内的 id 或调用 `local_llm_register_model` 注册。 |
| `LOCAL_LLM_NO_MODELS`（`INVALID_CONFIG`） | 一个本地模型都没安装。 | 停止加载，告诉用户去「设置 → 本地语言模型 → 模型候选列表」安装一个，或经用户同意后调用 `local_llm_register_model`；不重试。 |
| `LOCAL_LLM_MODEL_REQUIRED`（`INVALID_CONFIG`） | 已安装多个模型且没有指定加载哪个（同时出现在 HTTP 409 错误体里）。 | 把错误体 `models` 列表（id / name / vramMb / sizeMb）交给用户选，按用户选择带 `model` 重新调用；不得替用户挑。 |
| `LOCAL_LLM_MODEL_FILE_MISSING`（`MODEL_UNSUPPORTED`） | 清单里有这条模型，但 `path` 指向的 GGUF 不在磁盘上。 | 报告缺失的文件路径，请用户重新安装该模型，或改选 `installed: true` 的模型；不重试同一 id。 |
| `LOCAL_LLM_VRAM_LOW`（`MODEL_UNSUPPORTED`） | 空闲显存加可回收显存不足。 | 向用户报告缺口与占用进程，不得对同一模型重试；**插件不会换模型**，请用户改用更小的模型（或关掉占用显卡的程序、降低该模型的预算 `local_llm_set_budget`）后再发请求。 |
| `LOCAL_LLM_GPU_BUSY`（`RATE_LIMIT`） | 利用率达到或超过 `hardUtil`，或竞争者占用使余量不足。 | 向用户报告占用进程，等待用户关闭程序后重新发送请求一次。 |
| `LOCAL_LLM_PLAN_FAILED`（`INVALID_CONFIG`） | 显存估算失败且不属于 BUDGET_TOO_SMALL。 | 报告估算器路径与错误，提示用户确认 `llama.fitBin` 存在，不重试。 |
| `LOCAL_LLM_LOAD_FAILED`（`SERVER`） | `llama-server` 启动失败。 | 读取 `logs/llama-server.log` 尾部，报告最后一条错误，不连续重试超过两次。 |
| `LOCAL_LLM_QUEUE_TIMEOUT`（`TIMEOUT`） | 排队超过 `queueTimeoutMs`。 | 向用户报告排队长度，等待当前任务结束后重新发送一次。 |
| `LOCAL_LLM_UNREACHABLE`（`TRANSPORT`） | 连接被拒或连接中断。 | 先调用 `local_llm_status` 确认进程状态，再重试一次；仍失败时报告端口与日志路径。 |
| `LOCAL_LLM_HTTP_ERROR`（5xx 为 `SERVER`，4xx 为 `HTTP_<status>`） | llama-server 返回非 2xx。 | 报告状态码与响应前 500 字，不重试。 |
| `LOCAL_LLM_EMPTY`（`EMPTY_RESPONSE`） | 上游未返回任何增量。 | 报告模型与上下文配置，提示降低上下文或更换模型，不重试。 |
| `LOCAL_LLM_STREAM_FAILED`（`STREAM_CLOSED`） | 流解析过程抛错。 | 报告异常消息与模型 id，不重试。 |
| `LOCAL_LLM_DISPOSED`（`REGISTRATION_DISPOSED`） | 插件卸载时仍在排队。 | 报告插件已卸载，等待 DSH 重新加载插件。 |
| `ABORTED`（`finish.reason.kind` 为 aborted） | 请求被调用方取消。 | 不重试，向用户确认是否继续。 |
| `BUDGET_INVALID` | 显存估算器收到小于或等于 0 的预算。 | 改为自动预算或给出正整数，重新调用。 |
| `FIT_UNAVAILABLE` | 显存估算器不可用。 | 报告 `llama.fitBin` 路径，改用静态计划并告知上下文为模型默认值。 |
| `BUDGET_TOO_SMALL` | 最小上下文都放不下。 | 报告返回值中的最小需求 MB，请用户提高预算或更换更小的模型。 |
| `BAD_SOURCE` | `source` 缺失或本机路径不存在。 | 报告该路径，要求用户提供存在的 .gguf 或可访问的 http(s) 链接。 |
| `BAD_ID` | 推导出的 id 不匹配 `ID_PATTERN`。 | 显式提供 `id` 后重新提交。 |
| `ID_EXISTS` | 同 id 已注册。 | 征得用户同意后带 `overwrite=true` 重新提交。 |
| `MODEL_NOT_FOUND` | `local_llm_remove_model` 的 id 不存在。 | 调用 `local_llm_status` 取清单后重试。 |
| HTTP 400 | 参数非法。 | 按响应消息修正参数，不重试原请求。 |
| HTTP 409 | 判定不通过或状态冲突。 | 读取错误码并按本表对应动作执行。 |
| HTTP 429 | 队列已满或超时。 | 等待当前任务结束后重新发送一次。 |
| HTTP 502 或 503 | 复核或服务未就绪。 | 报告复核目标与错误消息，等待服务恢复。 |

## 6. 状态与证据位置

1. `DSH_HOME` 默认为用户主目录下的 `.dsh`，环境变量 `DSH_HOME` 可覆盖该值。
2. `RUNTIME_DIR` 取 `DSH_LOCAL_LLM_DIR`，未设置时取 `DSH_HOME/local-llm`。该目录由安装阶段在用户环境中建立，插件不写死该路径。
3. `RUNTIME_DIR/config.json` 保存用户覆盖项，缺失时插件使用默认配置。插件只对该文件做深合并写回。
4. `RUNTIME_DIR/models/` 保存 GGUF 文件与下载中的 `.part` 文件。
5. `RUNTIME_DIR/llama.cpp/` 保存 `llama-server.exe` 与 `llama-fit-params.exe`。
6. `RUNTIME_DIR/logs/llama-server.log` 保存 llama-server 的 stdout 与 stderr，每行前缀为 ISO 时间与来源标签。
7. `local_llm_status` 与 GET `/dsh-local-llm/api/state` 是运行状态的唯一读取入口。插件自己维护 `RUNTIME_DIR/state.json`（开关状态、实际端口、pid），先写盘再 spawn，供 DSH 重启后探针接管；执行智能体不得手改该文件。
8. 设置页位于 DSH 设置的「本地语言模型」分区，页内每 4000 毫秒轮询一次 `state`。

## 7. 已知边界

1. 本契约不覆盖非 NVIDIA 显卡环境，显存采样依赖 `nvidia-smi`，采样失败时门控降级放行。
2. 本契约不覆盖多显卡分配，采样只取第一块 CUDA 设备的显存与利用率。
3. 本契约不保证超出 `model.parallel` 的并发，超出的请求只能排队或被判超时。
4. 本契约不保证模型输出质量，能力评估不属于插件职责。
5. 本契约不保证 API 复核结论正确，复核是独立的远端调用，失败时原回答照常结束。
6. 本契约不覆盖模型下载的网络条件与磁盘余量，下载失败只保留 `.part` 供续传。
7. 本契约不覆盖安装脚本的复制来源，模型文件与二进制由安装阶段或运行期工具就位，不随包分发。
8. 本契约不覆盖 broker 管理面端口被占用后的管理能力，该情形下只有 `/dsh-local-llm/api` 与模型调用可用。
9. 本契约不覆盖用户手工改写 `config.json` 造成的字段类型错误，插件的深合并只按既有类型覆盖。
