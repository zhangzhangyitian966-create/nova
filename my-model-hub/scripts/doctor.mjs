#!/usr/bin/env node
import { createStore } from '../src/store.js'
import { createCatalog } from '../src/catalog.js'

const args = process.argv.slice(2)
const dirIndex = args.indexOf('--data-dir')
const store = createStore({ dataDir: dirIndex >= 0 ? args[dirIndex + 1] : undefined })
const settings = store.publicView()
const result = {
  node: process.version,
  nodeOk: process.versions.node.split('.').map(Number)[0] >= 22,
  dataDir: store.dataDir,
  configReadable: true,
  kiloEnabled: settings.kiloEnabled,
  providers: settings.providers.map(p => ({ id: p.id, models: p.models.length, hasKey: p.hasKey })),
  chains: settings.chains.map(c => ({ id: c.id, models: c.models.length })),
  gateway: { enabled: settings.gatewayEnabled, host: settings.gatewayHost, port: settings.gatewayPort },
}
if (args.includes('--online')) {
  const catalog = createCatalog(store)
  try {
    await catalog.refreshKilo({ force: true })
    result.freeModels = catalog.status().kiloCount
    result.catalogOk = true
  } catch (error) {
    result.catalogOk = false
    result.catalogError = error.message
  }
}
console.log(JSON.stringify(result, null, 2))
console.log('\n诊断完成。未显示任何 API Key 或网关密钥。')
