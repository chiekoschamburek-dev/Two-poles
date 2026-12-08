// 体重/体成分 路由：一天一条，同一天再次录入按修正处理（按 date upsert）。
// 与训练/餐食一致：删除是软删，墓碑通过 /sync 的 deleted 下发。
export function createBodyMetricsRoutes(api) {
  const {
    assert,
    db,
    fail,
    idempotencyResult,
    isDate,
    nowIso,
    pagination,
    randomUUID,
    saveIdempotency,
    sendEmpty,
    sendJson,
    stringOrNull
  } = api

  function metricJson(row) {
    if (!row) return null
    return {
      id: row.id,
      serverId: row.id,
      clientId: row.client_id,
      userId: row.user_id,
      date: row.date,
      weightKg: row.weight_kg,
      bodyFatPct: row.body_fat_pct ?? undefined,
      note: row.note ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }
  }

  function findMetric(db, userId, id) {
    return db.prepare('SELECT * FROM body_metrics WHERE user_id = ? AND (id = ? OR client_id = ?)').get(userId, id, id)
  }

  return async function handleBodyMetrics(request, req, res) {
    const { path, method, body, url, user } = request

    if (path === '/body-metrics' && method === 'GET') {
      const { limit, offset } = pagination(url)
      const rows = db
        .prepare(
          `SELECT * FROM body_metrics WHERE user_id = ? AND deleted_at IS NULL
           ORDER BY date DESC LIMIT ? OFFSET ?`
        )
        .all(user.id, limit + 1, offset)
      const page = rows.slice(0, limit)
      return sendJson(res, 200, {
        weighIns: page.map(metricJson),
        nextOffset: rows.length > limit ? offset + limit : null
      })
    }

    if (path === '/body-metrics' && method === 'POST') {
      const idKey = String(req.headers['idempotency-key'] ?? '') || null
      const cached = idempotencyResult(db, user.id, idKey, method, path)
      if (cached) return sendJson(res, cached.status, cached.body)
      const raw = body.weighIn && typeof body.weighIn === 'object' ? body.weighIn : body
      const date = isDate(raw.date) ? raw.date : null
      assert(date, '体重记录缺少日期')
      const weight = Number(raw.weightKg)
      assert(Number.isFinite(weight) && weight >= 20 && weight <= 400, '体重必须在 20–400 kg 之间')
      const bodyFat =
        raw.bodyFatPct === null || raw.bodyFatPct === undefined || raw.bodyFatPct === ''
          ? null
          : Number(raw.bodyFatPct)
      assert(bodyFat === null || (Number.isFinite(bodyFat) && bodyFat >= 3 && bodyFat <= 70), '体脂率必须在 3–70% 之间')

      const clientId = stringOrNull(raw.clientId || raw.id, 100) ?? randomUUID()
      const sameDay = db
        .prepare('SELECT * FROM body_metrics WHERE user_id = ? AND date = ?')
        .get(user.id, date)
      const sameClient = db
        .prepare('SELECT * FROM body_metrics WHERE user_id = ? AND client_id = ?')
        .get(user.id, clientId)
      const existing = sameDay ?? sameClient
      if (existing?.deleted_at) {
        fail('conflict', 409, '这条体重记录已删除，不能再用同一个 clientId 或日期重建', {
          deletedAt: existing.deleted_at
        })
      }
      const now = nowIso()
      if (existing) {
        // 同一天或同一 clientId：更新而不是新增，避免两台设备各插一条
        db.prepare(`
          UPDATE body_metrics SET weight_kg = ?, body_fat_pct = ?, note = ?, updated_at = ?
          WHERE id = ?
        `).run(weight, bodyFat, stringOrNull(raw.note, 200), now, existing.id)
        const result = { status: 200, body: { weighIn: metricJson(findMetric(db, user.id, existing.id)) } }
        saveIdempotency(db, user.id, idKey, method, path, result.status, result.body)
        return sendJson(res, result.status, result.body)
      }
      const id = randomUUID()
      db.prepare(`
        INSERT INTO body_metrics (id, client_id, user_id, date, weight_kg, body_fat_pct, note, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, clientId, user.id, date, weight, bodyFat, stringOrNull(raw.note, 200), now, now)
      const result = { status: 201, body: { weighIn: metricJson(findMetric(db, user.id, id)) } }
      saveIdempotency(db, user.id, idKey, method, path, result.status, result.body)
      return sendJson(res, result.status, result.body)
    }

    const metricPath = /^\/body-metrics\/([^/]+)$/.exec(path)
    if (metricPath && method === 'DELETE') {
      const row = findMetric(db, user.id, decodeURIComponent(metricPath[1]))
      if (!row) fail('not_found', 404, '体重记录不存在')
      db.prepare('UPDATE body_metrics SET deleted_at = ?, updated_at = ? WHERE id = ?').run(nowIso(), nowIso(), row.id)
      return sendEmpty(res, 204)
    }

    return false
  }
}