import { angleAtExact } from '@/composables/poseMath'
import type { MotionFrame, MotionPoint } from '@/services/motionAnalysis'
import { GAIT_EVENT_THRESHOLDS, type GaitStrike, type SingleSideGait } from '@/services/motion-engine/temporal/gait'
import { projectedView } from '@/services/motion-engine/view/estimate'
import { measurableElbowPoints } from '@/services/motion-engine/features/elbow'

type Side = 'left' | 'right'
type Sample = { timeMs: number; value: number }
type Range = { startMs: number; endMs: number }

export interface ArmSwing {
  rangeDeg: number
  forwardDeg: number | null
  backwardDeg: number | null
  elbowDeg: [number, number] | null
  keyframesMs: [number, number]
}

export interface ArmCrossing {
  events: number
  peakShoulderWidths: number
  keyframeMs: number | null
}

export type RunningArmCycle = Range &
  (
    | { view: 'side'; left: ArmSwing | null; right: ArmSwing | null; differenceDeg: number | null }
    | { view: 'front'; left: ArmCrossing | null; right: ArmCrossing | null }
    | { view: 'skipped'; reason: 'view' | 'landmarks' | 'gap' }
  )

const COVERAGE = 0.7
const MIN_SAMPLES = 6
const MAX_GAP_MS = 120
const MIN_CROSSING = 0.05 // widths of the observed shoulders, used to ignore midline jitter

function visible(point: MotionPoint | null | undefined): point is MotionPoint {
  return !!point && point.visibility >= 0.5 && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1
}

function aspectOf(frame: MotionFrame) {
  return frame.aspect && frame.aspect > 0 ? frame.aspect : 16 / 9
}

function hasGap(samples: readonly { timeMs: number }[], range: Range) {
  return (
    !samples.length ||
    samples[0].timeMs - range.startMs > MAX_GAP_MS ||
    range.endMs - samples[samples.length - 1].timeMs > MAX_GAP_MS ||
    samples.some((row, index) => index > 0 && row.timeMs - samples[index - 1].timeMs > MAX_GAP_MS)
  )
}

function sufficient(samples: readonly Sample[], total: number, range: Range) {
  return samples.length >= MIN_SAMPLES && samples.length / total >= COVERAGE && !hasGap(samples, range)
}

function innerRange(samples: Sample[]): [Sample, Sample] {
  const ordered = [...samples].sort((a, b) => a.value - b.value)
  const trim = Math.floor((ordered.length - 1) * 0.1)
  return [ordered[trim], ordered[ordered.length - 1 - trim]]
}

function facing(frames: MotionFrame[], fixedSide?: Side): 1 | -1 | null {
  let right = 0
  let left = 0
  for (const frame of frames)
    for (const side of ['left', 'right'] as const) {
      if (fixedSide && side !== fixedSide) continue
      const toe = frame.points.toe[side]
      const heel = frame.points.heel[side]
      if (!visible(toe) || !visible(heel)) continue
      const dx = (toe.x - heel.x) * aspectOf(frame)
      if (dx > 0.015) right++
      if (dx < -0.015) left++
    }
  const total = left + right
  if (total < 4 || Math.max(left, right) / total < COVERAGE) return null
  return right > left ? 1 : -1
}

function armAngles(frames: MotionFrame[], side: Side, direction: 1 | -1 | null, checkOcclusion = false) {
  const swing: Sample[] = []
  const elbowAngles: Sample[] = []
  for (const frame of frames) {
    const shoulder = frame.points.shoulder[side]
    const elbow = frame.points.elbow?.[side]
    if (!visible(shoulder) || !visible(elbow)) continue
    const hip = frame.points.hip[side]
    const wrist = frame.points.wrist?.[side]
    const aspect = aspectOf(frame)
    if (visible(hip)) {
      const tx = (hip.x - shoulder.x) * aspect
      const ty = hip.y - shoulder.y
      const ax = (elbow.x - shoulder.x) * aspect
      const ay = elbow.y - shoulder.y
      if (Math.hypot(tx, ty) > 0.02 && Math.hypot(ax, ay) > 0.01) {
        const angle = (Math.atan2(ty * ax - tx * ay, tx * ax + ty * ay) * 180) / Math.PI
        swing.push({ timeMs: frame.timeMs, value: angle * (direction ?? 1) })
      }
    }
    if (visible(wrist) && (!checkOcclusion || measurableElbowPoints(frame, side))) {
      const angle = angleAtExact(shoulder, elbow, wrist, aspect)
      if (angle !== null) elbowAngles.push({ timeMs: frame.timeMs, value: angle })
    }
  }
  return { swing, elbowAngles }
}

