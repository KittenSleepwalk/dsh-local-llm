/**
 * 设置页 API「挂载」测试（lib/api.js 的 mountPluginApi）。
 *
 * 回归用例：webServer 有两种拿法，形状不同——
 *   a) ctx.get('webServer')  → 服务本身（没有 effect）
 *   b) ctx.inject(['webServer'], cb) → cb 拿到插件上下文（有 effect / webServer）
 * 旧实现把 a 当 b 用，webCtx.effect 不是函数 → 路由没挂上 → 设置页「本地模型」整块断联（/dsh-local-llm/api/state 404）。
 *
 * 另一条回归线：**不要用 ctx.reflect.get('webServer') 去探测服务**。
 * cordis 4 的 `_getImpl(name, strict = true)` 先按 `ctx[isolate][name]` 取 impl，
 * 取不到就是 undefined；strict 时还要求提供方 fiber 已 active。所以服务尚未 provide
 * 时它必然拿不到，而且是一次性快照，服务换实例也不会重挂——正是设置页断联的成因。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { mountPluginApi } from '../lib/api.js'
import { resolveConfig } from '../lib/config.js'

function fakeBroker() {
  return {
    status: () => ({ status: 'idle', model: null, slots: { used: 0, capacity: 2 } }),
    server: { model: null, status: 'idle', baseUrl: 'http://127.0.0.1:1' }
  }
}

function fakeService(routes) {
  return {
    register(spec) {
      routes.push(spec)
      return () => {}
    }
  }
}

function fakeRootCtx() {
  const effects = []
  return {
    effects,
    effect(fn, label) {
      effects.push(label)
      return fn()
    }
  }
}

test('ctx.get 拿到的 webServer 服务（没有 effect）也能挂上路由', () => {
  const routes = []
  const ctx = fakeRootCtx()
  const service = fakeService(routes)

  assert.doesNotThrow(() => mountPluginApi(ctx, service, fakeBroker(), resolveConfig({}), () => {}, null))

  assert.deepEqual(ctx.effects, ['dsh-local-llm: settings-api'])
  assert.equal(routes.length, 1)
  assert.equal(routes[0].kind, 'prefix')
  assert.equal(routes[0].path, '/dsh-local-llm/api')
  assert.equal(typeof routes[0].handler, 'function')
})

test('inject 回调给的插件上下文照旧用 webCtx.effect', () => {
  const routes = []
  const root = fakeRootCtx()
  const labels = []
  const webCtx = {
    webServer: fakeService(routes),
    effect(fn, label) {
      labels.push(label)
      return fn()
    }
  }

  mountPluginApi(root, webCtx, fakeBroker(), resolveConfig({}), () => {}, null)

  assert.deepEqual(labels, ['dsh-local-llm: settings-api'])
  assert.deepEqual(root.effects, [], '不该把 effect 挂到根 ctx 上')
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, '/dsh-local-llm/api')
})

test('服务不可用时报明确错误（由调用方记日志，不影响模型功能）', () => {
  const ctx = fakeRootCtx()
  assert.throws(() => mountPluginApi(ctx, { notAService: true }, fakeBroker(), resolveConfig({}), () => {}, null), /webServer 服务不可用/)
  assert.equal(ctx.effects.length, 0)
})

test('注入上下文没有 webServer 时退回 ctx.get("webServer")，且绝不调用 reflect.get', () => {
  const routes = []
  const ctx = fakeRootCtx()
  ctx.get = (name) => (name === 'webServer' ? fakeService(routes) : undefined)

  const webCtx = {
    effect(fn) {
      return fn()
    },
    webServer: undefined,
    reflect: {
      get() {
        throw new Error('不该用 reflect.get 去猜 webServer')
      }
    }
  }

  mountPluginApi(ctx, webCtx, fakeBroker(), resolveConfig({}), () => {}, null)
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, '/dsh-local-llm/api')
})

test('lib/ 里不再出现 reflect.get("webServer")（拿不到服务的旧写法）', () => {
  const dir = fileURLToPath(new URL('../lib/', import.meta.url))
  const pattern = /reflect\s*\??\.\s*get\s*\??\.\s*\(\s*['"]webServer['"]/
  const offenders = readdirSync(dir)
    .filter((name) => name.endsWith('.js'))
    .filter((name) => pattern.test(readFileSync(join(dir, name), 'utf8')))
  assert.deepEqual(offenders, [], `这些文件还在用 reflect.get 猜 webServer：${offenders.join(', ')}`)
})
