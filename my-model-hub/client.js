/* My Model Hub browser half: hand-written DSH lazy-CJS bundle, zero dependencies. */
window.__ModuleLoader__.load({
  id: 'dsh-my-model-hub',
  factory: require => {
    const module = { exports: {} }
    const React = require('react')
    const { createElement: h, useState, useEffect, useCallback } = React
    const apiBase = '/api/my-model-hub'

    async function request(path, options = {}) {
      const response = await fetch(apiBase + path, {
        ...options,
        headers: { accept: 'application/json', ...(options.body ? { 'content-type': 'application/json' } : {}), ...options.headers },
      })
      const payload = await response.json().catch(() => ({ error: `服务返回 HTTP ${response.status}` }))
      if (!response.ok) throw new Error(payload.error || `请求失败（${response.status}）`)
      return payload
    }

    const styles = {
      wrap: { padding: 'clamp(14px, 3vw, 24px)', maxWidth: 1120, margin: '0 auto', color: 'inherit', fontSize: 14, lineHeight: 1.55 },
      hero: { display: 'flex', justifyContent: 'space-between', gap: 16, alignItems: 'flex-start', marginBottom: 20 },
      title: { fontSize: 24, fontWeight: 700, margin: '0 0 6px', letterSpacing: '-0.02em' },
      muted: { color: 'var(--dsh-text-secondary, var(--text-secondary, #9a9a9a))', fontSize: 13 },
      badge: { display: 'inline-flex', alignItems: 'center', gap: 6, borderRadius: 999, padding: '4px 10px', fontSize: 12, border: '1px solid var(--dsh-border, rgba(128,128,128,.25))' },
      dot: { width: 7, height: 7, borderRadius: '50%', background: '#37b26c', display: 'inline-block' },
      tabs: { display: 'flex', gap: 4, flexWrap: 'wrap', padding: 4, borderRadius: 12, background: 'var(--dsh-fill-secondary, rgba(128,128,128,.08))', marginBottom: 18 },
      tab: { border: 0, background: 'transparent', color: 'inherit', padding: '8px 13px', borderRadius: 9, cursor: 'pointer', fontSize: 13 },
      activeTab: { background: 'var(--dsh-bg-elevated, var(--background-primary, #242424))', boxShadow: '0 1px 4px rgba(0,0,0,.12)', fontWeight: 600 },
      grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, marginBottom: 16 },
      card: { border: '1px solid var(--dsh-border, rgba(128,128,128,.22))', borderRadius: 14, padding: 16, marginBottom: 12, background: 'var(--dsh-bg-secondary, rgba(128,128,128,.035))' },
      metric: { fontSize: 26, fontWeight: 700, marginTop: 4 },
      row: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' },
      input: { width: '100%', boxSizing: 'border-box', padding: '9px 11px', borderRadius: 9, border: '1px solid var(--dsh-border, rgba(128,128,128,.3))', background: 'var(--dsh-bg-primary, transparent)', color: 'inherit', fontSize: 13, marginTop: 5 },
      label: { display: 'block', fontSize: 12, color: 'var(--dsh-text-secondary, #999)', marginBottom: 10 },
      button: { border: '1px solid var(--dsh-border, rgba(128,128,128,.3))', borderRadius: 9, padding: '8px 13px', background: 'var(--dsh-fill-secondary, rgba(128,128,128,.1))', color: 'inherit', cursor: 'pointer', fontSize: 13 },
      primary: { background: '#2f7d5b', borderColor: '#2f7d5b', color: 'white' },
      danger: { color: '#d66', borderColor: 'rgba(220,100,100,.35)', background: 'transparent' },
      code: { fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: 12, wordBreak: 'break-all', userSelect: 'all' },
      notice: { borderRadius: 10, padding: '10px 12px', margin: '10px 0', background: 'rgba(214,166,64,.1)', border: '1px solid rgba(214,166,64,.3)', fontSize: 13 },
      error: { borderRadius: 10, padding: '10px 12px', margin: '10px 0', background: 'rgba(220,90,90,.1)', border: '1px solid rgba(220,90,90,.3)', whiteSpace: 'pre-wrap' },
      tableWrap: { overflowX: 'auto' },
      table: { width: '100%', borderCollapse: 'collapse', fontSize: 12 },
      th: { textAlign: 'left', padding: '8px 10px', opacity: .65, fontWeight: 500, borderBottom: '1px solid rgba(128,128,128,.2)' },
      td: { padding: '9px 10px', borderBottom: '1px solid rgba(128,128,128,.12)', verticalAlign: 'top' },
      switch: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' },
    }

    function Button({ children, primary, danger, ...props }) {
      return h('button', { ...props, style: { ...styles.button, ...(primary ? styles.primary : {}), ...(danger ? styles.danger : {}), ...(props.disabled ? { opacity: .5, cursor: 'wait' } : {}), ...props.style } }, children)
    }

    function Field({ label, value, onChange, placeholder, type = 'text', hint, disabled }) {
      const id = `mmh-${String(label).replace(/[^a-zA-Z0-9\u4e00-\u9fff]+/g, '-').slice(0, 40)}`
      return h('label', { style: styles.label, htmlFor: id }, label,
        h('input', { id, style: { ...styles.input, ...(disabled ? { opacity: .65, cursor: 'not-allowed' } : {}) }, type, value: value ?? '', placeholder: placeholder || '', onChange: e => onChange(e.target.value), autoComplete: 'off', spellCheck: false, disabled }),
        hint ? h('span', { style: { display: 'block', marginTop: 4, opacity: .75 } }, hint) : null)
    }

    function Toggle({ checked, onChange, children }) {
      return h('label', { style: styles.switch }, h('input', { type: 'checkbox', checked: !!checked, onChange: e => onChange(e.target.checked) }), h('span', null, children))
    }

    function App() {
      const [tab, setTab] = useState('models')
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [busy, setBusy] = useState(false)
      const [gatewayKey, setGatewayKey] = useState('')

      const load = useCallback(async () => {
        try { setData(await request('/summary')); setError('') } catch (e) { setError(e.message) }
      }, [])
      useEffect(() => { void load() }, [load])

      async function act(fn, success) {
        setBusy(true); setError(''); setNotice('')
        try { const result = await fn(); if (success) setNotice(typeof success === 'function' ? success(result) : success); await load(); return result }
        catch (e) { setError(e.message) }
        finally { setBusy(false) }
      }

      async function save(patch, message = '已保存，下一次请求生效。') {
        return act(() => request('/settings', { method: 'POST', body: JSON.stringify(patch) }), message)
      }

      if (!data) return h('div', { style: styles.wrap }, h('p', null, error || '正在读取模型中心…'), error ? h(Button, { onClick: load }, '重新连接') : null)
      const s = data.settings
      const usage = data.usage || {}
      const tabs = [['models', '模型'], ['providers', '自有渠道'], ['chains', '备用链'], ['usage', '统计与日志'], ['api', '本机 API']]
      return h('div', { className: 'mmh-root', style: styles.wrap },
        h('header', { className: 'mmh-hero', style: styles.hero },
          h('div', null,
            h('h1', { style: styles.title }, '我的模型中心'),
            h('div', { style: styles.muted }, '免费公共模型、自己的 API Key 与备用模型，统一交给 DSH。'),
            h('div', { style: { marginTop: 10 } }, h('span', { style: styles.badge }, h('i', { style: styles.dot }), `v${data.version} · 已连接本机服务`))),
          h(Button, { disabled: busy, onClick: () => act(() => request('/refresh', { method: 'POST' }), '模型列表已刷新。') }, busy ? '处理中…' : '刷新免费模型')),
        h('nav', { className: 'mmh-tabs', style: styles.tabs, role: 'tablist', 'aria-label': '模型中心功能' }, tabs.map(([id, label]) => h('button', { key: id, role: 'tab', id: `mmh-tab-${id}`, 'aria-selected': tab === id, 'aria-controls': `mmh-panel-${id}`, tabIndex: tab === id ? 0 : -1, onClick: () => { setTab(id); setError(''); setNotice('') }, onKeyDown: event => {
          const index = tabs.findIndex(item => item[0] === id)
          const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index - 1 + tabs.length) % tabs.length : -1
          if (next >= 0) { event.preventDefault(); setTab(tabs[next][0]); document.getElementById(`mmh-tab-${tabs[next][0]}`)?.focus() }
        }, className: 'mmh-tab', style: { ...styles.tab, ...(tab === id ? styles.activeTab : {}) } }, label))),
        error ? h('div', { style: styles.error }, error) : null,
        notice ? h('div', { style: { ...styles.notice, background: 'rgba(55,178,108,.08)', borderColor: 'rgba(55,178,108,.3)' } }, notice) : null,
        data.catalog?.warning ? h('div', { style: styles.notice }, data.catalog.warning) : null,
        h('div', { id: `mmh-panel-${tab}`, role: 'tabpanel', 'aria-labelledby': `mmh-tab-${tab}` },
          tab === 'models' ? h(Models, { data, s, save, busy }) : null,
          tab === 'providers' ? h(Providers, { s, save, act, busy }) : null,
          tab === 'chains' ? h(Chains, { s, data, save, busy }) : null,
          tab === 'usage' ? h(Usage, { usage, act }) : null,
          tab === 'api' ? h(ApiPage, { s, save, act, gatewayKey, setGatewayKey, busy }) : null),
        h('footer', { style: { ...styles.muted, marginTop: 24, borderTop: '1px solid rgba(128,128,128,.15)', paddingTop: 14 } }, '免费模型由第三方提供，可能限流、变更或下线；公共池可能记录提示词，请勿发送密码、密钥或隐私内容。')
      )
    }

    function KiloAddress({ value, save, busy }) {
      const [address, setAddress] = useState(value)
      const [editing, setEditing] = useState(false)
      useEffect(() => { if (!editing) setAddress(value) }, [value, editing])
      return h('div', null,
        h(Field, { label: '模型列表地址（一般不需要修改）', value: address, onChange: next => { setAddress(next); setEditing(true) }, hint: '例如 https://ai-gateway.kilo.ai/api/v1 。保存后在下一次刷新时使用。' }),
        editing ? h('div', { style: { display: 'flex', gap: 8, marginTop: 8 } },
          h(Button, { primary: true, disabled: busy || !address.trim(), onClick: async () => { await save({ kiloBaseUrl: address.trim() }); setEditing(false) } }, '保存地址'),
          h(Button, { onClick: () => { setAddress(value); setEditing(false) } }, '取消')) : null)
    }

    function Models({ data, s, save, busy }) {
      const models = data.models || []
      return h('section', null,
        h('div', { style: styles.grid },
          metric('当前可选模型', models.length),
          metric('免费模型', data.catalog?.kiloCount || 0),
          metric('自有渠道', s.providers.filter(p => p.enabled).length),
          metric('备用链', s.chains.length)),
        h('div', { style: styles.card },
          h('div', { style: styles.row },
            h('div', null, h('strong', null, 'Kilo 免费公共模型池'), h('div', { style: styles.muted }, '不需要 API Key。只展示上游明确标记为免费的模型；可用性取决于你的网络出口。')),
            h(Toggle, { checked: s.kiloEnabled, onChange: value => save({ kiloEnabled: value }) }, s.kiloEnabled ? '已启用' : '已停用')),
          h('div', { style: { marginTop: 12 } }, h(KiloAddress, { value: s.kiloBaseUrl, save, busy }))),
        h('div', { style: styles.card },
          h('strong', null, '在 DSH 中使用'),
          h('p', { style: styles.muted }, '打开 DSH 的模型选择器，选择“我的模型中心”，再选择带“免费 / 渠道 / 备用链”前缀的模型。若新模型未立即出现，请刷新页面。'),
          h('div', { style: styles.tableWrap }, h('table', { style: styles.table },
            h('thead', null, h('tr', null, h('th', { style: styles.th }, '模型 ID'), h('th', { style: styles.th }, '说明'))),
            h('tbody', null, models.slice(0, 80).map(model => h('tr', { key: model.id }, h('td', { ...styles.td, ...styles.code }, model.id), h('td', { style: styles.td }, model.name))))))))
    }

    function emptyProvider() { return { id: '', name: '', baseUrl: 'https://api.deepseek.com/v1', apiKey: '', modelsText: 'deepseek-chat', enabled: true } }
    function Providers({ s, save, act, busy }) {
      const [draft, setDraft] = useState(emptyProvider)
      const [editing, setEditing] = useState(null)
      function update(patch) { setDraft(current => ({ ...current, ...patch })) }
      function edit(provider) { setEditing(provider.id); setDraft({ ...provider, apiKey: '', modelsText: provider.models.map(m => m.id).join('\n') }) }
      function reset() { setEditing(null); setDraft(emptyProvider()) }
      async function submit() {
        const models = draft.modelsText.split(/[\n,，]/).map(x => x.trim()).filter(Boolean).map(id => ({ id }))
        const provider = { id: draft.id.trim(), name: draft.name.trim() || draft.id.trim(), baseUrl: draft.baseUrl.trim(), enabled: draft.enabled !== false, models, ...(draft.apiKey ? { apiKey: draft.apiKey } : {}) }
        const providers = s.providers.filter(p => p.id !== editing && p.id !== provider.id).concat(provider)
        await save({ providers })
        reset()
      }
      async function remove(id) {
        if (!window.confirm(`确定删除渠道 ${id}？相关备用链也请同步修改。`)) return
        await save({ providers: s.providers.filter(p => p.id !== id) }, '渠道已删除。')
      }
      return h('section', null,
        h('div', { style: styles.card }, h('strong', null, '已保存的渠道'),
          s.providers.length === 0 ? h('p', { style: styles.muted }, '还没有自有渠道。免费模型不需要在这里配置。') : s.providers.map(p => h('div', { key: p.id, style: { ...styles.row, padding: '12px 0', borderBottom: '1px solid rgba(128,128,128,.15)' } },
            h('div', null, h('strong', null, p.name), h('div', { style: styles.muted }, `${p.id} · ${p.models.length} 个模型 · ${p.hasKey ? `已保存 Key（…${p.keyHint || '隐藏'}）` : '无 Key / 本地服务'}`)),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
              h(Button, { onClick: () => act(() => request(`/providers/${p.id}/test`, { method: 'POST' }), result => result.message) }, '测试连接'),
              h(Button, { onClick: () => edit(p) }, '编辑'),
              h(Button, { danger: true, onClick: () => remove(p.id) }, '删除'))))),
        h('div', { style: styles.card }, h('strong', null, editing ? `编辑渠道：${editing}` : '添加 OpenAI 兼容渠道'),
          h('p', { style: styles.muted }, '支持 DeepSeek、OpenAI、OpenRouter、硅基流动，以及本机 Ollama / LM Studio 等。API 地址通常以 /v1 结尾。'),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 12 } },
            h(Field, { label: '渠道 ID（保存后不可修改）', value: draft.id, onChange: v => update({ id: v }), placeholder: '例如 deepseek', disabled: Boolean(editing) }),
            h(Field, { label: '显示名称', value: draft.name, onChange: v => update({ name: v }), placeholder: '例如我的 DeepSeek' })),
          h(Field, { label: 'API 基础地址', value: draft.baseUrl, onChange: v => update({ baseUrl: v }) }),
          h(Field, { label: editing ? '更换 API Key（留空保留原 Key）' : 'API Key（本机无鉴权服务可留空）', type: 'password', value: draft.apiKey, onChange: v => update({ apiKey: v }), placeholder: 'sk-...' }),
          h(Field, { label: '模型 ID（每行一个，或用逗号分隔）', value: draft.modelsText, onChange: v => update({ modelsText: v }), hint: '模型 ID 必须与服务商文档完全一致。“测试连接”只读取模型列表，不会验证每个模型能否对话。' }),
          h('div', { style: { display: 'flex', gap: 8 } }, h(Button, { primary: true, disabled: busy || !draft.id || !draft.baseUrl || !draft.modelsText.trim(), onClick: submit }, editing ? '保存修改' : '添加渠道'), editing ? h(Button, { onClick: reset }, '取消编辑') : null)))
    }

    function Chains({ s, data, save, busy }) {
      const [name, setName] = useState('')
      const [selected, setSelected] = useState([])
      const allModels = (data.models || []).filter(m => !m.id.startsWith('chain/'))
      function toggle(id) { setSelected(current => current.includes(id) ? current.filter(x => x !== id) : [...current, id]) }
      async function add() {
        const id = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || `chain-${Date.now().toString(36)}`
        await save({ chains: s.chains.concat({ id, name: name || id, models: selected }) })
        setName(''); setSelected([])
      }
      return h('section', null,
        h('div', { style: styles.notice }, '按添加顺序尝试。只有尚未输出正文或工具调用时的失败才会切换；已经开始回答后不会拼接两个模型的内容。至少选择两个模型。'),
        h('div', { style: styles.card }, s.chains.length ? s.chains.map(chain => h('div', { key: chain.id, style: { padding: '12px 0', borderBottom: '1px solid rgba(128,128,128,.15)' } },
          h('div', { style: styles.row }, h('strong', null, chain.name), h(Button, { danger: true, onClick: () => save({ chains: s.chains.filter(c => c.id !== chain.id) }, '备用链已删除。') }, '删除')),
          h('div', { style: { ...styles.code, marginTop: 8 } }, chain.models.map((m, i) => `${i + 1}. ${m}`).join('  →  ')))) : h('p', { style: styles.muted }, '还没有备用链。')),
        h('div', { style: styles.card }, h('strong', null, '新建备用链'),
          h(Field, { label: '名称（可用中文）', value: name, onChange: setName, placeholder: '例如：免费失败后用 DeepSeek' }),
          h('div', { style: { maxHeight: 320, overflowY: 'auto', margin: '10px 0' } }, allModels.map(model => h('label', { key: model.id, style: { ...styles.row, padding: '7px 4px', justifyContent: 'flex-start' } },
            h('input', { type: 'checkbox', checked: selected.includes(model.id), onChange: () => toggle(model.id) }),
            h('span', { style: styles.code }, model.id),
            h('span', { style: { ...styles.muted, marginLeft: 8 } }, model.name)))),
          h(Button, { primary: true, disabled: selected.length < 2 || busy, onClick: add }, `创建备用链（已选 ${selected.length} 个）`))
      )
    }

    function metric(label, value) {
      return h('div', { key: label, style: { ...styles.card, marginBottom: 0 } }, h('div', { style: styles.muted }, label), h('div', { style: styles.metric }, value ?? '—'))
    }

    function Usage({ usage, act }) {
      return h('section', null,
        h('div', { style: styles.grid }, metric('请求总数', usage.totalRequests), metric('成功率', usage.successRate == null ? '—' : `${usage.successRate}%`), metric('输入 Token', usage.inputTokens), metric('输出 Token', usage.outputTokens), metric('平均耗时', usage.averageDurationMs == null ? '—' : `${(usage.averageDurationMs / 1000).toFixed(1)} 秒`), metric('平均首字节', usage.averageFirstTokenMs == null ? '—' : `${(usage.averageFirstTokenMs / 1000).toFixed(1)} 秒`)),
        h('div', { style: styles.card }, h('div', { style: styles.row }, h('strong', null, '最近请求'), h(Button, { danger: true, onClick: () => { if (window.confirm('确定清空本机运行日志？设置和 API Key 不受影响。')) void act(() => request('/logs/clear', { method: 'POST', body: JSON.stringify({ confirm: true }) }), '日志已清空。') } }, '清空日志')),
          h('p', { style: styles.muted }, '仅保存模型 ID、耗时、Token 数量和错误类别，不保存提示词、回答或 API Key。Token 优先采用上游计数；缺失时为本地估算。'),
          h('div', { style: styles.tableWrap }, h('table', { style: styles.table }, h('thead', null, h('tr', null, ['时间', '模型', '结果', '耗时', 'Token（入/出）', '错误'].map(x => h('th', { key: x, style: styles.th }, x)))),
            h('tbody', null, (usage.recent || []).map((row, i) => h('tr', { key: `${row.at}-${i}` },
              h('td', { style: styles.td }, new Date(row.at).toLocaleString()),
              h('td', { ...styles.td, ...styles.code }, row.model),
              h('td', { style: styles.td }, row.ok ? '成功' : '失败'),
              h('td', { style: styles.td }, row.durationMs ? `${(row.durationMs / 1000).toFixed(1)}s` : '—'),
              h('td', { style: styles.td }, `${row.inputTokens || 0} / ${row.outputTokens || 0}`),
              h('td', { style: styles.td }, row.message || row.code || '—'))))))))
    }

    function ApiPage({ s, save, act, gatewayKey, setGatewayKey, busy }) {
      const [port, setPort] = useState(String(s.gatewayPort))
      useEffect(() => setPort(String(s.gatewayPort)), [s.gatewayPort])
      async function reveal() { const result = await request('/gateway/key'); setGatewayKey(result.gatewayKey) }
      return h('section', null,
        h('div', { style: styles.card }, h('div', { style: styles.row }, h('div', null, h('strong', null, 'OpenAI 兼容本机接口'), h('div', { style: styles.muted }, '只监听 127.0.0.1，不向局域网开放；其他软件需要使用独立的本机密钥。')), h(Toggle, { checked: s.gatewayEnabled, onChange: value => save({ gatewayEnabled: value }) }, s.gatewayEnabled ? '已开启' : '已关闭'))),
        h('div', { style: styles.card },
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 12 } },
            h(Field, { label: '监听地址（固定回环）', value: s.gatewayHost, onChange: () => {}, disabled: true }),
            h(Field, { label: '端口（修改后点保存）', type: 'number', value: port, onChange: setPort })),
          h('div', { style: { marginTop: 10 } }, h(Button, { disabled: busy || !port, onClick: () => save({ gatewayPort: Number(port) }) }, '保存端口')),
          h('div', { style: { marginTop: 12 } }, h('div', { style: styles.muted }, 'Base URL'), h('div', { style: styles.code }, `http://${s.gatewayHost}:${s.gatewayPort}/v1`)),
          h('div', { style: { marginTop: 12 } }, h('div', { style: styles.muted }, 'API Key'), h('div', { style: { ...styles.code, margin: '6px 0' } }, gatewayKey || '默认隐藏。点击“显示/复制密钥”后仅在当前页面显示。'),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
              h(Button, { onClick: () => act(reveal, '密钥已读取，请复制到需要接入的软件。') }, '显示 / 复制密钥'),
              h(Button, { danger: true, onClick: () => { if (window.confirm('轮换后旧密钥立即失效，确定继续？')) void act(() => request('/gateway/rotate-key', { method: 'POST', body: JSON.stringify({ confirm: true }) }), result => { setGatewayKey(result.gatewayKey); return '新密钥已生成，旧密钥已失效。' }) } }, '轮换密钥'))),
          h('div', { style: { ...styles.code, marginTop: 16, padding: 12, borderRadius: 10, background: 'rgba(128,128,128,.08)', whiteSpace: 'pre-wrap' } }, `curl ${`http://${s.gatewayHost}:${s.gatewayPort}`}/v1/models \\\n  -H "Authorization: Bearer $MY_MODEL_HUB_KEY"`),
          h('p', { style: styles.muted }, '模型 ID 请从“模型”页完整复制，例如 kilo/... 或 deepseek/deepseek-chat。此接口不提供 DSH 管理权限。')))
    }

    let styleElement
    function activate(ctx) {
      if (typeof document !== 'undefined' && !document.getElementById('mmh-theme-style')) {
        styleElement = document.createElement('style')
        styleElement.id = 'mmh-theme-style'
        styleElement.textContent = `
          .mmh-root button:focus-visible, .mmh-root input:focus-visible { outline: 2px solid #4a9e78; outline-offset: 2px; }
          .mmh-root button:hover:not(:disabled) { filter: brightness(1.06); }
          .mmh-root input::placeholder { opacity: .55; }
          .mmh-root * { scrollbar-width: thin; }
          @media (max-width: 640px) {
            .mmh-root .mmh-hero { flex-direction: column; }
            .mmh-root .mmh-hero > button { width: 100%; }
            .mmh-root .mmh-tabs { overflow-x: auto; flex-wrap: nowrap; }
            .mmh-root .mmh-tab { white-space: nowrap; }
          }
          @media (prefers-reduced-motion: reduce) { .mmh-root * { transition: none !important; } }
        `
        document.head.appendChild(styleElement)
      }
      ctx.effect?.(() => () => { styleElement?.remove() })
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section', id: 'my-model-hub', order: 36, label: () => '我的模型中心',
      }, () => h(App)))
    }

    module.exports = { apply: activate, name: 'my-model-hub-client', inject: ['slots'] }
    return module.exports
  },
})
