import { pointInFrame, trunkAngleAt, type PoseSide } from '@/composables/poseMath'
import { REP_MEASUREMENT_MIN_VISIBILITY } from '@/services/motionConfig'
import { templateFor } from '@/services/motionTemplates'
import type { MotionFrame, MotionPoint } from '@/services/motionAnalysis'
import type { MotionSequence } from '@/services/motion-engine/pipeline/trace'
import { estimateGaitSwingPeaks, GAIT_EVENT_THRESHOLDS, type GaitStrike } from '@/services/motion-engine/temporal/gait'
import type { AnalysisAction, MotionAnalysisResult, RepAnalysisRecord } from '@/types/domain'
import { measurementAt, repetitionRange, type ReplayMeasurement } from './measurementReplay'
import { SQUAT_REVIEW_PHASES, squatComparisonFrame, type SquatPhaseKey } from './squatComparison'

interface ComparisonFrame {
  timeMs: number
  side: PoseSide
  aspect: number
  points: (MotionPoint | null | undefined)[]
  body: MotionPoint[]
  depth?: NonNullable<ReturnType<typeof squatComparisonFrame>>['depth']
  values: (number | null)[]
  measurement: ReplayMeasurement
}

interface ComparisonUnit {
  index: number
  label: string
  startMs: number
  endMs: number
  timingMs: number | null
  frames: Partial<Record<SquatPhaseKey, ComparisonFrame>> & { bottomMs: ComparisonFrame }
}

const phaseOptions = (start: string, middle: string, end: string) =>
  [
    { key: 'startMs', label: start },
    { key: 'bottomMs', label: middle },
    { key: 'endMs', label: end }
  ] as const

export function repetitionComparisonPhases(action: AnalysisAction) {
  if (action === 'squat') return SQUAT_REVIEW_PHASES
  if (action === 'curl') return phaseOptions('开始弯举', '屈肘最多', '回位')
  if (action === 'deadlift') return phaseOptions('起始姿势', '屈髋最多', '回位')
  return phaseOptions('开始坐下', '坐姿低点', '站起回位')
}

const squatMetrics = [
  { label: '膝盖弯曲', hint: '角度越小，弯得越多' },
  { label: '髋部弯曲', hint: '角度越小，弯得越多' },
  { label: '上身倾斜', hint: '离竖直方向的角度' }
]

function visible(point: MotionPoint | null | undefined): point is MotionPoint {
  return !!point && point.visibility >= REP_MEASUREMENT_MIN_VISIBILITY && pointInFrame(point)
}

function frameObservation(
  frame: MotionFrame | undefined,
  measurement: ReplayMeasurement,
  addTrunk = false
): ComparisonFrame | undefined {
  if (!frame) return undefined
  const reading = measurementAt(frame, measurement)
  if (!reading || reading.angle === null) return undefined
  const { side } = reading
  const shoulder = frame.points.shoulder[side]
  const hip = frame.points.hip[side]
  const trunk = visible(shoulder) && visible(hip) ? trunkAngleAt(shoulder, hip, frame.aspect) : null
  const points =
    addTrunk && measurement.kind === 'joint' && measurement.joint === 'knee'
      ? [visible(shoulder) ? shoulder : null, ...reading.points]
      : reading.points
  return {
    timeMs: frame.timeMs,
    side,
    aspect: frame.aspect ?? 1,
    points,
    body: Object.values(frame.points)
      .flatMap(pair =>
        measurement.kind === 'joint' && measurement.singleSide ? [pair?.[side]] : [pair?.left, pair?.right]
      )
      .filter(visible),
    values: addTrunk ? [reading.angle, trunk] : [reading.angle],
    measurement
  }
}

