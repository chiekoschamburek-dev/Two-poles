import test from 'node:test'
import assert from 'node:assert/strict'
import llm, { apiOriginOf, shouldDisableThinking } from './llm.js'

test('账号 API 默认使用 HTTPS 回源', () => {
  assert.equal(apiOriginOf({}), 'https://origin.bupt-empty-classrom.top')
})

test('显式 HTTPS 的 API_ORIGIN 原样保留', () => {
  assert.equal(apiOriginOf({ API_ORIGIN: 'https://api.example.com/' }), 'https://api.example.com')
})

test('公网 HTTP 源站被拒绝，不能明文转发凭据', () => {
  assert.equal(apiOriginOf({ API_ORIGIN: 'http://origin.example.com' }), '')
  assert.equal(apiOriginOf({ API_ORIGIN: 'http://8.160.176.215' }), '')
})

test('本机 HTTP 只有显式放开调试时才允许', () => {
  assert.equal(apiOriginOf({ API_ORIGIN: 'http://127.0.0.1:8787' }), '')
  assert.equal(apiOriginOf({
    API_ORIGIN: 'http://127.0.0.1:8787',
    ALLOW_INSECURE_API_ORIGIN: 'true'
  }), 'http://127.0.0.1:8787')
})

test('非法 API_ORIGIN 返回空串，调用方拒绝转发', () => {
  assert.equal(apiOriginOf({ API_ORIGIN: 'not-a-url' }), '')
})

test('SiliconFlow 默认关闭思考，其他服务保持上游默认', () => {
  assert.equal(shouldDisableThinking({}, 'https://api.siliconflow.cn/v1', undefined), true)
  assert.equal(shouldDisableThinking({}, 'https://api.siliconflow.com/v1', undefined), true)
  assert.equal(shouldDisableThinking({}, 'https://api.openai.com/v1', undefined), false)
})

test('思考开关可被环境变量或请求显式覆盖', () => {
  assert.equal(shouldDisableThinking({ LLM_ENABLE_THINKING: 'true' }, 'https://api.siliconflow.cn/v1', undefined), false)
  assert.equal(shouldDisableThinking({}, 'https://api.siliconflow.cn/v1', true), false)
  assert.equal(shouldDisableThinking({}, 'https://api.openai.com/v1', false), true)
})

test('默认模型走 SiliconFlow 时上游请求关闭思考', async () => {
  const previousFetch = globalThis.fetch
  let upstreamBody = null
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    if (target.endsWith('/api/v1/llm/reserve')) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (target.endsWith('/chat/completions')) {
      upstreamBody = JSON.parse(init.body)
      return new Response(JSON.stringify({ model: 'test-model', choices: [{ message: { content: '{"message":"ok"}' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }
    return new Response('not found', { status: 404 })
  }
  try {
    const response = await llm.fetch(
      new Request('https://example.com/api/llm/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ useDefault: true, messages: [{ role: 'user', content: 'hi' }] })
      }),
      {},
      {
        LLM_DEFAULT_BASE_URL: 'https://api.siliconflow.cn/v1',
        LLM_DEFAULT_API_KEY: 'test-key',
        LLM_DEFAULT_MODEL: 'test-model',
        API_ORIGIN: 'https://origin.example.com',
        LLM_RESERVE_SECRET: 'reserve-secret'
      }
    )
    const text = await response.text()
    assert.equal(response.status, 200)
    assert.deepEqual(JSON.parse(text.trim()), { text: '{"message":"ok"}', model: 'test-model' })
    assert.equal(upstreamBody.enable_thinking, false)
  } finally {
    globalThis.fetch = previousFetch
  }
})