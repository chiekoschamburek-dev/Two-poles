// 两仪助手工具注册表：工具名、给模型看的参数格式、确认级别、能力清单与执行/校验器都收在这一张表里。
// SYSTEM 提示词里的 action 格式、面板里的「我能做什么」以及 prepareAssistantChange 的白名单都从这里生成，
// 新增或调整工具只改这里一处，避免提示词、能力清单与执行器三处漂移。
import {
  PROFILE_DISCIPLINE_OPTIONS,
  PROFILE_EQUIPMENT_OPTIONS,
  PROFILE_EXPERIENCES,
  PROFILE_GATE_OPTIONS,
  PROFILE_PHASES,
  PROFILE_RESTRICTION_OPTIONS,
  PROFILE_VENUE_OPTIONS
} from '@/config/profileOptions'
import type { SupplementReminder } from '@/types/domain'
import type { useAppStore } from '@/stores/app'
import type {
  FoodCategory,
  MealItem,
  MealType,
  PlanCompletionStyle,
  PlanItem,
  PrivacySettings,
  ThemePreference,
  UserProfile
} from '@/types/domain'
import { toISODate } from '@/utils/time'
import { newId } from '@/utils/id'
import type { AssistantApplyOutcome } from './assistantSteps'
import { dataUrlToBlob } from './foodRecognition'
import { saveMealPhoto } from './mealPhotos'
import { MEAL_TYPE_LABELS, suggestCategory } from './mealRules'
import {
  AGE_RANGE,
  HEIGHT_RANGE,
  TIME_RANGE,
  WEIGHT_RANGE,
  cycleRangeError,
  disciplinesOf,
  timeLabel
} from './profileRules'
export { TIME_RANGE }
import { weekStart } from './weekRules'
import { UNIT_GRAMS, unitKey } from './foodComposition'
import { buildAdjustmentSuggestions } from './adjustmentRules'

export type AppStore = ReturnType<typeof useAppStore>
export type AssistantStore = Pick<
  AppStore,
  | 'userProfile'
  | 'plans'
  | 'planHistory'
  | 'sessions'
  | 'meals'
  | 'analyses'
  | 'weighIns'
  | 'themePref'
  | 'privacy'
  | 'speech'
  | 'planCompletionStyle'
  | 'unitGrams'
  | 'adjustmentResolutions'
  | 'setTheme'
  | 'updatePrivacy'
  | 'updateSpeech'
  | 'setPlanCompletionStyle'
  | 'updateProfile'
  | 'acceptAdjustment'
  | 'resolveAdjustment'
  | 'markItemCompleted'
  | 'addManualItem'
  | 'removePlanItems'
  | 'applyPlanBatch'
  | 'addMeal'
  | 'updateMeal'
  | 'updateMealType'
  | 'removeMeal'
  | 'removeMealItem'
  | 'applyFeedback'
  | 'addWeighIn'
  | 'removeWeighIn'
  | 'rememberUnitGrams'
  | 'forgetUnitGrams'
  | 'removeAnalysis'
  | 'ensureWeekPlan'
  | 'weekPlan'
>

export interface AssistantContext {
  store: AssistantStore
  owner: string
  reminders: readonly SupplementReminder[]
  setReminder: (id: string, enabled: boolean) => void
  /** 补剂提醒的增删改；与调用方调度器共用同一份实现，这里只做转接 */
  addReminder?: (input: { name: string; dosage?: string; times: string[] }) => SupplementReminder | null
  updateReminder?: (id: string, input: { name: string; dosage?: string; times: string[] }) => SupplementReminder | null
  removeReminder?: (id: string) => void
  /** 打开页面或设置区块；由界面提供，助手只负责发起跳转 */
  navigate?: (path: string) => void
  /** 本轮用户附加的图片（data URL 与已生成本机缩略图）：补记餐食时一并存为该餐照片 */
  attachedPhoto?: { dataUrl: string; thumb?: string }
}

export interface ProposedChange {
  label: string
  /** 单项修改返回布尔；跨类型批量恒返回 {ok, items} 逐项真实结果 */
  apply: () => AssistantApplyOutcome | Promise<AssistantApplyOutcome>
  /** 确认按钮文案；打开页面等非写入操作可以不叫「应用修改」 */
  actionLabel?: string
}

/** 确认级别：confirm = 必须先渲染预览、用户确认后才写入；navigate = 只打开页面或设置区块 */
export type AssistantConfirmation = 'confirm' | 'navigate'

export interface AssistantToolCapability {
  group: string
  items: string[]
}

export interface AssistantTool {
  id: string
  /** 中文名，便于调试与展示 */
  title: string
  /** 给模型看的 action 形状说明；SYSTEM 提示词里的 action 格式列表从这里生成 */
  format: string
  confirmation: AssistantConfirmation
  /** 面板「我能做什么」条目；一个工具可以只登记在分组里而不重复列条目 */
  capability?: AssistantToolCapability
  prepare: (context: AssistantContext, action: Record<string, unknown>) => ProposedChange | null
}

const CLOCK_RE = /^([01]\d|2[0-3]):[0-5]\d$/

export function owns(owner: string, record: { userId: string }) {
  return record.userId === owner || record.userId === 'demo-user'
}

export function profileFor({ owner, store }: AssistantContext): UserProfile | null {
  const profile = store.userProfile
  return profile && owns(owner, { userId: profile.id }) ? profile : null
}

export function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

export function hasKey(object: object, key: unknown): key is string {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(object, key)
}

export function text(value: unknown, limit: number) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

export function date(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const parsed = new Date(value + 'T12:00:00')
  return Number.isFinite(parsed.getTime()) && toISODate(parsed) === value ? value : null
}

export function integer(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : null
}

/** 计划页的待确认调整建议：与页面同一套规则，供助手列出并接受或忽略 */
export function adjustmentSuggestions(context: AssistantContext, now = new Date()) {
  const { store, owner } = context
  const nextDate = new Date(now)
  nextDate.setDate(nextDate.getDate() + 7)
  return buildAdjustmentSuggestions({
    plan: store.weekPlan(now),
    nextPlan: store.weekPlan(nextDate),
    profile: profileFor(context),
    selectedDate: toISODate(now),
    resolutions: store.adjustmentResolutions ?? {},
    sessions: store.sessions.filter(row => owns(owner, row)),
    analyses: store.analyses.filter(row => owns(owner, row)),
    now
  })
}

export function adjustmentRows(context: AssistantContext, now = new Date()) {
  return adjustmentSuggestions(context, now).map(suggestion => ({
    date: suggestion.date,
    key: suggestion.key,
    source: suggestion.source,
    title: suggestion.title,
    exercise: suggestion.exerciseName,
    from: suggestion.from,
    to: suggestion.to,
    reason: text(suggestion.reason, 300),
    canApply: !suggestion.safetyOnly && !suggestion.needsPlan && !suggestion.blockedReason
  }))
}

