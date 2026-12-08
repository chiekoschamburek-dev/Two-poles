import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createApiServer } from './http/app.mjs'

const RESERVE_SECRET = 'test-reserve-secret'
const servers = []
async function start(options = {}) {
  const api = createApiServer({
    dbPath: ':memory:',
    secret: 'llm-budget-test-secret',
    llmReserveSecret: RESERVE_SECRET,
    ...options
  })
  await new Promise((resolve) => api.server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${api.server.address().port}/api/v1`
  servers.push(api)
  return base
}

async function reserve(base, headers = { 'x-llm-reserve-secret': RESERVE_SECRET }) {
  const response = await fetch(`${base}/llm/reserve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ model: 'test-model' })
  })
  const body = await response.json()
  return { status: response.status, body }
}

test('未配置共享密钥时预占接口默认拒绝外部调用', async () => {
  const base = await start({ llmReserveSecret: '' })
  const denied = await reserve(base, {})
  assert.equal(denied.status, 403)
  assert.equal(denied.body.code, 'forbidden')
  // 显式放开只用于本机调试
  process.env.LLM_RESERVE_OPEN = 'true'
  try {
    const open = await reserve(base, {})
    assert.equal(open.status, 200)
  } finally {
    delete process.env.LLM_RESERVE_OPEN
  }
})

test('全局日预算用完后拒绝继续调用', async () => {
  const base = await start({ llmDailyLimit: 2, llmIpDailyLimit: 10, llmIpMinuteLimit: 100 })
  assert.equal((await reserve(base)).status, 200)
  assert.equal((await reserve(base)).status, 200)
  const third = await reserve(base)
  assert.equal(third.status, 429)
  assert.equal(third.body.code, 'llm_budget_exhausted')
  assert.equal(third.body.detail.reason, 'global')
})

test('单个调用方的日预算独立限额', async () => {
  const base = await start({ llmDailyLimit: 100, llmIpDailyLimit: 1, llmIpMinuteLimit: 100 })
  assert.equal((await reserve(base)).status, 200)
  const second = await reserve(base)
  assert.equal(second.status, 429)
  assert.equal(second.body.detail.reason, 'ip')
})

test('单个调用方的分钟限流', async () => {
  const base = await start({ llmDailyLimit: 100, llmIpDailyLimit: 100, llmIpMinuteLimit: 1 })
  assert.equal((await reserve(base)).status, 200)
  const second = await reserve(base)
  assert.equal(second.status, 429)
  assert.equal(second.body.code, 'rate_limited')
})

test('配置共享密钥后，未带密钥的预占请求被拒绝', async () => {
  const base = await start({ llmDailyLimit: 10, llmIpDailyLimit: 10, llmIpMinuteLimit: 10, llmReserveSecret: 'shared-secret' })
  assert.equal((await reserve(base)).status, 403)
  assert.equal((await reserve(base, { 'x-llm-reserve-secret': 'shared-secret' })).status, 200)
})

after(async () => {
  await Promise.all(servers.map((api) => api.close()))
})