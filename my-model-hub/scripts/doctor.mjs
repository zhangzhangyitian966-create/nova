import { createCatalog } from '../src/catalog.js'
import { createStore } from '../src/store.js'

const online = process.argv.includes('--online')
const store = createStore()
try { await store.load() } catch (error) {
  console.error(`✖ 配置读取失败：${error?.message ?? error}`)
  process.exit(1)
}
const settings = store.get()
const catalog = createCatalog(store)

console.log('我的模型中心 · 诊断\n')
console.log(`Node 版本：${process.version}`)
console.log(`数据目录：${store.dataDir}`)
console.log(`免费车道：${settings.kiloEnabled ? '已开启' : '已关闭'}`)
console.log(`免费接口：${settings.kiloBaseUrl}`)
console.log(`请求超时：${Math.round(settings.requestTimeoutMs / 1000)} 秒`)
console.log(`默认输出上限：${settings.defaultMaxTokens} tokens\n`)
console.log(`自有渠道（${settings.providers.length} 个）：`)
if (settings.providers.length === 0) console.log('  （还没有添加）')
for (const provider of settings.providers) {
  console.log(`  · ${provider.id}（${provider.name}）`)
  console.log(`      地址：${provider.baseUrl}`)
  console.log(`      模型：${provider.models.length} 个`)
  console.log(`      密钥：${provider.apiKey === '' ? '没有' : '已保存（不显示内容）'}`)
}
console.log(`\n备用链（${settings.chains.length} 条）：`)
if (settings.chains.length === 0) console.log('  （还没有创建）')
for (const chain of settings.chains) console.log(`  · ${chain.id}（${chain.name}）：${chain.models.join(' → ')}`)
console.log(`\n本机 API：${settings.gatewayEnabled ? '已开启' : '已关闭'}`)
console.log(`  地址：http://${settings.gatewayHost}:${settings.gatewayPort}/v1`)
console.log(`  密钥：${settings.gatewayKey === '' ? '还没有生成' : '已生成（不显示内容）'}`)

if (online) {
  console.log('\n正在连接免费清单接口…')
  const result = await catalog.refreshKilo({ force: true })
  const models = catalog.listModels()
  console.log(`可用模型：${models.length} 个`)
  if (result.warning !== '') console.log(`提示：${result.warning}`)
  for (const model of models.slice(0, 30)) console.log(`  · ${model.name}（${model.id}）`)
  if (models.length > 30) console.log(`  …… 还有 ${models.length - 30} 个`)
}
