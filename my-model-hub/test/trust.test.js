import assert from 'node:assert/strict'
import test from 'node:test'

import { connectionAdmissionView, isLoopbackHost, rejectionFor, structuralRejection } from '../src/trust.js'

function request (headers) {
  return { headers }
}

test('只有回环地址被允许作为本机监听地址', () => {
  assert.equal(isLoopbackHost('127.0.0.1'), true)
  assert.equal(isLoopbackHost('::1'), true)
  assert.equal(isLoopbackHost('localhost'), true)
  assert.equal(isLoopbackHost('0.0.0.0'), false)
  assert.equal(isLoopbackHost('192.168.1.10'), false)
  assert.equal(isLoopbackHost(''), false)
})

test('非回环 Host 被结构栅栏拒绝', () => {
  assert.equal(structuralRejection(request({ host: 'example.com' })), 403)
  assert.equal(structuralRejection(request({ host: '127.0.0.1:8080' })), undefined)
})

test('跨站请求被拒绝', () => {
  assert.equal(structuralRejection(request({ host: '127.0.0.1:8080', 'sec-fetch-site': 'cross-site' })), 403)
})

test('Origin 与 Host 不一致时被拒绝', () => {
  assert.equal(structuralRejection(request({ host: '127.0.0.1:8080', origin: 'http://evil.example' })), 403)
  assert.equal(structuralRejection(request({ host: '127.0.0.1:8080', origin: 'http://127.0.0.1:8080' })), undefined)
})

test('宿主连接服务在场时使用它的判断', () => {
  const connection = { admit: () => ({ rejection: 401 }) }
  const view = connectionAdmissionView(() => connection)
  assert.equal(rejectionFor(request({ host: '127.0.0.1' }), view), 401)
})

test('旧版宿主的 requestRejection 也能被使用', () => {
  const connection = { requestRejection: () => 403 }
  const view = connectionAdmissionView(() => connection)
  assert.equal(rejectionFor(request({ host: '127.0.0.1' }), view), 403)
})

test('宿主连接服务出错时不放行', () => {
  const connection = { admit: () => { throw new Error('boom') } }
  const view = connectionAdmissionView(() => connection)
  assert.equal(rejectionFor(request({ host: '127.0.0.1' }), view), 503)
})

test('宿主已经放行时不再重复判断', () => {
  const view = connectionAdmissionView(() => undefined)
  const peer = { principal: { kind: 'owner' }, signal: { aborted: false } }
  assert.equal(rejectionFor(request({ host: 'evil.example' }), view, undefined, peer), undefined)
})
