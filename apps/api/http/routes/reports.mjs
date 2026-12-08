// 周报与同步 路由：从 createApiServer 的闭包里拿依赖，逻辑与拆分前逐行一致。
// 约定：命中并写完响应就返回（返回值 !== false）；没命中返回 false，交给下一个分组。
export function createReportsRoutes(api) {
  const {
    analysisJson,
    buildWeeklyReport,
    dataVersionOf,
    db,
    fail,
    isoLocal,
    latestPlan,
    mealJson,
    mealRowsForWeek,
    mondayOf,
    nowIso,
    planJson,
    privacyJson,
    profileJson,
    readItems,
    sendJson,
    sessionJson,
    sessionRowsForWeek,
    todayIso,
    weekDates
  } = api
  return async function handleReports(request, req, res) {
    const { path, method, body, ip, url, user } = request

    if (path === '/reports/weekly' && method === 'GET') {
      const start = mondayOf(url.searchParams.get('start') ?? todayIso())
      if (!start) fail('validation_failed', 400, 'start 参数不是有效日期')
      const plan = latestPlan(db, user.id, isoLocal(start))
      const days = weekDates(start)
      const from = isoLocal(days[0])
      const to = isoLocal(days.at(-1))
      const report = buildWeeklyReport({
        start: from,
        userId: user.id,
        sessions: sessionRowsForWeek(db, user.id, from, to),
        meals: mealRowsForWeek(db, user.id, from, to),
        planItems: plan?.items ?? []
      })
      return sendJson(res, 200, { report })
    }

    if (path === '/sync' && method === 'GET') {
      const since = url.searchParams.get('since')
      const serverTime = nowIso()
      // 分页只影响单次响应大小，不改变增量语义：调用方不传 limit 时维持整包返回。
      const rawLimit = Number(url.searchParams.get('limit') ?? 0)
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 500) : 0
      const rawOffset = Number(url.searchParams.get('offset') ?? 0)
      const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0
      const page = (sql, ...params) => {
        if (!limit) return { rows: db.prepare(sql).all(...params), hasMore: false }
        const rows = db.prepare(`${sql} LIMIT ? OFFSET ?`).all(...params, limit + 1, offset)
        return { rows: rows.slice(0, limit), hasMore: rows.length > limit }
      }
      const profileRow = db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(user.id)
      const privacyRow = db.prepare('SELECT * FROM privacy_settings WHERE user_id = ?').get(user.id)
      const profileChanged = !since || (profileRow && profileRow.updated_at > since)
      const privacyChanged = !since || (privacyRow && privacyRow.updated_at > since)
      // 只按 updated_at 过滤：软删除同时会更新 updated_at（见 sessions/meals/analyses 的 DELETE），
      // 所以墓碑也在窗口内。写成 (updated_at > ? OR deleted_at > ?) 会让 SQLite 放弃范围扫描，
      // 退化成只按 user_id 取该用户全部行。
      const sessionPage = since
        ? page(
            `SELECT * FROM training_sessions
             WHERE user_id = ? AND updated_at > ?
             ORDER BY date ASC`,
            user.id, since
          )
        : page('SELECT * FROM training_sessions WHERE user_id = ? ORDER BY date ASC', user.id)
      const mealPage = since
        ? page(
            `SELECT * FROM meal_records
             WHERE user_id = ? AND updated_at > ?
             ORDER BY date ASC`,
            user.id, since
          )
        : page('SELECT * FROM meal_records WHERE user_id = ? ORDER BY date ASC', user.id)
      const analysisPage = since
        ? page(
            `SELECT * FROM motion_analyses
             WHERE user_id = ? AND updated_at > ?
             ORDER BY date DESC, created_at DESC`,
            user.id, since
          )
        : page(
            'SELECT * FROM motion_analyses WHERE user_id = ? ORDER BY date DESC, created_at DESC',
            user.id
          )
      const planPage = since
        ? page(
            `SELECT * FROM plans
             WHERE user_id = ? AND deleted_at IS NULL AND updated_at > ?
             ORDER BY week_start ASC, version ASC`,
            user.id, since
          )
        : page(
            'SELECT * FROM plans WHERE user_id = ? AND deleted_at IS NULL ORDER BY week_start ASC, version ASC',
            user.id
          )
      const plans = planPage.rows.map((row) => planJson(row, readItems(db, 'plan_items', 'plan_id', row.id)))
      const weightPage = since
        ? page(
            `SELECT * FROM body_metrics
             WHERE user_id = ? AND updated_at > ?
             ORDER BY date ASC`,
            user.id, since
          )
        : page('SELECT * FROM body_metrics WHERE user_id = ? ORDER BY date ASC', user.id)
      const resolutionPage = since
        ? page(
            `SELECT * FROM adjustment_resolutions
             WHERE user_id = ? AND updated_at > ?
             ORDER BY updated_at ASC`,
            user.id, since
          )
        : page('SELECT * FROM adjustment_resolutions WHERE user_id = ? ORDER BY updated_at ASC', user.id)
      const sessionRows = sessionPage.rows
      const mealRows = mealPage.rows
      const analysisRows = analysisPage.rows
      // 首次同步（没有 since）不返回墓碑：新设备本机没有旧副本，删除记录对它没有意义，
      // 返回全部历史墓碑只会把首屏撑大。增量同步仍按窗口带回删除。
      const deleted = since
        ? {
            sessions: sessionRows.filter((row) => row.deleted_at).map((row) => ({ id: row.id, clientId: row.client_id })),
            meals: mealRows.filter((row) => row.deleted_at).map((row) => ({ id: row.id, clientId: row.client_id })),
            plans: [],
            analyses: analysisRows.filter((row) => row.deleted_at).map((row) => ({ id: row.id, clientId: row.client_id })),
            weighIns: weightPage.rows.filter((row) => row.deleted_at).map((row) => ({ id: row.id, clientId: row.client_id }))
          }
        : { sessions: [], meals: [], plans: [], analyses: [], weighIns: [] }
      db.prepare(`
        INSERT INTO sync_state (user_id, last_sync_at) VALUES (?, ?)
        ON CONFLICT(user_id) DO UPDATE SET last_sync_at = excluded.last_sync_at
      `).run(user.id, serverTime)
      return sendJson(res, 200, {
        serverTime,
        dataVersion: dataVersionOf(db, user.id),
        profile: profileChanged ? profileJson(profileRow) : null,
        privacy: privacyChanged ? privacyJson(privacyRow) : null,
        sessions: sessionRows.filter((row) => !row.deleted_at).map(sessionJson),
        meals: mealRows.filter((row) => !row.deleted_at).map((row) => mealJson(row, readItems(db, 'meal_items', 'meal_record_id', row.id))),
        analyses: analysisRows.filter((row) => !row.deleted_at).map(analysisJson),
        plans,
        weighIns: weightPage.rows.filter((row) => !row.deleted_at).map((row) => ({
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
        })),
        adjustmentResolutions: resolutionPage.rows.map((row) => ({
          key: row.resolution_key,
          status: row.status,
          updatedAt: row.updated_at
        })),
        deleted,
        hasMore: {
          sessions: sessionPage.hasMore,
          meals: mealPage.hasMore,
          analyses: analysisPage.hasMore,
          plans: planPage.hasMore,
          weighIns: weightPage.hasMore,
          adjustmentResolutions: resolutionPage.hasMore
        }
      })
    }

    return false
  }
}
