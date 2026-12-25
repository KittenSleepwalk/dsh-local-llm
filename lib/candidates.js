/**
 * 设置页「模型候选列表」的固定清单。
 *
 * 候选只描述“推荐档位”，不直接进 config.models；用户点安装后才下载并注册。
 * 每个候选的两个下载源：Hugging Face 官方 → hf-mirror 镜像。
 * 镜像失败后设置页会给一段提示词，让用户复制给智能体用工具完成安装。
 */

import path from 'node:path'

import { MODELS_DIR } from './config.js'

const HF = 'https://huggingface.co'
const MIRROR = 'https://hf-mirror.com'

function hf(repo, file) {
  return `${HF}/${repo}/resolve/main/${file}?download=true`
}

function mirror(repo, file) {
  return `${MIRROR}/${repo}/resolve/main/${file}?download=true`
}

/**
 * ctx 是“总上下文”，parallel=2 时每槽 = ctx/2。
 * 16G 档：1.7B 1M；4B 0.5M。
 * 8G 档：1.7B 0.5M；4B 0.25M。
 * IQ4_XS 权重更小，但为了让档位可预期，先按与 Q5_K_M 相同的上下文给。
 */
export const MODEL_CANDIDATES = Object.freeze([
  {
    id: 'spark-1.7b-q4km-16g-1m',
    name: 'Spark 1.7B Q4_K_M · 16G 1M',
    shortName: 'Spark 1.7B Q4_K_M',
    quant: 'Q4_K_M',
    tier: '16G',
    ctxLabel: '1M',
    ctx: 1048576,
    parallel: 2,
    repo: 'XHToken/Spark-X2.6-1.7B-GGUF',
    file: 'Spark-X2.6-1.7B-Q4_K_M.gguf',
    note: '最省显存，1M 总上下文（每槽 512k）；适合日常对话与长文档。'
  },
  {
    id: 'spark-1.7b-q4km-8g-0.5m',
    name: 'Spark 1.7B Q4_K_M · 8G 0.5M',
    shortName: 'Spark 1.7B Q4_K_M',
    quant: 'Q4_K_M',
    tier: '8G',
    ctxLabel: '0.5M',
    ctx: 524288,
    parallel: 2,
    repo: 'XHToken/Spark-X2.6-1.7B-GGUF',
    file: 'Spark-X2.6-1.7B-Q4_K_M.gguf',
    note: '8G 档，0.5M 总上下文（每槽 256k）；与 16G 档共用同一份权重文件。'
  },
  {
    id: 'spark-4b-q5km-16g-0.5m',
    name: 'Spark 4B Q5_K_M · 16G 0.5M',
    shortName: 'Spark 4B Q5_K_M',
    quant: 'Q5_K_M',
    tier: '16G',
    ctxLabel: '0.5M',
    ctx: 524288,
    parallel: 2,
    repo: 'SC117/Spark-X2.6-4B-abliterated-FIT-GGUF',
    file: 'Spark-X2.6-4B-abliterated-FIT-QUALITY-3G-Q5_K_M.gguf',
    note: '质量优先，0.5M 总上下文（每槽 256k）；当前默认 4B 的主力量化。'
  },
  {
    id: 'spark-4b-q5km-8g-0.25m',
    name: 'Spark 4B Q5_K_M · 8G 0.25M',
    shortName: 'Spark 4B Q5_K_M',
    quant: 'Q5_K_M',
    tier: '8G',
    ctxLabel: '0.25M',
    ctx: 262144,
    parallel: 2,
    repo: 'SC117/Spark-X2.6-4B-abliterated-FIT-GGUF',
    file: 'Spark-X2.6-4B-abliterated-FIT-QUALITY-3G-Q5_K_M.gguf',
    note: '8G 档，0.25M 总上下文（每槽 128k）；与 16G 档共用同一份权重文件。'
  },
  {
    id: 'spark-4b-iq4xs-16g-0.5m',
    name: 'Spark X2.6 4B · IQ4_XS · 16G 0.5M',
    shortName: 'Spark X2.6 4B · IQ4_XS',
    quant: 'IQ4_XS',
    tier: '16G',
    ctxLabel: '0.5M',
    ctx: 524288,
    parallel: 2,
    repo: 'SC117/Spark-X2.6-4B-abliterated-FIT-GGUF',
    file: 'Spark-X2.6-4B-abliterated-FIT-COMPACT-2G-IQ4_XS.gguf',
    note: '权重更小，0.5M 总上下文（每槽 256k）；适合 16G 卡同时留显存给桌面。'
  },
  {
    id: 'spark-4b-iq4xs-8g-0.25m',
    name: 'Spark X2.6 4B · IQ4_XS · 8G 0.25M',
    shortName: 'Spark X2.6 4B · IQ4_XS',
    quant: 'IQ4_XS',
    tier: '8G',
    ctxLabel: '0.25M',
    ctx: 262144,
    parallel: 2,
    repo: 'SC117/Spark-X2.6-4B-abliterated-FIT-GGUF',
    file: 'Spark-X2.6-4B-abliterated-FIT-COMPACT-2G-IQ4_XS.gguf',
    note: '8G 档，0.25M 总上下文（每槽 128k）；与 16G 档共用同一份权重文件。'
  }
])