/** 助手可打开的页面（白名单，不拼接任意路径） */
export const OPEN_TARGETS: Record<string, { path: string; label: string }> = {
  home: { path: '/', label: '今日两仪' },
  movement: { path: '/movement', label: '运动' },
  nutrition: { path: '/nutrition', label: '饮食' },
  supplements: { path: '/supplements', label: '补剂提醒' },
  plan: { path: '/plan', label: '训练计划' },
  meals: { path: '/meals', label: '饮食记录' },
  report: { path: '/report', label: '记录报告' },
  analysis: { path: '/analysis', label: '动作分析' },
  library: { path: '/library', label: '动作库' },
  settings: { path: '/settings', label: '设置' },
  onboarding: { path: '/onboarding', label: '个人档案' },
  execution: { path: '/execution', label: '摄像头跟练' }
}

/** 设置页的区块锚点；高风险操作只负责把用户带到对应位置，由用户自己点 */
export const SETTINGS_SECTIONS: Record<string, string> = {
  account: '账号与同步',
  model: '模型接入',
  privacy: '隐私',
  persona: '助手性格',
  'motion-ai': '动作分析 AI',
  diet: '饮食建议',
  speech: '语音播报',
  theme: '外观',
  completion: '计划页完成样式',
  help: '帮助',
  install: '安装 App',
  data: '我的数据（导出/恢复/错误记录）',
  danger: '清除全部数据与删除账号'
}

type MealItemInput = Parameters<AssistantStore['updateMeal']>[1]['items'][number]

/** 份量：与饮食表单同口径，只收正数（克/单位都按表单上限 5000 约束） */
function validPortionSize(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 5000
    ? Math.round(value * 100) / 100
    : null
}

/** 单位必须是饮食表单里可选的换算单位，避免编出无法折算的自定义单位 */
function validPortionUnit(value: unknown): string | null {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(UNIT_GRAMS, value) ? value : null
}

function validTimes(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.length || value.length > 8) return null
  const times: string[] = []
  for (const raw of value) {
    const time = typeof raw === 'string' ? raw.trim() : ''
    if (!CLOCK_RE.test(time)) return null
    if (!times.includes(time)) times.push(time)
  }
  return times.sort()
}

/** 把已落库的条目转回编辑用的输入形状，保留类别、确认状态与来源 */
function mealItemInputs(
  items: readonly MealItem[],
  patch?: { itemId?: string; portionSize?: number; portionUnit?: string }
): MealItemInput[] {
  return items.map(item => {
    const input: MealItemInput = {
      foodName: item.foodName,
      category: item.category,
      portionSize: item.portionSize,
      portionUnit: item.portionUnit,
      source: item.source,
      photoConfidence: item.photoConfidence,
      uncertain: item.uncertain,
      userConfirmed: item.userConfirmed,
      modelEnergy: item.modelEnergy
    }
    if (patch?.itemId === item.id && patch.itemId) {
      if (patch.portionSize !== undefined) input.portionSize = patch.portionSize
      if (patch.portionUnit !== undefined) input.portionUnit = patch.portionUnit
    }
    return input
  })
}

/** 补剂剂量只是用户口述的记录，不做任何剂量建议或补全 */
function supplementLabel(name: string, dosage: string): string {
  return dosage ? `${name}（${dosage}）` : name
}

function prepareTheme(context: AssistantContext, action: Record<string, unknown>): ProposedChange | null {
  const { store } = context
  const next = action.value
  const labels: Record<ThemePreference, string> = { dark: '深色', light: '浅色', system: '跟随系统' }
  if (next !== 'dark' && next !== 'light' && next !== 'system') return null
  return {
    label: `主题改为${labels[next]}`,
    apply: () => {
      store.setTheme(next)
      return true
    }
  }
}

function prepareSpeech(context: AssistantContext, action: Record<string, unknown>): ProposedChange | null {
  const { store } = context
  const next = action.value
  if (typeof next !== 'boolean') return null
  return {
    label: `${next ? '开启' : '关闭'}跟练语音`,
    apply: () => {
      store.updateSpeech({ enabled: next })
      return true
    }
  }
}

function prepareCompletionStyle(context: AssistantContext, action: Record<string, unknown>): ProposedChange | null {
  const { store } = context
  const next = action.value
  const style: PlanCompletionStyle | null = next === 'highlight' || next === 'strike' ? next : null
  if (!style) return null
  return {
    label: `完成项显示为${style === 'highlight' ? '高亮' : '划线'}`,
    apply: () => {
      store.setPlanCompletionStyle(style)
      return true
    }
  }
}

function prepareSetting(context: AssistantContext, action: Record<string, unknown>): ProposedChange | null {
  const { store } = context
  const key = action.key
  const next = action.value
  if (key === 'exportFormat' && (next === 'json' || next === 'csv')) {
    return {
      label: `导出格式改为 ${next.toUpperCase()}`,
      apply: () => {
        store.updatePrivacy({ exportFormat: next })
        return true
      }
    }
  }
  const labels = {
    cameraEnabled: '摄像头跟练',
    showEnergyEstimate: '热量粗估',
    saveFoodPhotoLocally: '本机保存餐食照片',
    saveMotionSeriesLocally: '本机保存动作数据'
  }
  if (typeof next !== 'boolean' || !hasKey(labels, key)) return null
  const setting = key as keyof typeof labels
  const patch: Partial<PrivacySettings> = { [setting]: next }
  return {
    label: `${next ? '开启' : '关闭'}${labels[setting]}`,
    apply: () => {
      store.updatePrivacy(patch)
      return true
    }
  }
}

