// 默认模型代理的额度预占：边缘函数在调用上游前先来这里扣一次预算。
// 公开路由（本机优先用户没有账号也要能用），用全局日预算 + 调用方日/分钟限额兜底。
export function createLlmRoutes(api) {
  const {
    allow,
    db,
    llmDailyLimit,
    llmIpDailyLimit,
    llmIpMinuteLimit,
    llmReserveSecret,
    sendJson,
    todayIso,
    transaction
  } = api
  return async function handleLlm(request, req, res) {
    const { path, method, ip } = request
    if (path !== '/llm/reserve' || method !== 'POST') return false

    // 预占接口只给自家的边缘函数用：默认必须带共享密钥。
    // 之前只在配置了密钥时才校验，等于默认对外开放——任何人都能把全局日额度刷空。
    // 本机调试可用 LLM_RESERVE_OPEN=true 显式放开，生产不要这么配。
    const reserveOpen = process.env.LLM_RESERVE_OPEN === 'true'
    if (!llmReserveSecret && !reserveOpen) {
      return sendJson(res, 403, {
        code: 'forbidden',
        message: '预占接口未配置共享密钥，已拒绝外部调用'
      })
    }
    if (llmReserveSecret) {
      const provided = String(req.headers['x-llm-reserve-secret'] ?? '')
      if (provided !== llmReserveSecret) return sendJson(res, 403, { code: 'forbidden', message: '额度服务密钥无效' })
    }

    if (!allow(`llm-minute:${ip}`, llmIpMinuteLimit, 60_000)) {
      return sendJson(res, 429, { code: 'rate_limited', message: '模型调用过于频繁，请稍后再试' })
    }

    const day = todayIso()
    const result = transaction(db, () => {
      const read = (scope) => Number(
        db.prepare('SELECT requests FROM llm_usage WHERE day = ? AND scope = ?').get(day, scope)?.requests ?? 0
      )
      const global = read('global')
      if (global >= llmDailyLimit) return { ok: false, reason: 'global', remaining: 0 }
      const ipScope = `ip:${ip}`
      if (read(ipScope) >= llmIpDailyLimit) return { ok: false, reason: 'ip', remaining: 0 }
      const bump = (scope) => db.prepare(`
        INSERT INTO llm_usage (day, scope, requests) VALUES (?, ?, 1)
        ON CONFLICT(day, scope) DO UPDATE SET requests = requests + 1
      `).run(day, scope)
      bump('global')
      bump(ipScope)
      return { ok: true, remaining: llmDailyLimit - global - 1 }
    })

    if (!result.ok) {
      return sendJson(res, 429, {
        code: 'llm_budget_exhausted',
        message: result.reason === 'global' ? '今日模型调用总额度已用完' : '今日个人模型调用额度已用完',
        detail: { reason: result.reason }
      })
    }
    return sendJson(res, 200, { ok: true, remaining: result.remaining })
  }
}