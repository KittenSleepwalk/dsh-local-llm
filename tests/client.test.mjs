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

function loadClient(options = {}) {
  const source = fs.readFileSync(CLIENT_PATH, 'utf8')
  const loaded = []
  const registered = []
  const locales = []
  const styles = []
  const slotEntries = new Map()
  const slotListeners = new Map()
  const injectCleanups = []
  const effects = []
  const fetchCalls = []
  const timers = new Map()
  let timerSeq = 0

  function listOf(name) {
    return slotEntries.get(name) || []
  }

  function notify(name) {
    for (const fn of [...(slotListeners.get(name) || [])]) fn()
  }

  function addEntry(name, meta) {
    const entry = { options: Object.assign({}, meta) }
    const list = listOf(name)
    list.push(entry)
    slotEntries.set(name, list)
    notify(name)
    return entry
  }

  function removeEntry(name, entry) {
    const list = listOf(name)
    const index = list.indexOf(entry)
    if (index < 0) return
    list.splice(index, 1)
    notify(name)
  }

  const slots = {
    inject: (name, fn) => {
      const cleanup = fn()
      if (typeof cleanup === 'function') injectCleanups.push(cleanup)
      return cleanup
    },
    register: (meta, component) => {
      const record = { meta, component }
      registered.push(record)
      const entry = addEntry(meta.name, meta)
      entry.component = component
      return () => {
        const index = registered.indexOf(record)
        if (index >= 0) registered.splice(index, 1)
        removeEntry(meta.name, entry)
      }
    },
    entries: (name) => listOf(name).slice(),
    entriesOfSlot: (name) => listOf(name).slice(),
    subscribe: (name, fn) => {
      const listeners = slotListeners.get(name) || new Set()
      listeners.add(fn)
      slotListeners.set(name, listeners)
      return () => listeners.delete(fn)
    },
    addEntry,
    removeEntry,
    listenerCount: (name) => (slotListeners.get(name) || new Set()).size
  }
  const document = options.withDocument
    ? {
        head: {
          appendChild(el) {
            el.parentNode = this
            styles.push(el)
          },
          removeChild(el) {
            const index = styles.indexOf(el)
            if (index >= 0) styles.splice(index, 1)
            el.parentNode = null
          }
        },
        getElementById(id) {
          return styles.find((el) => el.id === id) || null
        },
        createElement(tag) {
          return { tagName: String(tag).toUpperCase(), id: '', textContent: '', parentNode: null }
        }
      }
    : undefined

  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => [initial, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useRef: (initial) => ({ current: initial }),
    Fragment: 'Fragment'
  }

  const fetchImpl = (url, init) => {
    fetchCalls.push({ url, method: (init && init.method) || 'GET', body: init && init.body })
    if (options.fetch) return options.fetch(url, init)
    return Promise.reject(new Error('不应在加载阶段发起请求'))
  }
  const win = options.window || {}
  win.__ModuleLoader__ = { load: (entry) => loaded.push(entry) }
  const sandbox = {
    console: options.console || console,
    setTimeout,
    clearTimeout,
    setInterval: (fn) => {
      const id = ++timerSeq
      timers.set(id, fn)
      return id
    },
    clearInterval: (id) => {
      timers.delete(id)
    },
    fetch: fetchImpl,
    window: win
  }
  if (document) sandbox.document = document
  vm.createContext(sandbox)
  vm.runInContext(source, sandbox, { filename: 'client.js' })

  assert.equal(loaded.length, 1, '必须调用一次 __ModuleLoader__.load')
  const entry = loaded[0]
  assert.equal(entry.id, '@kittensleepwalk/dsh-local-llm')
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
    slots,
    effect: (fn) => {
      const dispose = fn()
      if (typeof dispose === 'function') effects.push(dispose)
    }
  }
  if (typeof options.beforeApply === 'function') options.beforeApply(slots)
  exports.apply(ctx)

  const tick = () => {
    for (const fn of [...timers.values()]) fn()
  }
  const disposeInjections = () => {
    while (injectCleanups.length > 0) injectCleanups.pop()()
  }

  return {
    exports,
    locales,
    registered,
    React,
    styles,
    slots,
    win,
    fetchCalls,
    tick,
    timerCount: () => timers.size,
    disposeInjections,
    disposeEffects: () => {
      while (effects.length > 0) effects.pop()()
    }
  }
}