function prepareProfile(context: AssistantContext, action: Record<string, unknown>): ProposedChange | null {
  const { store } = context
  const next = action.value
  const profile = profileFor(context)
  if (!profile) return null
  const key = action.key
  const labels: Record<string, string> = {
    goal: '训练目标',
    availableTimes: '训练时长',
    equipment: '器材',
    availableVenues: '训练场地',
    restrictions: '需要避开的条件',
    age: '年龄',
    height: '身高',
    weight: '体重',
    experience: '运动经验',
    disciplines: '专项',
    cyclePhase: '训练周期阶段',
    cycleStartDate: '周期开始日期',
    cycleEndDate: '周期结束日期',
    targetEvent: '比赛目标',
    targetEventDate: '比赛日期',
    targetResult: '目标成绩'
  }
  if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(labels, key)) return null
  const field = key
  let patch: Partial<UserProfile> = {}
  let description = ''
  if (field === 'goal') {
    description = text(next, 160)
    if (!description || description === profile.goal) return null
    patch = { goal: description }
  } else if (field === 'availableTimes') {
    if (!Array.isArray(next) || next.length > 12) return null
    const minutes = next.map(value => integer(value, TIME_RANGE.min, TIME_RANGE.max))
    if (minutes.some(value => value === null)) return null
    const values = [...new Set(minutes as number[])].sort((a, b) => a - b).map(timeLabel)
    patch = { availableTimes: values }
    description = values.join('、') || '清空'
  } else if (field === 'equipment' || field === 'availableVenues' || field === 'restrictions') {
    if (!Array.isArray(next) || next.length > 12) return null
    const allowed =
      field === 'equipment'
        ? PROFILE_EQUIPMENT_OPTIONS
        : field === 'availableVenues'
          ? PROFILE_VENUE_OPTIONS
          : [...PROFILE_RESTRICTION_OPTIONS, ...PROFILE_GATE_OPTIONS]
    if (!next.every(value => typeof value === 'string' && allowed.includes(value))) return null
    const values = [...new Set(next as string[])]
    patch =
      field === 'equipment'
        ? { equipment: values }
        : field === 'availableVenues'
          ? { availableVenues: values }
          : { restrictions: values }
    description = values.join('、') || '清空'
  } else if (field === 'age') {
    const age = integer(next, AGE_RANGE.min, AGE_RANGE.max)
    if (age === null || age === profile.age) return null
    patch = { age }
    description = `${age} 岁`
  } else if (field === 'height' || field === 'weight') {
    const range = field === 'height' ? HEIGHT_RANGE : WEIGHT_RANGE
    const unit = field === 'height' ? 'cm' : 'kg'
    if (next === null || next === '') {
      if (profile[field] === undefined) return null
      patch = field === 'height' ? { height: undefined } : { weight: undefined }
      description = '清空'
    } else {
      if (typeof next !== 'number' || !Number.isFinite(next)) return null
      if (next < range.min || next > range.max) return null
      const value = Math.round(next * 10) / 10
      if (profile[field] === value) return null
      patch = field === 'height' ? { height: value } : { weight: value }
      description = `${value} ${unit}`
    }
  } else if (field === 'experience') {
    if (next === null || next === '') {
      if (!profile.experience) return null
      patch = { experience: '' }
      description = '清空'
    } else {
      const value = text(next, 30)
      if (!value || !PROFILE_EXPERIENCES.includes(value)) return null
      if (value === profile.experience) return null
      patch = { experience: value }
      description = value
    }
  } else if (field === 'disciplines') {
    if (!Array.isArray(next) || next.length > 12) return null
    const values: string[] = []
    for (const raw of next) {
      const value = text(raw, 30)
      if (!value) return null
      if (!values.includes(value)) values.push(value)
    }
    const current = profile.disciplines ?? (profile.discipline ? [profile.discipline] : [])
    if (values.join('|') === current.join('|')) return null
    patch = { disciplines: values, discipline: undefined }
    description = values.join('、') || '清空'
  } else if (field === 'cyclePhase') {
    if (next === null || next === '') {
      if (!profile.cyclePhase) return null
      patch = { cyclePhase: undefined }
      description = '清空'
    } else {
      const value = text(next, 20)
      if (!value || !PROFILE_PHASES.includes(value) || value === profile.cyclePhase) return null
      patch = { cyclePhase: value }
      description = value
    }
  } else if (field === 'cycleStartDate' || field === 'cycleEndDate') {
    if (next === null || next === '') {
      if (!profile[field]) return null
      patch = field === 'cycleStartDate' ? { cycleStartDate: undefined } : { cycleEndDate: undefined }
      description = '清空'
    } else {
      const day = date(next)
      if (!day || day === profile[field]) return null
      const start = field === 'cycleStartDate' ? day : profile.cycleStartDate
      const end = field === 'cycleEndDate' ? day : profile.cycleEndDate
      if (cycleRangeError(start, end)) return null
      patch = field === 'cycleStartDate' ? { cycleStartDate: day } : { cycleEndDate: day }
      description = day
    }
  } else if (field === 'targetEvent' || field === 'targetResult') {
    const limit = field === 'targetEvent' ? 30 : 16
    if (next === null || next === '') {
      if (!profile[field]) return null
      patch = field === 'targetEvent' ? { targetEvent: undefined } : { targetResult: undefined }
      description = '清空'
    } else {
      const value = text(next, limit)
      if (!value || value === profile[field]) return null
      patch = field === 'targetEvent' ? { targetEvent: value } : { targetResult: value }
      description = value
    }
  } else if (field === 'targetEventDate') {
    if (next === null || next === '') {
      if (!profile.targetEventDate) return null
      patch = { targetEventDate: undefined }
      description = '清空'
    } else {
      const day = date(next)
      if (!day || day === profile.targetEventDate) return null
      patch = { targetEventDate: day }
      description = day
    }
  } else {
    return null
  }
  const readField = (row: UserProfile) =>
    field === 'disciplines' ? disciplinesOf(row) : ((row as unknown as Record<string, unknown>)[field] ?? null)
  const profileId = profile.id
  const previousValue = JSON.stringify(readField(profile))
  return {
    label: `${labels[field]}改为${description}`,
    apply: () => {
      const current = profileFor(context)
      if (!current || current.id !== profileId) return false
      // 按字段判断是否被别处改过：同一批里的另一个档案字段修改不会把这项误判成过期
      if (JSON.stringify(readField(current)) !== previousValue) return false
      store.updateProfile(patch)
      return true
    }
  }
}

function prepareCreatePlan(context: AssistantContext, action: Record<string, unknown>): ProposedChange | null {
  const { store, owner } = context
  const day = date(action.date)
  if (!day || !profileFor(context)) return null
  const reference = new Date(`${day}T12:00:00`)
  const start = toISODate(weekStart(reference))
  const hasPlan = () => store.plans.some(plan => owns(owner, plan) && plan.weekStartDate === start)
  if (hasPlan()) return null
  return { label: `按档案生成 ${start} 起的一周计划`, apply: () => !hasPlan() && !!store.ensureWeekPlan(reference) }
}

