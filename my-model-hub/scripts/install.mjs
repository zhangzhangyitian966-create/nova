import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginDir = path.resolve(here, '..')

function run (command, args) {
  return new Promise(resolve => {
    const child = spawn(command, args, { stdio: 'inherit', shell: process.platform === 'win32' })
    child.on('error', () => resolve(127))
    child.on('close', code => resolve(code ?? 1))
  })
}

async function hasDsh () {
  return new Promise(resolve => {
    const child = spawn(process.platform === 'win32' ? 'where' : 'which', ['dsh'], { stdio: 'ignore', shell: process.platform === 'win32' })
    child.on('error', () => resolve(false))
    child.on('close', code => resolve(code === 0))
  })
}

console.log('我的模型中心 —— 安装到 dsh')
console.log(`插件目录：${pluginDir}`)
if (!existsSync(path.join(pluginDir, 'package.json'))) {
  console.error('找不到 package.json，请在插件目录里运行这个脚本。')
  process.exit(1)
}

const command = await hasDsh() ? 'dsh' : 'npx'
const args = command === 'npx'
  ? ['--yes', '@deepseek-ai/dsh', 'plugin', '--profile', 'web', 'add', pluginDir]
  : ['plugin', '--profile', 'web', 'add', pluginDir]
console.log(`执行：${command} ${args.join(' ')}`)
const code = await run(command, args)
if (code === 0) {
  console.log('\n装好了。接下来：启动 dsh，在设置里找到「我的模型中心」，点「刷新清单」。')
  process.exit(0)
}
console.error('\n安装没有成功。可以在 dsh 的 cordis.patch.yml 里手动加入：')
console.error('  - insert:')
console.error('      - id: my-model-hub')
console.error("        name: 'dsh-my-model-hub'")
console.error('        config: {}')
process.exit(code)
