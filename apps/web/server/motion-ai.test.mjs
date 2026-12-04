import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { motionAiPlugin } from './motion-ai.mjs'

async function listen(t, handle) {
  const server = createServer(handle)
  t.after(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${server.address().port}`
}

function configureMiddleware(settings) {
  const original = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]))
  let middleware
  try {
    for (const [key, value] of Object.entries(settings)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    motionAiPlugin(process.cwd()).configureServer({ middlewares: { use: handle => { middleware = handle } } })()
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  return (req, res) => middleware(req, res, () => { res.writeHead(404).end() })
}

test('AI receives only approved result fields, and malformed responses stay an API error', async t => {
  const received = []
  const gateway = await listen(t, async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    received.push({
      url: req.url,
      authorization: req.headers.authorization,
      request: JSON.parse(Buffer.concat(chunks).toString('utf8'))
    })
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({
      choices: [{ message: {
        reasoning_content: '内部推理',
        content: received.length === 2
          ? '没有返回 JSON'
          : '```json\n{"summary":"这段步行测量包含 13 个步态周期。","suggestions":["下次可用同一机位复拍作对照。"]}\n```'
      } }]
    }))
  })

  const legacySettings = {
    MOTION_GLM_BASE_URL: `${gateway}/legacy`,
    MOTION_GLM_API_KEY: 'legacy-test-key',
    MOTION_GLM_MODEL: 'legacy-test-glm'
  }
  const service = await listen(t, configureMiddleware({
    ...legacySettings,
    MOTION_AI_BASE_URL: `${gateway}/v1`,
    MOTION_AI_API_KEY: 'unit-test-key',
    MOTION_AI_MODEL: 'test-glm'
  }))
  const endpoint = `${service}/api/motion/interpret`
  const body = {
    action: '步行', view: '斜侧', mode: 'with-rules', gaitCycles: 13,
    metrics: [{ label: '步频', value: 2.1, unit: '步/秒', keyframeRef: 'local-frame' }],
    findings: [{ level: 'official', title: '不适用的观察', detail: '不应发送' }],
    rawVideo: 'local-video', landmarks: [{ x: 0 }], fileName: 'local-filename.mp4'
  }
  const post = (content, headers = {}, url = endpoint) => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(content)
  })

  assert.equal((await post(body, { Origin: 'https://another.example' })).status, 403)
  assert.equal((await post(null)).status, 400)
  assert.equal((await post({ ...body, large: 'A'.repeat(17_000) })).status, 413)
  assert.equal(received.length, 0)

  const ok = await post(body)
  assert.equal(ok.status, 200)
  assert.deepEqual(await ok.json(), { summary: '这段步行测量包含 13 个步态周期。', suggestions: ['下次可用同一机位复拍作对照。'] })
  const [first] = received
  assert.equal(first.url, '/v1/chat/completions')
  assert.equal(first.authorization, 'Bearer unit-test-key')
  assert.equal(first.request.model, 'test-glm')
  assert.deepEqual(JSON.parse(first.request.messages[1].content), {
    action: '步行', view: '斜侧', mode: 'measurement-only', lowConfidence: false,
    repetitions: null, gaitCycles: 13, holdSeconds: null,
    metrics: [{ label: '步频', value: 2.1, unit: '步/秒' }], findings: [], limitations: []
  })
  const malformed = await post(body)
  assert.equal(malformed.status, 502)
  assert.deepEqual(await malformed.json(), { error: 'AI 返回的解读格式不完整，请重试。' })

  const legacyService = await listen(t, configureMiddleware({
    ...legacySettings,
    MOTION_AI_BASE_URL: undefined,
    MOTION_AI_API_KEY: undefined,
    MOTION_AI_MODEL: undefined
  }))
  const legacy = await post(body, {}, `${legacyService}/api/motion/interpret`)
  assert.equal(legacy.status, 200)
  await legacy.json()
  const legacyRequest = received.at(-1)
  assert.equal(legacyRequest.url, '/legacy/chat/completions')
  assert.equal(legacyRequest.authorization, 'Bearer legacy-test-key')
  assert.equal(legacyRequest.request.model, 'legacy-test-glm')
})
