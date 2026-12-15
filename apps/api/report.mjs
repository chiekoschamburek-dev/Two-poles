const FOOD_CATEGORIES = ['谷薯类', '蔬菜类', '水果类', '蛋类', '奶类', '肉类', '豆类', '坚果类', '油脂类', '其他']

const iso = (d) => {
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export const isoLocal = iso

/**
 * 服务端时区：客户端总会显式传日期，这里只影响“今天”的默认值、周界计算的入口和 CSV 时间列。
 * 默认跟随服务器系统时区；部署在 UTC 机器上时设 TWOPOLES_TIMEZONE=Asia/Shanghai 即可对齐用户。
 * 配置值非法时退回系统时区并报一次错，而不是让每个请求在 Intl 里抛 RangeError。
 */
export function resolveZone(raw) {
  const zone = (raw ?? '').trim()
  if (!zone) return ''
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: zone })
    return zone
  } catch {
    console.error(`[report] TWOPOLES_TIMEZONE 不是合法 IANA 时区：${zone}，改用系统时区`)
    return ''
  }
}

const ZONE = resolveZone(process.env.TWOPOLES_TIMEZONE)

function zoneParts(date, zone) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })
  const parts = {}
  for (const part of formatter.formatToParts(date)) if (part.type !== 'literal') parts[part.type] = part.value
  return parts
}

/** 服务器“今天”（YYYY-MM-DD）；配置 TWOPOLES_TIMEZONE 后按该时区算 */
export function todayIso(now = new Date()) {
  if (!ZONE) return iso(now)
  const parts = zoneParts(now, ZONE)
  return `${parts.year}-${parts.month}-${parts.day}`
}

/** ISO 时间戳 → 指定时区的 HH:MM；CSV 时间列用它，避免把 UTC 的 08:00 当成早上 8 点 */
export function timeInZone(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  if (!ZONE) {
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  }
  const parts = zoneParts(date, ZONE)
  return `${parts.hour}:${parts.minute}`
}

export function mondayOf(value) {
  const date = value instanceof Date ? new Date(value) : new Date(`${value}T00:00:00`)
  if (Number.isNaN(date.getTime())) return null
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7))
  date.setHours(0, 0, 0, 0)
  return date
}

export function weekDates(start) {
  return Array.from({ length: 7 }, (_, i) => {
    const date = new Date(start)
    date.setDate(start.getDate() + i)
    return date
  })
}

const loadOf = (session) => {
  if (session.rpe === null || session.rpe === undefined || !session.actualDuration) return null
  return Math.round(session.actualDuration * session.rpe)
}

/** 训练时长按 0.1 分钟保存，直接累加会出现浮点噪声；汇总统一保留一位小数。 */
const roundMinutes = (value) => Math.round(value * 10) / 10
const sumSessionMinutes = (sessions) => roundMinutes(sessions.reduce((sum, s) => sum + (s.actualDuration ?? 0), 0))

export function buildWeeklyReport({ start, userId, sessions, meals, planItems }) {
  const monday = mondayOf(start)
  if (!monday) return null
  const dates = weekDates(monday)
  const isoDays = dates.map(iso)
  const inWeek = sessions.filter((s) => isoDays.includes(s.date))
  const weekMeals = meals.filter((m) => isoDays.includes(m.date))
  const plannedDays = [...new Set(planItems.filter((i) => isoDays.includes(i.date)).map((i) => i.date))].sort()

  const loadByDay = isoDays.map((date) => {
    const daySessions = inWeek.filter((s) => s.date === date)
    if (!daySessions.length) return null
    const loads = daySessions.map(loadOf)
    if (loads.some((load) => load === null)) return null
    return loads.reduce((sum, load) => sum + (load ?? 0), 0)
  })

  const recordedDays = [...new Set(inWeek.map((s) => s.date))]
  // 计划覆盖率只看计划日；非计划日训练单独说明，避免分子超过分母
  const recordedPlannedDays = plannedDays.filter((date) => recordedDays.includes(date))
  const offPlanDays = recordedDays.filter((date) => !plannedDays.includes(date))
  const countedDays = loadByDay.filter((load) => load !== null)
  const totalLoad = countedDays.length ? countedDays.reduce((sum, load) => sum + (load ?? 0), 0) : null
  const rpeMissing = inWeek
    .filter((s) => s.rpe === null || s.rpe === undefined)
    .map((s) => `${s.date.slice(5)} ${s.exerciseName}`)

  const categoryCoverage = Object.fromEntries(FOOD_CATEGORIES.map((category) => [category, 0]))
  for (const meal of weekMeals) {
    for (const item of meal.items ?? []) {
      if (categoryCoverage[item.category] !== undefined) categoryCoverage[item.category] += 1
    }
  }

  const mealDays = new Set(weekMeals.map((meal) => meal.date))
  const dataQuality = []
  if (!inWeek.length) dataQuality.push('本周还没有训练记录，负荷图表为空而不是 0。')
  if (rpeMissing.length) dataQuality.push(`${rpeMissing.length} 条训练未记录 RPE：${rpeMissing.join('、')}。这些条目不参与负荷计算。`)
  if (totalLoad !== null) {
    dataQuality.push(`负荷合计覆盖 ${countedDays.length} 天（本周有记录的 ${recordedDays.length} 天中）；缺 RPE 的天按未计入处理，不按 0 补齐。`)
  }
  if (!plannedDays.length) {
    dataQuality.push('这一周没有可用的服务端计划，因此不计算计划记录覆盖率。')
  } else if (recordedPlannedDays.length < plannedDays.length) {
    dataQuality.push(`安排 ${plannedDays.length} 天，其中有记录 ${recordedPlannedDays.length} 天；未记录的计划日按未覆盖计。`)
  }
  if (offPlanDays.length) {
    dataQuality.push(`另有 ${offPlanDays.length} 天有训练记录但不在计划日，不计入计划覆盖率。`)
  }
  dataQuality.push(`餐食：本周 ${mealDays.size} 天有记录，其余显示"未记录"，不代表未摄入。`)

  return {
    userId: userId ?? 'demo-user',
    weekStartDate: isoDays[0],
    weekEndDate: isoDays[6],
    plannedSessions: plannedDays.length,
    completedSessions: recordedDays.length,
    // 有记录场次含非计划日；比率只用下面两个字段复算，避免与 completedSessions/plannedSessions 打架
    recordedPlannedSessions: recordedPlannedDays.length,
    offPlanSessions: offPlanDays.length,
    totalDuration: sumSessionMinutes(inWeek),
    totalDistance: inWeek.reduce((sum, session) => sum + (session.actualDistance ?? 0), 0),
    totalLoad,
    loadByDay,
    missingSessions: rpeMissing,
    totalMeals: weekMeals.length,
    recordedMeals: weekMeals.filter((meal) => meal.completeness !== 'unknown').length,
    completeMeals: weekMeals.filter((meal) => meal.completeness === 'complete').length,
    categoryCoverage,
    dataQuality,
    ruleVersion: 'report-rules-v2 / diet-rules-v2',
    plannedDays,
    loadDays: countedDays.length,
    unloadedDays: recordedDays.length - countedDays.length,
    completionRate: plannedDays.length ? recordedPlannedDays.length / plannedDays.length : null,
    blockedByDiscomfort: inWeek.some((session) => session.discomfort)
  }
}
