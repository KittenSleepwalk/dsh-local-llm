/**
 * 显卡状态采样与「显存够不够」的纯规则判定。
 *
 * 这里没有任何模型推理：只读 nvidia-smi 的数值 + 一张固定进程名映射表，
 * 用阈值规则得到「能不能加载 / 该不该让路 / 占了显卡的是谁」。
 */

import { execFile } from 'node:child_process'
import path from 'node:path'

const DEFAULT_NVIDIA_SMI = process.platform === 'win32' ? 'nvidia-smi.exe' : 'nvidia-smi'

/** 常见大显存占用进程 → 给用户看的名字。匹配用小写子串。 */
export const PROCESS_LABELS = [
  ['deltaforce', '[游戏] 三角洲行动'],
  ['delta_force', '[游戏] 三角洲行动'],
  ['genshinimpact', '[游戏] 原神'],
  ['starrail', '[游戏] 崩坏：星穹铁道'],
  ['zenlesszonezero', '[游戏] 绝区零'],
  ['narakabladepoint', '[游戏] 永劫无间'],
  ['blackmyth', '[游戏] 黑神话：悟空'],
  ['wukong', '[游戏] 黑神话：悟空'],
  ['eldenring', '[游戏] 艾尔登法环'],
  ['cyberpunk2077', '[游戏] 赛博朋克2077'],
  ['cs2.exe', '[游戏] CS2'],
  ['valorant', '[游戏] 无畏契约'],
  ['league of legends', '[游戏] 英雄联盟'],
  ['leagueoflegends', '[游戏] 英雄联盟'],
  ['dota2', '[游戏] Dota2'],
  ['pubg', '[游戏] PUBG'],
  ['apex', '[游戏] Apex 英雄'],
  ['cod.exe', '[游戏] 使命召唤'],
  ['battlefield', '[游戏] 战地'],
  ['destiny2', '[游戏] 命运2'],
  ['ffxiv', '[游戏] 最终幻想14'],
  ['wow.exe', '[游戏] 魔兽世界'],
  ['minecraft', '[游戏] 我的世界'],
  ['overwatch', '[游戏] 守望先锋'],
  ['thefinals', '[游戏] The Finals'],
  ['comfyui', '[绘画] ComfyUI'],
  ['stable-diffusion', '[绘画] Stable Diffusion'],
  ['stable_diffusion', '[绘画] Stable Diffusion'],
  ['blender', '[3D渲染] Blender'],
  ['davinci', '[视频] DaVinci Resolve'],
  ['premiere', '[视频] Premiere'],
  ['afterfx', '[视频] After Effects'],
  ['jianying', '[视频] 剪映'],
  ['capcut', '[视频] 剪映'],
  ['obs64', '[直播] OBS'],
  ['ollama', '[本地模型] Ollama'],
  ['lmstudio', '[本地模型] LM Studio'],
  ['lm-studio', '[本地模型] LM Studio'],
  ['vllm', '[本地模型] vLLM'],
  ['llama-server', '[本地模型] llama.cpp（本插件）'],
  ['python.exe', '[计算] Python'],
  ['python3', '[计算] Python'],
  ['node.exe', '[应用] Node.js']
]

