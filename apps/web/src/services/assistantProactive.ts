// 两仪助手的「主动提醒」规则引擎（纯逻辑，可在 selfcheck 里直接断言）。
//
// 只读本地已经存在的记录，不调模型、不写任何状态：
// - 计划：今天还没完成的条目、本周连续没落地的计划日、计划总时长是否超过可用时间
// - 饮食：复用 dietFeedbackRules 的类别结构规则，另补「午餐/晚餐没记」这种时间窗规则
// - 补剂：接下来 90 分钟内到点的提醒
// 每条 finding 都带稳定的 id（同一天内去重）、一句可直接展示的话和依据。
import type { Meal, Plan, PlanItem, TrainingSession, UserProfile } from '@/types/domain'
import type { SupplementReminder } from '@/composables/useSupplementReminders'
import { dayIntakeFacts, dietFindings } from './dietFeedbackRules'
import { parseTimeMinutes } from './profileRules'
import { toISODate } from '@/utils/time'
import { weekStart } from './weekRules'

export type ProactiveKind = 'plan' | 'diet' | 'supplement' | 'training'
export type ProactiveRoute = '/plan' | '/meals' | '/supplements' | '/report'

export interface ProactiveFinding {
  /** 同一天内稳定；用于已读/忽略与消息去重 */
  id: string
  kind: ProactiveKind
  title: string
  /** 一句完整的话，可直接拼进主动消息 */
  line: string
  /** 让用户能核对结论来自哪条记录 */
  basis: string
  /** 小者先出 */
  priority: number
  actionLabel: string
  route: ProactiveRoute
}

export interface ProactiveInput {
  now: Date
  profile: UserProfile | null
  plans: readonly Plan[]
  sessions: readonly TrainingSession[]
  meals: readonly Meal[]
  reminders: readonly SupplementReminder[]
  /** 今天已经由饮食 Toast 展示过的规则 id，避免同一条结论弹两遍 */
  dietNotified?: readonly string[]
  /** 今天用户点过「先不用」的 finding id */
  dismissed?: readonly string[]
}

const PLAN_REMAINING_AFTER = '17:30'
const MISSING_LUNCH_AFTER = '15:00'
const MISSING_DINNER_AFTER = '20:30'
const SUPPLEMENT_LOOKAHEAD_MINUTES = 90

function minuteOfDay(value: string): number {
  const matched = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  return matched ? Number(matched[1]) * 60 + Number(matched[2]) : 0
}

function hhmm(now: Date): string {
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
}

function after(time: string, threshold: string): boolean {
  return minuteOfDay(time) >= minuteOfDay(threshold)
}

/** 计划条目的预算分钟：优先 plannedDuration，旧数据回退目标分钟 */
function itemMinutes(item: PlanItem): number {
  return item.plannedDuration ?? item.plannedTargetMinutes ?? 0
}

/** 当前生效的周计划：按日期区间找，不依赖「今天周几」推算 */
function planForDate(plans: readonly Plan[], date: string): Plan | null {
  return plans.find(plan => plan.weekStartDate <= date && date <= plan.weekEndDate) ?? null
}

function dateLabel(iso: string): string {
  const parsed = new Date(`${iso}T12:00:00`)
  if (!Number.isFinite(parsed.getTime())) return iso
  const labels = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  return `${labels[parsed.getDay()]} ${iso.slice(5)}`
}

