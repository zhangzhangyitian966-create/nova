import assert from 'node:assert/strict'
import test from 'node:test'

import { createSseParser, estimateTokens, openAiChunksToDsh, parseModelCatalog, safeUpstreamError, toChatRequest } from '../src/openai.js'

function sseBody (payloads) {
  const text = payloads.map(item => `data: ${JSON.stringify(item)}\n\n`).join('')
  const bytes = new TextEncoder().encode(text)
  return { getReader () {
    let sent = false
    return { async read () { if (sent) return { done: true }; sent = true; return { done: false, value: bytes } } }
  } }
}

test('消息被翻译成 OpenAI 结构', () => {
  const body = toChatRequest({
    system: '你是助手',
    messages: [
      { role: 'user', content: [{ type: 'text', text: '你好' }] },
      { role: 'assistant', content: [{ type: 'text', text: '在的' }] },
    ],
  }, { model: 'gpt-test' })
  assert.equal(body.model, 'gpt-test')
  assert.deepEqual(body.messages[0], { role: 'system', content: '你是助手' })
  assert.deepEqual(body.messages[1], { role: 'user', content: '你好' })
  assert.equal(body.stream, true)
})

test('不转发 reasoning_content', () => {
  const body = toChatRequest({ messages: [{ role: 'assistant', content: [{ type: 'reasoning', text: '想' }, { type: 'text', text: '答' }] }] }, { model: 'm' })
  assert.equal(body.messages[0].content, '答')
  assert.equal(body.messages[0].reasoning_content, undefined)
})

test('工具声明被转成 function 结构', () => {
  const body = toChatRequest({ messages: [], tools: [{ name: 'read', description: '读', parameters: { type: 'object' } }] }, { model: 'm' })
  assert.equal(body.tools[0].type, 'function')
  assert.equal(body.tools[0].function.name, 'read')
})

test('孤儿工具结果被丢弃', () => {
  const body = toChatRequest({ messages: [
    { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'read', arguments: '{}' }] },
    { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: '内容' }] },
    { role: 'tool', toolCallId: 'missing', content: [{ type: 'text', text: '孤儿' }] },
  ] }, { model: 'm' })
  const tools = body.messages.filter(item => item.role === 'tool')
  assert.equal(tools.length, 1)
  assert.equal(tools[0].tool_call_id, 'c1')
})

test('免费清单只保留免费条目', () => {
  const models = parseModelCatalog({ data: [
    { id: 'free-a', isFree: true },
    { id: 'paid-b' },
    { id: 'thing:free', prompt: 0, completion: 0 },
    { id: 'thing2:free', prompt: 1, completion: 0 },
  ] })
  assert.deepEqual(models.map(m => m.id), ['free-a', 'thing:free'])
})

test('SSE 解析器处理 CRLF、注释与 [DONE]', () => {
  const p = createSseParser()
  assert.deepEqual(p.push(': ping\r\ndata: {"a":1}\r\n\r\n'), ['{"a":1}'])
  assert.deepEqual(p.push('data: {"b":2}\n\ndata: [DONE]\n\n'), ['{"b":2}', '[DONE]'])
})

test('流式响应转成 harness 块序列', async () => {
  const chunks = []
  for await (const chunk of openAiChunksToDsh(sseBody([
    { choices: [{ delta: { content: '你好' } }] },
    { choices: [{ delta: { content: '世界' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } },
  ]))) chunks.push(chunk)
  assert.equal(chunks[0].type, 'block-start')
  assert.equal(chunks[1].type, 'text-delta')
  assert.equal(chunks.at(-3).type, 'block-end')
  assert.equal(chunks.at(-2).type, 'usage')
  assert.equal(chunks.at(-1).type, 'finish')
  assert.equal(chunks.find(c => c.type === 'block-end').block.text, '你好世界')
  assert.equal(chunks.find(c => c.type === 'usage').usage.inputTokens, 11)
  assert.equal(chunks.find(c => c.type === 'finish').reason.kind, 'stop')
})

test('工具调用参数被完整解析', async () => {
  const chunks = []
  for await (const chunk of openAiChunksToDsh(sseBody([
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'read', arguments: '{"path"' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ':"a.txt"}' } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ]))) chunks.push(chunk)
  const end = chunks.find(c => c.type === 'block-end')
  assert.equal(end.block.type, 'tool-call')
  assert.equal(end.block.arguments, '{"path":"a.txt"}')
  assert.equal(chunks.find(c => c.type === 'finish').reason.kind, 'tool-calls')
})

test('非法工具参数报错', async () => {
  await assert.rejects(async () => {
    for await (const chunk of openAiChunksToDsh(sseBody([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'x', arguments: '{broken' } }] } }] },
    ]))) void chunk
  }, /不是完整有效的 JSON/)
})

test('上游错误不泄露密钥', () => {
  const error = safeUpstreamError(403, { error: { message: 'blocked for sk-secret123' } }, 'https://host/v1/chat?key=abcdef', 'sk-secret123')
  assert.equal(error.code, 'REGION_BLOCKED')
  assert.equal(error.message.includes('sk-secret123'), false)
  assert.equal(error.message.includes('abcdef'), false)
  assert.equal(error.message.includes('key='), false)
  assert.equal(safeUpstreamError(429, '', '', '').code, 'RATE_LIMITED')
  assert.equal(safeUpstreamError(404, '', '', '').code, 'MODEL_UNAVAILABLE')
  assert.equal(safeUpstreamError(401, '', '', '').code, 'AUTH_FAILED')
})

test('Token 估算', () => {
  assert.equal(estimateTokens(''), 0)
  assert.ok(estimateTokens('hello world') > 0)
})