test('bundle 协议：ModuleLoader 入口 id 与 factory 签名正确', () => {
  const { exports } = loadClient()
  assert.equal(typeof exports.apply, 'function')
  assert.ok(Array.isArray(Array.from(exports.inject)))
})

test('apply 注册中英文字典与设置页/导航图标等插槽', () => {
  const { locales, registered } = loadClient()

  assert.equal(locales.length, 1)
  assert.equal(locales[0].ns, 'local-llm')
  assert.equal(locales[0].dict.zh.settings, '本地语言模型')
  assert.equal(locales[0].dict.en.settings, 'Local LLM')

  assert.equal(registered.length, 5)
  const toggle = registered.find((r) => r.meta.id === 'local-llm-switch')
  assert.ok(toggle, '必须有输入框里的本地模型启动开关')
  assert.equal(toggle.meta.name, 'conversation.input.right')
  assert.equal(typeof toggle.component, 'function')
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
  const sectionIcon = registered.find((r) => r.meta.name === 'settings.section.icon')
  assert.ok(sectionIcon, '必须有设置导航图标')
  assert.equal(sectionIcon.meta.id, 'dsh-local-llm')
  assert.equal(typeof sectionIcon.component, 'function')
  assert.ok(header, '必须有会话头部按钮')
  assert.equal(header.meta.id, 'local-gpu-unload-ks')
  assert.equal(typeof header.component, 'function')
})

test('已有复用插件的头部按钮时不重复注册，复用插件禁用后自动接管', () => {
  const slotName = 'conversation.session.header.actions'
  let foreign
  const { registered, slots, tick } = loadClient({
    beforeApply(slots) {
      foreign = slots.addEntry(slotName, { id: 'local-gpu-unload-ks', order: 60 })
    }
  })

  const headerRegistrations = () => registered.filter((r) => r.meta.id === 'local-gpu-unload-ks')
  assert.equal(headerRegistrations().length, 0, '已有同 id 按钮时不得重复注册')
  assert.equal(slots.entriesOfSlot(slotName).filter((e) => e.options.id === 'local-gpu-unload-ks').length, 1)

  // 模拟复用插件被禁用/卸载：它的条目移除后，local-llm 应自动补挂。
  slots.removeEntry(slotName, foreign)
  assert.equal(headerRegistrations().length, 1, '原按钮提供者消失后应自动注册')
  assert.equal(slots.entriesOfSlot(slotName).filter((e) => e.options.id === 'local-gpu-unload-ks').length, 1)

  // 通知与兜底轮询反复触发，也不能出现第二个按钮。
  slots.removeEntry(slotName, slots.addEntry(slotName, { id: 'other-button' }))
  tick()
  tick()
  assert.equal(headerRegistrations().length, 1, '重复检测不得产生重复注册')
  assert.equal(slots.entriesOfSlot(slotName).filter((e) => e.options.id === 'local-gpu-unload-ks').length, 1)
})

test('旧 id 兼容：旧按钮存在时不注册新按钮，旧按钮移除后自动改用新 id', () => {
  const slotName = 'conversation.session.header.actions'
  let legacy
  const { registered, slots } = loadClient({
    beforeApply(slots) {
      legacy = slots.addEntry(slotName, { id: 'local-llm-unload', order: 60 })
    }
  })
  const count = (id) => registered.filter((r) => r.meta.id === id).length

  assert.equal(count('local-gpu-unload-ks'), 0, '旧 id 按钮已存在时不得同时注册新按钮')
  slots.removeEntry(slotName, legacy)
  assert.equal(count('local-gpu-unload-ks'), 1, '旧按钮提供方消失后应注册新 id')
  assert.equal(count('local-llm-unload'), 0, '本插件不得再注册旧 id')
})

