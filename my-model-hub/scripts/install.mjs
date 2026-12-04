/**
 * 安装脚本：把本插件装进 dsh。
 *
 * 探测本机是否已有 `dsh` 命令，有就直接用，没有就退回 `npx`。脚本不
 * 打印任何密钥，也不修改除插件目录之外的配置。
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginDir = path.resolve(here, '..')

/** 运行一条命令，并把它的输出原样转发。 */
function run (command, args, options = {}) {
  return new Promise(resolve => {
    const child = spawn(command, args, { stdio: 'inherit', shell: process.platform === 'win32', ...options })
    child.on('error', () => resolve(127))
    child.on('close', code => resolve(code ?? 1))
  })
}

/** 本机是否有 dsh 命令。 */
async function hasDsh () {
  const probe = await new Promise(resolve => {
    const child = spawn(process.platform === 'win32' ? 'where' : 'which', ['dsh'], { stdio: 'ignore', shell: process.platform === 'win32' })
    child.on('error', () => resolve(false))
    child.on('close', code => resolve(code === 0))
  })
  return probe === true
}

console.log('我的模型中心 —— 安装到 dsh')
console.log(`插件目录：${pluginDir}`)

if (!existsSync(path.join(pluginDir, 'package.json'))) {
  console.error('找不到 package.json，请在插件目录里运行这个脚本。')
  process.exit(1)
}

const command = await hasDsh() ? 'dsh' : 'npx'
const args = command === 'npx' ? ['--yes', '@deepseek-ai/dsh', 'plugin', '--profile', 'web', 'add', pluginDir] : ['plugin', '--profile', 'web', 'add', pluginDir]

console.log(`执行：${command} ${args.join(' ')}`)
const code = await run(command, args)

if (code === 0) {
  console.log('')
  console.log('装好了。接下来：')
  console.log('  1. 启动 dsh（一般是 `dsh web`）')
  console.log('  2. 在设置里找到「我的模型中心」')
  console.log('  3. 点「刷新清单」，免费模型就会出现在模型选择器里')
  process.exit(0)
}

console.error('')
console.error('安装没有成功。可以手动把插件目录加进 dsh 的插件配置里：')
console.error('  在 cordis.patch.yml 中加入：')
console.error('    - insert:')
console.error(`        - id: my-model-hub`)
console.error(`          name: 'dsh-my-model-hub'`)
console.error('          config: {}')
process.exit(code)
