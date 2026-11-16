/**
 * 配置解析：默认值 ← $DSH_HOME/local-llm/config.json ← 插件 patch config。
 *
 * 注意：本插件运行在 DSH 进程内，但**不 import 任何 @deepseek-ai/* 宿主包**
 * （本地 link/file 安装时 Node 从物理包路径向上找 node_modules 会失败）。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const PLUGIN_ID = 'dsh-local-llm'
export const API_PATH = '/dsh-local-llm/api'

export const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
/** 运行时目录：llama.cpp 可执行文件与 GGUF 模型都放这里（安装脚本创建）。 */
export const RUNTIME_DIR = process.env.DSH_LOCAL_LLM_DIR || path.join(DSH_HOME, 'local-llm')
export const CONFIG_FILE = path.join(RUNTIME_DIR, 'config.json')
export const LOG_DIR = path.join(RUNTIME_DIR, 'logs')
export const STATE_FILE = path.join(RUNTIME_DIR, 'state.json')
/** 所有 GGUF 都放这里；注册接口下载完也落在这里。 */
export const MODELS_DIR = path.join(RUNTIME_DIR, 'models')

export const MODEL_PRIMARY_ID = 'spark-4b-q5km'
export const MODEL_FALLBACK_ID = 'spark-4b-iq4xs'

