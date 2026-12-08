// 摄入热量汇总：只把已有份量的条目按内置参考值折算成区间，不给目标值、不做营养处方。
// 三个口径固定下来：
// 1. 没填份量、未收录、单位换不出来，都算“没算进去”，绝不当成 0；
// 2. 有任意一条没算进去，整体就标 incomplete，界面必须同屏说明；
// 3. 只出区间（±25%），不出单点数字。
import type { Meal, MealItem } from '@/types/domain'
import { ESTIMATE_BAND, FOOD_SOURCE_LABEL, estimateEnergy } from './foodComposition'

export interface IntakeSummary {
  /** 参与估算的条目数 */
  estimated: number
  /** 有份量但算不出来（未收录、混合菜、单位不可换算） */
  unestimated: number
  /** 完全没填份量 */
  missingPortion: number
  /** 参与估算的条目所含热量区间 */
  low: number
  high: number
  /** 有记录但没算全：界面必须标明“不完整”，不能当总热量 */
  incomplete: boolean
  /** 一条记录都没有时 true，用来区分“没吃”和“没记” */
  empty: boolean
  source: string
}

const EMPTY: IntakeSummary = {
  estimated: 0,
  unestimated: 0,
  missingPortion: 0,
  low: 0,
  high: 0,
  incomplete: false,
  empty: true,
  source: FOOD_SOURCE_LABEL
}

function accumulate(items: readonly MealItem[], unitGrams: Record<string, number>): IntakeSummary {
  let estimated = 0
  let unestimated = 0
  let missingPortion = 0
  let low = 0
  let high = 0
  for (const item of items) {
    if (!item.portionSize || item.portionSize <= 0) {
      missingPortion += 1
      continue
    }
    const energy = estimateEnergy({
      foodName: item.foodName,
      portionSize: item.portionSize,
      portionUnit: item.portionUnit,
      unitGrams
    })
    if (!energy) {
      unestimated += 1
      continue
    }
    estimated += 1
    low += energy.low
    high += energy.high
  }
  return {
    estimated,
    unestimated,
    missingPortion,
    low,
    high,
    incomplete: unestimated > 0 || missingPortion > 0,
    empty: estimated + unestimated + missingPortion === 0,
    source: FOOD_SOURCE_LABEL
  }
}

/** 一组餐次（某一餐、某一天、某一周都行）的摄入区间。 */
export function summarizeIntake(meals: readonly Meal[], unitGrams: Record<string, number> = {}): IntakeSummary {
  if (!meals.length) return { ...EMPTY }
  return accumulate(
    meals.flatMap(meal => meal.items),
    unitGrams
  )
}

/** 单餐汇总；没有条目时按空处理。 */
export function summarizeMeal(meal: Meal, unitGrams: Record<string, number> = {}): IntakeSummary {
  return accumulate(meal.items, unitGrams)
}

/** 展示用：区间四舍五入到 10 kcal，避免给人“精确到个位”的错觉。 */
export function displayRange(summary: IntakeSummary): { low: number; high: number } {
  const round10 = (value: number) => Math.round(value / 10) * 10
  return { low: round10(summary.low), high: round10(summary.high) }
}

/** 一句话说明算没算全，界面直接贴这句，避免各页各写一套措辞。 */
export function intakeNote(summary: IntakeSummary): string {
  if (summary.empty) return '还没有可估算的餐食记录；未记录不等于没吃。'
  if (summary.estimated === 0) return '已记录的条目都无法估算热量（缺份量、未收录或单位不可换算）。'
  if (summary.incomplete) {
    const skipped = summary.unestimated + summary.missingPortion
    return `有 ${skipped} 条没有计入（缺份量、未收录或单位不可换算），这不是当天总热量。`
  }
  return `按 ${summary.estimated} 条已记录条目折算，区间取 ±${Math.round(ESTIMATE_BAND * 100)}%。`
}
