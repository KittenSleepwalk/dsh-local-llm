#!/usr/bin/env node
/**
 * ctx-budget.mjs —— 上下文长度显存/内存预算计算器（纯 Node，无依赖）
 *
 * 用途：给定模型权重体积、KV 量化档位、机器显存/内存，算出目标上下文长度
 *       能不能装下、每 token 要读多少 KV、以及解码速度的理论上限。
 *
 * 校准来源（本机实测，llama-fit-params，2026-12，RTX 4070 Ti SUPER 16GB）：
 *   Spark-X2.6-4B Q5_K_M，权重 2857 MiB
 *   ctx=192k / q8_0 / parallel=2  -> 7574 MiB   (≈24.0 KiB/token)
 *   ctx=1M  / q8_0 / parallel=2  -> 26348 MiB  (≈24.5 KiB/token)
 *   ctx=1M  / f16                -> 40535 MiB  (≈35.9 KiB/token)
 *   ctx=10M / f16|q8_0|q4_0      -> 359618|233760|145812 MiB
 *   q4_0 由 10M 实测按 q4/q8 比例 0.6238 外推（≈13.6 KiB/token）
 *
 * 用法：node scripts/ctx-budget.mjs [--json]
 */

const KV_KIB_PER_TOKEN = {
  f16: 35.9,
  q8_0: 24.0,
  q4_0: 13.6
};

/** 机型与模型默认值（取自 lib/config.js，可按需覆盖） */
const DEFAULTS = {
  weightsMiB: 2857, // Spark 4B Q5_K_M
  vramMiB: 16376, // RTX 4070 Ti SUPER 16GB
  ramMiB: 31800,
  /** CUDA 上下文 + 计算缓冲 + 桌面占用，按经验保留 */
  reserveMiB: 1600,
  /** 显存有效带宽 GB/s，4070 Ti SUPER 实测约 500~560 */
  vramGBs: 520,
  /** PCIe 4.0 x16 实际有效带宽 GB/s（KV 放主机内存时每 token 都要读一遍） */
  pcieGBs: 22
};

const LADDER = [131072, 196608, 262144, 327680, 393216, 524288, 655360, 786432, 1048576];
const KV_TYPES = ['f16', 'q8_0', 'q4_0'];

function mib(bytes) {
  return bytes / 1024 / 1024;
}

function evaluate(ctx, kvType, opt = {}) {
  const o = { ...DEFAULTS, ...opt };
  const slots = Math.max(1, o.parallel || 1);
  const perSlot = Math.floor(ctx / slots);
  const kvKiB = KV_KIB_PER_TOKEN[kvType] * ctx / 1024 / 1024; // GiB
  const weightsGiB = o.weightsMiB / 1024;
  const reserveGiB = o.reserveMiB / 1024;
  const totalGiB = weightsGiB + kvKiB + reserveGiB;
  const vramGiB = o.vramMiB / 1024;
  const fits = totalGiB <= vramGiB;

  // 解码：每生成 1 token，需要把权重 + 全部 KV 喂给 SM，再算一次
  const bytesPerTokenGiB = weightsGiB + kvKiB;
  const decodeOnGpu = 1 / (bytesPerTokenGiB / o.vramGBs);
  const decodeOnCpuKv = 1 / (bytesPerTokenGiB / o.pcieGBs);

  return { ctx, perSlot, slots, kvType, kvGiB: kvKiB, totalGiB, fits, decodeOnGpu, decodeOnCpuKv, vramGiB };
}

function fmt(n, d = 2) {
  return n.toFixed(d);
}

export function main(argv = process.argv.slice(2)) {
  const asJson = argv.includes('--json');
  const rows = [];
  for (const ctx of LADDER) {
    for (const kv of KV_TYPES) {
      rows.push(evaluate(ctx, kv, { parallel: 1 }));
    }
  }
  if (asJson) {
    console.log(JSON.stringify(rows, null, 2));
    return rows;
  }
  const head = ['上下文', 'KV档', '单槽', 'KV(GiB)', '总计(GiB)', '装得下', '解码上限(tok/s)'];
  const lines = [head.join(' | '), head.map(() => '---').join(' | ')];
  for (const r of rows) {
    lines.push([
      String(r.ctx),
      r.kvType,
      String(r.perSlot),
      fmt(r.kvGiB),
      fmt(r.totalGiB),
      r.fits ? '是' : '否(超' + fmt(r.totalGiB - r.vramGiB) + ')',
      fmt(r.decodeOnGpu, 1)
    ].join(' | '));
  }
  console.log(lines.join('\n'));
  console.log('\n注：decode 上限 = 显存带宽 / (权重+KV)。实际值是它的 30%~70%，长上下文下 attention 访存更稀疏。');
  return rows;
}

if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('ctx-budget.mjs')) {
  main();
}