function preparePlanItem(context: AssistantContext, action: Record<string, unknown>): ProposedChange | null {
  const { store, owner } = context
  const id = text(action.id, 180)
  const planId = text(action.planId, 180)
  const plan = store.plans.find(row => row.id === planId && owns(owner, row))
  if (!plan || plan.version !== action.version) return null
  const item = plan.items.find(row => row.id === id)
  const stillCurrent = () =>
    store.plans.some(row => row.id === planId && owns(owner, row) && row.version === action.version)
  if (
    typeof action.completed === 'boolean' &&
    item &&
    action.completed !== item.completed &&
    !action.date &&
    action.minutes == null &&
    action.sets == null &&
    action.reps == null &&
    action.distance == null &&
    action.holdSeconds == null
  ) {
    const completed = action.completed
    return {
      label: `将 ${item.date} 的${item.exerciseName}标记为${completed ? '已完成' : '未完成'}`,
      apply: () => {
        if (!stillCurrent()) return false
        store.markItemCompleted(planId, item.id, completed)
        return true
      }
    }
  }
  const day = action.date == null ? (item?.date ?? null) : date(action.date)
  const minutes = action.minutes == null ? null : integer(action.minutes, 1, TIME_RANGE.max)
  const sets = action.sets == null ? null : integer(action.sets, 1, 20)
  const reps = action.reps == null ? null : integer(action.reps, 0, 200)
  const distance = action.distance == null ? null : integer(action.distance, 1, 100_000)
  const holdSeconds = action.holdSeconds == null ? null : integer(action.holdSeconds, 1, 3600)
  if (
    !day ||
    day < plan.weekStartDate ||
    day > plan.weekEndDate ||
    (action.minutes != null && minutes === null) ||
    (action.sets != null && sets === null) ||
    (action.reps != null && reps === null) ||
    (action.distance != null && distance === null) ||
    (action.holdSeconds != null && holdSeconds === null)
  )
    return null
  if (!id && minutes !== null) {
    const exerciseName = text(action.exercise, 60)
    if (!exerciseName) return null
    return {
      label: `${day} 新增${exerciseName} ${minutes} 分钟`,
      apply: () => stillCurrent() && !!store.addManualItem(planId, { date: day, exerciseName, minutes })
    }
  }
  if (!item || item.completed) return null
  const patch: Partial<PlanItem> = {}
  if (day !== item.date) patch.date = day
  if (minutes !== null && minutes !== item.plannedDuration) patch.plannedDuration = minutes
  if (sets !== null && sets !== item.plannedSets) patch.plannedSets = sets
  if (reps !== null && reps !== item.plannedReps) patch.plannedReps = reps
  if (distance !== null && distance !== item.plannedDistance) patch.plannedDistance = distance
  if (holdSeconds !== null && holdSeconds !== item.plannedHoldSeconds) patch.plannedHoldSeconds = holdSeconds
  if (!Object.keys(patch).length) return null
  const parts: string[] = []
  if (patch.date !== undefined) parts.push(`日期改为 ${patch.date}`)
  if (patch.plannedDuration !== undefined) parts.push(`${patch.plannedDuration} 分钟`)
  if (patch.plannedSets !== undefined) parts.push(`${patch.plannedSets} 组`)
  if (patch.plannedReps !== undefined) parts.push(`${patch.plannedReps} 次`)
  if (patch.plannedDistance !== undefined) parts.push(`${patch.plannedDistance} 米`)
  if (patch.plannedHoldSeconds !== undefined) parts.push(`保持 ${patch.plannedHoldSeconds} 秒`)
  return {
    label: `调整 ${item.date} 的${item.exerciseName}：${parts.join('，')}`,
    apply: () =>
      stillCurrent() &&
      !!store.acceptAdjustment(
        planId,
        [{ itemId: item.id, type: 'changed', oldValue: { ...item }, newValue: patch }],
        '两仪助手调整'
      )
  }
}

function prepareCancelDay(context: AssistantContext, action: Record<string, unknown>): ProposedChange | null {
  const { store, owner } = context
  // 用户说「今天不练了」：取消当天所有未完成项；已完成项是实际记录，不能删
  const day = action.date == null ? toISODate(new Date()) : date(action.date)
  if (!day) return null
  const plan = store.plans.find(row => owns(owner, row) && row.weekStartDate <= day && day <= row.weekEndDate)
  if (!plan) return null
  const items = plan.items.filter(item => item.date === day && !item.completed)
  if (!items.length) return null
  const names = items
    .slice(0, 3)
    .map(item => item.exerciseName)
    .join('、')
  const more = items.length > 3 ? ` 等 ${items.length} 项` : ''
  const version = plan.version
  const stillCurrent = () => store.plans.some(row => row.id === plan.id && owns(owner, row) && row.version === version)
  return {
    label: `取消 ${day} 剩余的 ${items.length} 项计划（${names}${more}；已完成项保留）`,
    apply: () =>
      stillCurrent() &&
      !!store.removePlanItems(
        plan.id,
        items.map(item => item.id),
        '两仪助手取消当天计划'
      )
  }
}

function prepareRemoveItem(context: AssistantContext, action: Record<string, unknown>): ProposedChange | null {
  const { store, owner } = context
  const id = text(action.id, 180)
  const planId = text(action.planId, 180)
  const version = integer(action.version, 1, 1_000_000)
  const plan = store.plans.find(row => row.id === planId && owns(owner, row))
  if (!plan || !version || plan.version !== version) return null
  const item = plan.items.find(row => row.id === id)
  if (!item || item.completed) return null
  const stillCurrent = () => store.plans.some(row => row.id === planId && owns(owner, row) && row.version === version)
  return {
    label: `取消 ${item.date} 的${item.exerciseName}`,
    apply: () => stillCurrent() && !!store.removePlanItems(planId, [item.id], '两仪助手取消计划项')
  }
}

const MEAL_TYPE_IDS = Object.keys(MEAL_TYPE_LABELS).join('|')

