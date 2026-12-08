import type { AnalysisAction, AnalysisView, MotionAnalysisResult } from '@/types/domain'
import { CONSISTENCY_THRESHOLDS } from '@/services/motionConsistency'
import type { ComparisonFrame, ComparisonUnit, MotionComparison } from './motionComparison'
import type { MotionReviewTarget } from './measurementReplay'

export interface MotionObservation {
  title: string
  evidence: string
  nextStep?: string
  targets: MotionReviewTarget[]
}

type Reading = { unit: ComparisonUnit; frame: ComparisonFrame; value: number }
type ComparisonMetric = {
  name: string
  phase: string
  phaseKey: 'startMs' | 'bottomMs' | 'endMs'
  value: (unit: ComparisonUnit) => number | null | undefined
  difference: (baseline: number) => number
  format: (value: number) => string
  change: (when: string, change: number) => string
  nextStep: string
}

const degrees = (angle: number) => `${Math.round(angle)}°`
const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} 秒`
const angleDirection = (change: number) => (change > 0 ? '更大' : '更小')
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2
}

function replay(row: Reading, phase: string): MotionReviewTarget {
  return { label: `回看${row.unit.label} ${phase}`, timeMs: row.frame.timeMs, measurement: row.frame.measurement }
}

function closest(rows: Reading[], value: number) {
  return rows.reduce((best, row) => (Math.abs(row.value - value) < Math.abs(best.value - value) ? row : best))
}

function readComparable(units: ComparisonUnit[], metric: ComparisonMetric) {
  const bySide: Record<'left' | 'right', Reading[]> = { left: [], right: [] }
  for (const unit of units) {
    const frame = unit.frames[metric.phaseKey]
    const value = metric.value(unit)
    if (frame && value != null && Number.isFinite(value)) bySide[frame.side].push({ unit, frame, value })
  }
  const rows = bySide.left.length >= bySide.right.length ? bySide.left : bySide.right
  return rows.sort((a, b) => a.unit.startMs - b.unit.startMs)
}

function compareUnits(units: ComparisonUnit[], metric: ComparisonMetric, kind: 'reps' | 'gait') {
  const rows = readComparable(units, metric)
  if (rows.length < 2) return null
  const count = `${rows.length} ${kind === 'gait' ? '个同脚周期' : '次同侧重复'}`
  const ordered = [...rows].sort((a, b) => a.value - b.value)
  const [low, high] = [ordered[0], ordered[ordered.length - 1]]
  const spread = high.value - low.value
  const center = median(rows.map(row => row.value))
  const threshold = metric.difference(center)
  const half = Math.floor(rows.length / 2)
  const early = rows.slice(0, half)
  const late = rows.slice(-half)
  const earlyMedian = median(early.map(row => row.value))
  const lateMedian = median(late.map(row => row.value))
  const change = lateMedian - earlyMedian
  const comparisons = early.flatMap(a => late.map(b => Math.sign(change) * (b.value - a.value)))
  // Require a shift in multiple observations before describing a change across the group.
  if (
    half >= 2 &&
    Math.abs(change) >= threshold &&
    comparisons.filter(value => value >= threshold * 0.5).length >= comparisons.length * 0.75
  ) {
    return {
      priority: 2,
      observation: {
        title: metric.change(kind === 'gait' ? '后段' : '后几次', change),
        evidence: `在 ${count}中，最早和最后各 ${half} 个${metric.name}读数的中位数从 ${metric.format(earlyMedian)} 变为 ${metric.format(lateMedian)}。`,
        nextStep: metric.nextStep,
        targets: [replay(closest(early, earlyMedian), metric.phase), replay(closest(late, lateMedian), metric.phase)]
      }
    }
  }

  const exceptions = rows.filter(row => Math.abs(row.value - center) >= threshold)
  if (rows.length >= 4 && exceptions.length === 1) {
    const [exception] = exceptions
    const rest = rows.filter(row => row !== exception)
    const baseline = median(rest.map(row => row.value))
    const otherValues = rest.map(row => row.value)
    if (Math.max(...otherValues) - Math.min(...otherValues) < threshold)
      return {
        priority: 1,
        observation: {
          title: metric.change(exception.unit.label, exception.value - baseline),
          evidence: `在 ${count}中，其余${kind === 'gait' ? '周期' : '重复'}的${metric.name}中位数是 ${metric.format(baseline)}，这一次是 ${metric.format(exception.value)}。`,
          nextStep: metric.nextStep,
          targets: [replay(closest(rest, baseline), metric.phase), replay(exception, metric.phase)]
        }
      }
  }

  const varies = spread >= threshold * 0.5
  return {
    priority: spread >= threshold ? 1 : 0,
    observation: {
      title: varies ? `${metric.name}在可比较的动作间有差异` : `${metric.name}在可比较的动作间接近`,
      evidence: `${count}中，${low.unit.label} 为 ${metric.format(low.value)}，${high.unit.label} 为 ${metric.format(high.value)}${spread > 0 ? `，相差约 ${metric.format(spread)}` : ''}。`,
      ...(varies ? { nextStep: metric.nextStep } : {}),
      targets: (spread === 0 ? [rows[0], rows[rows.length - 1]] : [low, high]).map(row => replay(row, metric.phase))
    }
  }
}

function angleMetric(action: AnalysisAction): ComparisonMetric {
  const squat = action === 'squat'
  const deadlift = action === 'deadlift'
  const curl = action === 'curl'
  const phase = deadlift ? '回位' : curl ? '屈肘最多时' : '最低点'
  const phaseKey = deadlift ? 'endMs' : 'bottomMs'
  return {
    name: `${phase}${deadlift ? '髋角' : curl ? '肘角' : '膝角'}`,
    phase,
    phaseKey,
    value: unit => unit.frames[phaseKey]?.values[0],
    difference: () =>
      squat ? CONSISTENCY_THRESHOLDS.squatRomDeltaDeg : CONSISTENCY_THRESHOLDS.deadliftLockoutDeltaDeg,
    format: degrees,
    change: (when, change) =>
      `${when}${phase}${
        deadlift
          ? change > 0
            ? '髋部伸得更直'
            : '髋部弯曲更多'
          : `${curl ? '肘部' : '膝盖'}弯曲${change > 0 ? '更少' : '更多'}`
      }`,
    nextStep: deadlift
      ? '把两次回位画面对齐，核对髋部伸直的位置是否一致。'
      : curl
        ? '回看两次肘部弯曲最多的画面，核对手肘和前臂到达的位置。'
        : '先对比最低点，再用同一机位复拍，核对每次能否做到相近的幅度。'
  }
}

function timingMetric(comparison: MotionComparison, fps: number): ComparisonMetric {
  const gait = comparison.kind === 'gait'
  const squat = comparison.kind === 'squat'
  return {
    name: gait ? '同脚周期用时' : squat ? '下蹲用时' : '单次用时',
    phase: gait ? comparison.phases[0].label : '动作开始',
    phaseKey: gait ? 'bottomMs' : 'startMs',
    value: unit => unit.timingMs,
    difference: baseline =>
      Math.max(100, 2000 / fps, baseline * (squat ? CONSISTENCY_THRESHOLDS.squatTempoDeltaRatio : 0.2)),
    format: seconds,
    change: (when, change) =>
      `${when}${gait ? '同脚步态节奏' : squat ? '下蹲节奏' : '动作节奏'}${change > 0 ? '放慢' : '加快'}`,
    nextStep: gait
      ? '回看同一只脚的两个周期，先核对摆动或落地的取帧，再比较节奏。'
      : squat
        ? '先对照两次从下蹲开始到最低点的过程，下次复拍时核对这个阶段的节奏。'
        : '先对照两次从动作开始到回位的过程，找出用时差主要出在哪个阶段。'
  }
}

function compareHold(units: ComparisonUnit[]): MotionObservation | undefined {
  const [first, last] = units.map(unit => ({
    unit,
    frame: unit.frames.bottomMs,
    value: unit.frames.bottomMs.values[0]
  }))
  if (!first || !last || first.value == null || last.value == null || first.frame.side !== last.frame.side)
    return undefined
  const change = last.value - first.value
  return {
    title: Math.abs(change) < 10 ? '前后两帧的身体对齐角接近' : `后段取帧的身体对齐角${angleDirection(change)}`,
    evidence: `同侧肩、髋、踝的画面夹角从 ${degrees(first.value)} 变为 ${degrees(last.value)}，两帧分别取自保持前段和后段。`,
    ...(Math.abs(change) >= 10
      ? { nextStep: '回看两帧中髋部相对肩和踝的位置，确认变化发生在保持过程的哪个时刻。' }
      : {}),
    targets: [
      { label: `回看${first.unit.label}`, timeMs: first.frame.timeMs, measurement: first.frame.measurement },
      { label: `回看${last.unit.label}`, timeMs: last.frame.timeMs, measurement: last.frame.measurement }
    ]
  }
}

export function interpretMotion(input: {
  action: AnalysisAction
  view: AnalysisView
  result: MotionAnalysisResult
  comparison: MotionComparison | null
  actionConfirmed: boolean
}): MotionObservation[] {
  const { action, view, result, comparison, actionConfirmed } = input
  const primary = actionConfirmed
    ? result.findings
        .filter(finding => finding.level !== 'reference')
        .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))[0]
    : undefined
  const rules: MotionObservation[] = primary
    ? [
        {
          title: `优先复核${primary.title}`,
          evidence: primary.detail,
          targets: primary.timeMs != null ? [{ label: '查看观察对应画面', timeMs: primary.timeMs }] : []
        }
      ]
    : []

  if (!comparison) return rules
  if (comparison.kind === 'hold') {
    const hold = view === 'side' ? compareHold(comparison.units) : undefined
    return hold ? [...rules, hold] : rules
  }
  const kind = comparison.kind === 'gait' ? 'gait' : 'reps'
  const timing = compareUnits(comparison.units, timingMetric(comparison, result.fps), kind)
  // For angle interpretation, require a stable supported perspective. Timing only needs qualified phases.
  const angle =
    kind === 'reps' &&
    view !== 'oblique' &&
    result.viewEstimate?.category === view &&
    result.viewEstimate.reliability >= 0.6
      ? compareUnits(comparison.units, angleMetric(action), kind)
      : null
  const strongest = angle && (!timing || angle.priority >= timing.priority) ? angle : timing
  return strongest ? [...rules, strongest.observation] : rules
}