function planFindings(input: ProactiveInput, today: string, time: string): ProactiveFinding[] {
  const plan = planForDate(input.plans, today)
  const todayItems = plan?.items.filter(item => item.date === today) ?? []
  const remaining = todayItems.filter(item => !item.completed)
  const findings: ProactiveFinding[] = []

  if (remaining.length && after(time, PLAN_REMAINING_AFTER)) {
    const minutes = remaining.reduce((sum, item) => sum + itemMinutes(item), 0)
    const names = remaining
      .slice(0, 3)
      .map(item => {
        const budget = itemMinutes(item)
        return `${item.exerciseName}${budget ? ` ${budget} 分钟` : ''}`
      })
      .join('、')
    const more = remaining.length > 3 ? ` 等 ${remaining.length} 项` : ''
    findings.push({
      id: 'plan-remaining',
      kind: 'plan',
      title: '今天的计划还没做完',
      line: `今天还有 ${remaining.length} 项计划没完成${minutes ? `（约 ${minutes} 分钟）` : ''}：${names}${more}。`,
      basis: `来自 ${plan!.weekStartDate}–${plan!.weekEndDate} 的周计划；勾选完成会自动消失。`,
      priority: 1,
      actionLabel: '看计划',
      route: '/plan'
    })
  }

  // 同一天的计划总量明显超过档案里的最大可用时长：不是「没做」，而是安排本身太满
  const available = (input.profile?.availableTimes ?? [])
    .map(label => parseTimeMinutes(label))
    .filter((value): value is number => typeof value === 'number')
  const maxAvailable = available.length ? Math.max(...available) : 0
  const plannedMinutes = todayItems.reduce((sum, item) => sum + itemMinutes(item), 0)
  if (remaining.length && maxAvailable > 0 && plannedMinutes > maxAvailable + 10) {
    findings.push({
      id: 'plan-overload',
      kind: 'plan',
      title: '今天的安排比可用时间多',
      line: `今天排了约 ${plannedMinutes} 分钟，但档案里最长的一段可用时间只有 ${maxAvailable} 分钟，可以考虑挪走一项。`,
      basis: `计划条目合计 ${plannedMinutes} 分钟；档案可用时间 ${input.profile?.availableTimes?.join('、') ?? '未填写'}。`,
      priority: 2,
      actionLabel: '调整计划',
      route: '/plan'
    })
  }

  // 本周已经过去、但既没勾完成也没留下训练记录的计划日：连续 2 天以上才提
  const start = weekStart(input.now)
  const missed: string[] = []
  for (let cursor = new Date(start); toISODate(cursor) < today; cursor.setDate(cursor.getDate() + 1)) {
    const date = toISODate(cursor)
    const items = (planForDate(input.plans, date)?.items ?? []).filter(item => item.date === date)
    if (!items.length) continue
    const hasSession = input.sessions.some(session => session.date === date)
    if (hasSession || items.some(item => item.completed)) continue
    missed.push(date)
  }
  if (missed.length >= 2) {
    findings.push({
      id: 'plan-missed-streak',
      kind: 'training',
      title: '本周有几天计划没有落地',
      line: `本周已有 ${missed.length} 个计划日没留下记录：${missed.map(dateLabel).join('、')}。如果安排太满，可以到计划页调整。`,
      basis: '计划条目与训练记录按日期比对；没有记录也没有勾选完成的日子计入。',
      priority: 4,
      actionLabel: '看记录',
      route: '/report'
    })
  }

  return findings
}