export function candidateById(id) {
  const key = String(id || '').trim()
  return MODEL_CANDIDATES.find((candidate) => candidate.id === key) || null
}

function sourcesFor(candidate) {
  return [hf(candidate.repo, candidate.file), mirror(candidate.repo, candidate.file)]
}

export function candidateInstallSpec(candidate) {
  if (!candidate) return null
  return {
    source: sourcesFor(candidate)[0],
    sources: sourcesFor(candidate),
    id: candidate.id,
    name: candidate.name,
    ctx: candidate.ctx,
    parallel: candidate.parallel,
    maxTokens: 2048,
    overwrite: true
  }
}

export function candidateFilePath(candidate) {
  return path.join(MODELS_DIR, candidate.file)
}

export function candidateInstallPrompt(candidate, lastError = '') {
  if (!candidate) return ''
  const urls = sourcesFor(candidate)
  const spec = candidateInstallSpec(candidate)
  return [
    `请帮我在本机安装本地模型「${candidate.name}」。`,
    `目标 id：${candidate.id}`,
    `目标文件：${candidateFilePath(candidate)}`,
    `下载源（官方）：${urls[0]}`,
    `下载源（镜像）：${urls[1]}`,
    `安装参数：${JSON.stringify(spec)}`,
    '请调用 local_llm_register_model 工具；source 先用官方地址，失败就换镜像地址（或直接传 sources 数组）。',
    '安装完成后，到「插件 → 本地模型」设置页确认候选行显示「已安装」，并告诉我结果。',
    lastError ? `上次失败原因：${lastError}` : ''
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * 判断一个候选是否已安装。
 * 同 id 直接算；同文件但上下文档位不同不算（同一份权重可以按 16G/8G 各注册一份）。
 */
export function candidateInstalled(candidate, models = []) {
  if (!candidate) return false
  const target = path.basename(String(candidate.file || '')).toLowerCase()
  return (models || []).some((model) => {
    if (!model) return false
    if (model.id === candidate.id) return true
    if (model.path && path.basename(String(model.path)).toLowerCase() === target) {
      return Number(model.ctx) === Number(candidate.ctx) && Number(model.parallel) === Number(candidate.parallel)
    }
    return false
  })
}

/** 给设置页/状态 API 用的候选清单。 */
export function candidatesFor(models = []) {
  return MODEL_CANDIDATES.map((candidate) => ({
    id: candidate.id,
    name: candidate.name,
    shortName: candidate.shortName,
    quant: candidate.quant,
    tier: candidate.tier,
    ctxLabel: candidate.ctxLabel,
    ctx: candidate.ctx,
    parallel: candidate.parallel,
    file: candidate.file,
    path: candidateFilePath(candidate),
    note: candidate.note,
    installed: candidateInstalled(candidate, models),
    installPrompt: candidateInstallPrompt(candidate)
  }))
}
