// 个人动作基线：把用户自己近期各组已测到的动作特征收成基线，用来描述「比平时……」。
// 纯函数接缝：不碰 DOM、不依赖 Vue，selfcheck 可直接断言。
//
// 边界：
// - 只做观察性对比，不把长期习惯学成「标准」，也不替代通用规则；
// - 基线按 动作 + 机位 + 主关节 区分（不同机位/动作的角度不可直接比）；
// - 样本不足（< MIN_BASELINE_SETS）不下结论；
// - 个人基线只存派生数值，不存原始视频与逐帧序列。
import type { AnalysisAction, AnalysisView } from '@/types/domain'
import type { RepAnalysis } from '@/services/motionAnalysis'

/** 基线按账号分 key：换账号后不把另一个人的动作习惯当成本人基线 */
export const BASELINE_KEY_PREFIX = 'twopoles.v1.motionBaseline'
export const BASELINE_LIMITS = {
  /** 至少要这么多组可靠记录才把它当基线 */
  minSets: 3,
  /** 本地最多保留的基线样本条数 */
  maxSamples: 120,
  /** 底部角度偏离基线超过这么多度才提示 */
  bottomDeltaDeg: 8,
  /** 节奏偏离基线比例超过它才提示 */
  tempoDeltaRatio: 0.25
} as const

export interface BaselineSample {
  /** ISO 时间，仅用于排序/剪枝 */
  at: string
  action: AnalysisAction | string
  view: AnalysisView | 'unknown'
  joint: 'knee' | 'hip' | 'elbow'
  /** 本组平均底部主关节角（度） */
  bottomAngle: number | null
  /** 本组平均向心/离心时长（秒） */
  eccentricSec: number | null
  ascentSec: number | null
  /** 本组内底部角度极差（度），衡量组内稳定性 */
  bottomSpreadDeg: number | null
  repCount: number
}

export interface BaselineSummary {
  sets: number
  bottomAngle: number | null
  eccentricSec: number | null
  ascentSec: number | null
  bottomSpreadDeg: number | null
}

export interface BaselineComparison {
  observations: string[]
  /** 是否有足够样本进行了对比（false 时 observations 为空） */
  comparable: boolean
}

