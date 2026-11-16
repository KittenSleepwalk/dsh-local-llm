/**
 * Web 客户端半：设置页「本地模型 (local)」分区 + 会话头部快捷卸载按钮。
 *
 * 只做展示与两个动作（立即卸载 / 立即加载），全部走宿主 HTTP：
 *   GET  /dsh-local-llm/api/state
 *   POST /dsh-local-llm/api/unload
 *   POST /dsh-local-llm/api/load
 *
 * 这里不调用 LLM、不做显存判断 —— 判定全部在宿主侧用规则完成。
 */
window.__ModuleLoader__.load({
  id: '@kittensleepwalk/dsh-local-llm',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    var React = require('react')
    var h = React.createElement
    var useState = React.useState
    var useEffect = React.useEffect
    var useCallback = React.useCallback

    var API = '/dsh-local-llm/api'

    function fmtMb(mb) {
      if (!mb && mb !== 0) return '—'
      if (mb >= 1024) return (mb / 1024).toFixed(1) + ' GB'
      return Math.round(mb) + ' MB'
    }

    function fmtSec(ms) {
      if (!ms) return '—'
      var s = Math.round(ms / 1000)
      if (s < 60) return s + ' 秒'
      return Math.round(s / 60) + ' 分钟'
    }

    function fetchJson(url, options) {
      return fetch(url, Object.assign({ headers: { Accept: 'application/json' } }, options || {})).then(function (res) {
        return res.text().then(function (text) {
          var body = null
          try {
            body = text ? JSON.parse(text) : {}
          } catch (err) {
            // 旧版插件没有这个路由时返回纯文本 "not found"，别把 JSON 解析错抛给用户
            var hint =
              res.status === 404
                ? '插件接口不可用：当前运行的插件可能还是旧版本，重启 DSH 后生效'
                : '接口返回了非 JSON 内容（HTTP ' + res.status + '）'
            body = { error: { message: hint + (text ? '：' + text.slice(0, 120) : '') } }
          }
          return { ok: res.ok, status: res.status, body: body }
        })
      })
    }

    function Badge(props) {
      return h(
        'span',
        {
          style: {
            display: 'inline-block',
            padding: '1px 8px',
            borderRadius: 999,
            fontSize: 11,
            fontWeight: 600,
            color: props.color || '#4b5563',
            background: props.bg || 'rgba(120,130,150,0.14)'
          }
        },
        props.children
      )
    }

    function Row(props) {
      return h(
        'div',
        { style: { display: 'flex', justifyContent: 'space-between', gap: 12, padding: '3px 0', fontSize: 13 } },
        h('span', { style: { color: 'var(--dsh-text-secondary, #6b7280)' } }, props.label),
        h('span', { style: { color: 'var(--dsh-text-primary, #111827)', textAlign: 'right' } }, props.value)
      )
    }

    function Button(props) {
      return h(
        'button',
        {
          type: 'button',
          disabled: props.disabled,
          onClick: props.onClick,
          style: {
            padding: '5px 14px',
            borderRadius: 8,
            border: '1px solid ' + (props.danger ? 'rgba(220,38,38,0.35)' : 'rgba(120,130,150,0.35)'),
            background: props.danger ? 'rgba(220,38,38,0.08)' : 'transparent',
            color: props.danger ? '#dc2626' : 'var(--dsh-text-primary, #111827)',
            cursor: props.disabled ? 'not-allowed' : 'pointer',
            opacity: props.disabled ? 0.5 : 1,
            fontSize: 13
          }
        },
        props.children
      )
    }


    /**
     * API 复核设置：开关 + 复核模型选择。
     * 只列远端模型（local 不出现），每次打开都重新拉一次列表——模型列表会变。
     */
    function ReviewCard() {
      var [models, setModels] = useState([])
      var [draft, setDraft] = useState({ auto: false, provider: '', model: '' })
      var [saved, setSaved] = useState({ auto: false, provider: '', model: '' })
      var [busy, setBusy] = useState('')
      var [msg, setMsg] = useState('')
      var [error, setError] = useState('')

      var load = useCallback(function () {
        return Promise.all([fetchJson(API + '/review/models'), fetchJson(API + '/state')])
          .then(function (results) {
            var list = (results[0].body && results[0].body.models) || []
            setModels(list)
            var review = (results[1].body && results[1].body.config && results[1].body.config.review) || {}
            var current = {
              auto: !!review.auto,
              provider: review.provider || '',
              model: review.model || ''
            }
            setSaved(current)
            setDraft(current)
            setError('')
          })
          .catch(function (err) {
            setError(String((err && err.message) || err))
          })
      }, [])

      useEffect(function () {
        load()
      }, [load])

      var save = function () {
        setBusy('save')
        setMsg('')
        setError('')
        fetchJson(API + '/review/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(draft)
        })
          .then(function (res) {
            if (!res.ok) throw new Error((res.body && res.body.error) || 'HTTP ' + res.status)
            setSaved(draft)
            setMsg(draft.provider && draft.model ? '已保存：' + draft.provider + ' / ' + draft.model : '已保存：未选择复核模型（只保留手动复核）')
            return load()
          })
          .catch(function (err) {
            setError(String((err && err.message) || err))
          })
          .finally(function () {
            setBusy('')
          })
      }

      var providers = []
      models.forEach(function (item) {
        if (providers.indexOf(item.provider) < 0) providers.push(item.provider)
      })
      var providerModels = models.filter(function (item) {
        return item.provider === draft.provider
      })
      var selected = draft.provider + '/' + draft.model
      var savedText = saved.provider && saved.model ? saved.provider + ' / ' + saved.model : '未选择'

      return h(
        'div',
        { style: card },
        h('div', { style: { fontWeight: 600, marginBottom: 4 } }, 'API 复核（可选）'),
        h(
          'div',
          { style: { color: 'var(--dsh-text-secondary, #6b7280)', marginBottom: 10, lineHeight: 1.6 } },
          '打开后，本地模型每答完一条就自动把「问题 + 整段回答」发给远端大模型审校，返回问题清单与修正版答案。',
          '关掉时也可以点回答下方的「复核」按钮，按需送审一次。local 模型不会出现在这里（自己复核自己没有意义）。'
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 } },
          h('input', {
            type: 'checkbox',
            checked: !!draft.auto,
            onChange: function (event) {
              setDraft(Object.assign({}, draft, { auto: !!event.target.checked }))
            }
          }),
          h('span', { style: { fontSize: 13 } }, '本地模型答完自动送 API 复核'),
          h(
            'span',
            { style: { fontSize: 11, color: 'var(--dsh-text-secondary, #6b7280)' } },
            draft.auto ? '（每条回答会多等一次远端调用）' : '（只在点按钮时送审）'
          )
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h(
            'select',
            {
              value: draft.provider,
              onChange: function (event) {
                var provider = event.target.value
                var first = models.filter(function (item) { return item.provider === provider })[0]
                setDraft(Object.assign({}, draft, { provider: provider, model: first ? first.id : '' }))
              },
              style: selectStyle
            },
            h('option', { value: '' }, '选择 provider'),
            providers.map(function (provider) {
              return h('option', { key: provider, value: provider }, provider)
            })
          ),
          h(
            'select',
            {
              value: draft.model,
              onChange: function (event) {
                setDraft(Object.assign({}, draft, { model: event.target.value }))
              },
              style: selectStyle
            },
            h('option', { value: '' }, '选择模型'),
            providerModels.map(function (item) {
              return h('option', { key: item.id, value: item.id }, item.name || item.id)
            })
          ),
          h(Button, { disabled: !!busy, onClick: save }, busy ? '保存中…' : '保存'),
          h(
            Button,
            {
              onClick: function () {
                setDraft(saved)
                load()
              }
            },
            '重新拉模型列表'
          )
        ),
        h(
          'div',
          { style: { fontSize: 11, color: 'var(--dsh-text-secondary, #6b7280)', marginTop: 8, lineHeight: 1.7 } },
          '当前生效：' + savedText + '；自动复核：' + (saved.auto ? '开' : '关'),
          '。选择只列出远端 provider 的模型；本地 local 永远不在列表里。'
        ),
        msg ? h('div', { style: { fontSize: 12, color: '#047857', marginTop: 6 } }, msg) : null,
        error ? h('div', { style: { fontSize: 12, color: '#dc2626', marginTop: 6 } }, error) : null,
        h('div', { style: { fontSize: 11, color: 'var(--dsh-text-secondary, #6b7280)', marginTop: 6 } }, '已选模型：' + (selected === '/' ? '无' : selected))
      )
    }

    var selectStyle = {
      padding: '5px 8px',
      borderRadius: 8,
      border: '1px solid rgba(120,130,150,0.35)',
      background: 'transparent',
      color: 'var(--dsh-text-primary, #111827)',
      fontSize: 13,
      maxWidth: 260
    }

    // 模块级样式：Section 与 ReviewCard 共用（放在函数外，避免子组件拿不到）
    var card = {
      border: '1px solid rgba(120,130,150,0.22)',
      borderRadius: 12,
      padding: '14px 16px',
      marginBottom: 12,
      background: 'var(--dsh-surface-raised, rgba(120,130,150,0.04))'
    }

    function Section() {
      var [state, setState] = useState(null)
      var [error, setError] = useState('')
      var [busy, setBusy] = useState('')
      var [note, setNote] = useState('')
      // 预算按模型分开：{modelId: '8'}，空字符串 = 自动
      var [drafts, setDrafts] = useState({})
      var [plans, setPlans] = useState({})
      var [planNotes, setPlanNotes] = useState({})
      var [planWarnings, setPlanWarnings] = useState({})
      var [planBusy, setPlanBusy] = useState('')

      var refresh = useCallback(function () {
        return fetchJson(API + '/state')
          .then(function (res) {
            if (!res.ok) throw new Error(res.body && res.body.error ? String(res.body.error) : 'HTTP ' + res.status)
            setState(res.body)
            setError('')
          })
          .catch(function (err) {
            setError(String((err && err.message) || err))
          })
      }, [])

      useEffect(
        function () {
          var alive = true
          var tick = function () {
            if (alive) refresh()
          }
          tick()
          var timer = setInterval(tick, 4000)
          return function () {
            alive = false
            clearInterval(timer)
          }
        },
        [refresh]
      )

      var act = function (kind) {
        setBusy(kind)
        setNote('')
        fetchJson(API + '/' + kind, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
          .then(function (res) {
            if (!res.ok) throw new Error((res.body && (res.body.error && res.body.error.message || res.body.error)) || 'HTTP ' + res.status)
            setNote(kind === 'unload' ? '已卸载，显存已释放。' : '已加载。')
            return refresh()
          })
          .catch(function (err) {
            setNote('失败：' + String((err && err.message) || err))
          })
          .finally(function () {
            setBusy('')
          })
      }

      var status = (state && state.server) || {}
      var gpu = (state && state.gpu) || {}
      var cfg = (state && state.config) || {}
      var decision = (state && state.decision) || null
      var downloads = (state && state.downloads) || []
      var loaded = !!status.modelId

      // 首次拿到状态时，把每个模型已保存的预算分别填进各自的输入框（0 = 自动，留空）
      useEffect(
        function () {
          if (!state) return
          var saved = (state.config && state.config.context && state.config.context.budgets) || {}
          var list = (state.config && state.config.models) || []
          setDrafts(function (prev) {
            var next = Object.assign({}, prev || {})
            list.forEach(function (model) {
              var mb = Number(saved[model.id]) || 0
              if (!next[model.id]) next[model.id] = mb > 0 ? String(Math.round((mb / 1024) * 10) / 10) : ''
            })
            return next
          })
        },
        [state]
      )

      var models = (cfg.models || []).filter(function (model) {
        return model && model.id
      })

      var patchMap = function (setter, id, value) {
        setter(function (prev) {
          var next = Object.assign({}, prev || {})
          next[id] = value
          return next
        })
      }

      var computePlan = function (modelId) {
        var mb = Math.round(Number(drafts[modelId]) * 1024)
        if (!mb || mb <= 0) {
          patchMap(setPlans, modelId, null)
          patchMap(setPlanNotes, modelId, '')
          return
        }
        setPlanBusy(modelId + ':plan')
        patchMap(setPlanNotes, modelId, '')
        patchMap(setPlanWarnings, modelId, '')
        fetchJson(API + '/plan?budgetMb=' + mb + '&modelId=' + encodeURIComponent(modelId))
          .then(function (res) {
            var body = res.body || {}
            if (!res.ok) {
              throw new Error(
                (body.error && (body.error.message || body.error)) ||
                  (body.plan && body.plan.message) ||
                  'HTTP ' + res.status
              )
            }
            patchMap(setPlans, modelId, body.plan || null)
            patchMap(
              setPlanNotes,
              modelId,
              String(body.plan && body.plan.ok ? body.hint || '' : (body.plan && body.plan.message) || '')
            )
            patchMap(setPlanWarnings, modelId, String(body.warning || ''))
          })
          .catch(function (err) {
            patchMap(setPlans, modelId, null)
            patchMap(setPlanNotes, modelId, '计算失败：' + String((err && err.message) || err))
          })
          .finally(function () {
            setPlanBusy('')
          })
      }

      var applyBudget = function (modelId) {
        var mb = Math.round(Number(drafts[modelId]) * 1024)
        if (isNaN(mb) || mb < 0) return
        setPlanBusy(modelId + ':apply')
        patchMap(setPlanWarnings, modelId, '')
        patchMap(setPlanNotes, modelId, '正在按新预算重载这个模型（几秒到二十秒）…')
        fetchJson(API + '/apply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ budgetMb: mb, modelId: modelId })
        })
          .then(function (res) {
            var body = res.body || {}
            if (!res.ok) throw new Error((body.error && (body.error.message || body.error)) || 'HTTP ' + res.status)
            patchMap(setPlans, modelId, body.plan || null)
            patchMap(
              setPlanNotes,
              modelId,
              body.applied === false
                ? String(body.note || '预算已保存，等下次用到这个模型时生效')
                : '已应用：' +
                    (body.plan
                      ? '每槽 ' + body.plan.ctxSlot + ' token，预计 ' + fmtMb(body.plan.totalMb)
                      : '该模型改为自动预算')
            )
            return refresh()
          })
          .catch(function (err) {
            patchMap(setPlanNotes, modelId, '应用失败：' + String((err && err.message) || err))
          })
          .finally(function () {
            setPlanBusy('')
          })
      }

      return h(
        'div',
        { style: { maxWidth: 760, fontSize: 13 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 } },
          h('div', { style: { fontSize: 16, fontWeight: 650 } }, '本地模型 (local)'),
          h(Badge, { color: loaded ? '#047857' : '#6b7280', bg: loaded ? 'rgba(16,185,129,0.12)' : undefined }, loaded ? '已加载' : '未加载'),
          status.status === 'loading' ? h(Badge, { color: '#b45309', bg: 'rgba(245,158,11,0.14)' }, '加载中') : null,
          state && state.drawing ? h(Badge, { color: '#7c3aed', bg: 'rgba(139,92,246,0.14)' }, '绘画让路中') : null
        ),
        h(
          'div',
          { style: { color: 'var(--dsh-text-secondary, #6b7280)', marginBottom: 12, lineHeight: 1.6 } },
          'provider ',
          h('code', null, 'local'),
          '，由本机 llama.cpp 提供，不联网。broker 端口 ',
          String(cfg.brokerPort || '—'),
          '；显存不足时按规则自动降级到兜底模型，空闲自动卸载，绘画时主动让路。'
        ),

        h(
          'div',
          { style: card },
          h('div', { style: { fontWeight: 600, marginBottom: 8 } }, '运行状态'),
          h(Row, { label: '当前模型', value: loaded ? status.modelId : '未加载（下次发消息自动加载）' }),
          h(Row, { label: '进程', value: status.pid ? 'PID ' + status.pid : '—' }),
          h(Row, { label: '上次加载耗时', value: status.loadMs ? fmtSec(status.loadMs) : '—' }),
          h(Row, { label: '空闲自动卸载', value: state && state.idleMs ? fmtSec(state.idleMs) + '后' : '—' }),
          h(Row, { label: '并发槽位', value: (state ? state.active : 0) + ' 活动 / ' + (state ? state.queued : 0) + ' 排队（单模型并行）' }),
          h(Row, {
            label: '本次上下文',
            value: state && state.budget && state.budget.ctxSlot
              ? state.budget.ctxSlot + ' / 槽（总 ' + state.budget.ctxTotal + '）'
              : '未加载'
          }),
          error ? h('div', { style: { color: '#dc2626', marginTop: 8 } }, '读取状态失败：' + error) : null,
          h(
            'div',
            { style: { display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' } },
            h(Button, { danger: true, disabled: !loaded || busy === 'unload', onClick: function () { act('unload') } }, busy === 'unload' ? '卸载中…' : '立即卸载（释放显存）'),
            h(Button, { disabled: loaded || busy === 'load', onClick: function () { act('load') } }, busy === 'load' ? '加载中…' : '立即加载'),
            h(Button, { onClick: function () { refresh() } }, '刷新')
          ),
          note ? h('div', { style: { marginTop: 8, color: note.indexOf('失败') === 0 ? '#dc2626' : '#047857' } }, note) : null
        ),

        h(
          'div',
          { style: card },
          h('div', { style: { fontWeight: 600, marginBottom: 4 } }, '显存预算与上下文（每个模型各自一份）'),
          h(
            'div',
            { style: { color: 'var(--dsh-text-secondary, #6b7280)', marginBottom: 10, lineHeight: 1.6 } },
            '每个 local 模型权重大小不同，同一个 GB 数换来的上下文长度也不同，所以按模型分别填。',
            '上下文长度由 llama.cpp 的显存估算器反推（权重 + KV + 计算缓冲），不会再出现「随便一个问题就超上下文」。',
            '留空或 0 = 这个模型自动（用当前可回收的显存）。'
          ),
          models.length === 0
            ? h('div', { style: { color: '#b45309' } }, '还没有配置模型')
            : models.map(function (model) {
                var id = model.id
                var plan = plans[id]
                var note = planNotes[id] || ''
                var warning = planWarnings[id] || ''
                var busyPlan = planBusy === id + ':plan'
                var busyApply = planBusy === id + ':apply'
                var savedMb = (cfg.context && cfg.context.budgets && Number(cfg.context.budgets[id])) || 0
                return h(
                  'div',
                  {
                    key: id,
                    style: {
                      borderTop: '1px solid rgba(120,130,150,0.18)',
                      paddingTop: 12,
                      marginTop: 12
                    }
                  },
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 } },
                    h('div', { style: { fontWeight: 600 } }, model.name || id),
                    model.role === 'fallback'
                      ? h(Badge, { color: '#7c3aed', bg: 'rgba(139,92,246,0.14)' }, '兜底')
                      : null,
                    h('code', { style: { fontSize: 11, color: 'var(--dsh-text-secondary, #6b7280)' } }, id),
                    h(
                      'span',
                      { style: { fontSize: 11, color: 'var(--dsh-text-secondary, #6b7280)' } },
                      '约 ' + fmtMb(model.vramMb) + ' 显存 · ctx ' + model.ctx + ' · 并行 ' + model.parallel
                    ),
                    savedMb > 0
                      ? h('span', { style: { fontSize: 11, color: '#047857' } }, '已保存 ' + fmtMb(savedMb))
                      : h('span', { style: { fontSize: 11, color: 'var(--dsh-text-secondary, #6b7280)' } }, '当前自动')
                  ),
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                    h('input', {
                      type: 'number',
                      min: 0,
                      step: 0.5,
                      value: drafts[id] || '',
                      placeholder: '自动',
                      onChange: function (event) {
                        var value = event.target.value
                        patchMap(setDrafts, id, value)
                        patchMap(setPlans, id, null)
                        patchMap(setPlanNotes, id, '')
                      },
                      onKeyDown: function (event) {
                        if (event.key === 'Enter') computePlan(id)
                      },
                      style: {
                        width: 110,
                        padding: '5px 8px',
                        borderRadius: 8,
                        border: '1px solid rgba(120,130,150,0.35)',
                        background: 'transparent',
                        color: 'var(--dsh-text-primary, #111827)',
                        fontSize: 13
                      }
                    }),
                    h('span', { style: { fontSize: 13 } }, 'GB 可占用'),
                    h(
                      Button,
                      { disabled: busyPlan, onClick: function () { computePlan(id) } },
                      busyPlan ? '计算中…' : '计算上下文'
                    ),
                    h(
                      Button,
                      { disabled: busyApply, onClick: function () { applyBudget(id) } },
                      busyApply ? '重载中…' : '应用并重载'
                    )
                  ),
                  plan && plan.ok
                    ? h(
                        'div',
                        { style: { marginTop: 10 } },
                        h(Row, {
                          label: '总上下文 / 每槽',
                          value: plan.ctxTotal + ' / ' + plan.ctxSlot + ' token'
                        }),
                        h(Row, {
                          label: '预计占用',
                          value:
                            fmtMb(plan.totalMb) +
                            '（预算 ' + fmtMb(plan.budgetMb) + '，剩余 ' + fmtMb(plan.spareMb) + '）'
                        }),
                        h(Row, {
                          label: '其中',
                          value:
                            '权重 ' +
                            fmtMb(plan.modelMb) +
                            ' + KV ' +
                            fmtMb(plan.kvMb) +
                            ' + 计算 ' +
                            fmtMb(plan.computeMb)
                        })
                      )
                    : null,
                  plan && !plan.ok
                    ? h('div', { style: { marginTop: 8, color: '#b45309' } }, String(plan.message || '这个预算放不下'))
                    : null,
                  warning ? h('div', { style: { marginTop: 8, color: '#b45309' } }, '⚠ ' + warning) : null,
                  note
                    ? h('div', { style: { marginTop: 8, color: note.indexOf('失败') >= 0 ? '#dc2626' : '#047857' } }, note)
                    : null
                )
              }),
          h(
            'div',
            { style: { marginTop: 10, fontSize: 11, color: 'var(--dsh-text-secondary, #6b7280)' } },
            '估算来自 llama-fit-params.exe（读 GGUF 元数据 + 本机显卡），不调用大模型；改完预算会立即卸载并按新上下文重载，没在显存里的模型只保存、下次用到时生效。'
          )
        ),


        h(
          'div',
          { style: card },
          h('div', { style: { fontWeight: 600, marginBottom: 8 } }, '显卡'),
          gpu.available
            ? h('div', null,
                h(Row, { label: '显存', value: fmtMb(gpu.usedMb) + ' / ' + fmtMb(gpu.totalMb) + '（空闲 ' + fmtMb(gpu.freeMb) + '）' }),
                h(Row, { label: '利用率', value: String(gpu.util) + '%' }),
                gpu.topProcesses && gpu.topProcesses.length
                  ? h(Row, { label: '占用进程', value: gpu.topProcesses.map(function (p) { return p.label }).join('、') })
                  : null
              )
            : h('div', { style: { color: '#dc2626' } }, '读不到显卡信息：' + String(gpu.error || '未知原因')),
          decision
            ? h(
                'div',
                { style: { marginTop: 8, fontSize: 12, color: 'var(--dsh-text-secondary, #6b7280)' } },
                '最近判定：',
                decision.error
                  ? '不加载（' + String(decision.error.message || decision.error) + '）'
                  : (decision.fallback ? '降级到兜底模型 ' : '使用 ') + String(decision.modelId || '')
              )
            : null
        ),

        downloads.length
          ? h(
              'div',
              { style: card },
              h('div', { style: { fontWeight: 600, marginBottom: 8 } }, '模型下载（由助手发起）'),
              downloads.map(function (task) {
                var percent = task.percent == null ? 0 : task.percent
                return h(
                  'div',
                  { key: task.taskId, style: { padding: '8px 0', borderTop: '1px solid rgba(120,130,150,0.14)' } },
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                    h('span', { style: { fontWeight: 600 } }, task.id),
                    h(Badge, null, task.state),
                    h('span', { style: { fontSize: 11, color: 'var(--dsh-text-secondary, #6b7280)' } }, fmtMb(task.receivedBytes / 1048576) + (task.totalBytes ? ' / ' + fmtMb(task.totalBytes / 1048576) : '')),
                    task.error ? h('span', { style: { fontSize: 11, color: '#dc2626' } }, task.error) : null
                  ),
                  h(
                    'div',
                    { style: { height: 6, background: 'rgba(120,130,150,0.18)', borderRadius: 3, marginTop: 6, overflow: 'hidden' } },
                    h('div', { style: { height: '100%', width: percent + '%', background: task.state === 'done' ? '#10b981' : '#0ea5e9' } })
                  )
                )
              }),
              h(
                'div',
                { style: { fontSize: 11, color: 'var(--dsh-text-secondary, #6b7280)', marginTop: 6 } },
                '下载由助手通过 local_llm_register_model 发起（支持 hf-mirror 链接与断点续传），设置页不提供注册输入框。'
              )
            )
          : null,

        h(ReviewCard),

        h(
          'div',
          { style: { fontSize: 11, color: 'var(--dsh-text-secondary, #6b7280)', lineHeight: 1.7 } },
          '说明：模型越大，空闲保留时间越长（小模型快速上下装，大模型留更久保证连续任务）。检测到本地绘画任务时，若显存不够 ComfyUI 使用会先卸载语言模型，画完立刻装回；仅调用远程绘图时不卸载。所有判断均由固定规则完成（nvidia-smi + 阈值），不经过大模型。'
        )
      )
    }

    function HeaderAction() {
      var [busy, setBusy] = useState(false)
      var [msg, setMsg] = useState('')
      var unload = function () {
        setBusy(true)
        setMsg('')
        fetchJson(API + '/unload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
          .then(function (res) {
            setMsg(res.ok ? '已卸载' : '未卸载')
          })
          .catch(function () {
            setMsg('失败')
          })
          .finally(function () {
            setBusy(false)
            setTimeout(function () { setMsg('') }, 2500)
          })
      }
      return h(
        'button',
        {
          type: 'button',
          title: '立即卸载本地语言模型，释放显存',
          disabled: busy,
          onClick: unload,
          style: {
            padding: '3px 10px',
            borderRadius: 8,
            border: '1px solid rgba(120,130,150,0.35)',
            background: 'transparent',
            cursor: busy ? 'not-allowed' : 'pointer',
            fontSize: 12
          }
        },
        msg || (busy ? '卸载中…' : '释放显存')
      )
    }


    /**
     * 回答下方的「复核」按钮：把这条回答发给远端大模型审校。
     * 槽位 `conversation.chat.assistant-actions` 的节点会渲染在「在新对话中分支」左侧，
     * 这里用 CSS order=1 把它排到 branch 之后（即用户要求的「在分支图标右侧」）。
     */
    function ReviewAction(props) {
      var [busy, setBusy] = useState(false)
      var [result, setResult] = useState(null)
      var [error, setError] = useState('')

      var run = function () {
        if (busy) return
        setBusy(true)
        setError('')
        setResult(null)
        fetchJson(API + '/review', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: props.sessionId, messageId: props.messageId })
        })
          .then(function (res) {
            if (!res.ok) {
              var body = res.body || {}
              throw new Error(body.message || body.error || 'HTTP ' + res.status)
            }
            setResult((res.body && res.body.result) || null)
          })
          .catch(function (err) {
            setError(String((err && err.message) || err))
          })
          .finally(function () {
            setBusy(false)
          })
      }

      var overlay = null
      if (result || error) {
        var verdict = result ? result.label || result.verdict : '复核失败'
        var lines = []
        if (result) {
          lines.push('结论：' + verdict + '（' + result.provider + '/' + result.model + '，' + result.ms + 'ms）')
          if (result.issues && result.issues.length) {
            lines.push('')
            lines.push('问题：')
            result.issues.forEach(function (issue) {
              lines.push('- ' + issue)
            })
          }
          if (result.corrected) {
            lines.push('')
            lines.push('修正后：')
            lines.push(result.corrected)
          }
          if (!result.issues || !result.issues.length) {
            if (!result.corrected) lines.push('')
            if (!result.corrected) lines.push('没有发现需要修改的地方。')
          }
        } else {
          lines.push(error)
        }
        overlay = h(
          'div',
          {
            onClick: function () { setResult(null); setError('') },
            style: {
              position: 'fixed',
              inset: 0,
              background: 'rgba(15,23,42,0.45)',
              zIndex: 9999,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 24
            }
          },
          h(
            'div',
            {
              onClick: function (event) { event.stopPropagation() },
              style: {
                width: '100%',
                maxWidth: 720,
                maxHeight: '78vh',
                overflow: 'auto',
                background: 'var(--dsh-bg-elevated, #fff)',
                color: 'var(--dsh-text-primary, #111827)',
                borderRadius: 14,
                padding: 18,
                boxShadow: '0 24px 64px rgba(15,23,42,0.28)',
                border: '1px solid rgba(120,130,150,0.25)'
              }
            },
            h('div', { style: { fontWeight: 600, marginBottom: 10, fontSize: 15 } }, 'API 复核 · ' + verdict),
            h(
              'pre',
              {
                style: {
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  fontFamily: 'inherit',
                  fontSize: 13,
                  lineHeight: 1.7,
                  margin: 0
                }
              },
              lines.join('\n')
            ),
            h(
              'div',
              { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 14 } },
              h(Button, { onClick: function () { setResult(null); setError('') } }, '关闭')
            )
          )
        )
      }

      return h(
        'span',
        { style: { order: 1, display: 'inline-flex', alignItems: 'center' } },
        h(
          'button',
          {
            type: 'button',
            title: '把这条回答发给 API 大模型复核（不改动原回答）',
            'aria-label': 'API 复核',
            disabled: busy,
            onClick: run,
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 8px',
              marginLeft: 4,
              borderRadius: 8,
              border: '1px solid rgba(120,130,150,0.35)',
              background: 'transparent',
              color: 'var(--dsh-text-secondary, #6b7280)',
              cursor: busy ? 'wait' : 'pointer',
              fontSize: 11
            }
          },
          busy ? '复核中…' : '复核'
        ),
        overlay
      )
    }

    function apply(ctx) {
      try {
        ctx.locale.register('local-llm', {
          zh: { settings: '本地模型 (local)' },
          en: { settings: 'Local Model (local)' }
        })
      } catch (error) {
        if (typeof console !== 'undefined') console.warn('[local-llm] 注册字典失败', error)
      }

      ctx.slots.inject('settings.section', function () {
        try {
          return ctx.slots.register(
            {
              name: 'settings.section',
              id: 'dsh-local-llm',
              order: 118,
              locale: 'local-llm',
              label: function () {
                return '本地模型 (local)'
              }
            },
            Section
          )
        } catch (error) {
          if (typeof console !== 'undefined') console.warn('[local-llm] 注册设置页失败', error)
          return function () {}
        }
      })

      ctx.slots.inject('conversation.chat.assistant-actions', function () {
        try {
          return ctx.slots.register(
            {
              name: 'conversation.chat.assistant-actions',
              id: 'local-llm-review',
              order: 200,
              locale: 'local-llm',
              inject: function (sessionId) {
                return { sessionId: sessionId }
              }
            },
            ReviewAction
          )
        } catch (error) {
          if (typeof console !== 'undefined') console.warn('[local-llm] 注册复核按钮失败', error)
          return function () {}
        }
      })

      ctx.slots.inject('conversation.session.header.actions', function () {
        try {
          return ctx.slots.register(
            { name: 'conversation.session.header.actions', id: 'local-llm-unload', order: 60, locale: 'local-llm' },
            HeaderAction
          )
        } catch (error) {
          if (typeof console !== 'undefined') console.warn('[local-llm] 注册头部按钮失败', error)
          return function () {}
        }
      })
    }

    var inject = ['slots', 'locale']
    exports.apply = apply
    exports.inject = inject
    return module.exports
  }
})
