import { clearAllBaselineSamples } from '@/services/motionBaseline'
import type {
  AdjustmentResolutions,
  Meal,
  MotionAnalysis,
  Plan,
  PlanCompletionStyle,
  PrivacySettings,
  SpeechSettings,
  ThemePreference,
  TrainingSession,
  UserProfile,
  WeighIn,
  SupplementReminder
} from '@/types/domain'

export interface StoredState {
  profile?: UserProfile | null
  sessions?: TrainingSession[]
  meals?: Meal[]
  privacy?: PrivacySettings
  speech?: SpeechSettings
  collapsed?: string[]
  theme?: ThemePreference
  planCompletionStyle?: PlanCompletionStyle
  /** 两仪助手的自定义说话风格提示词；只存本机，不放进行为数据或同步 */
  assistantPersona?: string
  /** 首次使用引导是否已完成；放在已有 meta key 里，不新建存储 key */
  onboardingCompleted?: boolean
  plans?: Plan[]
  planHistory?: Plan[]
  unitGrams?: Record<string, number>
  adjustmentResolutions?: AdjustmentResolutions
  analyses?: MotionAnalysis[]
  /** 体重/体成分记录；同一天一条 */
  weighIns?: WeighIn[]
  /** 补剂提醒；按账号归属，只存本机 */
  supplements?: SupplementReminder[]
}

export interface SyncMeta {
  lastSyncAt: string
  userId: string
}

/** 纪元跳变时本机未上传记录的紧急备份；记录本身会转为冲突继续留在主数据里。 */
export interface ResetBackup {
  at: string
  userId: string
  sessions: TrainingSession[]
  meals: Meal[]
  analyses: MotionAnalysis[]
}

const LEGACY_KEY = 'twopoles_state'
/** 模式分类取消前的切换历史 key；迁移与清数据时顺手删掉 */
const LEGACY_MODE_LOG_KEY = 'twopoles.v1.modeLog'
const KEYS = {
  meta: 'twopoles.v1.meta',
  profile: 'twopoles.v1.profile',
  sessions: 'twopoles.v1.sessions',
  meals: 'twopoles.v1.meals',
  privacy: 'twopoles.v1.privacy',
  speech: 'twopoles.v1.speech',
  plans: 'twopoles.v1.plans',
  planHistory: 'twopoles.v1.planHistory',
  unitGrams: 'twopoles.v1.unitGrams',
  adjustmentResolutions: 'twopoles.v1.adjustmentResolutions',
  analyses: 'twopoles.v1.analyses',
  weighIns: 'twopoles.v1.weighIns',
  supplements: 'twopoles.v1.supplements',
  syncMeta: 'twopoles.v1.syncMeta',
  syncOwner: 'twopoles.v1.syncOwner',
  dataVersions: 'twopoles.v1.dataVersions',
  outbox: 'twopoles.v1.outbox',
  conflicts: 'twopoles.v1.conflicts',
  /** 账号数据纪元跳变前，本机未上传记录的快照；只在紧急恢复时读 */
  resetBackup: 'twopoles.v1.resetBackup'
} as const

export const STORAGE_KEYS = KEYS