function prepareMeal(context: AssistantContext, action: Record<string, unknown>): ProposedChange | null {
  const { store, owner } = context
  const id = text(action.id, 180)
  const op = typeof action.op === 'string' ? action.op : ''
  if (op === 'delete') {
    const meal = store.meals.find(row => row.id === id && owns(owner, row))
    if (!meal) return null
    return {
      label: `删除 ${meal.date} ${meal.time} 的${MEAL_TYPE_LABELS[meal.mealType]}记录`,
      apply: () => {
        if (!store.meals.some(row => row.id === id && owns(owner, row))) return false
        store.removeMeal(id)
        return !store.meals.some(row => row.id === id)
      }
    }
  }
  if (op === 'remove_item') {
    const itemId = text(action.itemId, 180)
    const meal = store.meals.find(row => row.id === id && owns(owner, row))
    const target = meal?.items.find(row => row.id === itemId)
    if (!meal || !target || meal.items.length <= 1) return null
    return {
      label: `从 ${meal.date} ${meal.time} 的${MEAL_TYPE_LABELS[meal.mealType]}中删除「${target.foodName}」`,
      apply: () => {
        const current = store.meals.find(row => row.id === id && owns(owner, row))
        if (!current || !current.items.some(row => row.id === itemId)) return false
        return store.removeMealItem(id, itemId)
      }
    }
  }
  if (op === 'update') {
    const meal = store.meals.find(row => row.id === id && owns(owner, row))
    if (!meal) return null
    const itemId = text(action.itemId, 180)
    const hasTime = action.time !== undefined && action.time !== null
    const nextTime = hasTime ? text(action.time, 5) : null
    if (hasTime && !CLOCK_RE.test(nextTime ?? '')) return null
    const hasSize = action.portionSize !== undefined && action.portionSize !== null
    const hasUnit = action.portionUnit !== undefined && action.portionUnit !== null
    if (!itemId && (hasSize || hasUnit)) return null
    if (!hasTime && !hasSize && !hasUnit) return null
    const size = hasSize ? validPortionSize(action.portionSize) : null
    if (hasSize && size === null) return null
    const unit = hasUnit ? validPortionUnit(action.portionUnit) : null
    if (hasUnit && unit === null) return null
    const target = itemId ? meal.items.find(row => row.id === itemId) : undefined
    if (itemId && !target) return null
    const nextSize = target ? (size ?? target.portionSize) : undefined
    const nextUnit = target ? (unit ?? target.portionUnit) : undefined
    if (target && (nextSize == null || nextUnit == null)) return null
    const timeChanged = hasTime && nextTime !== meal.time
    const portionChanged = !!target && (nextSize !== target?.portionSize || nextUnit !== target?.portionUnit)
    if (!timeChanged && !portionChanged) return null
    const nextClock = hasTime ? (nextTime as string) : meal.time
    const parts: string[] = []
    if (timeChanged) parts.push(`时间改为 ${nextClock}`)
    if (portionChanged && target) parts.push(`「${target.foodName}」份量改为 ${nextSize}${nextUnit}`)
    const previousTime = meal.time
    const previousSize = target?.portionSize
    const previousUnit = target?.portionUnit
    return {
      label: `${meal.date} 的${MEAL_TYPE_LABELS[meal.mealType]}记录：${parts.join('，')}`,
      apply: () => {
        const current = store.meals.find(row => row.id === id && owns(owner, row))
        if (!current || current.time !== previousTime) return false
        if (target) {
          const currentItem = current.items.find(row => row.id === target.id)
          if (!currentItem || currentItem.portionSize !== previousSize || currentItem.portionUnit !== previousUnit)
            return false
        }
        const items = mealItemInputs(
          current.items,
          target ? { itemId: target.id, portionSize: nextSize, portionUnit: nextUnit } : undefined
        )
        return !!store.updateMeal(id, { time: nextClock, items })
      }
    }
  }
  const mealType = action.mealType
  if (!hasKey(MEAL_TYPE_LABELS, mealType)) return null
  const type = mealType as MealType
  if (id) {
    const meal = store.meals.find(row => row.id === id && owns(owner, row))
    if (!meal || type === meal.mealType) return null
    const previous = meal.mealType
    return {
      label: `将 ${meal.date} ${meal.time} 的记录归到${MEAL_TYPE_LABELS[type]}`,
      apply: () => {
        if (!store.meals.some(row => row.id === id && owns(owner, row) && row.mealType === previous)) return false
        store.updateMealType(id, type)
        return true
      }
    }
  }
  const day = date(action.date)
  const time = text(action.time, 5)
  if (!day || !CLOCK_RE.test(time) || !Array.isArray(action.foods) || !action.foods.length || action.foods.length > 12)
    return null
  const items: MealItemInput[] = []
  const names: string[] = []
  for (const raw of action.foods) {
    let foodName = text(raw, 40)
    let portionSize: number | undefined
    let portionUnit: string | undefined
    if (!foodName) {
      const food = record(raw)
      if (!food) return null
      foodName = text(food.name, 40)
      const hasSize = food.portionSize !== undefined && food.portionSize !== null && food.portionSize !== ''
      const hasUnit = food.portionUnit !== undefined && food.portionUnit !== null && food.portionUnit !== ''
      if (hasSize !== hasUnit) return null
      if (hasSize) {
        const size = validPortionSize(food.portionSize)
        const unit = validPortionUnit(food.portionUnit)
        if (size === null || unit === null) return null
        portionSize = size
        portionUnit = unit
      }
    }
    if (!foodName) return null
    names.push(portionSize !== undefined ? `${foodName} ${portionSize}${portionUnit}` : foodName)
    items.push({
      foodName,
      category: (suggestCategory(foodName) ?? '其他') as FoodCategory,
      source: 'manual',
      userConfirmed: true,
      ...(portionSize !== undefined ? { portionSize, portionUnit } : {})
    })
  }
  const attached = context.attachedPhoto
  if (!attached) {
    return {
      label: `${day} ${time} 补记${MEAL_TYPE_LABELS[type]}：${names.join('、')}`,
      apply: () => !!store.addMeal({ date: day, time, mealType: type, items })
    }
  }
  return {
    label: `${day} ${time} 补记${MEAL_TYPE_LABELS[type]}：${names.join('、')}`,
    apply: async () => {
      const thumb = attached.thumb && attached.thumb.length <= 120_000 ? attached.thumb : undefined
      const photoId = thumb ? newId() : undefined
      const saved = store.addMeal({
        date: day,
        time,
        mealType: type,
        items: items.map(item => ({ ...item, source: 'photo' as const })),
        photoThumb: thumb,
        photoId
      })
      if (saved && photoId) {
        try {
          await saveMealPhoto(photoId, dataUrlToBlob(attached.dataUrl))
        } catch {
          // 原图写入 IndexedDB 失败时仍保留缩略图与记录
        }
      }
      return !!saved
    }
  }
}

function prepareFeedback(context: AssistantContext, action: Record<string, unknown>): ProposedChange | null {
  const { store, owner } = context
  const id = text(action.id, 180)
  const next = action.value
  const session = store.sessions.find(row => row.id === id && owns(owner, row))
  if (!session) return null
  const hasRpe = 'value' in action
  const hasDiscomfort = typeof action.discomfort === 'boolean'
  const hasReason = action.reason !== undefined
  const hasNotes = action.notes !== undefined
  if (!hasRpe && !hasDiscomfort && !hasReason && !hasNotes) return null
  let rpe = session.rpe
  if (hasRpe) {
    const parsed = next === null ? null : integer(next, 0, 10)
    if (next !== null && parsed === null) return null
    rpe = parsed
  }
  const discomfort = hasDiscomfort ? (action.discomfort as boolean) : session.discomfort
  const reason = hasReason ? text(action.reason, 200) || undefined : session.completionReason
  const notes = hasNotes ? text(action.notes, 300) || undefined : session.notes
  if (
    rpe === session.rpe &&
    discomfort === session.discomfort &&
    reason === session.completionReason &&
    notes === session.notes
  )
    return null
  const parts: string[] = []
  if (rpe !== session.rpe) parts.push(rpe === null ? 'RPE 清空' : `RPE ${rpe}/10`)
  if (discomfort !== session.discomfort) parts.push(discomfort ? '有不适' : '无不适')
  if (reason !== session.completionReason) parts.push(reason ? `原因「${reason}」` : '原因清空')
  if (notes !== session.notes) parts.push(notes ? `备注「${notes}」` : '备注清空')
  const previous = {
    rpe: session.rpe,
    discomfort: session.discomfort,
    reason: session.completionReason,
    notes: session.notes
  }
  return {
    label: `将 ${session.date} 的${session.exerciseName}反馈改为：${parts.join('、')}`,
    apply: () => {
      const current = store.sessions.find(row => row.id === id && owns(owner, row))
      if (
        !current ||
        current.rpe !== previous.rpe ||
        current.discomfort !== previous.discomfort ||
        current.completionReason !== previous.reason ||
        current.notes !== previous.notes
      )
        return false
      store.applyFeedback(id, { sessionId: id, rpe, discomfort, reason, notes })
      return true
    }
  }
}

function prepareReminder(context: AssistantContext, action: Record<string, unknown>): ProposedChange | null {
  const id = text(action.id, 180)
  const next = action.value
  const reminder = context.reminders.find(row => row.id === id)
  if (!reminder || typeof next !== 'boolean' || next === reminder.enabled) return null
  return {
    label: `${next ? '开启' : '关闭'}${reminder.name}提醒`,
    apply: () => {
      if (!context.reminders.some(row => row.id === id && row.enabled !== next)) return false
      context.setReminder(id, next)
      return true
    }
  }
}