function dietFindingItems(input: ProactiveInput, today: string, time: string): ProactiveFinding[] {
  const notified = new Set(input.dietNotified ?? [])
  const facts = dayIntakeFacts([...input.meals], today)
  const findings: ProactiveFinding[] = []

  for (const finding of dietFindings(facts, time)) {
    if (notified.has(finding.id)) continue
    findings.push({
      id: `diet-${finding.id}`,
      kind: 'diet',
      title: finding.title,
      line: finding.advice,
      basis: finding.basis,
      priority: 2 + finding.priority / 10,
      actionLabel: '看饮食',
      route: '/meals'
    })
  }

  const todayMeals = input.meals.filter(meal => meal.date === today)
  const types = new Set(todayMeals.map(meal => meal.mealType))
  // 已经有记录、但缺某一餐：比「完全没记」更确定，优先提示
  if (todayMeals.length && !types.has('lunch') && after(time, MISSING_LUNCH_AFTER)) {
    findings.push({
      id: 'diet-lunch-missing',
      kind: 'diet',
      title: '午餐还没有记录',
      line: '今天还没有午餐记录；如果吃过了，补记一笔我才能帮你看全天的结构。',
      basis: `今天已记 ${todayMeals.length} 餐，餐次里没有午餐。`,
      priority: 2.6,
      actionLabel: '补记饮食',
      route: '/meals'
    })
  }
  if (todayMeals.length && !types.has('dinner') && after(time, MISSING_DINNER_AFTER)) {
    findings.push({
      id: 'diet-dinner-missing',
      kind: 'diet',
      title: '晚餐还没有记录',
      line: '今天还没有晚餐记录；吃完顺手记一笔，今天的饮食结构就完整了。',
      basis: `今天已记 ${todayMeals.length} 餐，餐次里没有晚餐。`,
      priority: 2.7,
      actionLabel: '补记晚餐',
      route: '/meals'
    })
  }
  if (!todayMeals.length && after(time, MISSING_DINNER_AFTER)) {
    findings.push({
      id: 'diet-no-meals',
      kind: 'diet',
      title: '今天还没有饮食记录',
      line: '今天还没有任何饮食记录。记一笔之后，我才能看出蛋白质、蔬菜这些类别缺不缺。',
      basis: '按今天的餐食记录统计，条目数为 0。',
      priority: 5,
      actionLabel: '去记录',
      route: '/meals'
    })
  }

  return findings
}

function supplementFindings(input: ProactiveInput, time: string): ProactiveFinding[] {
  const now = minuteOfDay(time)
  let next: { reminder: SupplementReminder; at: string; minutes: number } | null = null
  for (const reminder of input.reminders) {
    if (!reminder.enabled) continue
    for (const at of reminder.times) {
      const minutes = minuteOfDay(at)
      if (minutes < now || minutes - now > SUPPLEMENT_LOOKAHEAD_MINUTES) continue
      if (!next || minutes < next.minutes) next = { reminder, at, minutes }
    }
  }
  if (!next) return []
  const { reminder, at } = next
  return [
    {
      id: `supplement-${reminder.id}-${at}`,
      kind: 'supplement',
      title: '补剂快到点了',
      line: `今天 ${at} 还有${reminder.name}${reminder.dosage ? `（${reminder.dosage}）` : ''}，记得安排。`,
      basis: `来自补剂提醒「${reminder.name}」的 ${at} 档。`,
      // 补剂有时间窗，优先于一般的饮食结构建议
      priority: 1.5,
      actionLabel: '看补剂',
      route: '/supplements'
    }
  ]
}

/** 汇总当前所有值得主动说的结论；调用方负责按已读/忽略做过滤 */
export function collectProactiveFindings(input: ProactiveInput): ProactiveFinding[] {
  const today = toISODate(input.now)
  const time = hhmm(input.now)
  const dismissed = new Set(input.dismissed ?? [])
  return [
    ...planFindings(input, today, time),
    ...dietFindingItems(input, today, time),
    ...supplementFindings(input, time)
  ]
    .filter(finding => !dismissed.has(finding.id))
    .sort((a, b) => a.priority - b.priority)
}

export function proactiveGreeting(now: Date): string {
  const hour = now.getHours()
  if (hour < 5) return '夜深了'
  if (hour < 11) return '早上好'
  if (hour < 13) return '中午好'
  if (hour < 18) return '下午好'
  return '晚上好'
}

/** 把规则结论拼成一条可以直接发出去的主动消息；最多带 3 条，避免变成报告 */
export function composeProactiveMessage(
  findings: readonly ProactiveFinding[],
  input: Pick<ProactiveInput, 'now' | 'profile'>
): string {
  const nickname = input.profile?.nickname?.trim()
  const hello = `${proactiveGreeting(input.now)}${nickname ? `，${nickname}` : ''}。`
  const lines = findings.slice(0, 3).map(finding => `· ${finding.line}`)
  const more = findings.length > 3 ? `\n另外还有 ${findings.length - 3} 条，点开对话可以看。` : ''
  return `${hello}我看了下今天的记录：\n${lines.join('\n')}${more}`
}
