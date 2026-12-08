import type { WeighIn } from '@/types/domain'

export interface WeightPoint {
  date: string
  weightKg: number
}

/** 按日期升序，图表与区间计算都吃这一份。 */
export function weightPoints(entries: readonly WeighIn[]): WeightPoint[] {
  return entries
    .filter(item => Number.isFinite(item.weightKg))
    .map(item => ({ date: item.date, weightKg: item.weightKg }))
    .sort((a, b) => a.date.localeCompare(b.date))
}

export function latestWeight(entries: readonly WeighIn[]): WeighIn | null {
  if (!entries.length) return null
  return entries.reduce((latest, item) => (item.date > latest.date ? item : latest))
}

/**
 * 与 N 天前最近一条记录比较；没有更早记录时返回 null，不能拿“第一次记录”当 0。
 */
export function weightChange(entries: readonly WeighIn[], days: number): number | null {
  const latest = latestWeight(entries)
  if (!latest) return null
  const cutoff = new Date(`${latest.date}T00:00:00Z`)
  cutoff.setUTCDate(cutoff.getUTCDate() - days)
  const cutoffIso = cutoff.toISOString().slice(0, 10)
  let baseline: WeighIn | null = null
  for (const item of entries) {
    if (item.date > latest.date || item.date > cutoffIso) continue
    if (!baseline || item.date > baseline.date) baseline = item
  }
  if (!baseline) return null
  return Math.round((latest.weightKg - baseline.weightKg) * 10) / 10
}

/** 图表用：取最近 N 天内的点。 */
export function recentPoints(entries: readonly WeighIn[], days: number): WeightPoint[] {
  const latest = latestWeight(entries)
  if (!latest) return []
  const cutoff = new Date(`${latest.date}T00:00:00Z`)
  cutoff.setUTCDate(cutoff.getUTCDate() - days)
  const cutoffIso = cutoff.toISOString().slice(0, 10)
  return weightPoints(entries).filter(point => point.date >= cutoffIso)
}