function prepareSupplement(context: AssistantContext, action: Record<string, unknown>): ProposedChange | null {
  const id = text(action.id, 180)
  const hasName = action.name !== undefined
  const hasDosage = action.dosage !== undefined
  const hasTimes = action.times !== undefined
  const rawOp = typeof action.op === 'string' ? action.op : ''
  // 未写 op 时按字段推断，减少模型漏字段导致的无效修改
  const op = rawOp || (!hasName && !hasTimes && !hasDosage ? (id ? 'delete' : '') : id ? 'update' : 'add')
  if (op === 'add') {
    if (!context.addReminder) return null
    const name = text(action.name, 30)
    const times = validTimes(action.times)
    if (!name || !times) return null
    const dosage = text(action.dosage, 40)
    return {
      label: `添加补剂提醒：${supplementLabel(name, dosage)}，每天 ${times.join('、')}`,
      apply: () => !!context.addReminder?.({ name, dosage, times })
    }
  }
  if (op === 'update') {
    if (!context.updateReminder) return null
    const reminder = context.reminders.find(row => row.id === id)
    if (!reminder) return null
    if (!hasName && !hasDosage && !hasTimes) return null
    const name = hasName ? text(action.name, 30) : reminder.name
    if (!name) return null
    const dosage = hasDosage ? text(action.dosage, 40) : reminder.dosage
    const times = hasTimes ? validTimes(action.times) : reminder.times
    if (!times) return null
    if (name === reminder.name && dosage === reminder.dosage && times.join('|') === reminder.times.join('|'))
      return null
    const parts: string[] = []
    if (name !== reminder.name) parts.push(`名称改为 ${name}`)
    if (dosage !== reminder.dosage) parts.push(`剂量改为 ${dosage || '空'}`)
    if (times.join('|') !== reminder.times.join('|')) parts.push(`时间改为 ${times.join('、')}`)
    const previous = { name: reminder.name, dosage: reminder.dosage, times: [...reminder.times] }
    return {
      label: `修改补剂提醒「${reminder.name}」：${parts.join('，')}`,
      apply: () => {
        const current = context.reminders.find(row => row.id === id)
        if (
          !current ||
          current.name !== previous.name ||
          current.dosage !== previous.dosage ||
          current.times.join('|') !== previous.times.join('|')
        )
          return false
        return !!context.updateReminder?.(id, { name, dosage, times })
      }
    }
  }
  if (op === 'delete') {
    const reminder = context.reminders.find(row => row.id === id)
    if (!reminder || !context.removeReminder) return null
    return {
      label: `删除补剂提醒：${supplementLabel(reminder.name, reminder.dosage)}`,
      apply: () => {
        if (!context.reminders.some(row => row.id === id)) return false
        context.removeReminder?.(id)
        return true
      }
    }
  }
  return null
}

function prepareWeighIn(context: AssistantContext, action: Record<string, unknown>): ProposedChange | null {
  const { store, owner } = context
  const id = text(action.id, 180)
  const op = typeof action.op === 'string' ? action.op : ''
  if (op === 'delete') {
    const entry = store.weighIns.find(row => row.id === id && owns(owner, row))
    if (!entry) return null
    return {
      label: `删除 ${entry.date} 的体重记录（${entry.weightKg} kg）`,
      apply: () => {
        if (!store.weighIns.some(row => row.id === id && owns(owner, row))) return false
        store.removeWeighIn(id)
        return !store.weighIns.some(row => row.id === id)
      }
    }
  }
  if (op && op !== 'add' && op !== 'update') return null
  const day = date(action.date)
  if (!day) return null
  if (typeof action.weightKg !== 'number' || !Number.isFinite(action.weightKg)) return null
  const weightKg = Math.round(action.weightKg * 10) / 10
  if (weightKg < 20 || weightKg > 400) return null
  const existing = store.weighIns.find(row => owns(owner, row) && row.date === day)
  let bodyFatPct: number | undefined
  if (action.bodyFatPct === null) bodyFatPct = undefined
  else if (action.bodyFatPct !== undefined) {
    if (typeof action.bodyFatPct !== 'number' || !Number.isFinite(action.bodyFatPct)) return null
    const rounded = Math.round(action.bodyFatPct * 10) / 10
    if (rounded < 3 || rounded > 70) return null
    bodyFatPct = rounded
  } else {
    bodyFatPct = existing?.bodyFatPct ?? undefined
  }
  const note = action.note !== undefined ? text(action.note, 200) || undefined : (existing?.note ?? undefined)
  if (
    existing &&
    existing.weightKg === weightKg &&
    (existing.bodyFatPct ?? undefined) === bodyFatPct &&
    (existing.note ?? undefined) === note
  )
    return null
  const extras: string[] = []
  if (bodyFatPct !== undefined && bodyFatPct !== existing?.bodyFatPct) extras.push(`体脂 ${bodyFatPct}%`)
  if (note && note !== existing?.note) extras.push(`备注「${note}」`)
  const detail = extras.length ? `（${extras.join('，')}）` : ''
  const label = !existing
    ? `记录 ${day} 体重 ${weightKg} kg${detail}`
    : existing.weightKg !== weightKg
      ? `将 ${day} 的体重从 ${existing.weightKg} kg 改为 ${weightKg} kg${detail}`
      : `更新 ${day} 的记录：体重 ${weightKg} kg${detail}`
  const previous = existing
    ? { id: existing.id, weightKg: existing.weightKg, bodyFatPct: existing.bodyFatPct, note: existing.note }
    : null
  return {
    label,
    apply: () => {
      const current = store.weighIns.find(row => owns(owner, row) && row.date === day)
      if (previous) {
        if (
          !current ||
          current.id !== previous.id ||
          current.weightKg !== previous.weightKg ||
          (current.bodyFatPct ?? undefined) !== (previous.bodyFatPct ?? undefined) ||
          (current.note ?? undefined) !== (previous.note ?? undefined)
        )
          return false
      } else if (current) {
        return false
      }
      return !!store.addWeighIn({ date: day, weightKg, bodyFatPct: bodyFatPct ?? null, note })
    }
  }
}

function prepareUnitGrams(context: AssistantContext, action: Record<string, unknown>): ProposedChange | null {
  const { store } = context
  const op = typeof action.op === 'string' ? action.op : ''
  const food = text(action.food, 40)
  const unit = validPortionUnit(action.unit)
  if (!food || !unit) return null
  const key = unitKey(food, unit)
  if (op === 'remember') {
    if (typeof action.grams !== 'number' || !Number.isFinite(action.grams)) return null
    const grams = Math.round(action.grams)
    if (grams < 1 || grams > 5000) return null
    const existing = store.unitGrams[key]
    if (existing === grams) return null
    return {
      label:
        existing === undefined
          ? `记住 1 ${unit}「${food}」= ${grams} 克`
          : `将 1 ${unit}「${food}」从 ${existing} 克改为 ${grams} 克`,
      apply: () => {
        if (store.unitGrams[key] !== existing) return false
        return store.rememberUnitGrams(food, unit, grams)
      }
    }
  }
  if (op === 'forget') {
    const existing = store.unitGrams[key]
    if (existing === undefined) return null
    return {
      label: `忘掉 1 ${unit}「${food}」= ${existing} 克的换算`,
      apply: () => {
        if (store.unitGrams[key] !== existing) return false
        return store.forgetUnitGrams(food, unit)
      }
    }
  }
  return null
}

