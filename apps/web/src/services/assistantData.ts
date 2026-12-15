// 两仪助手的上下文资料：快照组装与按板块分页读取。
// 只读取当前 owner 的记录，不含头像；提取到独立文件便于助手主流程只保留编排逻辑。
import { toISODate } from '@/utils/time'
import { buildWeekFacts } from './bridgeRules'
import { adjustmentRows, owns, profileFor, text, type AssistantContext } from './assistantTools'

export type DataSection =
  'plans' | 'history' | 'training' | 'food' | 'motion' | 'reminders' | 'weighIns' | 'adjustments'

export const sections: DataSection[] = [
  'plans',
  'history',
  'training',
  'food',
  'motion',
  'reminders',
  'weighIns',
  'adjustments'
]
const pageSize = 8

function planRows(context: AssistantContext, history: boolean) {
  const { store, owner } = context
  const plans = history ? store.planHistory : store.plans
  return plans
    .filter(plan => owns(owner, plan))
    .flatMap(plan =>
      plan.items.map(item => ({
        date: item.date,
        planId: plan.id,
        version: plan.version,
        itemId: item.id,
        exercise: item.exerciseName,
        minutes: item.plannedDuration,
        sets: item.plannedSets,
        reps: item.plannedReps,
        distance: item.plannedDistance,
        completed: item.completed,
        note: text(item.note, 180)
      }))
    )
}

function sectionRows(context: AssistantContext, section: DataSection) {
  const { store, owner } = context
  switch (section) {
    case 'plans':
      return planRows(context, false)
    case 'history':
      return planRows(context, true)
    case 'training':
      return store.sessions
        .filter(row => owns(owner, row))
        .map(row => ({
          id: row.id,
          date: row.date,
          exercise: row.exerciseName,
          minutes: row.actualDuration,
          distance: row.actualDistance,
          sets: row.actualSets,
          reps: row.actualReps,
          completion: row.completionStatus,
          rpe: row.rpe,
          discomfort: row.discomfort,
          reason: text(row.completionReason, 180),
          notes: text(row.notes, 220)
        }))
    case 'food':
      return store.meals
        .filter(row => owns(owner, row))
        .map(row => ({
          id: row.id,
          date: row.date,
          time: row.time,
          type: row.mealType,
          completeness: row.completeness,
          items: row.items.slice(0, 16).map(item => ({
            id: item.id,
            name: item.foodName,
            category: item.category,
            portion: item.portionSize,
            unit: item.portionUnit,
            uncertain: item.uncertain
          }))
        }))
    case 'motion':
      return store.analyses
        .filter(row => owns(owner, row))
        .map(row => ({
          id: row.id,
          date: row.date,
          exercise: row.exerciseName,
          status: row.status,
          repetitions: row.repCount,
          metrics: row.metrics.slice(0, 12).map(item => ({ label: item.label, value: item.value, unit: item.unit })),
          findings: row.findings
            .slice(0, 8)
            .map(item => ({ title: item.title, detail: text(item.detail, 200), level: item.level }))
        }))
    case 'reminders':
      return context.reminders.map(row => ({
        date: row.updatedAt.slice(0, 10),
        id: row.id,
        name: row.name,
        dosage: text(row.dosage, 40),
        times: row.times,
        enabled: row.enabled
      }))
    case 'weighIns':
      return store.weighIns
        .filter(row => owns(owner, row))
        .map(row => ({
          date: row.date,
          id: row.id,
          weightKg: row.weightKg,
          bodyFatPct: row.bodyFatPct ?? null,
          note: text(row.note, 180)
        }))
    case 'adjustments':
      return adjustmentRows(context)
  }
}

export function readAssistantData(
  context: AssistantContext,
  section: DataSection,
  options: { from?: string; to?: string; offset?: number } = {}
) {
  const { from, to, offset = 0 } = options
  const rows = sectionRows(context, section)
    .filter(row => (!from || row.date >= from) && (!to || row.date <= to))
    .sort((a, b) => (section === 'plans' ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)))
  return { section, from, to, total: rows.length, offset, rows: rows.slice(offset, offset + pageSize) }
}

export function assistantSnapshot(context: AssistantContext, now = new Date()) {
  const { store } = context
  const profile = profileFor(context)
  const today = toISODate(now)
  // 计划覆盖本周与下一周（今天起 14 天）：用户说“下面一周/下周”时资料里已经有对应计划，
  // 不需要模型再为 plans 发一轮补读。
  const weekAhead = new Date(now)
  weekAhead.setDate(now.getDate() + 14)
  const week = buildWeekFacts(
    store.sessions.filter(row => owns(context.owner, row)),
    store.meals.filter(row => owns(context.owner, row)),
    now
  )
  return {
    today,
    week: week.days.map(day => ({
      date: day.date,
      sessions: day.sessions,
      minutes: day.sessionMinutes,
      rpe: day.avgRpe,
      discomfort: day.discomfort,
      meals: day.recordedSlots,
      categories: day.coverage
    })),
    profile: profile
      ? {
          nickname: text(profile.nickname, 40),
          age: profile.age,
          height: profile.height,
          weight: profile.weight,
          goal: text(profile.goal, 150),
          experience: text(profile.experience, 100),
          disciplines: profile.disciplines ?? profile.discipline,
          availableTimes: profile.availableTimes,
          equipment: profile.equipment,
          venues: profile.availableVenues,
          restrictions: profile.restrictions,
          cycle: {
            phase: profile.cyclePhase,
            start: profile.cycleStartDate,
            end: profile.cycleEndDate,
            focus: text(profile.cycleFocus, 180)
          },
          target: { event: profile.targetEvent, date: profile.targetEventDate, result: profile.targetResult },
          personalBests: profile.personalBests?.slice(-12),
          gymRecords: profile.gymRecords?.slice(-12)
        }
      : null,
    settings: {
      theme: store.themePref,
      speech: store.speech.enabled,
      completionStyle: store.planCompletionStyle,
      cameraEnabled: store.privacy.cameraEnabled,
      showEnergyEstimate: store.privacy.showEnergyEstimate,
      saveFoodPhotoLocally: store.privacy.saveFoodPhotoLocally,
      saveMotionSeriesLocally: store.privacy.saveMotionSeriesLocally,
      exportFormat: store.privacy.exportFormat,
      unitGrams: Object.entries(store.unitGrams).slice(0, 30)
    },
    activePlan: readAssistantData(context, 'plans', { from: today, to: toISODate(weekAhead) }),
    training: readAssistantData(context, 'training'),
    food: readAssistantData(context, 'food'),
    motion: readAssistantData(context, 'motion'),
    reminders: readAssistantData(context, 'reminders'),
    weighIns: readAssistantData(context, 'weighIns'),
    adjustments: readAssistantData(context, 'adjustments')
  }
}
