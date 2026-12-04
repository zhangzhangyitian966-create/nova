import assert from 'node:assert/strict'
import test from 'node:test'

import { createSseParser, estimateTokens, openAiChunksToDsh, parseModelCatalog, safeUpstreamError, toChatRequest } from '../src/openai.js'

/** Build a fake SSE body from a list of payloads. */
function sseBody (payloads) {
  const text = payloads.map(item => `data: ${JSON.stringify(item)}\n\n`).join('')
  const bytes = new TextEncoder().encode(text)
  return {
    getReader () {
      let sent = false
      return {
        async read () {
          if (sent) return { done: true, value: undefined }
          sent = true
          return { done: false, value: bytes }
        },
      }
    },
  }
}

test('系统提示、用户与助手消息被翻译成 OpenAI 结构', () => {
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
  assert.deepEqual(body.messages[2], { role: 'assistant', content: '在的' })
  assert.equal(body.stream, true)
})

test('不转发 reasoning_content', () => {
  const body = toChatRequest({
    messages: [{ role: 'assistant', content: [{ type: 'reasoning', text: '想一下' }, { type: 'text', text: '答案' }] }],
  }, { model: 'm' })
  assert.equal(body.messages[0].content, '答案')
  assert.equal(body.messages[0].reasoning_content, undefined)
})

test('工具声明被转成 OpenAI 的 function 结构', () => {
  const body = toChatRequest({
    messages: [],
    tools: [{ name: 'read', description: '读文件', parameters: { type: 'object', properties: { path: { type: 'string' } } } }],
  }, { model: 'm' })
  assert.equal(body.tools[0].type, 'function')
  assert.equal(body.tools[0].function.name, 'read')
  assert.equal(body.tools[0].function.parameters.properties.path.type, 'string')
})

test('孤儿工具结果被丢弃', () => {
  const body = toChatRequest({
    messages: [
      { role: 'assistant', content: [{ type: 'tool-call', id: 'call_1', name: 'read', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: '文件内容' }] },
      { role: 'tool', toolCallId: 'call_missing', content: [{ type: 'text', text: '孤儿' }] },
    ],
  }, { model: 'm' })
  const toolMessages = body.messages.filter(item => item.role === 'tool')
  assert.equal(toolMessages.length, 1)
  assert.equal(toolMessages[0].tool_call_id, 'call_1')
})

test('免费清单只保留标记为免费的条目', () => {
  const models = parseModelCatalog({
    data: [
      { id: 'free-a', name: 'Free A', isFree: true },
      { id: 'paid-b', name: 'Paid B' },
      { id: 'thing:free', prompt: 0, completion: 0 },
      { id: 'thing2:free', prompt: 1, completion: 0 },
    ],
  })
  assert.deepEqual(models.map(model => model.id), ['free-a', 'thing:free'])
  assert.equal(models[0].inputModalities[0], 'text')
})

test('SSE 解析器处理 CRLF、注释与 [DONE]', () => {
  const parser = createSseParser()
  const first = parser.push(': ping\r\ndata: {"a":1}\r\n\r\n')
  assert.deepEqual(first, ['{"a":1}'])
  const second = parser.push('data: {"b":2}\n\ndata: [DONE]\n\n')
  assert.deepEqual(second, ['{"b":2}', '[DONE]'])
})

test('流式响应被转成 harness 的块序列', async () => {
  const chunks = []
  for await (const chunk of openAiChunksToDsh(sseBody([
    { choices: [{ delta: { content: '你好' } }] },
    { choices: [{ delta: { content: '世界' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } },
  ]))) {
    chunks.push(chunk)
  }
  const types = chunks.map(chunk => chunk.type)
  assert.equal(types[0], 'block-start')
  assert.equal(types[1], 'text-delta')
  assert.equal(types.at(-3), 'block-end')
  assert.equal(types.at(-2), 'usage')
  assert.equal(types.at(-1), 'finish')
  const end = chunks.find(chunk => chunk.type === 'block-end')
  assert.equal(end.block.text, '你好世界')
  const usage = chunks.find(chunk => chunk.type === 'usage')
  assert.equal(usage.usage.inputTokens, 11)
  assert.equal(usage.usage.outputTokens, 7)
  const finish = chunks.find(chunk => chunk.type === 'finish')
  assert.equal(finish.reason.kind, 'stop')
})

test('工具调用的参数被完整解析并放在块结束处', async () => {
  const chunks = []
  for await (const chunk of openAiChunksToDsh(sseBody([
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read', arguments: '{"path"' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ':"a.txt"}' } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ]))) {
    chunks.push(chunk)
  }
  const end = chunks.find(chunk => chunk.type === 'block-end')
  assert.equal(end.block.type, 'tool-call')
  assert.equal(end.block.name, 'read')
  assert.equal(end.block.arguments, '{"path":"a.txt"}')
  const finish = chunks.find(chunk => chunk.type === 'finish')
  assert.equal(finish.reason.kind, 'tool-calls')
})

test('工具参数不是合法 JSON 时报错', async () => {
  await assert.rejects(async () => {
    for await (const chunk of openAiChunksToDsh(sseBody([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'x', arguments: '{broken' } }] } }] },
    ]))) {
      void chunk
    }
  }, /不是完整有效的 JSON/)
})

test('上游错误不泄露密钥与 URL 中的 key 参数', () => {
  const error = safeUpstreamError(403, { error: { message: 'blocked for sk-secret123' } }, 'https://host/v1/chat?key=abcdef', 'sk-secret123')
  assert.equal(error.code, 'REGION_BLOCKED')
  assert.equal(error.message.includes('sk-secret123'), false)
  assert.equal(error.message.includes('abcdef'), false)
  assert.equal(error.message.includes('key='), false)
  assert.equal(safeUpstreamError(429, '', '', '').code, 'RATE_LIMITED')
  assert.equal(safeUpstreamError(404, '', '', '').code, 'MODEL_UNAVAILABLE')
  assert.equal(safeUpstreamError(401, '', '', '').code, 'AUTH_FAILED')
})

test('Token 估算对空串返回 0', () => {
  assert.equal(estimateTokens(''), 0)
  assert.ok(estimateTokens('hello world') > 0)
})