function prepareAdjustment(context: AssistantContext, action: Record<string, unknown>): ProposedChange | null {
  const { store } = context
  const key = text(action.key, 300)
  const op = typeof action.op === 'string' ? action.op : ''
  if (!key || (op !== 'accept' && op !== 'dismiss')) return null
  const find = () => adjustmentSuggestions(context).find(row => row.key === key)
  const suggestion = find()
  if (!suggestion) return null
  if (op === 'accept') {
    if (suggestion.safetyOnly || suggestion.needsPlan || suggestion.blockedReason) return null
    const snapshot = JSON.stringify({ planId: suggestion.planId, changes: suggestion.changes })
    return {
      label: `接受调整建议：${suggestion.title}`,
      apply: () => {
        const current = find()
        if (
          !current ||
          current.safetyOnly ||
          current.needsPlan ||
          current.blockedReason ||
          JSON.stringify({ planId: current.planId, changes: current.changes }) !== snapshot
        )
          return false
        const updated = store.acceptAdjustment(current.planId, current.changes, current.reason)
        if (!updated) return false
        store.resolveAdjustment(key, 'accepted')
        return true
      }
    }
  }
  return {
    label: `暂不调整：${suggestion.title}`,
    apply: () => {
      if (!find()) return false
      store.resolveAdjustment(key, 'dismissed')
      return true
    }
  }
}

function prepareAnalysis(context: AssistantContext, action: Record<string, unknown>): ProposedChange | null {
  const { store, owner } = context
  const id = text(action.id, 180)
  const op = typeof action.op === 'string' ? action.op : ''
  if (op !== 'delete') return null
  const analysis = store.analyses.find(row => row.id === id && owns(owner, row))
  if (!analysis) return null
  const findings = analysis.findings.filter(finding => finding.level !== 'reference').length
  return {
    label: `删除 ${analysis.date} 的${analysis.exerciseName}分析${findings ? `（含 ${findings} 条关注项）` : ''}`,
    apply: () => {
      if (!store.analyses.some(row => row.id === id && owns(owner, row))) return false
      store.removeAnalysis(id)
      return !store.analyses.some(row => row.id === id)
    }
  }
}

function prepareOpen(context: AssistantContext, action: Record<string, unknown>): ProposedChange | null {
  const target = text(action.target, 20)
  const navigate = context.navigate
  if (!navigate || !hasKey(OPEN_TARGETS, target)) return null
  const entry = OPEN_TARGETS[target]
  let path = entry.path
  let label = `打开${entry.label}`
  if (target === 'settings' && action.section !== undefined && action.section !== null && action.section !== '') {
    const section = text(action.section, 20)
    if (!hasKey(SETTINGS_SECTIONS, section)) return null
    path = `${entry.path}#settings-${section}`
    label = `打开设置 · ${SETTINGS_SECTIONS[section]}`
  }
  return {
    label,
    actionLabel: '打开页面',
    apply: () => {
      navigate(path)
      return true
    }
  }
}

const OPEN_TARGET_IDS = Object.keys(OPEN_TARGETS).join('|')
const SETTINGS_SECTION_IDS = Object.keys(SETTINGS_SECTIONS).join('|')

