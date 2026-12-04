import test from 'node:test'
import assert from 'node:assert/strict'
import { toChatRequest, parseModelCatalog, createSseParser, openAiChunksToDsh, safeUpstreamError, estimateTokens } from '../src/openai.js'

const user = { role: 'user', content: [{ type: 'text', text: '你好' }], source: { kind: 'user' } }
const assistant = {
  role: 'assistant',
  content: [
    { type: 'reasoning', text: '思考' },
    { type: 'text', text: '我来读取' },
    { type: 'tool-call', id: 'call_1', name: 'read', arguments: '{"path":"a b.txt"}' },
  ],
  source: { kind: 'model', provider: 'x', model: 'y' },
}
const tool = { role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: 'file body' }], source: { kind: 'tool', callId: 'call_1' } }

test('DSH messages and tool schemas become valid OpenAI Chat requests', () => {
  const body = toChatRequest({
    model: 'm1',
    messages: [user, assistant, tool],
    system: 'system prompt',
    tools: [{ name: 'read', description: 'Read a file', parameters: { type: 'object' } }],
    maxTokens: 1234,
    temperature: 0.2,
    stop: ['END'],
    stream: true,
  })
  assert.equal(body.model, 'm1')
  assert.equal(body.stream, true)
  assert.deepEqual(body.messages[0], { role: 'system', content: 'system prompt' })
  assert.deepEqual(body.messages[1], { role: 'user', content: '你好' })
  assert.equal(body.messages[2].content, '我来读取')
  assert.equal(body.messages[2].tool_calls[0].function.arguments, '{"path":"a b.txt"}')
  assert.equal(Object.hasOwn(body.messages[2], 'reasoning_content'), false)
  assert.deepEqual(body.messages[3], { role: 'tool', tool_call_id: 'call_1', content: 'file body' })
  assert.equal(body.tools[0].type, 'function')
  assert.deepEqual(body.tools[0].function.parameters, { type: 'object' })
  assert.equal(body.max_tokens, 1234)
  assert.equal(body.stream_options.include_usage, true)
})

test('orphan tool results are removed to avoid provider 400 errors', () => {
  const body = toChatRequest({ model: 'm', messages: [tool], stream: false })
  assert.deepEqual(body.messages, [])
})

test('only explicit free models enter the keyless catalog', () => {
  const rows = parseModelCatalog({ data: [
    { id: 'paid/model', name: 'Paid', pricing: { prompt: '1' } },
    { id: 'free/model', name: 'Free', isFree: true, context_length: 12345, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['tools', 'reasoning'] },
    { id: 'named:free', name: 'Named free', pricing: { prompt: '0', completion: '0' } },
  ] })
  assert.deepEqual(rows.map(row => row.id), ['free/model', 'named:free'])
  assert.equal(rows[0].contextWindow, 12345)
  assert.deepEqual(rows[0].inputModalities, ['text', 'image'])
  assert.equal(rows[0].supportsTools, true)
  assert.equal(rows[0].mayTrainOnPrompts, undefined)
})

test('SSE parser handles split frames, CRLF, comments and [DONE]', async () => {
  const parser = createSseParser()
  const events = []
  for (const chunk of ['data: {"a":1}\r', '\n\r', ': keepalive\n\ndata: [DONE]\n\n']) {
    for (const event of parser.push(chunk)) events.push(event)
  }
  assert.deepEqual(events, [{ a: 1 }, '[DONE]'])
})

test('stream converter emits stable block indexes, deltas and one final finish', () => {
  const converter = openAiChunksToDsh()
  const chunks = []
  const raw = [
    { choices: [{ delta: { reasoning_content: 'think' } }] },
    { choices: [{ delta: { content: 'hello' } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read', arguments: '{"path":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"a"}' } }] } }] },
    { choices: [{ finish_reason: 'tool_calls' }], usage: { prompt_tokens_details: { cached_tokens: 2 }, prompt_tokens: 10, completion_tokens: 4 } },
  ]
  for (const row of raw) chunks.push(...converter.push(row))
  chunks.push(...converter.end())
  assert.equal(chunks.filter(c => c.type === 'text-delta').map(c => c.text).join(''), 'hello')
  assert.equal(chunks.filter(c => c.type === 'reasoning-delta').map(c => c.text).join(''), 'think')
  const calls = chunks.filter(c => c.type === 'tool-call-delta')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].id, 'call_1')
  assert.equal(calls.map(c => c.argumentsDelta).join(''), '{"path":"a"}')
  const usage = chunks.find(c => c.type === 'usage').usage
  assert.equal(usage.inputTokens, 8)
  assert.equal(usage.cacheReadTokens, 2)
  assert.equal(usage.outputTokens, 4)
  const finish = chunks.filter(c => c.type === 'finish')
  assert.equal(finish.length, 1)
  assert.equal(finish[0].reason.kind, 'tool-calls')
  const endedCall = chunks.find(c => c.type === 'block-end' && c.block.type === 'tool-call')
  assert.equal(endedCall.block.arguments, '{"path":"a"}')
  assert.equal(chunks.find(c => c.type === 'block-end' && c.block.type === 'text').block.text, 'hello')
  assert.equal(chunks.find(c => c.type === 'block-end' && c.block.type === 'reasoning').block.text, 'think')
})

test('malformed tool JSON fails at block end rather than being silently repaired', () => {
  const converter = openAiChunksToDsh()
  converter.push({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'f', arguments: '{bad' } }] } }] })
  assert.throws(() => converter.end(), /工具调用.*JSON/)
})

test('upstream errors remove request bodies and authorization data', () => {
  const error = safeUpstreamError(403, { error: { message: 'REGION_BLOCKED country denied' } }, 'https://secret.example/v1/chat/completions?api_key=abc', 'sk-very-secret')
  assert.equal(error.status, 403)
  assert.equal(error.code, 'REGION_BLOCKED')
  assert.match(error.message, /地区|国家/)
  assert.equal(JSON.stringify(error).includes('sk-very-secret'), false)
  assert.equal(JSON.stringify(error).includes('api_key=abc'), false)
})

test('token estimator is only a conservative local fallback', () => {
  assert.ok(estimateTokens('你好世界') >= 4)
  assert.equal(estimateTokens(''), 0)
})