/** 助手主动消息按账号分 key，前缀单独导出给清理逻辑用 */
export const ASSISTANT_PROACTIVE_KEY_PREFIX = 'twopoles.v1.assistantProactive'
/** 助手对话历史按账号分 key（与主动消息分开存） */
export const ASSISTANT_CHAT_KEY_PREFIX = 'twopoles.v1.assistantChat'

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function readJson<T>(key: string, fallback: T): T {
  const store = storage()
  if (!store) return fallback
  try {
    const raw = store.getItem(key)
    if (raw === null) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown): boolean {
  const store = storage()
  if (!store) return false
  try {
    store.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

function removeKey(key: string) {
  try {
    storage()?.removeItem(key)
  } catch {
    /* 存储不可用时没有可清理的内容 */
  }
}

/**
 * 调整建议的已处理记录：新格式是 { status, updatedAt }，旧版本只有裸字符串。
 * 这里统一成新格式，旧记录补一个空 updatedAt（同步时服务端按「空串最旧」处理，
 * 不会拿它盖掉别的设备上更新过的记录）。
 */
export function normalizeAdjustmentResolutions(raw: unknown): AdjustmentResolutions {
  const out: AdjustmentResolutions = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key) continue
    if (value === 'accepted' || value === 'dismissed') {
      out[key] = { status: value, updatedAt: '' }
      continue
    }
    if (!value || typeof value !== 'object') continue
    const row = value as Record<string, unknown>
    if (row.status !== 'accepted' && row.status !== 'dismissed') continue
    out[key] = {
      status: row.status,
      updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : ''
    }
  }
  return out
}

/**
 * 模式分类取消后的存量数据合并：同一周若有双模式两份计划，保留最后使用模式的那份，
 * 另一份进历史；所有计划与档案去掉 mode 字段。幂等，每次读取都过一遍。
 */
function unifyLegacyModes(state: StoredState, lastMode: unknown): StoredState {
  const preferred = lastMode === 'athlete' ? 'athlete' : 'public'
  const modeOf = (plan: Plan) => (plan as Plan & { mode?: string }).mode
  const stripPlan = (plan: Plan): Plan => {
    const copy = { ...plan } as Plan & { mode?: string }
    delete copy.mode
    return copy
  }
  const history = [...(state.planHistory ?? [])]
  const known = new Set(history.map(p => p.id))
  const byWeek = new Map<string, Plan[]>()
  for (const plan of state.plans ?? []) {
    const list = byWeek.get(plan.weekStartDate) ?? []
    list.push(plan)
    byWeek.set(plan.weekStartDate, list)
  }
  const plans: Plan[] = []
  for (const list of byWeek.values()) {
    const sorted = [...list].sort((a, b) => b.version - a.version)
    const keep = sorted.find(p => modeOf(p) === preferred) ?? sorted[0]
    plans.push(keep)
    for (const plan of sorted) {
      if (plan === keep || known.has(plan.id)) continue
      history.push(plan)
      known.add(plan.id)
    }
  }
  let profile = state.profile ?? null
  if (profile) {
    const copy = { ...profile } as UserProfile & { mode?: string; modeChangedAt?: string }
    delete copy.mode
    delete copy.modeChangedAt
    profile = copy
  }
  return { ...state, plans: plans.map(stripPlan), planHistory: history.map(stripPlan), profile }
}

/** 把旧版单 key 状态拆到分类 key；任一分类写入失败时保留旧 key 作为兜底 */
function migrateLegacy(): StoredState | null {
  const store = storage()
  if (!store) return null
  let raw: string | null = null
  try {
    raw = store.getItem(LEGACY_KEY)
  } catch {
    return null
  }
  if (!raw) return null
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return null
  }
  const state: StoredState = unifyLegacyModes(
    {
      profile: (parsed.profile as UserProfile | null | undefined) ?? null,
      sessions: Array.isArray(parsed.sessions) ? (parsed.sessions as TrainingSession[]) : [],
      meals: Array.isArray(parsed.meals) ? (parsed.meals as Meal[]) : [],
      privacy: parsed.privacy as PrivacySettings | undefined,
      speech: parsed.speech as SpeechSettings | undefined,
      collapsed: Array.isArray(parsed.collapsed) ? (parsed.collapsed as string[]) : [],
      theme: parsed.theme === 'light' || parsed.theme === 'dark' || parsed.theme === 'system' ? parsed.theme : 'system',
      plans: Array.isArray(parsed.plans) ? (parsed.plans as Plan[]) : [],
      planHistory: Array.isArray(parsed.planHistory) ? (parsed.planHistory as Plan[]) : [],
      unitGrams:
        parsed.unitGrams && typeof parsed.unitGrams === 'object' ? (parsed.unitGrams as Record<string, number>) : {},
      adjustmentResolutions: normalizeAdjustmentResolutions(parsed.adjustmentResolutions),
      analyses: Array.isArray(parsed.analyses) ? (parsed.analyses as MotionAnalysis[]) : []
    },
    parsed.mode
  )
  const failed = saveStoredState(state, { removeLegacy: false })
  if (failed.length) return state
  removeKey(LEGACY_KEY)
  removeKey(LEGACY_MODE_LOG_KEY)
  return state
}

