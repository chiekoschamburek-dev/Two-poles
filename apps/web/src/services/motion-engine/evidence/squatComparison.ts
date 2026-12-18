import { pointInFrame, trunkAngleAt } from '@/composables/poseMath'
import { REP_MEASUREMENT_MIN_VISIBILITY } from '@/services/motionConfig'
import type { MotionPoint } from '@/services/motionAnalysis'
import type { MotionSequence } from '@/services/motion-engine/pipeline/trace'
import type { RepAnalysisRecord, SquatRepPhases } from '@/types/domain'
import { measurementAt, repetitionRange, replayFrameAt } from './measurementReplay'

export const SQUAT_REVIEW_PHASES = [
  { key: 'startMs', label: '开始下蹲' },
  { key: 'bottomMs', label: '最低点' },
  { key: 'endMs', label: '回位' }
] as const

export type SquatPhaseKey = Exclude<keyof SquatRepPhases, 'side'>

export function squatComparisonFrame(
  sequence: MotionSequence,
  rep: RepAnalysisRecord,
  phase: SquatPhaseKey,
  showDepth: boolean
) {
  const timeMs = rep.phases?.[phase]
  const side = rep.phases?.side
  if (timeMs == null || !side) return null
  const range = repetitionRange(rep)
  const frame = replayFrameAt(sequence.frames, sequence.fps, timeMs, range)
  // 对比的是已定位关键帧，不能用邻近的采样帧替代画面上的读数。
  if (frame?.timeMs !== timeMs) return null

  const knee = measurementAt(frame, { kind: 'joint', joint: 'knee', range, side })
  const hip = measurementAt(frame, { kind: 'joint', joint: 'hip', range, side })
  const [shoulder, hipPoint] = hip?.points ?? []
  const [, kneePoint, ankle] = knee?.points ?? []
  const depthOffset = showDepth && phase === 'bottomMs' ? rep.depthOffset : null
  const hips = depthOffset === null ? null : visibleMidpoint(frame.points.hip.left, frame.points.hip.right)
  const knees = depthOffset === null ? null : visibleMidpoint(frame.points.knee.left, frame.points.knee.right)
  const body = Object.values(frame.points)
    .flatMap(pair => [pair?.left, pair?.right])
    .filter(visible)

  return {
    timeMs,
    side,
    aspect: frame.aspect ?? 1,
    points: [shoulder, hipPoint, kneePoint, ankle],
    body,
    kneeAngle: knee?.angle ?? null,
    hipAngle: hip?.angle ?? null,
    trunkAngle: trunkAngleAt(shoulder ?? null, hipPoint ?? null, frame.aspect),
    depth: hips && knees && depthOffset !== null ? { hip: hips, kneeY: knees.y, offset: depthOffset } : null
  }
}

function visible(point: MotionPoint | null | undefined): point is MotionPoint {
  return !!point && point.visibility >= REP_MEASUREMENT_MIN_VISIBILITY && pointInFrame(point)
}

function visibleMidpoint(left: MotionPoint | null, right: MotionPoint | null) {
  if (!visible(left) || !visible(right)) return null
  return { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 }
}
