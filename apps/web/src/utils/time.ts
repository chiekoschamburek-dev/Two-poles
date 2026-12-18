const WEEKDAYS_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

const pad = (n: number) => String(n).padStart(2, '0')

export function shortDate(d: Date): string {
  return `${WEEKDAYS_CN[d.getDay()]} · ${d.getMonth() + 1}月${d.getDate()}日`
}

export function displayName(nickname?: string): string {
  return nickname?.trim() || '朋友'
}

export function toISODate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * ISO-8601 周号：周四所在的那一周算第 1 周。跨年夜与跨年周都以这套口径为准，
 * 首页和报告必须读同一份实现，否则同一天会显示两个周号。
 */
export function isoWeekNumber(d: Date): number {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
  const day = t.getUTCDay() || 7
  t.setUTCDate(t.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1))
  return Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7)
}

/** Monday-first grid; leading nulls pad the offset of the 1st */
export function monthCells(year: number, month: number): (number | null)[] {
  const offset = (new Date(year, month, 1).getDay() + 6) % 7
  const days = new Date(year, month + 1, 0).getDate()
  return [...Array<null>(offset).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)]
}
