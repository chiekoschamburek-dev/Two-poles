// 阿里云 ESA「函数和 Pages」的边缘函数入口。
// 控制台/esa.jsonc 的 entry 指向本文件，运行时签名：
//   export default { async fetch(request, context, env) { ... } }
// 默认模型变量从函数变量 env 读取（不是 Pages 的构建环境变量）：
//   LLM_DEFAULT_BASE_URL / LLM_DEFAULT_API_KEY / LLM_DEFAULT_MODEL
const MAX_BODY = 6_000_000
const TIMEOUT_MS = 100_000

function readEnv(env, key) {
  if (env && typeof env[key] === 'string' && env[key]) return env[key]
  if (typeof process !== 'undefined' && process.env && typeof process.env[key] === 'string') {
    return process.env[key]
  }
  return ''
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  })
}

function defaultConfig(env) {
  return {
    baseUrl: (readEnv(env, 'LLM_DEFAULT_BASE_URL') || readEnv(env, 'LLM_BASE_URL'))
      .trim()
      .replace(/\/+$/, ''),
    apiKey: readEnv(env, 'LLM_DEFAULT_API_KEY') || readEnv(env, 'LLM_API_KEY'),
    model: (readEnv(env, 'LLM_DEFAULT_MODEL') || readEnv(env, 'LLM_MODEL')).trim()
  }
}

/** OpenAI 兼容实现里 content 可能是字符串，也可能是 [{type:'text',text}] 数组 */
function messageText(message) {
  const content = message && message.content
  if (typeof content === 'string' && content.trim()) return content
  if (Array.isArray(content)) {
    const text = content
      .map(part => typeof part === 'string' ? part : (part && typeof part.text === 'string' ? part.text : ''))
      .join('')
    if (text.trim()) return text
  }
  // 推理型模型偶尔只填 reasoning_content；仍然让前端尝试解析其中的 JSON
  const reasoning = message && message.reasoning_content
  return typeof reasoning === 'string' ? reasoning : ''
}

function isPrivateHost(hostname) {
  const host = hostname.toLowerCase()
  if (host === 'localhost' || host === '0.0.0.0' || host === '[::1]' || host === '::1') return true
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)) return true
  const m = /^172\.(\d{1,2})\./.exec(host)
  return !!m && Number(m[1]) >= 16 && Number(m[1]) <= 31
}

/**
 * 推理型模型默认会先输出思维链，助手/排课/识别都是要求短 JSON 的结构化任务，
 * 思考阶段可能把单次请求拖到超过网关超时。SiliconFlow 兼容 enable_thinking=false，
 * 默认对这类结构化调用关闭思考；需要保留思考时设 LLM_ENABLE_THINKING=true，
 * 或由请求体显式传 enableThinking。
 */
export function shouldDisableThinking(env, baseUrl, explicit) {
  if (explicit === true) return false
  if (explicit === false) return true
  if (readEnv(env, 'LLM_ENABLE_THINKING') === 'true') return false
  try {
    const host = new URL(baseUrl).hostname.toLowerCase()
    return host === 'siliconflow.cn' || host.endsWith('.siliconflow.cn') || host.endsWith('.siliconflow.com')
  } catch {
    return false
  }
}

/** Node 源站地址：函数变量 API_ORIGIN 优先，默认走 DNS-only 的 origin 子域（ESA 禁止 fetch 裸 IP）。 */
function rawOriginOf(env) {
  return (readEnv(env, 'API_ORIGIN') || 'http://origin.bupt-empty-classrom.top').replace(/\/+$/, '')
}

/**
 * 账号 API 的回源地址。默认必须是 HTTPS：浏览器到 ESA 虽然是 HTTPS，
 * 但边缘到源站这一段如果走 HTTP，Authorization / Cookie / 请求体都会在公网明文传输。
 * 本机代理调试可以显式设 ALLOW_INSECURE_API_ORIGIN=true 放行 localhost。
 * 返回空字符串表示配置不安全，调用方必须拒绝转发，不能静默降级。
 */