function sideArm(
  samples: ReturnType<typeof armAngles>,
  total: number,
  range: Range,
  directionKnown: boolean
): ArmSwing | null {
  const { swing, elbowAngles } = samples
  if (!sufficient(swing, total, range)) return null
  const [min, max] = innerRange(swing)
  return {
    rangeDeg: max.value - min.value,
    forwardDeg: directionKnown ? Math.max(0, max.value) : null,
    backwardDeg: directionKnown ? Math.max(0, -min.value) : null,
    elbowDeg: sufficient(elbowAngles, total, range)
      ? (innerRange(elbowAngles).map(row => row.value) as [number, number])
      : null,
    keyframesMs: directionKnown ? [max.timeMs, min.timeMs] : [min.timeMs, max.timeMs]
  }
}

/** Positive values mean the wrist has crossed toward the opposite shoulder. */
function wristCrossing(frame: MotionFrame, side: Side): Sample | null {
  const { shoulder, hip } = frame.points
  const { left, right } = shoulder
  const wrist = frame.points.wrist?.[side]
  if (!visible(wrist) || !visible(left) || !visible(right) || !visible(hip.left) || !visible(hip.right)) return null
  const aspect = aspectOf(frame)
  const sx = ((left.x + right.x) * aspect) / 2
  const sy = (left.y + right.y) / 2
  const axisX = ((hip.left.x + hip.right.x) * aspect) / 2 - sx
  const axisY = (hip.left.y + hip.right.y) / 2 - sy
  const axisLength = Math.hypot(axisX, axisY)
  if (axisLength < 0.02) return null
  const offset = (p: MotionPoint) => (axisY * (p.x * aspect - sx) - axisX * (p.y - sy)) / axisLength
  const width = Math.abs(offset(left) - offset(right))
  if (width < 0.02) return null
  return { timeMs: frame.timeMs, value: (-Math.sign(offset(side === 'left' ? left : right)) * offset(wrist)) / width }
}

function frontArm(frames: MotionFrame[], side: Side, total: number, range: Range): ArmCrossing | null {
  const samples = frames.map(frame => wristCrossing(frame, side)).filter((sample): sample is Sample => sample !== null)
  if (!sufficient(samples, total, range)) return null
  let events = 0
  let consecutive = 0
  let peak: Sample | null = null
  let previous: Sample | null = null
  for (const row of samples) {
    if (row.value < MIN_CROSSING || (previous && row.timeMs - previous.timeMs > 60)) consecutive = 0
    if (row.value >= MIN_CROSSING) {
      consecutive++
      if (consecutive === 2) {
        events++
        if (previous && (!peak || previous.value > peak.value)) peak = previous
      }
      if (consecutive >= 2 && (!peak || row.value > peak.value)) peak = row
    }
    previous = row
  }
  return { events, peakShoulderWidths: peak?.value ?? 0, keyframeMs: peak?.timeMs ?? null }
}