function median(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function mean(values: number[]): number | null {
  if (!values.length) return null
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

const round2 = (value: number) => Math.round(value * 100) / 100

/** 从一组的逐次摘要抽一条基线样本；测不到的值留空，不补零 */
export function baselineSampleFromReps(
  reps: RepAnalysis[],
  meta: { action: string; view: AnalysisView | 'unknown'; joint: 'knee' | 'hip' | 'elbow'; at?: string }
): BaselineSample | null {
  if (!reps.length) return null
  const bottoms = reps
    .map(rep => rep.bottomPrimaryAngle ?? rep.bottomKneeAngle ?? rep.bottomHipAngle ?? null)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  const eccentric = reps
    .map(rep => rep.eccentricMs)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  const ascent = reps
    .filter(rep => rep.quality?.timingObservable !== false)
    .map(rep => rep.endMs - rep.bottomMs)
    .filter(value => Number.isFinite(value) && value >= 0)
  const bottomMean = mean(bottoms)
  return {
    at: meta.at ?? new Date().toISOString(),
    action: meta.action,
    view: meta.view,
    joint: meta.joint,
    bottomAngle: bottomMean === null ? null : round2(bottomMean),
    eccentricSec: eccentric.length ? round2(mean(eccentric)! / 1000) : null,
    ascentSec: ascent.length ? round2(mean(ascent)! / 1000) : null,
    bottomSpreadDeg:
      bottoms.length > 1 ? round2(Math.max(...bottoms) - Math.min(...bottoms)) : bottoms.length ? 0 : null,
    repCount: reps.length
  }
}

/** 追加样本并限制上限（保留最近的） */
export function appendBaselineSample(samples: BaselineSample[], sample: BaselineSample): BaselineSample[] {
  const next = [...samples, sample]
  return next.length > BASELINE_LIMITS.maxSamples ? next.slice(next.length - BASELINE_LIMITS.maxSamples) : next
}

/** 按动作 + 机位 + 关节筛出同一口径的样本 */
export function matchingBaselineSamples(
  samples: BaselineSample[],
  filter: { action: string; view: AnalysisView | 'unknown'; joint: 'knee' | 'hip' | 'elbow' }
): BaselineSample[] {
  return samples.filter(
    sample => sample.action === filter.action && sample.view === filter.view && sample.joint === filter.joint
  )
}

export function summarizeBaseline(samples: BaselineSample[]): BaselineSummary | null {
  if (samples.length < BASELINE_LIMITS.minSets) return null
  const pick = (key: 'bottomAngle' | 'eccentricSec' | 'ascentSec' | 'bottomSpreadDeg') => {
    const values = samples.map(sample => sample[key]).filter((value): value is number => value !== null)
    return values.length ? median(values) : null
  }
  return {
    sets: samples.length,
    bottomAngle: pick('bottomAngle'),
    eccentricSec: pick('eccentricSec'),
    ascentSec: pick('ascentSec'),
    bottomSpreadDeg: pick('bottomSpreadDeg')
  }
}

/**
 * 当前组 vs 个人基线：只给可观察的描述，且偏离超过阈值才说。
 * 样本不足或缺失指标时 comparable=false，不硬编结论。
 */
export function compareWithBaseline(current: BaselineSample, baseline: BaselineSummary | null): BaselineComparison {
  if (!baseline) return { observations: [], comparable: false }
  const observations: string[] = []
  if (
    current.bottomAngle !== null &&
    baseline.bottomAngle !== null &&
    Math.abs(current.bottomAngle - baseline.bottomAngle) >= BASELINE_LIMITS.bottomDeltaDeg
  ) {
    const shallower = current.bottomAngle > baseline.bottomAngle
    observations.push(
      `本组平均底部角度 ${Math.round(current.bottomAngle)}°，比你近期稳定表现（${Math.round(baseline.bottomAngle)}°）` +
        (shallower ? '小，动作幅度变浅' : '大，下得更深')
    )
  }
  if (current.eccentricSec !== null && baseline.eccentricSec !== null && baseline.eccentricSec > 0) {
    const ratio = (current.eccentricSec - baseline.eccentricSec) / baseline.eccentricSec
    if (Math.abs(ratio) >= BASELINE_LIMITS.tempoDeltaRatio) {
      observations.push(
        `本组平均节奏 ${current.eccentricSec} 秒，比你近期（${baseline.eccentricSec} 秒）${ratio < 0 ? '偏快' : '偏慢'}`
      )
    }
  }
  return { observations, comparable: true }
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function baselineStorageKey(owner: string): string {
  return `${BASELINE_KEY_PREFIX}:${owner || 'local'}`
}

export function loadBaselineSamples(owner: string): BaselineSample[] {
  const store = storage()
  if (!store) return []
  try {
    const raw = store.getItem(baselineStorageKey(owner))
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((row): row is BaselineSample => {
      if (!row || typeof row !== 'object') return false
      const item = row as Record<string, unknown>
      return typeof item.action === 'string' && typeof item.joint === 'string' && typeof item.repCount === 'number'
    })
  } catch {
    return []
  }
}

export function saveBaselineSamples(owner: string, samples: BaselineSample[]): boolean {
  const store = storage()
  if (!store) return false
  try {
    store.setItem(baselineStorageKey(owner), JSON.stringify(samples.slice(-BASELINE_LIMITS.maxSamples)))
    return true
  } catch {
    return false
  }
}

/** 清除全部账号的动作基线（与 clearStoredState 一起使用） */
export function clearAllBaselineSamples(): void {
  const store = storage()
  if (!store) return
  try {
    for (let index = store.length - 1; index >= 0; index--) {
      const key = store.key(index)
      if (key?.startsWith(BASELINE_KEY_PREFIX)) store.removeItem(key)
    }
  } catch {
    // 读不到 key 列表时没有可清理的内容
  }
}
