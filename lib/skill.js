/**
 * 使用说明书（SKILL）。
 *
 * 唯一事实来源是包根目录的 SKILL.md（安装脚本也会把它写到
 * $DSH_HOME/skills/dsh-local-llm/SKILL.md 作为冗余）；
 * 运行时通过 ctx.skills.register 注册，内容现读现用，改了 SKILL.md 不需要改代码。
 *
 * 这里只依赖 node 内置模块，不 import 任何宿主包。
 */

import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

export const SKILL_NAME = 'dsh-local-llm'

export const SKILL_DESCRIPTION =
  '本地语言模型插件（provider=local）的使用与排障说明：安装/选择/切换本地模型（没有默认模型，装哪个用哪个都由用户决定）、显存门控与预算、空闲自动卸载与手动释放显存、本地绘画时让路、多智能体共用一个模型的多槽并发，以及常见故障排查。'

export const SKILL_WHEN_TO_USE =
  '会话要用 local 供应商的模型；本地模型加载失败、很慢或提示显存不足；要查看显卡被哪个进程占用；要把显存临时让给游戏或本地绘画；多智能体并行时规划本地推理。'

const SKILL_PATH = fileURLToPath(new URL('../SKILL.md', import.meta.url))

const FALLBACK = [
  '# dsh-local-llm',
  '',
  'SKILL.md 缺失（安装不完整）。可用入口：',
  '- 设置 → 本地语言模型：查看状态、立即卸载/加载',
  '- 工具 local_llm_status / local_llm_unload',
  '- HTTP：GET http://127.0.0.1:18923/admin/status'
].join('\n')

/** 去掉 SKILL.md 的 YAML frontmatter，只留正文给技能系统。 */
function stripFrontmatter(text) {
  if (!text.startsWith('---')) return text
  const end = text.indexOf('\n---', 3)
  if (end < 0) return text
  return text.slice(end + 4).replace(/^\s*\n/, '')
}

let cached = null

export function loadSkillContent() {
  if (cached !== null) return cached
  try {
    cached = stripFrontmatter(fs.readFileSync(SKILL_PATH, 'utf8'))
  } catch {
    cached = FALLBACK
  }
  return cached
}

/** 兼容旧的导入方式：内容在首次访问时读取。 */
export const SKILL_CONTENT = loadSkillContent()