export function apiOriginOf(env) {
  const configured = (readEnv(env, 'API_ORIGIN') || 'https://origin.bupt-empty-classrom.top').replace(/\/+$/, '')
  let url
  try { url = new URL(configured) } catch { return '' }
  if (url.protocol === 'https:') return configured
  const local = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname)
  if (url.protocol === 'http:' && local && readEnv(env, 'ALLOW_INSECURE_API_ORIGIN') === 'true') return configured
  return ''
}

/** 静态资产（APK/HTML 兜底）不携带凭据，允许沿用原有 HTTP 源站。 */
function assetOriginOf(env) {
  const configured = rawOriginOf(env)
  try {
    const url = new URL(configured)
    return url.protocol === 'https:' || url.protocol === 'http:' ? configured : ''
  } catch {
    return ''
  }
}

function spaFallback(request, env) {
  const url = new URL(request.url)
  const accept = request.headers.get('accept') || ''
  const isNavigation = request.method === 'GET' && accept.includes('text/html')
  if (!isNavigation) return new Response('Not Found', { status: 404 })
  if (url.pathname === '/index.html' && request.headers.get('x-esa-spa') === '1') {
    return new Response('Not Found', { status: 404 })
  }
  // 函数路由会接管一切路径：自取 /index.html 会再次进入函数、被上面的守卫拦成 404，
  // 所以从 Node 源站取同一份 dist 的 index.html（try_files 永远 200）；源站不可达时维持原 404。
  const origin = apiOriginOf(env)
  if (!origin) return new Response('Not Found', { status: 404 })
  return fetch(origin + '/index.html', { headers: { 'x-esa-spa': '1' } })
    .catch(() => new Response('Not Found', { status: 404 }))
}

/**
 * 默认模型调用前向 Node API 预占当日额度。
 * 额度服务不可用时不放行：宁可模型暂时不可用，也不让公开入口无上限消耗项目预算。
 */
async function reserveQuota(env, model) {
  const origin = apiOriginOf(env)
  if (!origin) return { ok: false, status: 503, error: '账号 API 的 API_ORIGIN 必须使用 HTTPS，无法调用额度服务' }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5_000)
  try {
    const headers = { 'Content-Type': 'application/json' }
    const secret = readEnv(env, 'LLM_RESERVE_SECRET')
    if (secret) headers['x-llm-reserve-secret'] = secret
    const response = await fetch(`${origin}/api/v1/llm/reserve`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model }),
      signal: controller.signal
    })
    if (response.ok) return { ok: true }
    let message = ''
    try {
      const body = await response.json()
      message = body?.error || body?.message || ''
    } catch { /* 额度服务返回了非 JSON */ }
    if (response.status === 429) return { ok: false, status: 429, error: message || '今日模型调用额度已用完' }
    if (response.status === 403) return { ok: false, status: 503, error: '额度服务密钥不一致，请检查 LLM_RESERVE_SECRET' }
    return { ok: false, status: 503, error: message || `额度服务不可用（${response.status}）` }
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'AbortError'
    return { ok: false, status: 503, error: aborted ? '额度服务超时' : '额度服务不可达' }
  } finally {
    clearTimeout(timer)
  }
}

