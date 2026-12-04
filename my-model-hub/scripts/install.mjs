#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const profileIndex = args.indexOf('--profile')
const profile = profileIndex >= 0 ? args[profileIndex + 1] : 'web'

function run(command, commandArgs) {
  console.log(`\n> ${command} ${commandArgs.join(' ')}`)
  const result = spawnSync(command, commandArgs, { stdio: 'inherit', cwd: root, env: process.env })
  if (result.error?.code === 'ENOENT') return false
  if (result.status !== 0) throw new Error(`命令失败（退出码 ${result.status}）`)
  return true
}

let dsh = process.env.DSH_COMMAND
if (!dsh) {
  const localCandidates = ['dsh', 'dsh.cmd']
  for (const candidate of localCandidates) {
    const result = spawnSync(candidate, ['--version'], { stdio: 'ignore' })
    if (!result.error) { dsh = candidate; break }
  }
}
if (!dsh) {
  console.log('没有找到 dsh 命令，将使用 npx @deepseek-ai/dsh 调用。')
  console.log('首次下载需要网络；如果 npx 询问是否安装，请输入 y 并回车。')
}
const base = dsh ? [dsh] : ['npx', '--yes', '@deepseek-ai/dsh']
const addArgs = ['plugin', '--profile', profile, 'add', root]
const ok = run(base[0], [...base.slice(1), ...addArgs])
if (ok === false) throw new Error('无法启动 DSH。请先安装 Node.js 22.19 或更新版本，或先安装 DeepSeek Harness 桌面版。')

console.log('\n安装命令已完成。请完全退出并重新打开 DSH，然后进入：设置 → 我的模型中心。')
console.log(`如果使用桌面版，请在桌面应用的插件管理器里选择本地目录：${root}`)
console.log('免费模型可能受地区、限流和上游变更影响；请勿发送敏感内容。')