test('头部按钮注册抛错后，兜底轮询会重试且只成功注册一次', () => {
  let failOnce = true
  const { registered, tick } = loadClient({
    console: { warn: () => {}, log: () => {} },
    beforeApply(slots) {
      const original = slots.register
      slots.register = (meta, component) => {
        if (meta.id === 'local-gpu-unload-ks' && failOnce) {
          failOnce = false
          throw new Error('slot busy')
        }
        return original(meta, component)
      }
    }
  })
  const count = () => registered.filter((r) => r.meta.id === 'local-gpu-unload-ks').length

  assert.equal(count(), 0, '首次注册失败时不应崩溃')
  tick()
  assert.equal(count(), 1, '2 秒兜底检查应重试成功')
  tick()
  tick()
  assert.equal(count(), 1, '后续检查不得重复注册')
})

test('插件清理后取消监听、清除定时器并移除自己的头部按钮', () => {
  const slotName = 'conversation.session.header.actions'
  const env = loadClient()
  assert.equal(env.slots.entriesOfSlot(slotName).filter((e) => e.options.id === 'local-gpu-unload-ks').length, 1)
  assert.equal(env.slots.listenerCount(slotName), 1)
  assert.ok(env.timerCount() >= 1)

  env.disposeInjections()
  assert.equal(env.slots.listenerCount(slotName), 0, '清理后不得遗留 slot 监听')
  assert.equal(env.timerCount(), 0, '清理后不得遗留定时器')
  assert.equal(env.slots.entriesOfSlot(slotName).filter((e) => e.options.id === 'local-gpu-unload-ks').length, 0)
})

test('导出可复用的幂等头部按钮挂载函数', () => {
  const { exports } = loadClient()
  assert.equal(typeof exports.mountVramReleaseButton, 'function')
})

