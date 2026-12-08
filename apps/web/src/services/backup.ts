// 备份导入：把导出的 JSON 读回来。解析与合并都在这里做成纯函数，
// 便于在没有 DOM 的环境里断言；组件只负责选文件、预览与确认。
import type {
  Meal,
  MotionAnalysis,
  Plan,
  SupplementReminder,
  TrainingSession,
  UserProfile,
  WeighIn
} from '@/types/domain'

export interface BackupPayload {
  exportedAt?: string
  profile: UserProfile | null
  privacy?: Record<string, unknown> | null
  sessions: TrainingSession[]
  meals: Meal[]
  plans: Plan[]
  planHistory: Plan[]
  analyses: MotionAnalysis[]
  weighIns: WeighIn[]
  supplements?: SupplementReminder[]
  unitGrams: Record<string, number>
}

export interface BackupSummary {
  profile: boolean
  sessions: number
  meals: number
  plans: number
  planHistory: number
  analyses: number
  weighIns: number
  supplements: number
  unitGrams: number
}

export interface BackupParseResult {
  ok: boolean
  /** 无法使用时的原因（面向用户的一句话） */
  error?: string
  payload?: BackupPayload
  summary?: BackupSummary
  /** 被丢弃的记录数：结构不完整、缺 id 或字段类型不对 */
  dropped: number
  /** 导出时间；旧文件可能没有 */
  exportedAt: string | null
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/** 每条记录至少要有一个稳定的 id（clientId 优先，跨设备稳定）。 */
function recordKey(item: Record<string, unknown>): string | null {
  const clientId = typeof item.clientId === 'string' && item.clientId ? item.clientId : null
  const id = typeof item.id === 'string' && item.id ? item.id : null
  return clientId ?? id
}

function keepRecords<T>(value: unknown, required: string[]): { rows: T[]; dropped: number } {
  const rows: T[] = []
  let dropped = 0
  for (const raw of asArray(value)) {
    if (!isObject(raw) || !recordKey(raw)) {
      dropped += 1
      continue
    }
    // 只校验最小充分字段：类型不对就丢，避免半条记录进 store
    if (required.some(field => typeof raw[field] !== 'string' || !raw[field])) {
      dropped += 1
      continue
    }
    rows.push(raw as unknown as T)
  }
  return { rows, dropped }
}

export function parseBackup(text: string): BackupParseResult {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, error: '不是有效的 JSON 文件', dropped: 0, exportedAt: null }
  }
  if (!isObject(raw)) {
    return { ok: false, error: '备份文件顶层应是一个对象', dropped: 0, exportedAt: null }
  }
  const sessions = keepRecords<TrainingSession>(raw.sessions, ['date', 'exerciseName'])
  const meals = keepRecords<Meal>(raw.meals, ['date', 'mealType'])
  const plans = keepRecords<Plan>(raw.plans, ['weekStartDate', 'reason'])
  const planHistory = keepRecords<Plan>(raw.planHistory, ['weekStartDate', 'reason'])
  const analyses = keepRecords<MotionAnalysis>(raw.analyses, ['date', 'action'])
  const weighIns = keepRecords<WeighIn>(raw.weighIns, ['date'])
  const supplements = keepRecords<SupplementReminder>(raw.supplements, ['name'])
  const profile =
    isObject(raw.profile) && typeof raw.profile.age === 'number' ? (raw.profile as unknown as UserProfile) : null
  const unitGrams: Record<string, number> = {}
  if (isObject(raw.unitGrams)) {
    for (const [key, value] of Object.entries(raw.unitGrams)) {
      if (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 5000) unitGrams[key] = value
    }
  }
  const summary: BackupSummary = {
    profile: !!profile,
    sessions: sessions.rows.length,
    meals: meals.rows.length,
    plans: plans.rows.length,
    planHistory: planHistory.rows.length,
    analyses: analyses.rows.length,
    weighIns: weighIns.rows.length,
    supplements: supplements.rows.length,
    unitGrams: Object.keys(unitGrams).length
  }
  const total = Object.values(summary)
    .filter(value => typeof value === 'number')
    .reduce<number>((sum, value) => sum + value, 0)
  if (!summary.profile && total === 0) {
    return { ok: false, error: '文件里没有可导入的档案或记录', dropped: 0, exportedAt: null }
  }
  const dropped =
    sessions.dropped +
    meals.dropped +
    plans.dropped +
    planHistory.dropped +
    analyses.dropped +
    weighIns.dropped +
    supplements.dropped
  return {
    ok: true,
    payload: {
      exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : undefined,
      profile,
      privacy: isObject(raw.privacy) ? raw.privacy : null,
      sessions: sessions.rows,
      meals: meals.rows,
      plans: plans.rows,
      planHistory: planHistory.rows,
      analyses: analyses.rows,
      weighIns: weighIns.rows,
      supplements: supplements.rows,
      unitGrams
    },
    summary,
    dropped,
    exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : null
  }
}

export type BackupMode = 'merge' | 'replace'

export interface MergeResult {
  /** 导入模式：merge 追加本机没有的，replace 用备份整体替换 */
  incoming: {
    profile: UserProfile | null
    sessions: TrainingSession[]
    meals: Meal[]
    plans: Plan[]
    planHistory: Plan[]
    analyses: MotionAnalysis[]
    weighIns: WeighIn[]
    supplements: SupplementReminder[]
    unitGrams: Record<string, number>
  }
  /** merge 模式下因已存在而跳过的条数 */
  skipped: number
}

/**
 * merge 按 id/clientId 去重：本机已有的记录一律保留（可能比备份新），
 * 只补本机没有的。replace 直接整体替换，由调用方先做二次确认。
 */
export function mergeBackup(
  current: {
    profile: UserProfile | null
    sessions: TrainingSession[]
    meals: Meal[]
    plans: Plan[]
    planHistory: Plan[]
    analyses: MotionAnalysis[]
    weighIns: WeighIn[]
    /** 旧版本调用方可能没有这一项；缺省按空处理 */
    supplements?: SupplementReminder[]
    unitGrams: Record<string, number>
  },
  payload: BackupPayload,
  mode: BackupMode
): MergeResult {
  if (mode === 'replace') {
    return {
      incoming: {
        profile: payload.profile,
        sessions: payload.sessions,
        meals: payload.meals,
        plans: payload.plans,
        planHistory: payload.planHistory,
        analyses: payload.analyses,
        weighIns: payload.weighIns,
        supplements: payload.supplements ?? [],
        unitGrams: payload.unitGrams
      },
      skipped: 0
    }
  }
  let skipped = 0
  const add = <T extends { id?: string; clientId?: string }>(existing: T[], incoming: T[]): T[] => {
    const seen = new Set(existing.map(item => item.clientId ?? item.id).filter(Boolean))
    const added: T[] = []
    for (const item of incoming) {
      const key = item.clientId ?? item.id
      if (!key) continue
      if (seen.has(key)) {
        skipped += 1
        continue
      }
      seen.add(key)
      added.push(item)
    }
    return [...existing, ...added]
  }
  return {
    incoming: {
      profile: current.profile ?? payload.profile,
      sessions: add(current.sessions, payload.sessions),
      meals: add(current.meals, payload.meals),
      plans: add(current.plans, payload.plans),
      planHistory: add(current.planHistory, payload.planHistory),
      analyses: add(current.analyses, payload.analyses),
      weighIns: add(current.weighIns, payload.weighIns),
      supplements: add(current.supplements ?? [], payload.supplements ?? []),
      unitGrams: { ...payload.unitGrams, ...current.unitGrams }
    },
    skipped
  }
}