export function loadStoredState(): StoredState {
  const store = storage()
  if (!store) return {}
  // 旧 key 只在全部分类写入成功后移除；存在它就说明迁移尚未完成。
  // 不能用“已有任意分类 key”判断完成，否则配额失败后的重启会漏读旧记录。
  const migrated = migrateLegacy()
  if (migrated) return migrated
  const meta = readJson<Record<string, unknown>>(KEYS.meta, {})
  const profile = readJson<UserProfile | null>(KEYS.profile, null)
  const lastMode = meta.mode ?? (profile as (UserProfile & { mode?: string }) | null)?.mode
  removeKey(LEGACY_MODE_LOG_KEY)
  return unifyLegacyModes(
    {
      collapsed: Array.isArray(meta.collapsed) ? (meta.collapsed as string[]) : [],
      theme: meta.theme === 'light' || meta.theme === 'dark' || meta.theme === 'system' ? meta.theme : 'system',
      planCompletionStyle: meta.planCompletionStyle === 'strike' ? 'strike' : 'highlight',
      assistantPersona: typeof meta.assistantPersona === 'string' ? meta.assistantPersona : '',
      onboardingCompleted: typeof meta.onboardingCompleted === 'boolean' ? meta.onboardingCompleted : undefined,
      profile,
      sessions: readJson<TrainingSession[]>(KEYS.sessions, []),
      meals: readJson<Meal[]>(KEYS.meals, []),
      privacy: readJson<PrivacySettings | null>(KEYS.privacy, null) ?? undefined,
      speech: readJson<SpeechSettings | null>(KEYS.speech, null) ?? undefined,
      plans: readJson<Plan[]>(KEYS.plans, []),
      planHistory: readJson<Plan[]>(KEYS.planHistory, []),
      unitGrams: readJson<Record<string, number>>(KEYS.unitGrams, {}),
      adjustmentResolutions: normalizeAdjustmentResolutions(readJson<unknown>(KEYS.adjustmentResolutions, {})),
      analyses: readJson<MotionAnalysis[]>(KEYS.analyses, []),
      weighIns: readJson<WeighIn[]>(KEYS.weighIns, []),
      supplements: readJson<SupplementReminder[]>(KEYS.supplements, [])
    },
    lastMode
  )
}

export function saveStoredState(state: StoredState, options: { removeLegacy?: boolean } = {}): string[] {
  const failed: string[] = []
  // 调用方没有显式传完成标记时保留 meta 里的旧值，避免旧迁移路径或局部状态写入把标记抹掉。
  const previousMeta = readJson<Record<string, unknown>>(KEYS.meta, {})
  const onboardingCompleted =
    typeof state.onboardingCompleted === 'boolean'
      ? state.onboardingCompleted
      : typeof previousMeta.onboardingCompleted === 'boolean'
        ? previousMeta.onboardingCompleted
        : undefined
  // 同完成标记：局部状态写入没带性格字段时保留 meta 里已有内容，避免误清空
  const assistantPersona =
    typeof state.assistantPersona === 'string'
      ? state.assistantPersona
      : typeof previousMeta.assistantPersona === 'string'
        ? previousMeta.assistantPersona
        : ''
  const meta = {
    collapsed: state.collapsed ?? [],
    theme: state.theme ?? 'system',
    planCompletionStyle: state.planCompletionStyle === 'strike' ? 'strike' : 'highlight',
    ...(assistantPersona ? { assistantPersona } : {}),
    ...(onboardingCompleted === undefined ? {} : { onboardingCompleted })
  }
  const writes: [string, unknown][] = [
    [KEYS.meta, meta],
    [KEYS.profile, state.profile ?? null],
    [KEYS.sessions, state.sessions ?? []],
    [KEYS.meals, state.meals ?? []],
    [KEYS.privacy, state.privacy ?? null],
    [KEYS.speech, state.speech ?? { enabled: false, voiceURI: '' }],
    [KEYS.plans, state.plans ?? []],
    [KEYS.planHistory, state.planHistory ?? []],
    [KEYS.unitGrams, state.unitGrams ?? {}],
    [KEYS.adjustmentResolutions, state.adjustmentResolutions ?? {}],
    [KEYS.analyses, state.analyses ?? []],
    [KEYS.weighIns, state.weighIns ?? []],
    [KEYS.supplements, state.supplements ?? []]
  ]
  const store = storage()
  // 先留一份原值：localStorage 没有事务，写到一半配额不足会留下“训练记录进去了、
  // 分析记录没进去”的半套数据。失败时按原值回滚，读侧就不会看到互相矛盾的分类。
  const previous = new Map<string, string | null>()
  if (store) for (const [key] of writes) previous.set(key, store.getItem(key))
  for (const [key, value] of writes) {
    if (!writeJson(key, value)) failed.push(key)
  }
  if (failed.length && store) {
    for (const [key, raw] of previous) {
      try {
        if (raw === null) store.removeItem(key)
        else store.setItem(key, raw)
      } catch {
        /* 回滚也失败时保留失败清单，调用方会提示用户先导出再清理 */
      }
    }
  }
  if (!failed.length && options.removeLegacy !== false) removeKey(LEGACY_KEY)
  return failed
}

