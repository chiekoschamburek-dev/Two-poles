import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { motionGlmPlugin } from './motion-glm.mjs'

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

test('GLM receives only approved result fields, and malformed responses stay an API error', async t => {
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
        content: received.length === 1
          ? '```json\n{"summary":"这段步行测量包含 13 个步态周期。","suggestions":["下次可用同一机位复拍作对照。"]}\n```'
          : '没有返回 JSON'
      } }]
    }))
  })

  const settings = {
    MOTION_GLM_BASE_URL: `${gateway}/v1`,
    MOTION_GLM_API_KEY: 'unit-test-key',
    MOTION_GLM_MODEL: 'test-glm'
  }
  let middleware
  const original = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]))
  try {
    Object.assign(process.env, settings)
    motionGlmPlugin(process.cwd()).configureServer({ middlewares: { use: handle => { middleware = handle } } })()
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  const service = await listen(t, (req, res) => middleware(req, res, () => { res.writeHead(404).end() }))
  const endpoint = `${service}/api/motion/interpret`
  const body = {
    action: '步行', view: '斜侧', mode: 'with-rules', gaitCycles: 13,
    metrics: [{ label: '步频', value: 126, unit: '步/分', keyframeRef: 'local-frame' }],
    findings: [{ level: 'official', title: '不适用的观察', detail: '不应发送' }],
    rawVideo: 'local-video', landmarks: [{ x: 0 }], fileName: 'local-filename.mp4'
  }
  const post = (content, headers = {}) => fetch(endpoint, {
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
    metrics: [{ label: '步频', value: 126, unit: '步/分' }], findings: [], limitations: []
  })
  assert.equal((await post(body)).status, 502)
})