function analyzeCycle(frames: MotionFrame[], range: Range): RunningArmCycle {
  if (hasGap(frames, range)) return { ...range, view: 'skipped', reason: 'gap' }
  const sideFrames: MotionFrame[] = []
  const frontFrames: MotionFrame[] = []
  let facingAway = 0
  for (const frame of frames) {
    const view = projectedView(frame)
    if (view === 'side') sideFrames.push(frame)
    if (view === 'front') {
      const { left, right } = frame.points.shoulder
      if (left && right && left.x > right.x) frontFrames.push(frame)
      else facingAway++
    }
  }
  const enough = frames.length * COVERAGE
  const opposingLimit = frames.length * 0.1
  if (sideFrames.length >= enough && frontFrames.length + facingAway <= opposingLimit) {
    const direction = facing(sideFrames)
    const leftSamples = armAngles(sideFrames, 'left', direction)
    const rightSamples = armAngles(sideFrames, 'right', direction)
    const left = sideArm(leftSamples, frames.length, range, direction !== null)
    const right = sideArm(rightSamples, frames.length, range, direction !== null)
    if (left || right) {
      let differenceDeg: number | null = null
      if (left && right) {
        const rightByTime = new Map(rightSamples.swing.map(row => [row.timeMs, row]))
        const leftOverlap = leftSamples.swing.filter(row => rightByTime.has(row.timeMs))
        if (sufficient(leftOverlap, frames.length, range)) {
          const rightOverlap = leftOverlap.map(row => rightByTime.get(row.timeMs)!)
          const [leftLow, leftHigh] = innerRange(leftOverlap)
          const [rightLow, rightHigh] = innerRange(rightOverlap)
          differenceDeg = Math.abs(leftHigh.value - leftLow.value - (rightHigh.value - rightLow.value))
        }
      }
      return { ...range, view: 'side', left, right, differenceDeg }
    }
    return { ...range, view: 'skipped', reason: 'landmarks' }
  }
  if (frontFrames.length >= enough && sideFrames.length + facingAway <= opposingLimit) {
    const left = frontArm(frontFrames, 'left', frames.length, range)
    const right = frontArm(frontFrames, 'right', frames.length, range)
    return left || right ? { ...range, view: 'front', left, right } : { ...range, view: 'skipped', reason: 'landmarks' }
  }
  return { ...range, view: 'skipped', reason: 'view' }
}

/** A cycle spans two same-side contacts with an intervening opposite-side contact. */
export function analyzeRunningArms(
  frames: MotionFrame[],
  strikes: readonly GaitStrike[],
  singleSide?: SingleSideGait
): RunningArmCycle[] {
  if (singleSide) {
    const { side } = singleSide
    return singleSide.cycles.map((range): RunningArmCycle => {
      const clip = frames.filter(frame => frame.timeMs >= range.startMs && frame.timeMs <= range.endMs)
      if (hasGap(clip, range)) return { ...range, view: 'skipped', reason: 'gap' }
      const visibleFromSide = clip.filter(frame => projectedView(frame, side) === 'side')
      if (visibleFromSide.length < clip.length * COVERAGE) return { ...range, view: 'skipped', reason: 'view' }
      const direction = facing(visibleFromSide, side)
      const swing = sideArm(armAngles(visibleFromSide, side, direction, true), clip.length, range, direction !== null)
      if (!swing) return { ...range, view: 'skipped', reason: 'landmarks' }
      return {
        ...range,
        view: 'side',
        left: side === 'left' ? swing : null,
        right: side === 'right' ? swing : null,
        differenceDeg: null
      }
    })
  }
  const cycles: RunningArmCycle[] = []
  for (let i = 0; i + 2 < strikes.length; i++) {
    const [start, middle, end] = [strikes[i], strikes[i + 1], strikes[i + 2]]
    const length = (end.timeMs - start.timeMs) / 1000
    if (
      start.side === middle.side ||
      start.side !== end.side ||
      middle.timeMs - start.timeMs < 80 ||
      end.timeMs - middle.timeMs < 80 ||
      length < GAIT_EVENT_THRESHOLDS.minPeriodSec ||
      length > GAIT_EVENT_THRESHOLDS.maxPeriodSec
    )
      continue
    const range = { startMs: start.timeMs, endMs: end.timeMs }
    cycles.push(
      analyzeCycle(
        frames.filter(frame => frame.timeMs >= range.startMs && frame.timeMs <= range.endMs),
        range
      )
    )
    i++
  }
  return cycles
}
