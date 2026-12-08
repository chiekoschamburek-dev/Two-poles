import { angleAt, JOINT_POINTS, pointInFrame, type PoseJoint, type PoseSide } from '@/composables/poseMath'
import { holdMeasurementSide, jointMeasurementSide } from '@/services/motionAnalysis'
import type { MotionFrame, MotionPoint } from '@/services/motionAnalysis'
import { REP_MEASUREMENT_MIN_VISIBILITY } from '@/services/motionConfig'
import type { RepAnalysisRecord } from '@/types/domain'
import { measurableElbowPoints } from '@/services/motion-engine/features/elbow'
import type { GaitStrike } from '@/services/motion-engine/temporal/gait'

type ReplayRange = { startMs: number; endMs: number }

export type ReplayMeasurement =
  | { kind: 'joint'; joint: PoseJoint; range: ReplayRange; side?: PoseSide | null; singleSide?: true }
  | { kind: 'hold'; range: ReplayRange; side?: PoseSide }
  | { kind: 'strike'; strike: GaitStrike }

export interface MotionReviewTarget {
  timeMs: number
  label: string
  repIndex?: number
  measurement?: ReplayMeasurement
  showPose?: boolean
}

export const REPLAY_POINT_LABELS = {
  shoulder: '肩',
  elbow: '肘',
  wrist: '腕',
  hip: '髋',
  knee: '膝',
  ankle: '踝'
} as const

/** 深蹲细化后的起止帧可能在计次区间之外。 */
export function repetitionRange(rep: RepAnalysisRecord): ReplayRange {
  const phases = rep.phases
    ? [rep.phases.startMs, rep.phases.bottomMs, rep.phases.endMs].filter((time): time is number => time !== null)
    : []
  return { startMs: Math.min(rep.startMs, ...phases), endMs: Math.max(rep.endMs, ...phases) }
}

export function replayFrameAt(
  frames: readonly MotionFrame[],
  fps: number,
  timeMs: number,
  range: ReplayRange
): MotionFrame | null {
  if (!Number.isFinite(timeMs) || !Number.isFinite(fps) || fps <= 0) return null
  const { startMs: start, endMs: end } = range
  // Some video players round seek timestamps to the nearest millisecond.
  if (timeMs < start - 1 || timeMs > end + 1) return null

  let low = 0
  let high = frames.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (frames[mid].timeMs < timeMs) low = mid + 1
    else high = mid
  }
  // Half a sampling interval permits playback between samples without bridging a missing frame.
  const toleranceMs = 500 / fps + 1
  let closest: MotionFrame | null = null
  for (const frame of [frames[low - 1], frames[low]]) {
    if (!frame || frame.timeMs < start || frame.timeMs > end) continue
    const distance = Math.abs(frame.timeMs - timeMs)
    if (distance <= toleranceMs && (!closest || distance < Math.abs(closest.timeMs - timeMs))) closest = frame
  }
  return closest
}

function visible(point: MotionPoint | null | undefined): point is MotionPoint {
  return !!point && point.visibility >= REP_MEASUREMENT_MIN_VISIBILITY && pointInFrame(point)
}

export function replayRange(measurement: ReplayMeasurement): ReplayRange {
  if (measurement.kind !== 'strike') return measurement.range
  const { strike } = measurement
  return strike.support ?? { startMs: strike.timeMs, endMs: strike.timeMs }
}

export function measurementAt(frame: MotionFrame, measurement: ReplayMeasurement) {
  const side =
    measurement.kind === 'strike'
      ? measurement.strike.side
      : measurement.kind === 'hold'
        ? (measurement.side ?? holdMeasurementSide(frame))
        : measurement.side === undefined
          ? jointMeasurementSide(frame, measurement.joint)
          : measurement.side
  if (!side) return null

  const joints =
    measurement.kind === 'strike'
      ? (['hip', 'ankle'] as const)
      : measurement.kind === 'hold'
        ? (['shoulder', 'hip', 'ankle'] as const)
        : JOINT_POINTS[measurement.joint]
  const points = joints.map(joint => {
    const point = frame.points[joint]?.[side]
    return visible(point) ? point : null
  })
  const [a, b, c] = points
  const observable = measurement.kind !== 'joint' || measurement.joint !== 'elbow' || measurableElbowPoints(frame, side)
  const angle = a && b && c && observable ? angleAt(a, b, c, frame.aspect) : null
  return { side, joints, points, angle, missing: joints.filter((_, index) => !points[index]) }
}