function squatUnit(sequence: MotionSequence, rep: RepAnalysisRecord, showDepth: boolean): ComparisonUnit[] {
  const phase = (key: SquatPhaseKey): ComparisonFrame | undefined => {
    const frame = squatComparisonFrame(sequence, rep, key, showDepth && key === 'bottomMs')
    return frame
      ? {
          ...frame,
          values: [frame.kneeAngle, frame.hipAngle, frame.trunkAngle],
          measurement: { kind: 'joint', joint: 'knee', side: frame.side, range: repetitionRange(rep) }
        }
      : undefined
  }
  const bottomMs = phase('bottomMs')
  if (bottomMs?.values[0] == null) return []
  return [
    {
      index: rep.index,
      label: `第 ${rep.index} 次`,
      startMs: rep.startMs,
      endMs: rep.endMs,
      timingMs: rep.eccentricMs,
      frames: { bottomMs, startMs: phase('startMs'), endMs: phase('endMs') }
    }
  ]
}

function gaitUnit(
  index: number,
  range: { startMs: number; endMs: number },
  side: PoseSide,
  framesByTime: Map<number, MotionFrame>,
  singleSide?: true
): ComparisonUnit | undefined {
  const measurement: ReplayMeasurement = { kind: 'joint', joint: 'knee', range, side, singleSide }
  const bottomMs = frameObservation(framesByTime.get(range.startMs), measurement)
  const next = frameObservation(framesByTime.get(range.endMs), measurement)
  return bottomMs && next
    ? {
        index,
        label: `周期 ${index}`,
        ...range,
        timingMs: range.endMs - range.startMs,
        frames: { bottomMs, endMs: next }
      }
    : undefined
}

function gaitUnits(
  events: (Pick<GaitStrike, 'timeMs' | 'side'> & Partial<Pick<GaitStrike, 'contactTimeMs'>>)[],
  framesByTime: Map<number, MotionFrame>,
  periodSec?: number | null,
  requireContact = false
) {
  const minMs = Math.max(GAIT_EVENT_THRESHOLDS.minPeriodSec, (periodSec ?? 0) * 0.65) * 1000
  const maxMs = Math.min(GAIT_EVENT_THRESHOLDS.maxPeriodSec, periodSec ? periodSec * 1.4 : Infinity) * 1000
  const bySide = (['left', 'right'] as const).map(side => {
    const onSide = events.filter(event => event.side === side)
    const opposite = events.filter(event => event.side !== side)
    const units: ComparisonUnit[] = []
    for (let index = 1; index < onSide.length; index++) {
      const [start, end] = [onSide[index - 1], onSide[index]]
      const timingMs = end.timeMs - start.timeMs
      if (
        timingMs < minMs ||
        timingMs > maxMs ||
        (requireContact && (start.contactTimeMs == null || end.contactTimeMs == null)) ||
        !opposite.some(event => event.timeMs > start.timeMs && event.timeMs < end.timeMs)
      )
        continue
      const unit = gaitUnit(units.length + 1, { startMs: start.timeMs, endMs: end.timeMs }, side, framesByTime)
      if (unit) units.push(unit)
    }
    return units
  })
  return bySide[0].length >= bySide[1].length ? bySide[0] : bySide[1]
}

