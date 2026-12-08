import type { MotionFrame, MotionPoint } from '@/services/motionAnalysis'
import type { GaitStrike } from './gait'
import { projectedView } from '@/services/motion-engine/view/estimate'
import type { RunningPace, RunningPaceInterval } from '@/types/domain'

type Support = { startMs: number; endMs: number }
type Step = Support & { side: GaitStrike['side']; timeMs: number; speed: number }
const MIN_TREND_STEPS = 6
const STEPS_PER_INTERVAL = 4
const MAX_STEP_GAP_MS = 800

function visible(point: MotionPoint | null): point is MotionPoint {
  return !!point && point.visibility >= 0.5 && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function stanceSpeed(frames: MotionFrame[], strike: GaitStrike, support: Support, maxGapMs: number): number | null {
  const samples = frames.flatMap(frame => {
    if (projectedView(frame) !== 'side') return []
    const { hip, shoulder, ankle } = frame.points
    const foot = ankle[strike.side]
    if (
      !visible(hip.left) ||
      !visible(hip.right) ||
      !visible(shoulder.left) ||
      !visible(shoulder.right) ||
      !visible(foot)
    )
      return []
    const aspect = frame.aspect ?? 16 / 9
    const hipX = (hip.left.x + hip.right.x) / 2
    const hipY = (hip.left.y + hip.right.y) / 2
    const shoulderX = (shoulder.left.x + shoulder.right.x) / 2
    const shoulderY = (shoulder.left.y + shoulder.right.y) / 2
    const scale = Math.hypot((shoulderX - hipX) * aspect, shoulderY - hipY)
    return scale >= 0.02 ? [{ timeMs: frame.timeMs, x: (hipX - foot.x) * aspect, scale }] : []
  })
  if (samples.length < 3 || samples.length / frames.length < 0.8) return null
  const first = samples[0]
  const last = samples[samples.length - 1]
  if (
    first.timeMs - support.startMs > maxGapMs ||
    support.endMs - last.timeMs > maxGapMs ||
    samples.some((sample, i) => i > 0 && sample.timeMs - samples[i - 1].timeMs > maxGapMs)
  )
    return null
  const scale = median(samples.map(sample => sample.scale))
  if (samples.some(sample => Math.abs(sample.scale / scale - 1) > 0.18)) return null

  // Measure hip travel relative to the supporting ankle. Shared image translation cancels.
  const dx = last.x - first.x
  const elapsedMs = last.timeMs - first.timeMs
  if (Math.abs(dx) < 0.08 * scale || elapsedMs < 45) return null
  const err = samples.reduce((sum, sample) => {
    const expected = first.x + (dx * (sample.timeMs - first.timeMs)) / elapsedMs
    return sum + (sample.x - expected) ** 2
  }, 0)
  if (Math.sqrt(err / samples.length) / Math.abs(dx) > 0.2) return null
  return (dx * 1000) / (elapsedMs * scale)
}

function segmentPace(run: Step[]): RunningPaceInterval[] {
  const intervalSize = run.length === STEPS_PER_INTERVAL ? 2 : STEPS_PER_INTERVAL
  const intervals: RunningPaceInterval[] = []
  let baseline = 0
  let startMs = Math.round(run[0].startMs)
  for (let i = 0; i < run.length;) {
    const remaining = run.length - i
    // 末尾会单剩一步时，从上一段挪一步，让两段都有左右脚的样本。
    const size = remaining === intervalSize + 1 ? intervalSize - 1 : Math.min(intervalSize, remaining)
    const next = i + size
    const speeds = run.slice(i, next).map(step => Math.abs(step.speed))
    // 三步按左右两脚等权，第一步与第三步属于同一脚。
    const speed = size === 3 ? (speeds[0] + 2 * speeds[1] + speeds[2]) / 4 : median(speeds)
    if (i === 0) baseline = speed
    // 相邻分段在两次支撑之间分界，避免把正常腾空误标成缺测。
    const endMs = Math.round(next === run.length ? run[next - 1].endMs : (run[next - 1].endMs + run[next].startMs) / 2)
    intervals.push({
      startMs,
      endMs,
      sampleTimeMs: run[i].timeMs,
      stepCount: next - i,
      speedIndex: Math.round((speed / baseline) * 100)
    })
    startMs = endMs
    i = next
  }
  return intervals
}

export function estimateRunningPace(frames: MotionFrame[], strikes: readonly GaitStrike[], fps: number): RunningPace {
  if (!Number.isFinite(fps) || fps <= 0) return { status: 'unavailable', reason: 'steps' }
  const padMs = 500 / fps
  const sideCount = frames.filter(frame => projectedView(frame) === 'side').length
  if (sideCount < fps) return { status: 'unavailable', reason: 'view' }
  const maxGapMs = (1.75 * 1000) / fps + 1
  const runs: Step[][] = []
  let best: Step[] = []
  let run: Step[] = []
  for (const strike of strikes) {
    const support = strike.support
    const speed = support
      ? stanceSpeed(
          frames.filter(frame => frame.timeMs >= support.startMs - padMs && frame.timeMs <= support.endMs + padMs),
          strike,
          support,
          maxGapMs
        )
      : null
    if (!support || speed === null) {
      run = []
      continue
    }
    const previous = run[run.length - 1]
    if (
      previous &&
      (strike.side === previous.side ||
        Math.sign(speed) !== Math.sign(previous.speed) ||
        support.startMs <= previous.endMs ||
        support.startMs - previous.startMs > MAX_STEP_GAP_MS)
    )
      run = []
    if (!run.length) runs.push(run)
    run.push({ ...support, side: strike.side, timeMs: strike.timeMs, speed })
    if (run.length > best.length) best = run
  }
  const intervalGroups = runs.filter(steps => steps.length >= 2).map(segmentPace)
  if (best.length < MIN_TREND_STEPS) {
    return { status: 'unavailable', reason: 'steps', ...(intervalGroups.length ? { intervalGroups } : {}) }
  }
  const half = Math.max(2, Math.floor(best.length / 4) * 2)
  const early = best.slice(0, half)
  const late = best.slice(-half)
  const earlySpeed = median(early.map(step => Math.abs(step.speed)))
  const lateSpeed = median(late.map(step => Math.abs(step.speed)))
  const range = (steps: Step[]) => ({
    startMs: Math.round(steps[0].startMs),
    endMs: Math.round(steps[steps.length - 1].endMs)
  })
  return {
    status: 'measured',
    early: range(early),
    late: range(late),
    changePercent: Math.round((lateSpeed / earlySpeed - 1) * 100),
    intervalGroups
  }
}
