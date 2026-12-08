// 计划调整建议：时间冲突与训练反馈都只产出建议，不直接改计划。
// 用户接受后才走 store.acceptAdjustment；拒绝/暂不调整只记录已处理 key。
import type {
  AdjustmentResolutions,
  MotionAnalysis,
  Plan,
  PlanChange,
  PlanItem,
  TrainingSession,
  UserProfile
} from '@/types/domain'
import { shortDate, toISODate } from '@/utils/time'
import { findExercise, gateReason } from '@/services/exercises'
import { parseTimeMinutes } from '@/services/profileRules'

export type AdjustmentSource = 'time-conflict' | 'feedback' | 'analysis'
export type FeedbackDirection = 'down' | 'up' | 'safety'

/** 反馈调整的硬规则；集中在这里，避免数字散落在实现里 */
const FEEDBACK_WINDOW_DAYS = 21
const MIN_REPS = 5
const MAX_REPS = 200
const REPS_STEP = 2
const MIN_HOLD_SECONDS = 10
const MAX_HOLD_SECONDS = 600
const HOLD_STEP_SECONDS = 5
const MIN_STEPS_MINUTES = 10
const MAX_STEPS_MINUTES = 240
const STEPS_STEP_MINUTES = 5
const MAX_SETS = 20

export interface FeedbackEvidence {
  sessionId: string
  date: string
  rpe: number | null
  completionStatus: TrainingSession['completionStatus']
  discomfort: boolean
  completionReason?: string
}

export interface FeedbackIntent {
  key: string
  exerciseName: string
  direction: FeedbackDirection
  evidence: FeedbackEvidence[]
  reason: string
  allowNumeric: boolean
}

export interface AdjustmentSuggestion {
  key: string
  source: AdjustmentSource
  planId: string
  itemId: string
  date: string
  exerciseName: string
  title: string
  from: string
  to: string
  fromDetail?: string
  toDetail?: string
  reason: string
  changes: PlanChange[]
  safetyOnly: boolean
  needsPlan?: 'current-week' | 'next-week'
  blockedReason?: string
  evidence?: FeedbackEvidence[]
}

export interface BuildAdjustmentInput {
  plan: Plan | null
  /** 下一周计划（如果有）；当前周没有目标时先在这里找同动作 */
  nextPlan?: Plan | null
  profile: UserProfile | null
  selectedDate: string
  resolutions: AdjustmentResolutions
  sessions?: TrainingSession[]
  /**
   * 动作分析记录：把“上次分析发现的问题”带回计划建议。
   * 只生成“可以少做一点”的方向，绝不自动加量，也不下诊断。
   */
  analyses?: MotionAnalysis[]
  now?: Date
}

function isoDate(iso: string): Date {
  return new Date(`${iso}T00:00:00`)
}

