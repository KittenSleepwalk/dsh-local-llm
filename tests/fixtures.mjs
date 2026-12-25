/**
 * 共享测试夹具。
 *
 * 新语义下 `DEFAULT_CONFIG.models` 是空数组，既没有默认主模型也没有兜底模型；
 * 而 registry / broker / adapter 都按 `fs.existsSync(model.path)` 判定「已安装」。
 * 所以这里在模块加载时真实写一个空的 .gguf 临时文件，测试直接引用它。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { DEFAULT_CONFIG, mergeConfig } from '../lib/config.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-local-llm-fixture-'))

export const FIXTURE_DIR = tmpRoot

process.on('exit', () => {
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  } catch {
    // 清理失败不影响测试结论
  }
})

/**
 * 造一个模型条目：默认字段齐全，path 指向磁盘上真实存在的空 .gguf。
 * 传 overrides 可改 id / ctx / vramMb / path 等；覆盖 path 时不写文件。
 */
export function makeModel(overrides = {}) {
  const id = overrides.id || 'spark-4b-q5km'
  const file = path.join(tmpRoot, `${id}.gguf`)
  if (!overrides.path) fs.writeFileSync(file, '')
  return {
    id,
    name: id,
    path: file,
    weightsMb: 2863,
    vramMb: 7574,
    ctx: 196608,
    parallel: 2,
    ngl: 99,
    maxTokens: 2048,
    thinking: false,
    ...overrides
  }
}

export const TEST_MODEL = makeModel({
  id: 'spark-4b-q5km',
  name: 'Spark-4B-Q5_K_M',
  weightsMb: 2863,
  vramMb: 7574
})

/** 以 DEFAULT_CONFIG 为底，把 models 换成 [TEST_MODEL]，再深合并 overrides。 */
export function testConfig(overrides = {}) {
  return mergeConfig(DEFAULT_CONFIG, { models: [TEST_MODEL], ...overrides })
}