test('头部按钮与同槽位的相邻按钮用同一套胶囊样式（类名驱动，不内联覆盖）', () => {
  const { registered } = loadClient()
  const header = registered.find((r) => r.meta.id === 'local-gpu-unload-ks')
  const node = header.component({})

  assert.equal(node.props.className, 'dll-header-btn')
  assert.equal(node.props.style, undefined, '几何与配色交给类名，内联样式会盖掉折叠/悬停态')
  assert.equal(node.children.join(''), '释放显存')

  // 「子智能体」「文件夹」两个邻居按钮（dsh-child-control / dsh-multi-workspace）
  // 的胶囊 recipe：28 高、0 10 内距、999 圆角、border-l2 描边、label-secondary 字色。
  const source = fs.readFileSync(CLIENT_PATH, 'utf8')
  for (const token of [
    'height:28px',
    'padding:0 10px',
    'border-radius:999px',
    '--dsw-alias-border-l2',
    '--dsw-alias-label-secondary',
    '--dsw-alias-interactive-bg-hover',
    'opacity:.5'
  ]) {
    assert.ok(source.includes(token), '缺少与相邻按钮一致的样式声明：' + token)
  }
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

test('DS Bot 紧凑样式只作用于带 Bot 控件的 [data-bt-composer]，不泄漏到常规输入框', () => {
  const { styles } = loadClient({ withDocument: true })
  const composerStyle = styles.find((el) => el.id === 'dsh-local-llm-composer-css')
  assert.ok(composerStyle, '必须挂载 DS Bot 输入框适配样式')
  const css = composerStyle.textContent
  assert.match(css, /order:-1/, 'DS Bot 模式下开关要排到语音控件左侧')
  assert.match(css, /width:28px!important;height:28px!important/, 'DS Bot 模式下改成 28px 圆形按钮')
  assert.match(css, /\.dll-toggle-label\{display:none!important\}/, 'DS Bot 模式下隐藏文字标签')
  assert.match(css, /\.dll-toggle-knob\{display:none!important\}/, 'DS Bot 模式下隐藏原滑动滑块')
  const rules = css.split('}').map((part) => part.trim()).filter(Boolean)
  for (const rule of rules) {
    const selectorText = rule.split('{')[0].trim()
    assert.ok(selectorText.length > 0, '规则必须带选择器')
    assert.match(
      selectorText,
      /^\[data-bt-composer\]:has\(\.bt-plus,\.bt-voice,\.bt-mic\)/,
      'DS Bot 样式必须限定在带 Bot 控件的 [data-bt-composer] 下：' + selectorText
    )
  }
})

test('DS Bot 适配标记齐全，常规模式仍保留文字与滑动开关', () => {
  const { registered } = loadClient()
  const toggle = registered.find((r) => r.meta.id === 'local-llm-switch')
  const node = toggle.component({})
  const nodes = []
  const visit = (current) => {
    if (!current || typeof current !== 'object') return
    if (Array.isArray(current)) return current.forEach(visit)
    nodes.push(current)
    if (current.children) visit(current.children)
  }
  visit(node)
  const byClass = (className) => nodes.find((item) => item.props && item.props.className === className)
  const root = byClass('dll-toggle')
  const label = byClass('dll-toggle-label')
  const button = byClass('dll-toggle-button')
  const icon = byClass('dll-toggle-icon')
  const knob = byClass('dll-toggle-knob')
  assert.ok(root && label && button && icon && knob)
  assert.equal(root.props['data-state'], 'stopped')
  assert.equal(root.props.style.marginRight, 8, '常规模式保留原外边距')
  assert.equal(icon.props.style.display, 'none', '常规模式下隐藏 DS Bot 图标')
  assert.equal(button.props.style.width, 36, '常规模式保留原滑动开关宽度')
  assert.equal(button.props.style.height, 20, '常规模式保留原滑动开关高度')
  assert.equal(button.props.role, 'switch')
  assert.match(button.props['aria-label'], /本地模型服务开关/)
  assert.equal(JSON.stringify(label.children), JSON.stringify(['本地模型未启动']))
})

test('设置页渲染「模型候选列表」卡片与安装状态', async () => {
  const { registered } = loadClient()
  const section = registered.find((r) => r.meta.name === 'settings.section')

  const statePayload = {
    ok: true,
    server: { status: 'stopped', modelId: null },
    gpu: { available: false, error: 'test' },
    config: {
      brokerPort: 18923,
      models: [
        { id: 'spark-4b-q5km', name: 'Spark Q5_K_M', installed: true, ctx: 196608, parallel: 2, vramMb: 7800 },
        { id: 'spark-4b-iq4xs', name: 'Spark IQ4_XS', installed: false, ctx: 196608, parallel: 2, vramMb: 7300 }
      ],
      context: { budgets: { 'spark-4b-q5km': 8192 } }
    },
    candidates: [
      {
        id: 'spark-1.7b-q4km-16g-1m',
        name: 'Spark 1.7B Q4_K_M · 16G 1M',
        tier: '16G',
        quant: 'Q4_K_M',
        ctxLabel: '1M',
        ctx: 1048576,
        parallel: 2,
        installed: false,
        note: '最省显存',
        installPrompt: '请安装 Spark 1.7B'
      },
      {
        id: 'spark-4b-q5km-16g-0.5m',
        name: 'Spark 4B Q5_K_M · 16G 0.5M',
        tier: '16G',
        quant: 'Q5_K_M',
        ctxLabel: '0.5M',
        ctx: 524288,
        parallel: 2,
        installed: true,
        note: '质量优先',
        installPrompt: '请安装 Spark 4B'
      }
    ],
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
    useRef: (initial) => ({ current: initial }),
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
  assert.match(text, /本地推理服务/)
  assert.match(text, /API 复核/)
  assert.match(text, /已选模型/)
  assert.match(text, /模型候选列表/)
  // 候选按固定档位渲染：一条未安装、一条已安装
  assert.match(text, /Spark 1\.7B Q4_K_M · 16G 1M/)
  assert.match(text, /Spark 4B Q5_K_M · 16G 0\.5M/)
  assert.match(text, /每槽 512k/)
  assert.match(text, /已安装/)
  assert.match(text, /安装/)
  // 点安装后不再额外渲染“已开始下载…”这一行（进度和失败信息都在候选行内）
  assert.doesNotMatch(text, /已开始下载/)
  assert.doesNotMatch(text, /GB 可占用/)
  assert.doesNotMatch(text, /显存预算与上下文/)
  // 下载卡片：字节数必须换算成 MB（1048576 B -> 1.0 MB）
  assert.match(text, /模型下载（由助手发起）/)
  assert.match(text, /1 MB \/ 2 MB/)
})

function collectNodes(node, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, out)
    return out
  }
  out.push(node)
  if (node.children) collectNodes(node.children, out)
  return out
}

test('共享显存总线：注册 local-llm 处理器，release 会调用 /unload', async () => {
  const env = loadClient({
    fetch: () => Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) })
  })
  const bus = env.win.__DSH_VRAM_RELEASE__
  assert.equal(bus.version, 1)
  assert.equal(typeof bus.handlers['local-llm'], 'function')

  const agg = await bus.release()
  assert.equal(agg.ok, true)
  assert.equal(agg.results.length, 1)
  assert.equal(agg.results[0].id, 'local-llm')
  assert.equal(env.fetchCalls.length, 1)
  assert.match(env.fetchCalls[0].url, /\/unload$/)
  assert.equal(env.fetchCalls[0].method, 'POST')

  env.disposeEffects()
  assert.equal(bus.handlers['local-llm'], undefined, '清理后必须注销总线处理器')
})

