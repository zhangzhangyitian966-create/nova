/* 我的模型中心 —— 浏览器半边（手写 lazy-CJS bundle，零依赖）。 */
window.__ModuleLoader__.load({
  id: 'dsh-my-model-hub',
  factory: require => {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')
    const { createElement: h, useState, useEffect, useCallback, useMemo, useRef } = React

    const API = (() => {
      try { return new URL('api/my-model-hub', document.baseURI).pathname } catch { return '/api/my-model-hub' }
    })()

    async function api (path, options = {}) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), options.timeout ?? 15000)
      try {
        const response = await fetch(`${API}${path}`, { ...options, redirect: 'error', signal: controller.signal })
        const text = await response.text()
        let payload
        try { payload = text === '' ? {} : JSON.parse(text) } catch { payload = { error: text.slice(0, 200) } }
        if (!response.ok) throw new Error(payload?.error ?? `请求失败（HTTP ${response.status}）`)
        return payload
      } finally { clearTimeout(timer) }
    }

    const CSS = `
.mmh-wrap{display:flex;flex-direction:column;gap:16px;padding:4px 0;color:inherit}
.mmh-tabs{display:flex;gap:4px;flex-wrap:wrap;border-bottom:1px solid rgba(127,127,127,.25);padding-bottom:8px}
.mmh-tab{appearance:none;border:1px solid transparent;background:transparent;color:inherit;font:inherit;font-size:13px;padding:6px 12px;border-radius:8px;cursor:pointer;opacity:.7}
.mmh-tab:hover{opacity:1;background:rgba(127,127,127,.12)}
.mmh-tab[aria-selected="true"]{opacity:1;font-weight:600;background:rgba(127,127,127,.18);border-color:rgba(127,127,127,.25)}
.mmh-tab:focus-visible,.mmh-btn:focus-visible,.mmh-input:focus-visible{outline:2px solid rgba(80,140,255,.9);outline-offset:2px}
.mmh-panel{display:flex;flex-direction:column;gap:14px}
.mmh-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.mmh-card{border:1px solid rgba(127,127,127,.25);border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;gap:10px}
.mmh-card h3{margin:0;font-size:14px;font-weight:600}
.mmh-hint{font-size:12px;opacity:.7;line-height:1.6;margin:0}
.mmh-input{font:inherit;font-size:13px;padding:6px 10px;border-radius:8px;border:1px solid rgba(127,127,127,.35);background:transparent;color:inherit;min-width:0}
.mmh-input:disabled{opacity:.6}
.mmh-btn{appearance:none;font:inherit;font-size:13px;padding:6px 14px;border-radius:8px;border:1px solid rgba(127,127,127,.35);background:rgba(127,127,127,.12);color:inherit;cursor:pointer}
.mmh-btn:hover{background:rgba(127,127,127,.2)}
.mmh-btn-primary{background:rgba(80,140,255,.2);border-color:rgba(80,140,255,.5)}
.mmh-btn-danger{color:rgba(220,80,80,.95);border-color:rgba(220,80,80,.4)}
.mmh-btn:disabled{opacity:.5;cursor:not-allowed}
.mmh-list{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;list-style:none}
.mmh-item{display:flex;gap:10px;align-items:center;flex-wrap:wrap;border:1px solid rgba(127,127,127,.2);border-radius:8px;padding:8px 10px}
.mmh-item-main{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.mmh-item-title{font-size:13px;font-weight:500}
.mmh-item-sub{font-size:12px;opacity:.7;word-break:break-all}
.mmh-badge{font-size:11px;border:1px solid rgba(127,127,127,.35);border-radius:999px;padding:1px 8px;opacity:.8;white-space:nowrap}
.mmh-notice{font-size:12px;padding:8px 10px;border-radius:8px;background:rgba(220,150,40,.14);border:1px solid rgba(220,150,40,.35);line-height:1.6}
.mmh-notice-error{background:rgba(220,80,80,.14);border-color:rgba(220,80,80,.35)}
.mmh-notice-ok{background:rgba(60,180,120,.14);border-color:rgba(60,180,120,.35)}
.mmh-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px}
.mmh-stat{border:1px solid rgba(127,127,127,.22);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:4px}
.mmh-stat-value{font-size:20px;font-weight:600}
.mmh-stat-label{font-size:12px;opacity:.7}
.mmh-table{width:100%;border-collapse:collapse;font-size:12px}
.mmh-table th,.mmh-table td{text-align:left;padding:6px 8px;border-bottom:1px solid rgba(127,127,127,.18)}
.mmh-table th{opacity:.7;font-weight:500}
.mmh-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;word-break:break-all;white-space:pre-wrap}
.mmh-scroll{max-height:320px;overflow:auto}
.mmh-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.mmh-label{font-size:12px;opacity:.75}
@media (max-width:640px){.mmh-wrap{gap:12px}.mmh-tabs{gap:2px}.mmh-tab{padding:5px 9px;font-size:12px}}
`

    function Field ({ id, label, value, onChange, placeholder, type = 'text', disabled = false }) {
      return h('div', { className: 'mmh-field' },
        h('label', { className: 'mmh-label', htmlFor: id }, label),
        h('input', { id, className: 'mmh-input', type, value, placeholder, disabled, onChange: e => onChange?.(e.target.value) }),
      )
    }

    function Notice ({ kind, children }) {
      if (!children) return null
      const cls = kind === 'error' ? ' mmh-notice-error' : (kind === 'ok' ? ' mmh-notice-ok' : '')
      return h('div', { className: `mmh-notice${cls}`, role: kind === 'error' ? 'alert' : 'status' }, children)
    }

    function Tabs ({ tabs, active, onChange }) {
      const refs = useRef([])
      const onKeyDown = event => {
        const index = tabs.findIndex(tab => tab.id === active)
        let next = index
        if (event.key === 'ArrowRight') next = (index + 1) % tabs.length
        else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
        else if (event.key === 'Home') next = 0
        else if (event.key === 'End') next = tabs.length - 1
        else return
        event.preventDefault()
        onChange(tabs[next].id)
        refs.current[next]?.focus()
      }
      return h('div', { className: 'mmh-tabs', role: 'tablist' }, tabs.map((tab, index) => h('button', {
        key: tab.id,
        ref: node => { refs.current[index] = node },
        className: 'mmh-tab',
        role: 'tab',
        type: 'button',
        id: `mmh-tab-${tab.id}`,
        'aria-selected': active === tab.id ? 'true' : 'false',
        'aria-controls': `mmh-panel-${tab.id}`,
        tabIndex: active === tab.id ? 0 : -1,
        onClick: () => onChange(tab.id),
        onKeyDown,
      }, tab.label)))
    }

    function ModelsPage ({ summary, onRefresh }) {
      const models = summary?.models ?? []
      const free = summary?.free ?? {}
      return h('div', { className: 'mmh-panel' },
        h('div', { className: 'mmh-row' },
          h('span', { className: 'mmh-badge' }, `免费模型 ${free.count ?? 0} 个`),
          free.fetchedAt ? h('span', { className: 'mmh-badge' }, `更新于 ${new Date(free.fetchedAt).toLocaleTimeString()}`) : null,
          h('button', { className: 'mmh-btn', type: 'button', onClick: onRefresh }, '刷新清单'),
        ),
        free.warning ? h(Notice, { kind: 'error' }, free.warning) : null,
        models.length === 0
          ? h('p', { className: 'mmh-hint' }, '还没有可用的模型。点「刷新清单」试试；如果一直失败，多半是网络问题。')
          : h('ul', { className: 'mmh-list' }, models.map(model => h('li', { key: model.id, className: 'mmh-item' },
            h('div', { className: 'mmh-item-main' },
              h('span', { className: 'mmh-item-title' }, model.name),
              h('span', { className: 'mmh-item-sub' }, model.id),
            ),
            model.contextWindow ? h('span', { className: 'mmh-badge' }, `${Math.round(model.contextWindow / 1000)}K 上下文`) : null,
            model.mayTrainOnYourPrompts ? h('span', { className: 'mmh-badge' }, '提示词可能被上游记录') : null,
          ))),
        h('p', { className: 'mmh-hint' }, '在对话框的模型选择器里就能看到这些模型，名字前带「免费 ·」的就是免密钥的免费池。'),
      )
    }

    function ProvidersPage ({ settings, onSave, notify }) {
      const [draft, setDraft] = useState(null)
      const [busy, setBusy] = useState(false)
      const providers = settings?.providers ?? []
      const current = draft ?? { id: '', name: '', baseUrl: '', apiKey: '', models: [] }
      const set = patch => setDraft({ ...current, ...patch })

      const persist = async (nextProviders, message) => {
        setBusy(true)
        try {
          const next = await api('/settings', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ...settings, providers: nextProviders }),
          })
          onSave(next.settings)
          setDraft(null)
          notify(message, 'ok')
        } catch (error) { notify(error.message, 'error') } finally { setBusy(false) }
      }

      const save = () => {
        const exists = providers.some(item => item.id === current.id)
        const next = exists
          ? providers.map(item => item.id === current.id ? { ...item, ...current } : item)
          : [...providers, { ...current, id: current.id.trim().toLowerCase() }]
        return persist(next, exists ? '渠道已保存。' : '渠道已添加。')
      }

      const remove = id => persist(providers.filter(item => item.id !== id), '渠道已删除。')

      const test = async id => {
        notify('正在测试连接…')
        try {
          const result = await api(`/providers/${encodeURIComponent(id)}/test`, { method: 'POST' })
          notify(result.message, result.ok ? 'ok' : 'error')
        } catch (error) { notify(error.message, 'error') }
      }

      return h('div', { className: 'mmh-panel' },
        h('p', { className: 'mmh-hint' }, '把你自己的 API Key 和接口地址填进来，就能和免费模型一起用。密钥只保存在这台电脑上，页面不会显示原文。'),
        providers.length === 0 ? h('p', { className: 'mmh-hint' }, '还没有添加渠道。') : null,
        h('ul', { className: 'mmh-list' }, providers.map(provider => h('li', { key: provider.id, className: 'mmh-item' },
          h('div', { className: 'mmh-item-main' },
            h('span', { className: 'mmh-item-title' }, provider.name || provider.id),
            h('span', { className: 'mmh-item-sub' }, `${provider.baseUrl} · ${provider.models.length} 个模型`),
          ),
          h('span', { className: 'mmh-badge' }, provider.apiKey?.hasKey ? '密钥已保存' : '没有密钥'),
          h('button', { className: 'mmh-btn', type: 'button', disabled: busy, onClick: () => test(provider.id) }, '测试'),
          h('button', { className: 'mmh-btn', type: 'button', disabled: busy, onClick: () => setDraft({ ...provider, apiKey: '', models: [...(provider.models ?? [])] }) }, '编辑'),
          h('button', { className: 'mmh-btn mmh-btn-danger', type: 'button', disabled: busy, onClick: () => remove(provider.id) }, '删除'),
        ))),
        h('div', { className: 'mmh-card' },
          h('h3', {}, draft ? '编辑渠道' : '添加渠道'),
          h(Field, { id: 'mmh-provider-id', label: '渠道标识（小写字母、数字、-、_，例如 myapi）', value: current.id, disabled: draft !== null, onChange: value => set({ id: value }) }),
          h(Field, { id: 'mmh-provider-name', label: '显示名称（例如 我的公司 API）', value: current.name, onChange: value => set({ name: value }) }),
          h(Field, { id: 'mmh-provider-url', label: '接口地址（例如 https://api.example.com/v1）', value: current.baseUrl, placeholder: 'https://api.example.com/v1', onChange: value => set({ baseUrl: value }) }),
          h(Field, { id: 'mmh-provider-key', label: 'API Key（留空表示保持原有密钥不变）', type: 'password', value: current.apiKey ?? '', onChange: value => set({ apiKey: value }) }),
          h(Field, {
            id: 'mmh-provider-models',
            label: '模型名称（多个用英文逗号分隔，例如 gpt-4o-mini,qwen-max）',
            value: (current.models ?? []).map(model => model.id ?? model).join(','),
            onChange: value => set('models', value.split(',').map(item => item.trim()).filter(Boolean).map(item => ({ id: item, name: item }))),
          }),
          h('div', { className: 'mmh-row' },
            h('button', { className: 'mmh-btn mmh-btn-primary', type: 'button', disabled: busy, onClick: save }, draft ? '保存修改' : '添加渠道'),
            draft ? h('button', { className: 'mmh-btn', type: 'button', onClick: () => setDraft(null) }, '取消') : null,
          ),
        ),
      )
    }

    function ChainsPage ({ settings, models, onSave, notify }) {
      const [name, setName] = useState('')
      const [chainId, setChainId] = useState('')
      const [members, setMembers] = useState([])
      const [busy, setBusy] = useState(false)
      const chains = settings?.chains ?? []
      const toggle = id => setMembers(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])

      const create = async () => {
        setBusy(true)
        try {
          const id = chainId.trim().toLowerCase() || `chain${chains.length + 1}`
          const next = await api('/settings', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ...settings, chains: [...chains, { id, name: name.trim() || id, models: members }] }),
          })
          onSave(next.settings)
          setName(''); setChainId(''); setMembers([])
          notify('备用链已创建。', 'ok')
        } catch (error) { notify(error.message, 'error') } finally { setBusy(false) }
      }

      const remove = async id => {
        setBusy(true)
        try {
          const next = await api('/settings', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ...settings, chains: chains.filter(item => item.id !== id) }),
          })
          onSave(next.settings)
          notify('备用链已删除。', 'ok')
        } catch (error) { notify(error.message, 'error') } finally { setBusy(false) }
      }

      return h('div', { className: 'mmh-panel' },
        h('p', { className: 'mmh-hint' }, '备用链是一组按顺序排列的模型。首选模型报错时自动换下一个——只有还没输出任何内容时才会换，已经显示出来的回答不会被替换。'),
        chains.length === 0 ? h('p', { className: 'mmh-hint' }, '还没有备用链。') : null,
        h('ul', { className: 'mmh-list' }, chains.map(chain => h('li', { key: chain.id, className: 'mmh-item' },
          h('div', { className: 'mmh-item-main' },
            h('span', { className: 'mmh-item-title' }, chain.name),
            h('span', { className: 'mmh-item-sub' }, chain.models.join(' → ')),
          ),
          h('button', { className: 'mmh-btn mmh-btn-danger', type: 'button', disabled: busy, onClick: () => remove(chain.id) }, '删除'),
        ))),
        h('div', { className: 'mmh-card' },
          h('h3', {}, '新建备用链'),
          h(Field, { id: 'mmh-chain-id', label: '备用链标识（例如 backup）', value: chainId, onChange: setChainId }),
          h(Field, { id: 'mmh-chain-name', label: '显示名称（例如 主力加备用）', value: name, onChange: setName }),
          h('div', { className: 'mmh-field' },
            h('span', { className: 'mmh-label' }, '按顺序选择模型（至少两个）'),
            h('div', { className: 'mmh-scroll' },
              h('ul', { className: 'mmh-list' }, models.map(model => h('li', { key: model.id, className: 'mmh-item' },
                h('label', { className: 'mmh-row', style: { cursor: 'pointer' } },
                  h('input', { type: 'checkbox', checked: members.includes(model.id), onChange: () => toggle(model.id) }),
                  h('span', { className: 'mmh-item-title' }, model.name),
                ),
              ))),
            ),
          ),
          h('div', { className: 'mmh-row' },
            h('span', { className: 'mmh-badge' }, `已选 ${members.length} 个`),
            h('button', { className: 'mmh-btn mmh-btn-primary', type: 'button', disabled: busy || members.length < 2, onClick: create }, '创建备用链'),
          ),
        ),
      )
    }

    function StatsPage () {
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const load = useCallback(async () => {
        try { setData(await api('/logs')); setError('') } catch (err) { setError(err.message) }
      }, [])
      useEffect(() => { void load() }, [load])
      const clear = async () => {
        try {
          await api('/logs/clear', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true }) })
          await load()
        } catch (err) { setError(err.message) }
      }
      const summary = data ?? {}
      return h('div', { className: 'mmh-panel' },
        h('div', { className: 'mmh-row' },
          h('button', { className: 'mmh-btn', type: 'button', onClick: load }, '刷新'),
          h('button', { className: 'mmh-btn mmh-btn-danger', type: 'button', onClick: clear }, '清空日志'),
        ),
        error ? h(Notice, { kind: 'error' }, error) : null,
        h('div', { className: 'mmh-stats' },
          h(Stat, { value: summary.totalRequests ?? 0, label: '今日请求' }),
          h(Stat, { value: `${Math.round((summary.successRate ?? 0) * 100)}%`, label: '成功率' }),
          h(Stat, { value: summary.inputTokens ?? 0, label: '输入 Token' }),
          h(Stat, { value: summary.outputTokens ?? 0, label: '输出 Token' }),
          h(Stat, { value: `${summary.averageDurationMs ?? 0} ms`, label: '平均耗时' }),
        ),
        h('p', { className: 'mmh-hint' }, '日志只记录模型、耗时、Token 数量和成功与否，不保存你的提问内容和模型的回答。'),
        (summary.byModel ?? []).length > 0
          ? h('table', { className: 'mmh-table' },
            h('thead', {}, h('tr', {}, ['模型', '请求', '失败', '输入', '输出'].map(text => h('th', { key: text }, text)))),
            h('tbody', {}, summary.byModel.map(row => h('tr', { key: row.model },
              h('td', {}, row.model), h('td', {}, String(row.requests)), h('td', {}, String(row.failures)),
              h('td', {}, String(row.inputTokens)), h('td', {}, String(row.outputTokens)),
            ))),
          ) : null,
      )
    }

    function Stat ({ value, label }) {
      return h('div', { className: 'mmh-stat' },
        h('span', { className: 'mmh-stat-value' }, value),
        h('span', { className: 'mmh-stat-label' }, label),
      )
    }

    function GatewayPage ({ settings, onSave, notify }) {
      const [busy, setBusy] = useState(false)
      const [keyInfo, setKeyInfo] = useState(null)
      const enabled = settings?.gatewayEnabled === true
      const baseUrl = `http://${settings?.gatewayHost ?? '127.0.0.1'}:${settings?.gatewayPort ?? 18910}/v1`

      const toggle = async () => {
        setBusy(true)
        try {
          const next = await api('/settings', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ...settings, gatewayEnabled: !enabled }),
          })
          onSave(next.settings)
          notify(enabled ? '本机 API 已关闭。' : '本机 API 已开启。', 'ok')
        } catch (error) { notify(error.message, 'error') } finally { setBusy(false) }
      }
      const showKey = async () => {
        setBusy(true)
        try { setKeyInfo(await api('/gateway/key')) } catch (error) { notify(error.message, 'error') } finally { setBusy(false) }
      }
      const rotate = async () => {
        setBusy(true)
        try {
          const result = await api('/gateway/rotate-key', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true }) })
          setKeyInfo(result)
          notify('密钥已更换，旧密钥立即失效。', 'ok')
        } catch (error) { notify(error.message, 'error') } finally { setBusy(false) }
      }

      return h('div', { className: 'mmh-panel' },
        h('p', { className: 'mmh-hint' }, '开启后，别的工具可以用标准的 OpenAI 接口调用这里的模型。接口只监听本机回环地址（127.0.0.1），并且每次请求都要带密钥。'),
        h('div', { className: 'mmh-card' },
          h('h3', {}, '开关'),
          h('div', { className: 'mmh-row' },
            h('span', { className: 'mmh-badge' }, enabled ? '已开启' : '已关闭'),
            h('button', { className: 'mmh-btn mmh-btn-primary', type: 'button', disabled: busy, onClick: toggle }, enabled ? '关闭' : '开启'),
          ),
          h('p', { className: 'mmh-hint' }, `地址：${baseUrl}`),
        ),
        h('div', { className: 'mmh-card' },
          h('h3', {}, '密钥'),
          h('div', { className: 'mmh-row' },
            h('button', { className: 'mmh-btn', type: 'button', disabled: busy, onClick: showKey }, '查看密钥'),
            h('button', { className: 'mmh-btn', type: 'button', disabled: busy, onClick: rotate }, '更换密钥'),
          ),
          keyInfo ? h('p', { className: 'mmh-code' }, keyInfo.key) : null,
        ),
        h('div', { className: 'mmh-card' },
          h('h3', {}, '怎么用'),
          h('p', { className: 'mmh-hint' }, '把下面三项填进任何支持 OpenAI 兼容接口的软件里：'),
          h('p', { className: 'mmh-code' }, `base_url = "${keyInfo?.baseUrl ?? baseUrl}"\napi_key = "mmh_…"\nmodel = "kilo/<模型名>"`),
        ),
      )
    }

    function SettingsPage () {
      const [summary, setSummary] = useState(null)
      const [settings, setSettings] = useState(null)
      const [tab, setTab] = useState('models')
      const [notice, setNotice] = useState(null)
      const [error, setError] = useState('')

      const load = useCallback(async () => {
        try {
          const payload = await api('/summary')
          setSummary(payload)
          setSettings(payload.settings)
          setError('')
        } catch (err) { setError(err.message) }
      }, [])
      useEffect(() => { void load() }, [load])

      const notify = useCallback((message, kind = 'info') => setNotice({ message, kind }), [])
      const refresh = useCallback(async () => {
        try {
          await api('/refresh', { method: 'POST' })
          await load()
          notify('免费清单已刷新。', 'ok')
        } catch (err) { notify(err.message, 'error') }
      }, [load, notify])

      const tabs = useMemo(() => [
        { id: 'models', label: '模型' },
        { id: 'providers', label: '自有渠道' },
        { id: 'chains', label: '备用链' },
        { id: 'stats', label: '统计与日志' },
        { id: 'gateway', label: '本机 API' },
      ], [])

      if (error) return h('div', { className: 'mmh-wrap' }, h(Notice, { kind: 'error' }, `无法连接插件后端：${error}`))
      if (!summary || !settings) return h('div', { className: 'mmh-wrap' }, h('p', { className: 'mmh-hint' }, '正在加载…'))

      return h('div', { className: 'mmh-wrap' },
        h(Tabs, { tabs, active: tab, onChange: setTab }),
        notice ? h(Notice, { kind: notice.kind }, notice.message) : null,
        h('div', { className: 'mmh-panel', id: `mmh-panel-${tab}`, role: 'tabpanel', 'aria-labelledby': `mmh-tab-${tab}` },
          tab === 'models' ? h(ModelsPage, { summary, onRefresh: refresh })
            : tab === 'providers' ? h(ProvidersPage, { settings, onSave: setSettings, notify })
              : tab === 'chains' ? h(ChainsPage, { settings, models: summary.models ?? [], onSave: setSettings, notify })
                : tab === 'stats' ? h(StatsPage)
                  : h(GatewayPage, { settings, onSave: setSettings, notify }),
        ),
      )
    }

    function apply (ctx) {
      ctx.effect(() => {
        const style = document.createElement('style')
        style.setAttribute('data-plugin', 'dsh-my-model-hub')
        style.textContent = CSS
        document.head.appendChild(style)
        return () => style.remove()
      }, 'my-model-hub: styles')

      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'my-model-hub',
        order: 35,
        label: () => '我的模型中心',
      }, () => h(SettingsPage)))
    }

    exports.apply = apply
    exports.name = 'my-model-hub-client'
    exports.inject = ['slots']
    return module.exports
  },
})
