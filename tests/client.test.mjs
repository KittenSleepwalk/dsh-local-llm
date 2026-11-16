/**
 * 客户端半（lib/client.js）的沙盒加载测试：
 * 不启动浏览器，只用最小 ModuleLoader + React 替身验证 bundle 协议、
 * exports 契约和插槽注册行为——真机 Web GUI 里点按钮前先过这一关。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const CLIENT_PATH = fileURLToPath(new URL('../lib/client.js', import.meta.url))

function loadClient() {
  const source = fs.readFileSync(CLIENT_PATH, 'utf8')
  const loaded = []
  const registered = []
  const locales = []

  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => [initial, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    Fragment: 'Fragment'
  }

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    fetch: () => Promise.reject(new Error('不应在加载阶段发起请求')),
    window: {
      __ModuleLoader__: {
        load: (entry) => loaded.push(entry)
      }
    }
  }
  vm.createContext(sandbox)
  vm.runInContext(source, sandbox, { filename: 'client.js' })

  assert.equal(loaded.length, 1, '必须调用一次 __ModuleLoader__.load')
  const entry = loaded[0]
  assert.equal(entry.id, 'dsh-local-llm')
  assert.equal(typeof entry.factory, 'function')

  const exports = entry.factory((name) => {
    if (name === 'react') return React
    throw new Error('未知依赖：' + name)
  })
  assert.equal(typeof exports.apply, 'function', '必须导出 apply')
  assert.equal(Array.from(exports.inject).join(','), 'slots,locale', '必须声明 slots/locale 注入')

  const ctx = {
    locale: {
      register: (ns, dict) => locales.push({ ns, dict })
    },
    slots: {
      inject: (name, fn) => fn(),
      register: (meta, component) => {
        registered.push({ meta, component })
        return () => {}
      }
    }
  }
  exports.apply(ctx)

  return { exports, locales, registered, React }
}

test('bundle 协议：ModuleLoader 入口 id 与 factory 签名正确', () => {
  const { exports } = loadClient()
  assert.equal(typeof exports.apply, 'function')
  assert.ok(Array.isArray(Array.from(exports.inject)))
})

test('apply 注册中英文字典与三个插槽', () => {
  const { locales, registered } = loadClient()

  assert.equal(locales.length, 1)
  assert.equal(locales[0].ns, 'local-llm')
  assert.equal(locales[0].dict.zh.settings, '本地模型 (local)')
  assert.equal(locales[0].dict.en.settings, 'Local Model (local)')

  assert.equal(registered.length, 3)
  const actions = registered.find((r) => r.meta.name === 'conversation.chat.assistant-actions')
  assert.ok(actions, '必须有回答下方的复核按钮槽位')
  assert.equal(actions.meta.id, 'local-llm-review')
  assert.equal(typeof actions.component, 'function')
  assert.equal(typeof actions.meta.inject('session-1').sessionId, 'string')
  const section = registered.find((r) => r.meta.name === 'settings.section')
  const header = registered.find((r) => r.meta.name === 'conversation.session.header.actions')
  assert.ok(section, '必须有设置页分区')
  assert.equal(section.meta.id, 'dsh-local-llm')
  assert.equal(typeof section.component, 'function')
  assert.equal(typeof section.meta.label(), 'string')
  assert.ok(header, '必须有会话头部按钮')
  assert.equal(header.meta.id, 'local-llm-unload')
  assert.equal(typeof header.component, 'function')
})

test('插槽注册抛错时 apply 不崩（降级为空 disposer）', () => {
  const source = fs.readFileSync(CLIENT_PATH, 'utf8')
  const loaded = []
  const sandbox = {
    console: { warn: () => {}, log: () => {} },
    setTimeout,
    fetch: () => Promise.reject(new Error('no network')),
    window: { __ModuleLoader__: { load: (e) => loaded.push(e) } }
  }
  vm.createContext(sandbox)
  vm.runInContext(source, sandbox, { filename: 'client.js' })
  const React = { createElement: () => null, useState: (v) => [v, () => {}], useEffect: () => {}, useCallback: (f) => f }
  const exports = loaded[0].factory(() => React)
  const ctx = {
    locale: {
      register: () => {
        throw new Error('boom')
      }
    },
    slots: {
      inject: (name, fn) => fn(),
      register: () => {
        throw new Error('slot busy')
      }
    }
  }
  assert.doesNotThrow(() => exports.apply(ctx))
})

test('设置页按模型渲染「显存预算与上下文」卡片', async () => {
  const { registered } = loadClient()
  const section = registered.find((r) => r.meta.name === 'settings.section')

  const statePayload = {
    ok: true,
    server: { status: 'stopped', modelId: null },
    gpu: { available: false, error: 'test' },
    config: {
      brokerPort: 18923,
      models: [
        { id: 'spark-4b-q5km', name: 'Spark Q5_K_M', role: 'primary', ctx: 196608, parallel: 2, vramMb: 7800 },
        { id: 'spark-4b-iq4xs', name: 'Spark IQ4_XS', role: 'fallback', ctx: 196608, parallel: 2, vramMb: 7300 }
      ],
      context: { budgets: { 'spark-4b-q5km': 8192 } }
    },
    downloads: [
      { taskId: 'dl-1', id: 'foo-7b', state: 'downloading', receivedBytes: 1048576, totalBytes: 2097152, percent: 50 }
    ]
  }

  // hooks 状态按组件函数隔离（WeakMap），否则 Section 与 ReviewCard 会抢同一组槽位
  const stores = new WeakMap()
  let currentStore = null
  let cursor = 0
  const React = {
    // 真实 React 会把 children 同时放进 props.children，组件（Button/Badge）依赖这一点
    createElement: (type, props, ...children) => ({
      type,
      props: Object.assign({}, props || {}, { children: children.length === 1 ? children[0] : children }),
      children
    }),
    useState: (initial) => {
      const index = cursor++
      const store = currentStore
      if (!(index in store)) store[index] = typeof initial === 'function' ? initial() : initial
      return [
        store[index],
        (next) => {
          store[index] = typeof next === 'function' ? next(store[index]) : next
        }
      ]
    },
    useEffect: (fn) => {
      fn()
    },
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    Fragment: 'Fragment'
  }
  const source = fs.readFileSync(CLIENT_PATH, 'utf8')
  const loaded = []
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    fetch: () =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify(statePayload))
      }),
    window: { __ModuleLoader__: { load: (e) => loaded.push(e) } }
  }
  vm.createContext(sandbox)
  vm.runInContext(source, sandbox, { filename: 'client.js' })
  const exports = loaded[0].factory(() => React)
  let component = null
  exports.apply({
    locale: { register: () => {} },
    slots: {
      inject: (name, fn) => fn(),
      register: (meta, comp) => {
        if (meta.name === 'settings.section') component = comp
        return () => {}
      }
    }
  })
  assert.equal(typeof component, 'function')

  const render = () => deepRender({ type: component, props: {}, children: [] })
  // 深度渲染：真正调用子组件（createElement 只存 type，不调用；白屏 bug 就是这样漏掉的）
  const deepRender = (node) => {
    if (node === null || node === undefined || node === false) return node
    if (typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) return node.map(deepRender)
    if (typeof node.type === 'function') {
      const savedStore = currentStore
      const savedCursor = cursor
      let store = stores.get(node.type)
      if (!store) {
        store = []
        stores.set(node.type, store)
      }
      currentStore = store
      cursor = 0
      const out = deepRender(node.type(node.props || {}))
      currentStore = savedStore
      cursor = savedCursor
      return out
    }
    return { type: node.type, props: node.props, children: (node.children || []).map(deepRender) }
  }

  const texts = (node, out = []) => {
    if (node === null || node === undefined || node === false) return out
    if (typeof node === 'string' || typeof node === 'number') {
      out.push(String(node))
      return out
    }
    if (Array.isArray(node)) {
      node.forEach((child) => texts(child, out))
      return out
    }
    if (node.children) node.children.forEach((child) => texts(child, out))
    return out
  }

  render()
  await new Promise((resolve) => setTimeout(resolve, 0))
  render()
  await new Promise((resolve) => setTimeout(resolve, 0))
  const text = texts(render()).join('|')
  // 子组件必须真的被执行过（ReviewCard 曾因拿不到 card 样式而抛 ReferenceError -> 白屏）
  assert.match(text, /API 复核/)
  assert.match(text, /已选模型/)
  assert.match(text, /显存预算与上下文（每个模型各自一份）/)
  // 两个模型各自一行，各自一个输入框与按钮
  assert.match(text, /Spark Q5_K_M/)
  assert.match(text, /Spark IQ4_XS/)
  assert.equal((text.match(/GB 可占用/g) || []).length, 2)
  assert.equal((text.match(/计算上下文/g) || []).length, 2)
  assert.equal((text.match(/应用并重载/g) || []).length, 2)
  // 已保存的预算按模型回填（8192MB -> 8 GB），另一个保持自动
  assert.match(text, /已保存 8\.0 GB/)
  assert.match(text, /当前自动/)
  assert.match(text, /llama-fit-params/)
  // 下载卡片：字节数必须换算成 MB（1048576 B -> 1.0 MB）
  assert.match(text, /模型下载（由助手发起）/)
  assert.match(text, /1 MB \/ 2 MB/)
})