/** 把进程名（可能是完整路径）转成用户能看懂的一行。 */
export function describeProcess(name, usedMb, pid) {
  const raw = String(name || '')
  const base = path.basename(raw).replace(/"/g, '') || raw || `pid ${pid}`
  const lower = raw.toLowerCase()
  for (const [pattern, label] of PROCESS_LABELS) {
    if (lower.includes(pattern)) {
      return { label, exe: base, usedMb, pid }
    }
  }
  return { label: base, exe: base, usedMb, pid }
}

export function formatMb(mb) {
  if (!Number.isFinite(mb)) return `${mb}MiB`
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)}GB`
  return `${Math.round(mb)}MiB`
}

function exec(command, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        resolve({ ok: false, error: String(stderr || error.message || error), stdout: String(stdout || '') })
        return
      }
      resolve({ ok: true, stdout: String(stdout || '') })
    })
  })
}

function parseCsvLines(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.split(',').map((cell) => cell.trim()))
}

function num(value) {
  const parsed = Number(String(value).replace(/[^0-9.-]/g, ''))
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * 采样一次显卡状态。
 * @returns {Promise<{available:boolean, totalMb:number, usedMb:number, freeMb:number,
 *   util:number, processes:Array<{pid:number,name:string,usedMb:number,label:string,exe:string}>, error?:string}>}
 */
export async function sampleGpu(config, options = {}) {
  const binary = options.binary || process.env.DSH_NVIDIA_SMI || DEFAULT_NVIDIA_SMI
  const timeout = config?.gpu?.sampleTimeoutMs || 4000
  const base = { available: false, totalMb: 0, usedMb: 0, freeMb: 0, util: 0, processes: [] }

  const gpu = await exec(
    binary,
    ['--query-gpu=name,memory.total,memory.used,memory.free,utilization.gpu', '--format=csv,noheader,nounits'],
    timeout
  )
  if (!gpu.ok) return { ...base, error: gpu.error }

  const row = parseCsvLines(gpu.stdout)[0]
  if (!row || row.length < 5) return { ...base, error: 'nvidia-smi 输出无法解析' }
  const name = row[0]
  const totalMb = num(row[1])
  const usedMb = num(row[2])
  const freeMb = num(row[3])
  const util = num(row[4])

  const apps = await exec(
    binary,
    ['--query-compute-apps=pid,process_name,used_gpu_memory', '--format=csv,noheader,nounits'],
    timeout
  )
  const processes = []
  if (apps.ok) {
    for (const cells of parseCsvLines(apps.stdout)) {
      if (cells.length < 3) continue
      const pid = Math.trunc(num(cells[0]))
      const rawName = cells[1]
      const used = num(cells[2])
      const described = describeProcess(rawName, used, pid)
      processes.push({ pid, name: rawName, ...described })
    }
    processes.sort((a, b) => b.usedMb - a.usedMb)
  }

  return { available: true, name, totalMb, usedMb, freeMb, util, processes }
}

/**
 * 纯规则判定：当前显卡状态能否容纳 needMb 的模型。
 *
 * 规则（按顺序，命中即返回）：
 *  1. 利用率 ≥ hardUtil → 不可用（显卡被打满）。
 *  2. 空闲显存 < need + safety + 竞争余量 → 不可用。
 *  3. 没有其它计算进程且利用率 ≤ utilCeiling → 可用。
 *  4. 有其它计算进程时，额外要求 competitionFreeMb 余量，且利用率 ≤ hardUtil。
 *
 * @param sample - sampleGpu() 的结果
 * @param needMb - 模型整机显存需求
 * @param config - 插件配置
 * @param options.reclaimMb - 卸载当前模型后可回收的显存（换模型时用）
 * @param options.selfPids - 视为「自己的」进程，不计入竞争者
 */
export function judgeFits(sample, needMb, config, options = {}) {
  const gpuRules = config.gpu
  const selfPids = new Set((options.selfPids || []).filter(Boolean).map(Number))
  const reclaimMb = Math.max(0, Number(options.reclaimMb) || 0)

  if (!sample.available) {
    return {
      ok: true,
      degraded: true,
      requiredMb: needMb + gpuRules.safetyMb,
      reason: `读不到显卡状态（${sample.error || 'unknown'}），跳过门控直接尝试加载`
    }
  }

  const free = sample.freeMb + reclaimMb
  const util = sample.util
  const competitors = sample.processes.filter((p) => !selfPids.has(p.pid) && p.usedMb >= 200)
  const extra = competitors.length > 0 ? gpuRules.competitionFreeMb : 0
  const requiredMb = needMb + gpuRules.safetyMb + extra
  const blockers = competitors.slice(0, 4).map((p) => ({
    pid: p.pid,
    label: p.label,
    exe: p.exe,
    usedMb: p.usedMb
  }))

  if (util >= gpuRules.hardUtil) {
    return {
      ok: false,
      code: 'LOCAL_LLM_GPU_BUSY',
      requiredMb,
      freeMb: free,
      util,
      blockers,
      reason: `显卡利用率 ${util}% ≥ ${gpuRules.hardUtil}%，现在不能加载模型`
    }
  }

  if (free < requiredMb) {
    const who = competitors.length
      ? `；占用者：${competitors
          .slice(0, 3)
          .map((p) => `${p.label}（${formatMb(p.usedMb)}）`)
          .join('、')}`
      : ''
    return {
      ok: false,
      code: 'LOCAL_LLM_VRAM_LOW',
      requiredMb,
      freeMb: free,
      util,
      blockers,
      reason: `显存不足：空闲 ${formatMb(sample.freeMb)}${
        reclaimMb ? ` + 可回收 ${formatMb(reclaimMb)}` : ''
      } < 需要 ${formatMb(requiredMb)}${who}`
    }
  }

  if (competitors.length > 0 && util > gpuRules.utilCeiling && free - requiredMb < gpuRules.safetyMb) {
    return {
      ok: false,
      code: 'LOCAL_LLM_GPU_BUSY',
      requiredMb,
      freeMb: free,
      util,
      blockers,
      reason: `显卡正在被其它任务使用（利用率 ${util}%），余量不足`
    }
  }

  return { ok: true, requiredMb, freeMb: free, util, blockers, degraded: false, reason: '显存与利用率都够用' }
}

/** 生成给聊天界面看的「模型无法加载」说明（纯文本，进 turn-error，不进上下文）。 */
export function formatUnavailableMessage(picked, sample, attempted) {
  const lines = []
  lines.push(`本地模型无法加载：当前显卡资源不足。`)
  if (picked?.reason) lines.push(`原因：${picked.reason}`)
  if (sample?.available) {
    lines.push(
      `显卡：${sample.name || 'GPU'} 利用率 ${sample.util}%，显存 ${formatMb(sample.usedMb)} / ${formatMb(
        sample.totalMb
      )} 已用`
    )
    const top = (sample.processes || [])
      .filter((p) => p.usedMb >= 200)
      .slice(0, 3)
      .map((p) => `${p.label}（${p.exe}, ${formatMb(p.usedMb)}）`)
    if (top.length) lines.push(`占用显卡的大进程：${top.join('；')}`)
  }
  if (Array.isArray(attempted) && attempted.length) {
    lines.push(`尝试过的模型：${attempted.map((m) => `${m.name}（需 ${formatMb(m.requiredMb)}）`).join('、')}`)
  }
  lines.push(`处理建议：关闭游戏/渲染任务，或在插件设置页点「立即卸载」后再试。`)
  return lines.join('\n')
}
