import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createApiServer } from './http/app.mjs'

const api = createApiServer({ dbPath: ':memory:', secret: 'data-version-test-secret' })
await new Promise((resolve) => api.server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${api.server.address().port}/api/v1`

const cookieOf = (response) => {
  const values = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie')].filter(Boolean)
  const first = values.find((value) => value.startsWith('twopoles_refresh='))
  return first ? first.split(';')[0] : ''
}

let dataVersion = 0
async function request(path, { method = 'GET', body, token, cookie, idempotencyKey, clientVersion } = {}) {
  const headers = {}
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (token) headers.authorization = `Bearer ${token}`
  if (cookie) headers.cookie = cookie
  if (idempotencyKey) headers['idempotency-key'] = idempotencyKey
  if (method !== 'GET' && method !== 'HEAD') headers['x-data-version'] = String(clientVersion ?? dataVersion)
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const headerVersion = response.headers.get('x-data-version')
  const parsed = headerVersion === null ? null : Number.parseInt(headerVersion, 10)
  if (parsed !== null && Number.isFinite(parsed)) dataVersion = Math.max(dataVersion, parsed)
  const type = response.headers.get('content-type') ?? ''
  const payload = type.includes('application/json') ? await response.json() : await response.text()
  return { status: response.status, body: payload, setCookie: cookieOf(response), dataVersion: parsed }
}

const identifier = `version-${Date.now()}@example.com`
const password = 'correct-horse'
const registered = await request('/auth/register', { method: 'POST', body: { identifier, password } })
const login = await request('/auth/login', { method: 'POST', body: { identifier, password } })
assert.equal(registered.status, 200)
assert.equal(login.status, 200)

const device1 = { token: registered.body.accessToken, cookie: registered.setCookie }
const device2 = { token: login.body.accessToken, cookie: login.setCookie }
const sessionBody = {
  session: { clientId: 'pre-wipe-client', date: '2026-11-30', exerciseName: '深蹲', type: '力量' }
}

test('清除会递增账号数据纪元，旧队列写入被拒绝', async () => {
  const created = await request('/sessions', {
    method: 'POST',
    token: device2.token,
    cookie: device2.cookie,
    idempotencyKey: 'pre-wipe-idem',
    clientVersion: 0,
    body: sessionBody
  })
  assert.equal(created.status, 201)

  const first = await request('/data/wipe', { method: 'POST', token: device1.token, cookie: device1.cookie, clientVersion: 0, body: {} })
  assert.equal(first.status, 202)
  const second = await request('/data/wipe', {
    method: 'POST',
    token: device1.token,
    cookie: device1.cookie,
    clientVersion: 0,
    body: { confirmToken: first.body.confirmToken }
  })
  assert.equal(second.status, 204)
  assert.equal(second.dataVersion, 1, '清除响应头带新纪元')

  // 第二台设备的会话仍然有效，但同步能拿到新纪元，且没有软删墓碑可依赖
  const sync = await request('/sync', { token: device2.token, cookie: device2.cookie })
  assert.equal(sync.status, 200)
  assert.equal(sync.body.dataVersion, 1)
  assert.equal(sync.body.deleted.sessions.length, 0, '硬删除不会产生软删墓碑')

  // 清除前排队的写入（旧纪元）必须被拒绝
  const stale = await request('/sessions', {
    method: 'POST',
    token: device2.token,
    cookie: device2.cookie,
    idempotencyKey: 'pre-wipe-idem',
    clientVersion: 0,
    body: sessionBody
  })
  assert.equal(stale.status, 409)
  assert.equal(stale.body.code, 'data_stale')
  assert.equal(stale.body.detail.dataVersion, 1)

  // 拿到新纪元后的正常写入仍然可用
  const fresh = await request('/sessions', {
    method: 'POST',
    token: device2.token,
    cookie: device2.cookie,
    clientVersion: 1,
    body: sessionBody
  })
  assert.equal(fresh.status, 201)
})

after(() => api.close())