function nextIsoDate(iso: string): string {
  const next = isoDate(iso)
  next.setDate(next.getDate() + 1)
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`
}

function budgetMinutes(profile: UserProfile | null): number {
  // 与 planRules 共用同一份时长解析：两者算出来的"最大可用时间块"必须一致
  const nums = (profile?.availableTimes ?? []).map(parseTimeMinutes).filter((n): n is number => n !== null)
  return nums.length ? Math.max(...nums) : 0
}

/** 某天计划总时长超过档案最大可用时间块时，建议把第一个未锁定未完成项原样搬到次日 */
export function buildTimeConflictSuggestion(
  plan: Plan | null,
  profile: UserProfile | null,
  selectedDate: string
): AdjustmentSuggestion | null {
  if (!plan) return null
  const budget = budgetMinutes(profile)
  if (!budget) return null
  const items = plan.items.filter(i => i.date === selectedDate)
  const total = items.reduce((sum, i) => sum + (i.plannedDuration ?? 0), 0)
  if (total <= budget) return null
  const item = items.find(i => !i.completed)
  if (!item) return null
  const to = nextIsoDate(item.date)
  const fromLabel = shortDate(isoDate(item.date))
  const toLabel = shortDate(isoDate(to))
  const duration = item.plannedDuration ?? 0
  const reason = `${fromLabel} 共安排 ${total} 分钟，超过你档案里最大的可用时间 ${budget} 分钟`
  return {
    key: `time|${plan.id}|${item.id}|${item.date}|${to}`,
    source: 'time-conflict',
    planId: plan.id,
    itemId: item.id,
    date: item.date,
    exerciseName: item.exerciseName,
    title: `时间冲突：把「${item.exerciseName}」搬到次日`,
    from: fromLabel,
    to: toLabel,
    fromDetail: `${item.exerciseName} · ${duration} min`,
    toDetail: `${item.exerciseName} · ${duration} min（原样搬移）`,
    reason,
    changes: [
      {
        itemId: item.id,
        type: 'changed',
        oldValue: { date: item.date },
        newValue: { date: to }
      }
    ],
    safetyOnly: false
  }
}

function evidenceOf(session: TrainingSession): FeedbackEvidence {
  return {
    sessionId: session.clientId ?? session.id,
    date: session.date,
    rpe: session.rpe,
    completionStatus: session.completionStatus,
    discomfort: session.discomfort,
    completionReason: session.completionReason
  }
}

/**
 * 建议 key 里代表一次训练的稳定标识。
 * 必须用 clientId：本机新建时 clientId === id，但同步到另一台设备后，
 * 该记录的 id 会变成服务端行 id，只有 clientId 保持原值。
 * 用 id 拼 key 会让同一条建议在不同设备上算出两个不同的 key，同步过去也拦不住。
 */
function stableSessionId(session: TrainingSession): string {
  return session.clientId ?? session.id
}

function evidenceLine(evidence: FeedbackEvidence[]): string {
  return evidence
    .map(e => {
      const parts = [`${e.date.slice(5)} RPE ${e.rpe ?? '未记录'}`]
      if (e.completionStatus !== 'completed') parts.push(e.completionStatus === 'partial' ? '部分完成' : '跳过')
      if (e.discomfort) parts.push('有不适')
      if (e.completionReason?.trim()) parts.push(`原因：${e.completionReason.trim()}`)
      return parts.join(' · ')
    })
    .join('；')
}

/**
 * 训练反馈意图：同一动作最近两次“记了 RPE”的场次，跳过未记录 RPE 的场次；
 * 两次都需落在最近 21 天内。不适/未完成原因优先于高/低 RPE。
 */
export function buildFeedbackIntents(
  sessions: TrainingSession[],
  profile: UserProfile | null,
  now: Date = new Date()
): FeedbackIntent[] {
  const today = toISODate(now)
  const sinceDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - FEEDBACK_WINDOW_DAYS)
  const since = toISODate(sinceDate)
  const allowNumeric = !profile || !gateReason(profile)
  const byExercise = new Map<string, TrainingSession[]>()

  for (const session of sessions) {
    if (session.rpe === null || session.date > today || session.date < since) continue
    const list = byExercise.get(session.exerciseName) ?? []
    list.push(session)
    byExercise.set(session.exerciseName, list)
  }

  const intents: FeedbackIntent[] = []
  for (const [exerciseName, list] of byExercise) {
    const lastTwo = list
      .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt))
      .slice(-2)
    if (lastTwo.length < 2) continue
    const evidence = lastTwo.map(evidenceOf)
    const key = `feedback|${exerciseName}|${stableSessionId(lastTwo[0])}|${stableSessionId(lastTwo[1])}`
    const trigger = lastTwo.find(s => s.discomfort || !!(s.completionReason ?? '').trim())
    if (trigger) {
      const facts = [
        trigger.discomfort ? '不适' : '',
        trigger.completionReason?.trim() ? `未完成原因：${trigger.completionReason.trim()}` : ''
      ]
        .filter(Boolean)
        .join('；')
      intents.push({
        key,
        exerciseName,
        direction: 'safety',
        evidence,
        allowNumeric: false,
        reason: `最近两次反馈里出现${facts}。只提示事实，不自动改数字。`
      })
      continue
    }
    if (!allowNumeric) {
      intents.push({
        key,
        exerciseName,
        direction: 'safety',
        evidence,
        allowNumeric: false,
        reason: '档案条件关闭了自动调整：请手动检查这项安排，不生成数字建议。'
      })
      continue
    }
    const [a, b] = lastTwo
    if (a.rpe !== null && b.rpe !== null && a.rpe >= 8 && b.rpe >= 8) {
      intents.push({
        key,
        exerciseName,
        direction: 'down',
        evidence,
        allowNumeric: true,
        reason: `${evidenceLine(evidence)}；按你最近两次反馈降低训练量。`
      })
    } else if (
      a.rpe !== null &&
      b.rpe !== null &&
      a.rpe <= 3 &&
      b.rpe <= 3 &&
      a.completionStatus === 'completed' &&
      b.completionStatus === 'completed'
    ) {
      intents.push({
        key,
        exerciseName,
        direction: 'up',
        evidence,
        allowNumeric: true,
        reason: `${evidenceLine(evidence)}；两次都完成，按最近两次反馈增加训练量。`
      })
    }
  }
  return intents
}

function feedbackMode(item: PlanItem): 'reps' | 'time' | 'steps' {
  if (item.plannedHoldSeconds !== undefined) return 'time'
  if (item.plannedTargetMinutes !== undefined) return 'steps'
  const ex = findExercise(item.exerciseName)
  if (ex?.holdSeconds !== undefined) return 'time'
  if (ex?.type === '跑步') return 'steps'
  return 'reps'
}

interface FeedbackMagnitude {
  from: string
  to: string
  oldValue: Partial<PlanItem>
  newValue: Partial<PlanItem>
}

function feedbackMagnitude(item: PlanItem, direction: 'down' | 'up'): FeedbackMagnitude | null {
  const ex = findExercise(item.exerciseName)
  const mode = feedbackMode(item)
  const step = direction === 'up' ? 1 : -1

  if (mode === 'steps') {
    const current = item.plannedTargetMinutes ?? ex?.minutes ?? 20
    const next = current + step * STEPS_STEP_MINUTES
    if (next < MIN_STEPS_MINUTES || next > MAX_STEPS_MINUTES || next === current) return null
    return {
      from: `${current}分钟`,
      to: `${next}分钟`,
      oldValue: { plannedTargetMinutes: current, plannedDuration: item.plannedDuration ?? current },
      newValue: { plannedTargetMinutes: next, plannedDuration: next }
    }
  }

  const sets = item.plannedSets ?? ex?.sets ?? 1
  if (mode === 'time') {
    const hold = item.plannedHoldSeconds ?? ex?.holdSeconds ?? 30
    if (sets > 1) {
      const nextSets = sets + step
      if (nextSets < 1 || nextSets > MAX_SETS) return null
      const duration = item.plannedDuration ?? ex?.minutes ?? Math.max(1, Math.round((sets * hold) / 60))
      const nextDuration = Math.max(1, Math.round((duration * nextSets) / sets))
      return {
        from: `${sets}×${hold}秒`,
        to: `${nextSets}×${hold}秒`,
        oldValue: { plannedSets: sets, plannedDuration: duration },
        newValue: { plannedSets: nextSets, plannedDuration: nextDuration }
      }
    }
    const nextHold = hold + step * HOLD_STEP_SECONDS
    if (nextHold < MIN_HOLD_SECONDS || nextHold > MAX_HOLD_SECONDS) return null
    const duration = item.plannedDuration ?? ex?.minutes ?? 1
    const nextDuration = Math.max(1, Math.round((duration * nextHold) / hold))
    return {
      from: `${sets}×${hold}秒`,
      to: `${sets}×${nextHold}秒`,
      oldValue: { plannedHoldSeconds: hold, plannedDuration: duration },
      newValue: { plannedHoldSeconds: nextHold, plannedDuration: nextDuration }
    }
  }

  const reps = item.plannedReps ?? ex?.reps ?? 8
  if (sets > 1) {
    const nextSets = sets + step
    if (nextSets < 1 || nextSets > MAX_SETS) return null
    const duration = item.plannedDuration ?? ex?.minutes ?? 1
    const nextDuration = Math.max(1, Math.round((duration * nextSets) / sets))
    return {
      from: `${sets}×${reps}`,
      to: `${nextSets}×${reps}`,
      oldValue: { plannedSets: sets, plannedDuration: duration },
      newValue: { plannedSets: nextSets, plannedDuration: nextDuration }
    }
  }
  const nextReps = reps + step * REPS_STEP
  if (nextReps < MIN_REPS || nextReps > MAX_REPS) return null
  const duration = item.plannedDuration ?? ex?.minutes ?? 1
  const nextDuration = Math.max(1, Math.round((duration * nextReps) / reps))
  return {
    from: `${sets}×${reps}`,
    to: `${sets}×${nextReps}`,
    oldValue: { plannedReps: reps, plannedDuration: duration },
    newValue: { plannedReps: nextReps, plannedDuration: nextDuration }
  }
}

/** 供反馈规则复用的计划项查找：同日或未来、未完成 */
export function findNextPlanItem(plan: Plan | null, exerciseName: string, today: string): PlanItem | null {
  if (!plan) return null
  return (
    plan.items
      .filter(i => i.exerciseName === exerciseName && i.date >= today && !i.completed)
      .sort((a, b) => a.date.localeCompare(b.date))[0] ?? null
  )
}

function feedbackSuggestion(plan: Plan, target: PlanItem, intent: FeedbackIntent): AdjustmentSuggestion | null {
  const base = {
    source: 'feedback' as const,
    planId: plan.id,
    itemId: target.id,
    date: target.date,
    exerciseName: target.exerciseName,
    evidence: intent.evidence
  }
  if (intent.direction === 'safety') {
    return {
      ...base,
      key: `${intent.key}|${target.id}|safety`,
      title: `先检查「${target.exerciseName}」：最近反馈需要人工确认`,
      from: target.date.slice(5),
      to: target.date.slice(5),
      reason: `${intent.reason} 目标：${target.date} ${target.exerciseName}。`,
      changes: [],
      safetyOnly: true
    }
  }
  const magnitude = feedbackMagnitude(target, intent.direction)
  if (!magnitude || magnitude.from === magnitude.to) return null
  return {
    ...base,
    // 去重按证据 + 目标项：接受后目标值会变，不能因为 from/to 变了又弹一条
    key: `${intent.key}|${target.id}`,
    title:
      intent.direction === 'down'
        ? `按最近两次反馈：降低「${target.exerciseName}」的训练量`
        : `按最近两次反馈：增加「${target.exerciseName}」的训练量`,
    from: magnitude.from,
    to: magnitude.to,
    reason: `${intent.reason} 目标：${target.date} ${target.exerciseName}。`,
    changes: [
      {
        itemId: target.id,
        type: 'changed',
        oldValue: magnitude.oldValue,
        newValue: magnitude.newValue
      }
    ],
    safetyOnly: false
  }
}

function feedbackPlaceholder(
  intent: FeedbackIntent,
  today: string,
  needsPlan?: 'current-week' | 'next-week',
  blockedReason?: string
): AdjustmentSuggestion {
  const label = needsPlan === 'next-week' ? '生成下周计划后调整' : '生成本周计划后调整'
  return {
    key: `${intent.key}|${needsPlan ? `needs-${needsPlan}` : 'blocked'}`,
    source: 'feedback',
    planId: '',
    itemId: '',
    date: today,
    exerciseName: intent.exerciseName,
    title: blockedReason ? `下周计划里没有「${intent.exerciseName}」` : `${label}「${intent.exerciseName}」`,
    from: '',
    to: '',
    reason: `${intent.reason}${blockedReason ? ` ${blockedReason}` : ''}`,
    changes: [],
    safetyOnly: !!blockedReason,
    needsPlan,
    blockedReason,
    evidence: intent.evidence
  }
}

/**
 * 动作分析回流：最近的分析里出现正式关注项时，给同一个动作的下一次计划
 * 一条“可以少做一点”的建议。三条边界写死在实现里：
 * 1. 只降不升——分析结论不能成为加量的理由；
 * 2. 只参考正式关注项（reference 层级不计）；
 * 3. 不自动改计划，仍然进“待确认调整”，由用户决定。
 */
const ANALYSIS_WINDOW_DAYS = 21
const ANALYSIS_MIN_CONFIDENCE = 0.5

function buildAnalysisSuggestions(
  plan: Plan | null,
  analyses: MotionAnalysis[],
  today: string,
  now?: Date
): AdjustmentSuggestion[] {
  if (!plan || !analyses.length) return []
  const reference = (now ?? new Date()).getTime()
  const out: AdjustmentSuggestion[] = []
  const seenItem = new Set<string>()
  const sorted = analyses.slice().sort((a, b) => b.date.localeCompare(a.date))
  for (const analysis of sorted) {
    const ageDays = Math.floor((reference - isoDate(analysis.date).getTime()) / 86_400_000)
    if (!Number.isFinite(ageDays) || ageDays > ANALYSIS_WINDOW_DAYS) continue
    const official = analysis.findings.filter(
      finding => finding.level !== 'reference' && (finding.confidence ?? 1) >= ANALYSIS_MIN_CONFIDENCE
    )
    if (!official.length) continue
    const target = plan.items.find(
      item =>
        !item.completed && item.date >= today && item.exerciseName === analysis.exerciseName && !seenItem.has(item.id)
    )
    if (!target) continue
    seenItem.add(target.id)
    const changes: PlanChange[] = []
    let from = ''
    let to = ''
    if ((target.plannedReps ?? 0) > 1) {
      changes.push({
        itemId: target.id,
        type: 'changed',
        oldValue: { plannedReps: target.plannedReps },
        newValue: { plannedReps: Math.max(1, (target.plannedReps ?? 1) - 1) }
      })
      from = `计划 ${target.plannedReps} 次`
      to = `${Math.max(1, (target.plannedReps ?? 1) - 1)} 次`
    } else if ((target.plannedDuration ?? 0) > 5) {
      changes.push({
        itemId: target.id,
        type: 'changed',
        oldValue: { plannedDuration: target.plannedDuration },
        newValue: { plannedDuration: Math.max(5, (target.plannedDuration ?? 5) - 5) }
      })
      from = `计划 ${target.plannedDuration} 分钟`
      to = `${Math.max(5, (target.plannedDuration ?? 5) - 5)} 分钟`
    }
    if (!changes.length) continue
    const titles = official
      .slice(0, 2)
      .map(finding => finding.title)
      .join('、')
    out.push({
      key: `${analysis.id}|analysis|${target.id}`,
      source: 'analysis',
      planId: plan.id,
      itemId: target.id,
      date: target.date,
      exerciseName: target.exerciseName,
      title: `「${target.exerciseName}」上次分析有需要关注的点`,
      from,
      to,
      fromDetail: `分析日期 ${analysis.date}`,
      toDetail: '只减少这一次的安排，不改变动作选择',
      reason:
        `${shortDate(isoDate(analysis.date))} 的分析出现「${titles}」。` +
        '可以先把这一次的量调小，观察后续感受；这只是把已有记录摆出来，不构成诊断或处方，' +
        '是否调整由你决定。',
      changes,
      safetyOnly: false,
      needsPlan: undefined
    })
  }
  return out
}

/** 计划页的待确认列表：合并时间冲突与反馈调整，并过滤已处理证据 */
export function buildAdjustmentSuggestions(input: BuildAdjustmentInput): AdjustmentSuggestion[] {
  const timeConflict = buildTimeConflictSuggestion(input.plan, input.profile, input.selectedDate)
  const all: AdjustmentSuggestion[] = timeConflict ? [timeConflict] : []
  const today = toISODate(input.now ?? new Date())
  all.push(...buildAnalysisSuggestions(input.plan, input.analyses ?? [], today, input.now))
  for (const intent of buildFeedbackIntents(input.sessions ?? [], input.profile, input.now)) {
    let targetPlan = input.plan
    let target = targetPlan ? findNextPlanItem(targetPlan, intent.exerciseName, today) : null
    if (!target && input.nextPlan) {
      targetPlan = input.nextPlan
      target = findNextPlanItem(input.nextPlan, intent.exerciseName, today)
    }
    if (target && targetPlan) {
      const suggestion = feedbackSuggestion(targetPlan, target, intent)
      if (suggestion) all.push(suggestion)
      continue
    }
    if (intent.direction === 'safety') {
      all.push({
        ...feedbackPlaceholder(intent, today),
        key: `${intent.key}|safety-no-target`,
        title: `最近反馈需要人工确认「${intent.exerciseName}」`,
        reason: `${intent.reason} 当前没有可定位的计划项，请手动检查。`,
        safetyOnly: true
      })
      continue
    }
    if (!input.plan) {
      all.push(feedbackPlaceholder(intent, today, 'current-week'))
      continue
    }
    if (!input.nextPlan) {
      all.push(feedbackPlaceholder(intent, today, 'next-week'))
      continue
    }
    all.push(feedbackPlaceholder(intent, today, undefined, '下周计划里没有这个动作；请手动安排，不伪造目标。'))
  }
  return all
    .filter(s => !input.resolutions[s.key])
    .sort((a, b) => {
      const rank = (s: AdjustmentSuggestion) =>
        s.needsPlan || s.blockedReason
          ? 3
          : s.safetyOnly
            ? 0
            : s.source === 'time-conflict'
              ? 1
              : s.source === 'feedback'
                ? 2
                : 2.5
      return rank(a) - rank(b)
    })
}