export function motionComparison(
  action: AnalysisAction,
  sequence: MotionSequence,
  result: MotionAnalysisResult,
  showDepth: boolean
) {
  const template = templateFor(action)
  const framesByTime = new Map(sequence.frames.map(frame => [frame.timeMs, frame]))
  const title = `${template.label}对比`
  if (action === 'squat')
    return {
      kind: 'squat' as const,
      title,
      phases: SQUAT_REVIEW_PHASES,
      metrics: squatMetrics,
      timing: { label: '下蹲用时', hint: '从开始到最低点' },
      empty: '至少找到两次清楚的最低点，才能并排对比。',
      units: (result.reps ?? []).flatMap(rep => squatUnit(sequence, rep, showDepth))
    }

  if (template.kind === 'reps') {
    const phases = repetitionComparisonPhases(action)
    const units = (result.reps ?? []).flatMap((rep): ComparisonUnit[] => {
      if (!rep.primaryJoint || rep.bottomPrimaryAngle == null) return []
      const range = repetitionRange(rep)
      const measurement: ReplayMeasurement = {
        kind: 'joint',
        joint: rep.primaryJoint,
        range,
        side: rep.measurementSide
      }
      const bottomMs = frameObservation(framesByTime.get(rep.bottomMs), measurement, action !== 'curl')
      if (!bottomMs) return []
      const sameSide = { ...measurement, side: bottomMs.side }
      // All three frames of a repetition use the same side as its measured extreme.
      bottomMs.measurement = sameSide
      return [
        {
          index: rep.index,
          label: `第 ${rep.index} 次`,
          startMs: rep.startMs,
          endMs: rep.endMs,
          timingMs: rep.quality?.timingObservable ? rep.endMs - rep.startMs : null,
          frames: {
            bottomMs,
            startMs: frameObservation(framesByTime.get(rep.startMs), sameSide, action !== 'curl'),
            endMs: frameObservation(framesByTime.get(rep.endMs), sameSide, action !== 'curl')
          }
        }
      ]
    })
    const angle = {
      label: action === 'curl' ? '肘角' : action === 'deadlift' ? '髋角' : '膝角',
      hint: '角度越小，弯得越多'
    }
    return {
      kind: 'reps' as const,
      title,
      phases,
      units,
      metrics: action === 'curl' ? [angle] : [angle, squatMetrics[2]],
      timing: { label: '单次用时', hint: '从开始到回位' },
      empty: '至少需要两次测量点清楚的完整动作。'
    }
  }

  if (template.kind === 'gait') {
    const singleSide = result.gaitReplay?.singleSide
    const strikes = result.gaitReplay?.strikes ?? []
    const period = result.gaitReplay?.periodSec
    let phase = singleSide ? '摆动高点' : '落地'
    let units = singleSide
      ? singleSide.cycles.flatMap(
          (range, index) => gaitUnit(index + 1, range, singleSide.side, framesByTime, true) ?? []
        )
      : gaitUnits(strikes, framesByTime, period, true)
    if (!singleSide && units.length < 2) {
      phase = '脚踝低点'
      units = gaitUnits(strikes, framesByTime, period)
    }
    if (!singleSide && units.length < 2 && (result.gaitCycles ?? 0) >= 2) {
      phase = '摆动高点'
      units = gaitUnits(estimateGaitSwingPeaks(sequence.frames, sequence.fps), framesByTime, period)
    }
    return {
      kind: 'gait' as const,
      title,
      phases: [
        { key: 'bottomMs', label: `同侧${phase}` },
        { key: 'endMs', label: `下一次同侧${phase}` }
      ] as const,
      units,
      metrics: [{ label: `${phase}膝角`, hint: '按同一只脚取帧' }],
      timing: { label: '周期用时', hint: `相邻两次同侧${phase}之间` },
      empty: '至少需要两个同一侧膝踝都清楚的步态周期。'
    }
  }

  const range = result.holdRange
  const units: ComparisonUnit[] = []
  if (range && range.endMs > range.startMs) {
    const held = sequence.frames.filter(frame => frame.timeMs >= range.startMs && frame.timeMs <= range.endMs)
    const middle = (range.startMs + range.endMs) / 2
    const reversed = [...held].reverse()
    for (const side of ['left', 'right'] as const) {
      const measurement: ReplayMeasurement = { kind: 'hold', range, side }
      const first = held.find(frame => frame.timeMs <= middle && frameObservation(frame, measurement))
      const last = reversed.find(frame => frame.timeMs > middle && frameObservation(frame, measurement))
      const start = frameObservation(first, measurement)
      const end = frameObservation(last, measurement)
      if (start && end) {
        units.push(
          {
            index: 1,
            label: '保持前段',
            startMs: start.timeMs,
            endMs: start.timeMs,
            timingMs: null,
            frames: { bottomMs: start }
          },
          {
            index: 2,
            label: '保持后段',
            startMs: end.timeMs,
            endMs: end.timeMs,
            timingMs: null,
            frames: { bottomMs: end }
          }
        )
        break
      }
    }
  }
  return {
    kind: 'hold' as const,
    title,
    phases: [{ key: 'bottomMs', label: '支撑姿态' }] as const,
    units,
    timing: null,
    metrics: [{ label: '肩—髋—踝夹角', hint: '角度越接近 180°，三点越接近一条直线' }],
    empty: '保持前段和后段都清楚时，可以并排核对支撑姿态。'
  }
}

export type MotionComparison = ReturnType<typeof motionComparison>
export type { ComparisonFrame, ComparisonUnit }