test('共享显存总线：/unload 失败时返回 ok=false 与原因', async () => {
  const env = loadClient({
    fetch: () => Promise.resolve({
      ok: false,
      status: 500,
      text: async () => JSON.stringify({ error: { message: 'boom' } })
    })
  })
  const agg = await env.win.__DSH_VRAM_RELEASE__.release()
  assert.equal(agg.ok, false)
  assert.equal(agg.results[0].id, 'local-llm')
  assert.equal(agg.results[0].ok, false)
  assert.match(agg.results[0].error || agg.results[0].message, /boom/)
})

test('头部按钮点击时优先通过共享总线释放（会连同生图/视频模型一起释放）', async () => {
  const calls = []
  const bus = {
    version: 1,
    handlers: {
      'vision-generation': async () => {
        calls.push('vision-generation')
        return { ok: true, message: '已释放显存：模拟引擎' }
      }
    },
    register() {
      return () => {}
    },
    release: async () => {
      calls.push('release')
      return {
        ok: true,
        results: [
          { id: 'local-llm', ok: true, message: '已卸载本地语言模型' },
          { id: 'vision-generation', ok: true, message: '已释放显存：模拟引擎' }
        ]
      }
    }
  }
  const env = loadClient({ window: { __DSH_VRAM_RELEASE__: bus } })
  const header = env.registered.find((r) => r.meta.id === 'local-gpu-unload-ks')
  const button = collectNodes(header.component({})).find(
    (node) => node.props && node.props.className === 'dll-header-btn'
  )
  assert.equal(typeof button.props.onClick, 'function')
  button.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.ok(calls.includes('release'), '点击头部按钮必须走共享总线')
  assert.equal(env.fetchCalls.length, 0, '共享总线可用时不得再直接请求自己的 /unload')
})