/** 工具注册表：新增/调整 action 时只改这里；提示词、能力清单与校验执行都从这张表读取 */
export const ASSISTANT_TOOLS: readonly AssistantTool[] = [
  {
    id: 'theme',
    title: '切换主题',
    format: 'theme: {type:"theme",value:"dark|light|system"}',
    confirmation: 'confirm',
    capability: { group: '补剂与设置', items: ['主题、语音、隐私开关、导出格式'] },
    prepare: prepareTheme
  },
  {
    id: 'speech',
    title: '开关跟练语音',
    format: 'speech: {type:"speech",value:布尔}',
    confirmation: 'confirm',
    prepare: prepareSpeech
  },
  {
    id: 'completion_style',
    title: '计划页完成样式',
    format: 'completion_style: {type:"completion_style",value:"highlight|strike"}',
    confirmation: 'confirm',
    prepare: prepareCompletionStyle
  },
  {
    id: 'setting',
    title: '隐私与导出开关',
    format:
      'setting: {type:"setting",key:"cameraEnabled|showEnergyEstimate|saveFoodPhotoLocally|saveMotionSeriesLocally",value:布尔} 或 key:"exportFormat",value:"json|csv"。',
    confirmation: 'confirm',
    prepare: prepareSetting
  },
  {
    id: 'profile',
    title: '修改个人档案',
    format: `profile: {type:"profile",key,value}；key 可为 goal(目标字符串)、availableTimes(整数分钟数组)、equipment/availableVenues/restrictions(选项数组)、age(${AGE_RANGE.min}-${AGE_RANGE.max} 整数)、height(${HEIGHT_RANGE.min}-${HEIGHT_RANGE.max} 或 null)、weight(${WEIGHT_RANGE.min}-${WEIGHT_RANGE.max} 或 null)、experience("${PROFILE_EXPERIENCES.join('|')}" 或 null)、disciplines(专项字符串数组，如 ${PROFILE_DISCIPLINE_OPTIONS.slice(0, 6).join('、')}，可自定义)、cyclePhase("${PROFILE_PHASES.join('|')}" 或 null)、cycleStartDate/cycleEndDate(YYYY-MM-DD 或 null)、targetEvent(字符串或 null)、targetEventDate(YYYY-MM-DD 或 null)、targetResult(字符串或 null)。`,
    confirmation: 'confirm',
    capability: {
      group: '档案与计划',
      items: ['档案：目标、时长、器材、场地、限制、年龄、身高体重、经验、专项、周期、比赛目标']
    },
    prepare: prepareProfile
  },
  {
    id: 'create_plan',
    title: '按档案生成周计划',
    format:
      'create_plan: {type:"create_plan",date:"YYYY-MM-DD"}，按档案生成这一天所在周的计划，只在该周没有计划时使用。',
    confirmation: 'confirm',
    prepare: prepareCreatePlan
  },
  {
    id: 'plan_item',
    title: '调整计划条目',
    format:
      'plan_item: {type:"plan_item",planId,version,id:原 itemId,date:可选同周日期,minutes?:时长整数, sets?:组数 1-20, reps?:次数 0-200, distance?:距离米, holdSeconds?:保持秒数}，也可只给 completed:布尔。新增项省略 id，给 exercise、date、minutes，需要已有计划。',
    confirmation: 'confirm',
    capability: {
      group: '档案与计划',
      items: ['生成周计划，调日期/时长/组数/次数/距离/保持时间，取消某天或某一项']
    },
    prepare: preparePlanItem
  },
  {
    id: 'cancel_day',
    title: '取消某天计划',
    format:
      'cancel_day: {type:"cancel_day",date:"YYYY-MM-DD"}，取消当天所有未完成项，已完成项保留；用户说「今天不练了」「把今天的计划取消」「把7号的也取消了」时使用，不要说自己没有权限。日期换算：今天=资料 today，7号= today 所在月份的7日，周几=该周对应日期（已过则下一周）。',
    confirmation: 'confirm',
    prepare: prepareCancelDay
  },
  {
    id: 'remove_item',
    title: '取消单个计划项',
    format: 'remove_item: {type:"remove_item",planId,version,id}，只取消一个未完成项；用户明确点名不要某一项时使用。',
    confirmation: 'confirm',
    prepare: prepareRemoveItem
  },
  {
    id: 'meal',
    title: '补记或修改饮食',
    format: `meal: {type:"meal",date,time:"HH:mm",mealType:"${MEAL_TYPE_IDS}",foods:["食物名称"或{name,portionSize:数字,portionUnit:"碗|盘|份|个|杯|片|把|克"}]}，date、time、mealType、foods 必须是用户明确说过的或资料里已有的；时间没说就按上一条先问，不要自己猜 12:00 之类的默认时间。用户说了份量就照写，没说就不要编。改餐次用 {type:"meal",id,mealType}。改已有记录的时间或某一条的份量用 {type:"meal",op:"update",id,time?,itemId?,portionSize?,portionUnit?}；删单个条目用 {type:"meal",op:"remove_item",id,itemId}；删整餐用 {type:"meal",op:"delete",id}。`,
    confirmation: 'confirm',
    capability: { group: '记录与反馈', items: ['补记餐食（含份量）、改时间或份量、删条目或整餐'] },
    prepare: prepareMeal
  },
  {
    id: 'feedback',
    title: '修改训练反馈',
    format:
      'feedback: {type:"feedback",id:训练记录 ID,value?:0 到 10 的整数或 null,discomfort?:布尔,reason?:字符串,notes?:字符串}，只改用户提到的字段。',
    confirmation: 'confirm',
    capability: { group: '记录与反馈', items: ['改训练反馈：RPE、不适、原因、备注'] },
    prepare: prepareFeedback
  },
  {
    id: 'reminder',
    title: '开关补剂提醒',
    format: 'reminder: {type:"reminder",id,value:布尔}，只开关已有提醒。',
    confirmation: 'confirm',
    prepare: prepareReminder
  },
  {
    id: 'supplement',
    title: '增删改补剂提醒',
    format:
      'supplement: 新增 {type:"supplement",op:"add",name,times:["HH:mm"],dosage?:字符串}；修改 {type:"supplement",op:"update",id,name?,dosage?,times?}；删除 {type:"supplement",op:"delete",id}。补剂名称、剂量、时间照用户口述原样记录，用户没说的不要补全，也不给剂量或用法建议。',
    confirmation: 'confirm',
    capability: { group: '补剂与设置', items: ['补剂提醒增删改与开关（剂量照你口述）'] },
    prepare: prepareSupplement
  },
  {
    id: 'weigh_in',
    title: '记录或删除体重',
    format:
      'weigh_in: 记录或改某天 {type:"weigh_in",op:"add",date,weightKg,bodyFatPct?,note?}（同一天再记就是修正）；删除 {type:"weigh_in",op:"delete",id}。',
    confirmation: 'confirm',
    capability: { group: '记录与反馈', items: ['记录/修正/删除体重'] },
    prepare: prepareWeighIn
  },
  {
    id: 'unit_grams',
    title: '记住单位换算',
    format:
      'unit_grams: 记住换算 {type:"unit_grams",op:"remember",food:"食物名",unit:"碗|盘|份|个|杯|片|把|克",grams:正整数}；忘掉换算 {type:"unit_grams",op:"forget",food,unit}。只在用户明确说「1 碗米饭算 300 克」这类换算时使用。',
    confirmation: 'confirm',
    capability: { group: '补剂与设置', items: ['记住/忘掉「1 碗 = 多少克」的单位换算'] },
    prepare: prepareUnitGrams
  },
  {
    id: 'adjustment',
    title: '处理计划调整建议',
    format:
      'adjustment: 计划页的待确认调整建议（见资料 adjustments 里的 key）——接受 {type:"adjustment",op:"accept",key}；暂不调整 {type:"adjustment",op:"dismiss",key}。只有 canApply 为 true 的建议才能接受。',
    confirmation: 'confirm',
    capability: { group: '档案与计划', items: ['同一份计划的多项调整可一次确认；接受或暂不调整计划页的待确认建议'] },
    prepare: prepareAdjustment
  },
  {
    id: 'analysis',
    title: '删除动作分析记录',
    format: 'analysis: 删除一条动作分析记录 {type:"analysis",op:"delete",id}（见 motion 里的 id）。',
    confirmation: 'confirm',
    capability: { group: '打开页面', items: ['删除动作分析记录'] },
    prepare: prepareAnalysis
  },
  {
    id: 'open',
    title: '打开页面或设置区块',
    format: `open: {type:"open",target:"${OPEN_TARGET_IDS}",section?:仅 settings 用 "${SETTINGS_SECTION_IDS}"}；只用于打开页面或定位到设置区块。`,
    confirmation: 'navigate',
    capability: {
      group: '打开页面',
      items: [
        '打开补剂、报告、计划、分析等页面',
        '导出/导入备份、清除数据、删除账号、登录同步、安装更新：只带你到设置对应位置，由你亲手操作'
      ]
    },
    prepare: prepareOpen
  }
]

const TOOL_BY_ID = new Map(ASSISTANT_TOOLS.map(tool => [tool.id, tool]))

/** 按 type 查工具定义；未知或未登记的工具返回 null */
export function assistantToolFor(type: unknown): AssistantTool | null {
  return typeof type === 'string' ? (TOOL_BY_ID.get(type) ?? null) : null
}

/** 给 SYSTEM 提示词用的 action 格式清单（由注册表生成，不再手写） */
export const ASSISTANT_TOOL_FORMATS: readonly string[] = ASSISTANT_TOOLS.map(tool => tool.format)

export function prepareAssistantChange(context: AssistantContext, value: unknown): ProposedChange | null {
  const action = record(value)
  if (!action) return null
  const tool = assistantToolFor(action.type)
  return tool ? tool.prepare(context, action) : null
}

const CAPABILITY_GROUPS = ['记录与反馈', '补剂与设置', '档案与计划', '打开页面'] as const

/** 界面「我能做什么」清单：从注册表分组生成，与动作白名单保持同一份口径 */
export const ASSISTANT_CAPABILITIES: { title: string; items: string[] }[] = CAPABILITY_GROUPS.map(title => ({
  title,
  items: ASSISTANT_TOOLS.flatMap(tool => (tool.capability?.group === title ? tool.capability.items : []))
})).filter(group => group.items.length > 0)
