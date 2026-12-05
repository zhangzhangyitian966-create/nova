import assert from 'node:assert/strict'
import test from 'node:test'

import { connectionAdmissionView, isLoopbackHost, rejectionFor, structuralRejection } from '../src/trust.js'

const request = headers => ({ headers })

test('只允许回环地址作为监听地址', () => {
  assert.equal(isLoopbackHost('127.0.0.1'), true)
  assert.equal(isLoopbackHost('::1'), true)
  assert.equal(isLoopbackHost('0.0.0.0'), false)
  assert.equal(isLoopbackHost('192.168.1.10'), false)
})

test('非回环 Host 被拒绝', () => {
  assert.equal(structuralRejection(request({ host: 'example.com' })), 403)
  assert.equal(structuralRejection(request({ host: '127.0.0.1:8080' })), undefined)
})

test('跨站请求被拒绝', () => {
  assert.equal(structuralRejection(request({ host: '127.0.0.1:8080', 'sec-fetch-site': 'cross-site' })), 403)
})

test('Origin 与 Host 不一致被拒绝', () => {
  assert.equal(structuralRejection(request({ host: '127.0.0.1:8080', origin: 'http://evil.example' })), 403)
  assert.equal(structuralRejection(request({ host: '127.0.0.1:8080', origin: 'http://127.0.0.1:8080' })), undefined)
})

test('优先使用宿主连接服务的判断', () => {
  const view = connectionAdmissionView(() => ({ admit: () => ({ rejection: 401 }) }))
  assert.equal(rejectionFor(request({ host: '127.0.0.1' }), view), 401)
})

test('兼容旧版 requestRejection', () => {
  const view = connectionAdmissionView(() => ({ requestRejection: () => 403 }))
  assert.equal(rejectionFor(request({ host: '127.0.0.1' }), view), 403)
})

test('宿主服务出错时不放行', () => {
  const view = connectionAdmissionView(() => ({ admit: () => { throw new Error('boom') } }))
  assert.equal(rejectionFor(request({ host: '127.0.0.1' }), view), 503)
})

test('宿主已放行时不再重复判断', () => {
  const peer = { principal: { kind: 'owner' }, signal: { aborted: false } }
  assert.equal(rejectionFor(request({ host: 'evil.example' }), connectionAdmissionView(() => undefined), undefined, peer), undefined)
})