/** 本机占用概览：字符数近似字节，用于设置页提示配额压力（不参与业务判断）。 */
export function storageUsage(): { used: number; keys: number } {
  const store = storage()
  if (!store) return { used: 0, keys: 0 }
  let used = 0
  for (let index = 0; index < store.length; index += 1) {
    const key = store.key(index)
    if (!key) continue
    used += key.length + (store.getItem(key)?.length ?? 0)
  }
  return { used, keys: store.length }
}

export function clearStoredState() {
  for (const key of Object.values(KEYS)) removeKey(key)
  removeKey(LEGACY_KEY)
  removeKey(LEGACY_MODE_LOG_KEY)
  clearAllBaselineSamples()
  // 助手主动消息与对话历史是从记录推导出来的个人内容，清数据时一并删除（按账号分 key，不能只删固定 key）
  const storageArea = storage()
  if (!storageArea) return
  try {
    for (let index = storageArea.length - 1; index >= 0; index -= 1) {
      const key = storageArea.key(index)
      if (key?.startsWith(ASSISTANT_PROACTIVE_KEY_PREFIX) || key?.startsWith(ASSISTANT_CHAT_KEY_PREFIX)) {
        storageArea.removeItem(key)
      }
    }
  } catch {
    // 隐私模式下读不到 key 列表时，至少固定 key 已清
  }
}

export function readSyncMeta(): SyncMeta | null {
  const value = readJson<SyncMeta | null>(KEYS.syncMeta, null)
  if (!value || typeof value.lastSyncAt !== 'string' || typeof value.userId !== 'string') return null
  return value
}

export function writeSyncMeta(meta: SyncMeta): boolean {
  return writeJson(KEYS.syncMeta, meta)
}

/**
 * 纪元跳变前保存本机未上传记录。主流程会把这些记录转成冲突继续留在列表里，
 * 这份快照只用于用户误点「忽略」或后续逻辑出错时的恢复。
 */
export function writeResetBackup(backup: ResetBackup): boolean {
  return writeJson(KEYS.resetBackup, backup)
}

export function readResetBackup(): ResetBackup | null {
  return readJson<ResetBackup | null>(KEYS.resetBackup, null)
}

export function clearSyncMeta() {
  removeKey(KEYS.syncMeta)
}

/**
 * 这台设备上一个登录过的账号 id。登出不清，用来区分「首次登录，接管本机数据」和
 * 「换账号，绝不能把上一个账号的记录带过去」。清空全部数据时会随 KEYS 一起删除。
 */
export function readSyncOwner(): string {
  const owner = readJson<string | null>(KEYS.syncOwner, null)
  return typeof owner === 'string' ? owner : ''
}

export function writeSyncOwner(userId: string): boolean {
  return writeJson(KEYS.syncOwner, userId)
}

/**
 * 每个账号最后一次见到的服务端数据纪元。与服务端 user_data_version 对应；
 * 纪元变大说明数据在其它设备被清除，客户端要清掉本机副本再全量拉取。
 */
export function readDataVersion(userId: string): number {
  const map = readJson<Record<string, unknown>>(KEYS.dataVersions, {})
  const value = map[userId]
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

export function writeDataVersion(userId: string, version: number): boolean {
  const map = readJson<Record<string, unknown>>(KEYS.dataVersions, {})
  map[userId] = version
  return writeJson(KEYS.dataVersions, map)
}

export function readOutbox<T>(): T[] {
  return readJson<T[]>(KEYS.outbox, [])
}

export function writeOutbox<T>(items: T[]): boolean {
  return writeJson(KEYS.outbox, items)
}

export function readSyncConflicts<T>(): T[] {
  return readJson<T[]>(KEYS.conflicts, [])
}

export function writeSyncConflicts<T>(items: T[]): boolean {
  return writeJson(KEYS.conflicts, items)
}