async function handleChat(request, env) {
  // 整体预算覆盖额度预占与上游等待：必须在客户端 120 秒超时和网关 120 秒上限之前
  // 返回可读的错误 JSON，而不是让连接被两端掐断变成无信息的“回复超时”。
  const deadlineAt = Date.now() + TIMEOUT_MS
  const declaredLength = Number(request.headers.get('content-length') || 0)
  if (declaredLength > MAX_BODY) {
    return json(413, { error: '请求体过大；照片识别请先压缩到 1024px 内' })
  }

  let raw
  try {
    raw = await request.text()
  } catch {
    return json(400, { error: '读取请求体失败' })
  }
  if (raw.length > MAX_BODY) {
    return json(413, { error: '请求体过大；照片识别请先压缩到 1024px 内' })
  }

  let body
  try {
    body = JSON.parse(raw || '{}')
  } catch {
    return json(400, { error: '请求体不是合法 JSON' })
  }

  const messages = Array.isArray(body.messages) ? body.messages : []
  if (!messages.length) return json(400, { error: '缺少 messages' })

  const defaults = defaultConfig(env)
  const wantDefault = body.useDefault === true || !body.baseUrl || !body.model
  let chosen

  if (wantDefault) {
    chosen = defaults
  } else {
    if (readEnv(env, 'ALLOW_CUSTOM_LLM_PROXY') !== 'true') {
      return json(403, {
        error: '生产环境未开启自定义模型代理；请在函数变量配置 LLM_DEFAULT_*，或在设置页切到内置模型。'
      })
    }
    chosen = {
      baseUrl: String(body.baseUrl || '').trim().replace(/\/+$/, ''),
      apiKey: String(body.apiKey || ''),
      model: String(body.model || '').trim()
    }
    if (!/^https:\/\//i.test(chosen.baseUrl)) {
      return json(400, { error: '自定义 base_url 必须使用 https' })
    }
    try {
      if (isPrivateHost(new URL(chosen.baseUrl).hostname)) {
        return json(400, { error: '自定义 base_url 不能指向本机或内网地址' })
      }
    } catch {
      return json(400, { error: '自定义 base_url 不是合法 URL' })
    }
  }

  if (!chosen.baseUrl || !chosen.model) {
    return json(503, {
      error: '没有可用的默认模型：请在 ESA 函数变量配置 LLM_DEFAULT_BASE_URL / LLM_DEFAULT_MODEL / LLM_DEFAULT_API_KEY'
    })
  }
  if (!/^https?:\/\//i.test(chosen.baseUrl)) {
    return json(400, { error: 'base_url 必须以 http:// 或 https:// 开头' })
  }

  // 只有使用服务端默认模型（项目出钱）才预占额度；用户自带 key 的自定义代理不占预算。
  if (wantDefault) {
    const quota = await reserveQuota(env, chosen.model)
    if (!quota.ok) return json(quota.status, { error: quota.error })
  }

  const encoder = new TextEncoder()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(1_000, deadlineAt - Date.now()))
  let alive = true
  let heartbeat = undefined

  // ESA 网关 10 秒内收不到任何数据就会断开。模型的正常延迟可能超过 10 秒，
  // 所以开一个 4 秒的空格心跳；JSON 允许前导空白，前端 json() 能正常解析。
  const keepAlive = (ctrl) => {
    if (!alive) return
    try {
      ctrl.enqueue(encoder.encode(' '))
    } catch {
      alive = false
      controller.abort()
      return
    }
    heartbeat = setTimeout(() => keepAlive(ctrl), 4_000)
  }

  if (request.signal?.aborted) controller.abort()
  request.signal?.addEventListener?.('abort', () => {
    alive = false
    if (heartbeat !== undefined) clearTimeout(heartbeat)
    if (!controller.signal.aborted) controller.abort()
  }, { once: true })

  const upstreamBody = {
    model: chosen.model,
    messages,
    temperature: typeof body.temperature === 'number' ? body.temperature : 0.4,
    stream: false
  }
  if (typeof body.max_tokens === 'number' && body.max_tokens > 0) upstreamBody.max_tokens = body.max_tokens
  if (shouldDisableThinking(env, chosen.baseUrl, body.enableThinking)) upstreamBody.enable_thinking = false

  // 模型结果随后写入同一个流；上游错误也写成 {error}，前端统一处理。
  const stream = new ReadableStream({
    async start(ctrl) {
      keepAlive(ctrl)
      try {
        const upstream = await fetch(`${chosen.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(chosen.apiKey ? { Authorization: `Bearer ${chosen.apiKey}` } : {})
          },
          body: JSON.stringify(upstreamBody),
          signal: controller.signal
        })

        const text = await upstream.text()
        if (!upstream.ok) {
          let detail = text.slice(0, 400)
          try {
            const parsed = JSON.parse(text)
            detail = parsed?.error?.message || parsed?.message || detail
          } catch { /* 上游不是 JSON */ }
          ctrl.enqueue(encoder.encode(JSON.stringify({ error: `上游 ${upstream.status}：${detail}` })))
          return
        }

        let data
        try {
          data = JSON.parse(text)
        } catch {
          ctrl.enqueue(encoder.encode(JSON.stringify({ error: '上游返回的不是 JSON' })))
          return
        }
        const content = messageText(data?.choices?.[0]?.message)
        if (!content.trim()) {
          ctrl.enqueue(encoder.encode(JSON.stringify({ error: '上游没有返回 content' })))
          return
        }
        ctrl.enqueue(encoder.encode(JSON.stringify({ text: content, model: data?.model ?? chosen.model })))
      } catch (e) {
        const aborted = e instanceof Error && e.name === 'AbortError'
        const msg = e instanceof Error ? e.message : String(e)
        if (alive) {
          try {
            ctrl.enqueue(encoder.encode(JSON.stringify({
              error: aborted ? '模型请求超时' : `转发失败：${msg}`
            })))
          } catch {
            /* 客户端已经断开，不用再写错误 */
          }
        }
      } finally {
        alive = false
        if (heartbeat !== undefined) clearTimeout(heartbeat)
        clearTimeout(timer)
        try { ctrl.close() } catch { /* 流已被取消 */ }
      }
    }
  })

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  })
}

export default {
  async fetch(request, context, env) {
    const effectiveEnv = env || (context && context.env) || (typeof process !== 'undefined' ? process.env : {}) || {}
    const url = new URL(request.url)
    const path = url.pathname.replace(/\/+$/, '') || '/'

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type'
        }
      })
    }

    if (path === '/api/llm/ping') {
      if (request.method !== 'GET') return json(405, { error: '只接受 GET' })
      const cfg = defaultConfig(effectiveEnv)
      return json(200, {
        ok: true,
        runtime: 'aliyun-esa-pages-function',
        hasBaseUrl: !!cfg.baseUrl,
        hasModel: !!cfg.model,
        hasApiKey: !!cfg.apiKey
      })
    }

    if (path === '/api/llm/status') {
      if (request.method !== 'GET') return json(405, { error: '只接受 GET' })
      const cfg = defaultConfig(effectiveEnv)
      return json(200, { available: !!cfg.baseUrl && !!cfg.model, model: cfg.model || null })
    }

    if (path === '/api/llm/chat') {
      if (request.method !== 'POST') return json(405, { error: '只接受 POST' })
      return handleChat(request, effectiveEnv)
    }

    // 账号与同步 API、APK 下载：本站点由边缘函数接管路由，ESA 的「DNS 记录（源站改写）」回源规则
    // 对函数路由的流量不生效，所以在这里把 /api/v1/* 与 /apk/* 原样转发到有持久磁盘的 Node 主机。
    // 注意：ESA 运行时禁止 fetch 裸 IP（防 SSRF），源站必须用域名——默认走
    // origin.bupt-empty-classrom.top（DNS 仅解析、直指 Node 主机，不开代理加速），
    // 换服务器时改这条 DNS 记录的值，或改函数变量 API_ORIGIN，无需重新发版。
    if (path.startsWith('/api/v1/')) {
      const origin = apiOriginOf(effectiveEnv)
      if (!origin) {
        return json(503, {
          error: '账号 API 的 API_ORIGIN 必须使用 HTTPS；当前配置会明文转发 Authorization/Cookie。请给源站配置 TLS，或显式设置 ALLOW_INSECURE_API_ORIGIN=true 仅用于本机调试。'
        })
      }
      const hasBody = request.method !== 'GET' && request.method !== 'HEAD'
      return fetch(origin + url.pathname + url.search, {
        method: request.method,
        headers: request.headers,
        body: hasBody ? await request.arrayBuffer() : undefined
      })
    }
    if (path.startsWith('/apk/')) {
      const origin = assetOriginOf(effectiveEnv)
      if (!origin) return json(404, { error: '静态资产源站未配置' })
      const hasBody = request.method !== 'GET' && request.method !== 'HEAD'
      return fetch(origin + url.pathname + url.search, {
        method: request.method,
        headers: request.headers,
        body: hasBody ? await request.arrayBuffer() : undefined
      })
    }

    if (path.startsWith('/api/')) return json(404, { error: '接口不存在' })

    return spaFallback(request, effectiveEnv)
  }
}