export const DEFAULT_CONFIG = {
  enabled: true,
  /** 常驻 broker 端口（DSH 启动时拉起；冷门端口，避开 8080/11434/8188/1234/3000） */
  broker: {
    host: '127.0.0.1',
    port: 18923
  },
  /** llama-server 子进程端口（由 broker 独占管理） */
  llama: {
    host: '127.0.0.1',
    port: 18924,
    bin: path.join(RUNTIME_DIR, 'llama.cpp', 'llama-server.exe'),
    /** 额外参数，追加到固定参数之后 */
    /** KV 缓存量化：q8_0 让 96k/槽位的 KV 显存减半，画质损失可忽略 */
    kvType: 'q8_0',
    extraArgs: [],
    /** 显存估算器（llama.cpp 自带，读 GGUF 元数据算 权重/上下文/计算缓冲） */
    fitBin: path.join(RUNTIME_DIR, 'llama.cpp', 'llama-fit-params.exe'),
    /** 启动超时：模型越大给得越久 */
    startTimeoutMs: 180000,
    /** 停止后等待显存释放的最长时间 */
    stopTimeoutMs: 15000
  },
  models: [
    {
      id: MODEL_PRIMARY_ID,
      name: 'Spark X2.6 4B · Q5_K_M',
      role: 'primary',
      path: path.join(RUNTIME_DIR, 'models', 'Spark-X2.6-4B-abliterated-FIT-QUALITY-3G-Q5_K_M.gguf'),
      /** 权重体积（估算显存时用） */
      weightsMb: 2863,
      /** 实测整机显存增量（含 KV/计算缓冲/上下文），由 bench 写入；缺省按 weights+1800 估算 */
      vramMb: 7800,
      ctx: 196608,
      parallel: 2,
      ngl: 99,
      /** 单次请求最大输出 */
      maxTokens: 2048,
      /**
       * 是否让模型输出思维链。默认关闭：4B 推理模型在 agent 循环里
       * 光思考就能吃掉上千 token，关掉后单轮 200~300ms 就能出结果或工具调用。
       */
      thinking: false
    },
    {
      id: MODEL_FALLBACK_ID,
      name: 'Spark X2.6 4B · IQ4_XS（兜底）',
      role: 'fallback',
      path: path.join(RUNTIME_DIR, 'models', 'Spark-X2.6-4B-abliterated-FIT-COMPACT-2G-IQ4_XS.gguf'),
      weightsMb: 2266,
      vramMb: 7300,
      ctx: 196608,
      parallel: 2,
      ngl: 99,
      maxTokens: 2048,
      thinking: false
    }
  ],
  /** 规则引擎参数（全部是固定算法，不调用任何模型） */
  gpu: {
    /** 利用率上限：超过这个值视为显卡正在被别人用 */
    utilCeiling: 70,
    /** 硬上限：超过直接判定不可用 */
    hardUtil: 90,
    /** 载入后必须保留的安全余量 */
    safetyMb: 1024,
    /** 有其它进程在算时，额外要求的空闲余量 */
    competitionFreeMb: 1500,
    /** 显存/利用率采样超时 */
    sampleTimeoutMs: 4000
  },
  /** 空闲卸载：模型越大留得越久（秒） */
  idle: {
    baseMs: 120000,
    perGbMs: 120000,
    maxMs: 1800000,
    minMs: 120000
  },
  /** 绘画让路 */
  image: {
    enabled: true,
    /** 只对这些工具让路（本地绘画插件） */
    tools: [
      'generate_image',
      'generate_variants',
      'generate_from_brief'
    ],
    /** 本地 ComfyUI 出图预估峰值显存 */
    comfyVramMb: 11000,
    /** 让路时最多等多久完成卸装 */
    yieldTimeoutMs: 20000,
    /** 画完装回的等待上限 */
    restoreTimeoutMs: 120000,
    /** 图像插件配置文件（用于判断是否纯远程） */
    configFile: path.join(os.homedir(), '.dsh-image-generation-ks', 'config.json')
  },
  /** 上下文长度由显存预算反推（不是写死的数字） */
  context: {
    /**
     * 允许这个模型占用的显存上限（MB）。
     * 0 = 自动：用「当前空闲显存 + 可回收显存 − 安全余量 − 预留」。
     * 用户可在设置页填一个数（例如 10240 = 10GB），上下文长度会据此计算。
     */
    vramBudgetMb: 0,
    /**
     * 每个 local 模型各自的预算（MB），优先于上面的全局 vramBudgetMb。
     * 键 = 模型 id，值 = 预算 MB；0 表示这个模型用自动预算。
     * 每个模型权重大小/层数不同，同一个 GB 数换来的上下文长度也不同，所以必须分开算。
     */
    budgets: {},
    /** 预算里额外给系统/桌面预留的显存（MB） */
    reserveMb: 512,
    /** 每个并发槽位至少要有的上下文；低于它就认为「装得下也没法用」而报放不下。
     *  DSH 桌面版（50 个 bundle）系统提示 + 工具 schema 本身约 60k token，
     *  所以默认要求每槽 64k；工具很少的 profile 可以调小（如 16384）。 */
    minSlotCtx: 65536,
    /** 是否允许按预算动态缩短上下文（false = 始终用 model.ctx） */
    auto: true
  },
  /** 单模型并发：超出排队；排队超时返回错误（不新开模型进程） */
  concurrency: {
    queueTimeoutMs: 180000
  },
  /** 模型注册/下载（由模型通过工具监督执行，不是设置页输入框） */
  registry: {
    enabled: true,
    /** 启动时把残留的 .part 文件登记成可续传任务 */
    resumePending: true
  },
  /**
   * API 复核：本地小模型答完，把「问题 + 整段答案」交给远端大模型审校。
   * 默认关闭——由用户用物理开关决定要不要每次自动送审。
   */
  review: {
    /** 物理开关：每条本地回答结束后自动送 API 复核 */
    auto: false,
    /** 复核用的远端模型（取自远端模型列表；local 永不出现） */
    provider: '',
    model: '',
    /** 送审答案的最大字符数（超出截断，省 token 也省时间） */
    maxAnswerChars: 8000,
    /** 复核请求超时（毫秒）；超时只是跳过复核，不影响本地回答 */
    timeoutMs: 60000,
    /** 复核模型单次最大输出 token */
    maxTokens: 1200
  },
  /** 是否在 DSH 启动时就预热主模型（false=首次请求才加载） */
  warmupOnStart: false
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 深合并：数组整体替换（模型列表按 id 合并）。 */
export function mergeConfig(base, patch) {
  if (!isObject(patch)) return base
  const out = Array.isArray(base) ? [...base] : { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      if (key === 'models' && Array.isArray(base.models)) {
        const byId = new Map(base.models.map((m) => [m.id, { ...m }]))
        for (const item of value) {
          if (!isObject(item)) continue
          const id = item.id
          byId.set(id, { ...(byId.get(id) || {}), ...item })
        }
        out.models = [...byId.values()]
      } else {
        out[key] = value
      }
    } else if (isObject(value) && isObject(out[key])) {
      out[key] = mergeConfig(out[key], value)
    } else {
      out[key] = value
    }
  }
  return out
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

let cached
/** 解析最终配置（文件变更后调用 resetConfigCache 重新读）。 */
export function resolveConfig(patch) {
  if (!cached) {
    const fromFile = readJsonFile(CONFIG_FILE)
    cached = mergeConfig(DEFAULT_CONFIG, isObject(fromFile) ? fromFile : {})
  }
  return mergeConfig(cached, patch)
}

export function resetConfigCache() {
  cached = undefined
}

export function ensureDirs() {
  for (const dir of [RUNTIME_DIR, LOG_DIR]) {
    try {
      fs.mkdirSync(dir, { recursive: true })
    } catch {
      /* ignore */
    }
  }
}

/** 模型越大，空闲卸载等待越久；小模型快速上装/卸装。 */
export function idleTimeoutMs(model, config) {
  const idle = config.idle
  const gb = Math.max(0, (model?.weightsMb || 0) / 1024)
  const raw = idle.baseMs + gb * idle.perGbMs
  return Math.max(idle.minMs, Math.min(idle.maxMs, Math.round(raw)))
}

/** 复核目标是否可用（必须选了远端 provider/model，且不是 local）。 */
export function reviewTargetOf(config) {
  const review = config?.review
  if (!review || review.auto === undefined) return null
  const provider = String(review.provider || '')
  const model = String(review.model || '')
  if (!provider || !model) return null
  if (provider === 'local') return null
  return {
    provider,
    model,
    auto: Boolean(review.auto),
    maxAnswerChars: Number(review.maxAnswerChars) > 0 ? Number(review.maxAnswerChars) : 8000,
    timeoutMs: Number(review.timeoutMs) > 0 ? Number(review.timeoutMs) : 60000,
    maxTokens: Number(review.maxTokens) > 0 ? Number(review.maxTokens) : 1200
  }
}

export function modelById(config, id) {
  return config.models.find((m) => m.id === id)
}

/** 读原始 config.json（只含用户覆盖项，不含默认值）。 */
/** 取某个模型的预算（MB）。返回 0 表示自动。 */
export function modelBudgetMb(config, modelId) {
  const budgets = config?.context?.budgets
  if (budgets && Object.prototype.hasOwnProperty.call(budgets, modelId)) {
    const own = Math.floor(Number(budgets[modelId]) || 0)
    return own > 0 ? own : 0
  }
  const global = Math.floor(Number(config?.context?.vramBudgetMb) || 0)
  return global > 0 ? global : 0
}

export function readUserConfig() {
  const raw = readJsonFile(CONFIG_FILE)
  return isObject(raw) ? raw : {}
}

/**
 * 把部分配置写回 config.json（浅合并顶层、深合并对象）。
 * 用于设置页把「可占用显存」保存下来，重启/重载后仍生效。
 */
export function writeUserConfig(patch) {
  ensureDirs()
  const current = readUserConfig()
  const next = mergeConfig(current, patch)
  fs.writeFileSync(CONFIG_FILE, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  resetConfigCache()
  return next
}

export function describeConfig(config) {
  return `broker=${config.broker.host}:${config.broker.port} llama=${config.llama.port} models=${config.models
    .map((m) => `${m.id}:${m.vramMb}MB`)
    .join(',')}`
}
