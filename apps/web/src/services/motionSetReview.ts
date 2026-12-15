// 组间复盘：把本组逐次摘要与关注项收成一段可展示的观察，供休息阶段回看。
// 只汇总已经测到的值，缺失就留空；不出"标准度评分"。
import type { MotionAnalysisFinding } from '@/types/domain'
import type { RepAnalysis } from '@/services/motionAnalysis'
import { baselineSampleFromReps, compareWithBaseline, type BaselineSummary } from '@/services/motionBaseline'

export interface SetReview {
  repCount: number
  avgEccentricSec: number | null
  avgAscentSec: number | null
  avgBottomDeg: number | null
  /** 本组观察（来自关注项，最多 3 条）*/
  observations: string[]
  /** 与个人近期基线的对比描述（样本不足时为空）*/
  baselineObservations: string[]
  /** 本组是否已与个人基线做过可比对比（供上层决定是否记入基线）*/
  baselineComparable: boolean
  summaryText: string
}

const round1 = (value: number) => Math.round(value * 10) / 10
const round2 = (value: number) => Math.round(value * 100) / 100

function average(values: number[]): number | null {
  if (!values.length) return null
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

const TIMING_LABELS: Record<'knee' | 'hip' | 'elbow', { eccentric: string; ascent: string }> = {
  knee: { eccentric: '下蹲', ascent: '起身' },
  hip: { eccentric: '俯身', ascent: '起身' },
  elbow: { eccentric: '举起', ascent: '下放' }
}

export interface SetReviewOptions {
  /** 同口径的个人历史基线（由 motionBaseline 汇总）；不传表示暂无可比基线 */
  baseline?: BaselineSummary | null
  /** 用于把本组抽成基线样本的元信息；缺省时不做基线对比 */
  baselineMeta?: { action: string; view: 'side' | 'front' | 'oblique' | 'unknown'; joint: 'knee' | 'hip' | 'elbow' }
}

export function buildSetReview(
  reps: RepAnalysis[],
  findings: MotionAnalysisFinding[],
  options: SetReviewOptions = {}
): SetReview {
  const count = reps.length
  if (!count) {
    return {
      repCount: 0,
      avgEccentricSec: null,
      avgAscentSec: null,
      avgBottomDeg: null,
      observations: [],
      baselineObservations: [],
      baselineComparable: false,
      summaryText: '本组未记录到完整动作'
    }
  }
  const joint = reps.find(rep => rep.primaryJoint)?.primaryJoint ?? 'knee'
  const labels = TIMING_LABELS[joint]
  const eccentric = reps
    .map(rep => rep.eccentricMs)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  const ascent = reps
    .filter(rep => rep.quality?.timingObservable !== false)
    .map(rep => rep.endMs - rep.bottomMs)
    .filter(value => Number.isFinite(value) && value >= 0)
  const bottom = reps
    .map(rep => rep.bottomPrimaryAngle ?? rep.bottomKneeAngle ?? rep.bottomHipAngle ?? null)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))

  const avgEccentric = average(eccentric)
  const avgAscent = average(ascent)
  const avgBottom = average(bottom)
  const parts = [`本组 ${count} 次`]
  if (avgEccentric !== null) parts.push(`平均${labels.eccentric} ${round1(avgEccentric / 1000)} 秒`)
  if (avgAscent !== null) parts.push(`平均${labels.ascent} ${round1(avgAscent / 1000)} 秒`)
  if (avgBottom !== null) parts.push(`平均底部角度 ${Math.round(avgBottom)}°`)

  const observations: string[] = []
  const seen = new Set<string>()
  for (const finding of findings) {
    const key = `${finding.ruleId}|${finding.repIndex ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    observations.push(finding.repIndex !== undefined ? `第 ${finding.repIndex} 次：${finding.title}` : finding.title)
    if (observations.length >= 3) break
  }

  // 个人基线对比：只在有足够同口径历史样本时给观察，且与关注项分开展示
  let baselineObservations: string[] = []
  let baselineComparable = false
  if (options.baselineMeta && options.baseline) {
    const sample = baselineSampleFromReps(reps, options.baselineMeta)
    if (sample) {
      const comparison = compareWithBaseline(sample, options.baseline)
      baselineObservations = comparison.observations
      baselineComparable = comparison.comparable
    }
  }

  return {
    repCount: count,
    avgEccentricSec: avgEccentric === null ? null : round2(avgEccentric / 1000),
    avgAscentSec: avgAscent === null ? null : round2(avgAscent / 1000),
    avgBottomDeg: avgBottom === null ? null : Math.round(avgBottom),
    observations,
    baselineObservations,
    baselineComparable,
    summaryText: parts.join(' · ')
  }
}
