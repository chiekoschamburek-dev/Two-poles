// 步态事件估计：步态周期的"周期计数"与"触地事件"分开算。
//
// 早期实现用原始踝 y 的局部极小当触地、再用 floor(触地数/2) 当周期数；在真实素材上
// 人体远离/靠近镜头会让两踝 y 同步整体漂移，触地数被系统性低估（同一条视频从 20 次
// 触地变成 11 次），步频跟着失真。V2 改为：
// 1) 用「踝相对髋的归一化抬升」消除人物远近/尺度变化；
// 2) 在有可信踝部运动的连续区间内，用左右腿差值估计周期；
// 3) 两者都不够可信时明确返回 null/0，由上层降级，而不是硬凑一个数。

import type { MotionFrame } from '@/services/motionAnalysis'
import { pointInFrame, type PoseSide } from '@/composables/poseMath'
import { buildMotionFeatureSeries } from '@/services/motion-engine/features/series'
import { findPeaks, type Peak } from '@/services/motion-engine/temporal/peaks'
import { pearson } from '@/services/motion-engine/temporal/correlation'

export interface GaitStrike {
  timeMs: number
  side: 'left' | 'right'
  /** 可观测的低位支撑时间代理；任一边界不清楚时留空。 */
  contactTimeMs: number | null
  support?: { startMs: number; endMs: number }
}

export interface GaitEventEstimate {
  strikes: GaitStrike[]
  /** 完整步态周期数（左右各触地一次算一个周期） */
  cycles: number
  cadence: number | null
  periodSec: number | null
  method: 'periodicity' | 'strikes' | 'single-side' | 'none'
  singleSide?: SingleSideGait
  /** 周期估计的自相关强度，便于上层判断可信度 */
  periodicityR: number | null
  liftAmplitude: number | null
}

export interface SingleSideGait {
  side: PoseSide
  /** 两个有观测依据的同脚摆动高点。 */
  cycles: { startMs: number; endMs: number }[]
}

export const GAIT_EVENT_THRESHOLDS = {
  /** 自相关峰低于该值视为周期证据不足 */
  minPeriodicityR: 0.3,
  /** 步幅周期搜索范围（秒）：0.5–1.6 对应步频 75–240 步/分 */
  minPeriodSec: 0.5,
  maxPeriodSec: 1.6,
  /** 触地检测：归一化抬升的最小显著度（躯干长） */
  strikeMinProminence: 0.06,
  strikeMinDistanceMs: 250,
  minVisibility: 0.5,
  minMotionPerSecond: 0.28,
  maxQuietMs: 600,
  motionPaddingMs: 300,
  /** 相对踝低点的高度带，用于测量同一支撑段的持续时间。 */
  contactBand: 0.045
} as const

const finite = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value)
const sides = ['left', 'right'] as const
const leg = ['hip', 'knee', 'ankle'] as const
const arm = ['shoulder', 'elbow', 'wrist'] as const

/** 在已确认的侧拍片段里用持续的左右可见度差选侧。 */
export function selectGaitMeasurementSide(frames: MotionFrame[], fps: number): PoseSide | undefined {
  if (frames.length < Math.max(8, fps)) return undefined
  const usableLegs = { left: 0, right: 0 }
  const legVotes = { left: 0, right: 0 }
  const armVotes = { left: 0, right: 0 }
  const score = (frame: MotionFrame, side: PoseSide, joints: readonly (keyof MotionFrame['points'])[]) =>
    Math.min(...joints.map(joint => {
      const point = frame.points[joint]?.[side]
      return point && pointInFrame(point) ? point.visibility : 0
    }))
  for (const frame of frames) {
    const left = score(frame, 'left', leg)
    const right = score(frame, 'right', leg)
    if (left >= GAIT_EVENT_THRESHOLDS.minVisibility) usableLegs.left++
    if (right >= GAIT_EVENT_THRESHOLDS.minVisibility) usableLegs.right++
    if (left >= 0.65 && right < 0.65 && left - right >= 0.22) legVotes.left++
    if (right >= 0.65 && left < 0.65 && right - left >= 0.22) legVotes.right++
    const leftArm = score(frame, 'left', arm)
    const rightArm = score(frame, 'right', arm)
    if (leftArm >= 0.65 && rightArm < 0.65 && leftArm - rightArm >= 0.22) armVotes.left++
    if (rightArm >= 0.65 && leftArm < 0.65 && rightArm - leftArm >= 0.22) armVotes.right++
  }
  const dominant = (votes: typeof legVotes) => sides.find(side => {
    const other = side === 'left' ? 'right' : 'left'
    return usableLegs[side] >= 0.6 * frames.length
      && votes[side] >= Math.max(5, frames.length * 0.3) && votes[side] >= 2 * votes[other]
  })
  return dominant(legVotes) ?? dominant(armVotes)
}

/** 归一化踝抬升：(髋高 − 踝高)/躯干长。抬升越小越接近触地。 */
function ankleLiftSeries(frames: MotionFrame[], fps: number): { left: (number | null)[]; right: (number | null)[] } {
  const features = buildMotionFeatureSeries(frames, fps)
  const lift = (side: 'left' | 'right') => features.frames.map((frame, index) => {
    const points = frames[index].points
    const tracked = [points.ankle[side], points.hip.left, points.hip.right, points.shoulder.left, points.shoulder.right]
    if (tracked.some(point => !point || !finite(point.visibility) || point.visibility < GAIT_EVENT_THRESHOLDS.minVisibility)) return null
    const ankle = side === 'left' ? frame.ankleYLeft : frame.ankleYRight
    if (!finite(ankle) || !finite(frame.hipMidY) || !finite(frame.torsoLength) || frame.torsoLength < 0.02) return null
    return (frame.hipMidY - ankle) / frame.torsoLength
  })
  return { left: lift('left'), right: lift('right') }
}

/** 相对髋部的脚踝抬升峰，用于在落地边界不清楚时对比同一侧的摆动阶段。 */
export function estimateGaitSwingPeaks(frames: MotionFrame[], fps: number): Pick<GaitStrike, 'timeMs' | 'side'>[] {
  const times = frames.map(frame => frame.timeMs)
  const lifts = ankleLiftSeries(frames, fps)
  const maxGapMs = Math.max(120, 2.1 * 1000 / Math.max(1, fps))
  return sides.flatMap(side => swingPeaks(lifts[side], times, maxGapMs).map(peak => ({ timeMs: peak.timeMs, side })))
    .sort((left, right) => left.timeMs - right.timeMs)
}

function swingPeaks(lift: (number | null)[], times: number[], maxGapMs: number) {
  return findPeaks(lift, times, {
    direction: 'max', minProminence: GAIT_EVENT_THRESHOLDS.strikeMinProminence,
    minDistanceMs: 400, maxGapMs, includePlateaus: true
  })
}

function supportAt(lift: (number | null)[], times: number[], peak: Peak, maxGapMs: number) {
  const limit = peak.value + GAIT_EVENT_THRESHOLDS.contactBand
  let first = peak.index
  let last = peak.index
  const inBand = (index: number) => finite(lift[index]) && lift[index]! <= limit
  while (first > 0 && times[first] - times[first - 1] <= maxGapMs && inBand(first - 1)) first--
  while (last + 1 < lift.length && times[last + 1] - times[last] <= maxGapMs && inBand(last + 1)) last++
  const before = lift[first - 1]
  const after = lift[last + 1]
  if (!finite(before) || !finite(after) || before <= limit || after <= limit
    || times[first] - times[first - 1] > maxGapMs || times[last + 1] - times[last] > maxGapMs) return null
  const start = times[first] - (times[first] - times[first - 1]) * (limit - lift[first]!) / (before - lift[first]!)
  const end = times[last] + (times[last + 1] - times[last]) * (limit - lift[last]!) / (after - lift[last]!)
  return { timeMs: times[first], contactTimeMs: end - start, support: { startMs: start, endMs: end } }
}

function detectStrikes(lift: (number | null)[], times: number[], side: 'left' | 'right', maxGapMs: number): GaitStrike[] {
  const valid = lift.filter((value): value is number => value !== null)
  if (valid.length < 8) return []
  const range = Math.max(...valid) - Math.min(...valid)
  if (range < 0.02) return []
  const minima = findPeaks(lift, times, {
    direction: 'min',
    minProminence: Math.max(GAIT_EVENT_THRESHOLDS.strikeMinProminence, range * 0.2),
    minDistanceMs: GAIT_EVENT_THRESHOLDS.strikeMinDistanceMs,
    maxGapMs,
    includePlateaus: true
  })
  return minima.map(peak => ({
    timeMs: peak.timeMs, contactTimeMs: null, ...supportAt(lift, times, peak, maxGapMs), side
  }))
}

function liftAmplitude(left: (number | null)[], right: (number | null)[]): number | null {
  const amplitudes = [left, right].flatMap(values => {
    const valid = values.filter(finite).sort((a, b) => a - b)
    return valid.length ? [valid[Math.floor((valid.length - 1) * 0.9)] - valid[Math.floor((valid.length - 1) * 0.1)]] : []
  })
  return amplitudes.length ? amplitudes.reduce((sum, value) => sum + value, 0) / amplitudes.length : null
}

/** 有效采样断点或静止间隔会结束一个步态区间。 */
function motionBouts(times: number[], left: (number | null)[], right: (number | null)[], maxGapMs: number) {
  const bouts: { start: number; end: number }[] = []
  let lowerBound = 0
  let first = -1
  let last = -1
  const finish = (upperBound: number) => {
    if (first < 0) return
    let start = first
    let end = last
    while (start > lowerBound && times[first] - times[start - 1] <= GAIT_EVENT_THRESHOLDS.motionPaddingMs) start--
    while (end < upperBound && times[end + 1] - times[last] <= GAIT_EVENT_THRESHOLDS.motionPaddingMs) end++
    bouts.push({ start, end })
    first = last = -1
  }
  for (let index = 1; index < times.length; index++) {
    const elapsedMs = times[index] - times[index - 1]
    const deltas = [left, right].flatMap(signal => {
      const before = signal[index - 1]
      const after = signal[index]
      return finite(before) && finite(after) ? [Math.abs(after - before)] : []
    })
    if (!deltas.length || elapsedMs <= 0 || elapsedMs > maxGapMs) {
      finish(index - 1)
      lowerBound = index
      continue
    }
    if (Math.max(...deltas) * 1000 < GAIT_EVENT_THRESHOLDS.minMotionPerSecond * elapsedMs) continue
    if (last >= 0 && times[index - 1] - times[last] > GAIT_EVENT_THRESHOLDS.maxQuietMs) {
      finish(index - 1)
      lowerBound = index - 1
    }
    if (first < 0) first = index - 1
    last = index
  }
  finish(times.length - 1)
  return bouts
}

/** 自相关估计步幅周期；返回 null 表示证据不足 */
function stridePeriod(liftLeft: (number | null)[], liftRight: (number | null)[], fps: number): { periodSec: number; r: number } | null {
  const diff = liftLeft.map((value, index) => {
    const right = liftRight[index]
    return value === null || right === null ? null : value - right
  })
  const valid = diff.filter((value): value is number => value !== null)
  if (valid.length < fps * 2) return null
  const minLag = Math.max(2, Math.round(GAIT_EVENT_THRESHOLDS.minPeriodSec * fps))
  const maxLag = Math.max(minLag + 2, Math.round(GAIT_EVENT_THRESHOLDS.maxPeriodSec * fps))
  let best: { lag: number; r: number } | null = null
  const curve: { lag: number; r: number }[] = []
  for (let lag = minLag; lag <= maxLag; lag++) {
    const r = pearson(diff.slice(lag), diff.slice(0, diff.length - lag))
    if (r !== null) curve.push({ lag, r })
  }
  if (!curve.length) return null
  const maxR = Math.max(...curve.map(point => point.r))
  const threshold = Math.max(GAIT_EVENT_THRESHOLDS.minPeriodicityR, maxR * 0.6)
  // 取"最早出现的强局部峰"：倍频/三倍频往往比基频更相关，但物理周期是基频
  for (let index = 1; index < curve.length - 1; index++) {
    const current = curve[index]
    if (current.r < threshold) continue
    if (current.r >= curve[index - 1].r && current.r >= curve[index + 1].r) {
      best = { lag: current.lag, r: current.r }
      break
    }
  }
  if (!best) return null
  return { periodSec: best.lag / fps, r: best.r }
}

/**
 * 估计步态事件与周期数。
 * 周期数优先取自相关周期（左右腿差信号一次完整交替 = 一个 stride），
 * 触地事件数量只作为回退与接触时间指标的输入。
 */
export function estimateGaitEvents(frames: MotionFrame[], fps: number): GaitEventEstimate {
  if (frames.length < 10) {
    return { strikes: [], cycles: 0, cadence: null, periodSec: null, method: 'none', periodicityR: null, liftAmplitude: null }
  }
  const times = frames.map(frame => frame.timeMs)
  const { left, right } = ankleLiftSeries(frames, fps)
  const frameStepMs = 1000 / Math.max(1, fps)
  const maxGapMs = Math.max(120, 2.1 * frameStepMs)
  const candidates = [
    ...detectStrikes(left, times, 'left', maxGapMs),
    ...detectStrikes(right, times, 'right', maxGapMs)
  ].sort((a, b) => a.timeMs - b.timeMs)
  const strikes: GaitStrike[] = []
  let cycles = 0
  let durationSec = 0
  let estimatedSteps = 0
  let strongestPeriod: ReturnType<typeof stridePeriod> = null
  for (const { start, end } of motionBouts(times, left, right, maxGapMs)) {
    const observed = candidates.filter(strike => strike.timeMs >= times[start] && strike.timeMs <= times[end])
    const spanSec = (times[end] - times[start]) / 1000
    if (spanSec <= 0 || !observed.length) continue
    strikes.push(...observed)
    durationSec += spanSec
    const period = stridePeriod(left.slice(start, end + 1), right.slice(start, end + 1), fps)
    if (period && spanSec >= period.periodSec && observed.some(strike => strike.side !== observed[0].side)) {
      cycles += Math.floor((spanSec + frameStepMs / 1000) / period.periodSec)
      estimatedSteps += 2 * spanSec / period.periodSec
      if (!strongestPeriod || period.r > strongestPeriod.r) strongestPeriod = period
    } else {
      // 一侧连续出峰不能组成左右各一次的完整周期。
      let previous: GaitStrike | null = null
      for (const strike of observed) {
        if (previous && previous.side !== strike.side && strike.timeMs - previous.timeMs >= 80) {
          cycles++
          previous = null
        } else {
          previous = strike
        }
      }
      estimatedSteps += observed.length
    }
  }
  return {
    strikes,
    cycles,
    cadence: durationSec > 0 ? Math.round(60 * estimatedSteps / durationSec) : null,
    periodSec: strongestPeriod ? Math.round(strongestPeriod.periodSec * 1000) / 1000 : null,
    method: strongestPeriod ? 'periodicity' : strikes.length ? 'strikes' : 'none',
    periodicityR: strongestPeriod ? Math.round(strongestPeriod.r * 1000) / 1000 : null,
    liftAmplitude: liftAmplitude(left, right)
  }
}

export function estimateSingleSideGait(frames: MotionFrame[], fps: number, side: PoseSide): GaitEventEstimate {
  const times = frames.map(frame => frame.timeMs)
  const maxGapMs = Math.max(120, 2.1 * 1000 / Math.max(1, fps))
  const lift = frames.map(({ points, aspect }) => {
    const { shoulder, hip, ankle } = points
    const [a, h, f] = [shoulder[side], hip[side], ankle[side]]
    if (!a || !h || !f || [a, h, f].some(point => point.visibility < GAIT_EVENT_THRESHOLDS.minVisibility || !pointInFrame(point))) return null
    const torsoLength = Math.hypot((h.x - a.x) * (aspect ?? 1), h.y - a.y)
    return torsoLength >= 0.02 ? (h.y - f.y) / torsoLength : null
  })
  const peaks = swingPeaks(lift, times, maxGapMs)
  const cycles: SingleSideGait['cycles'] = []
  for (let index = 1; index < peaks.length; index++) {
    const [start, end] = [peaks[index - 1], peaks[index]]
    const seconds = (end.timeMs - start.timeMs) / 1000
    if (seconds < GAIT_EVENT_THRESHOLDS.minPeriodSec || seconds > GAIT_EVENT_THRESHOLDS.maxPeriodSec) continue
    const span = lift.slice(start.index, end.index + 1)
    if (span.filter(finite).length < span.length * 0.75) continue
    let lastObserved = start.timeMs
    const interrupted = span.some((value, offset) => {
      if (value === null) return false
      const time = times[start.index + offset]
      const gap = time - lastObserved
      lastObserved = time
      return gap > maxGapMs
    })
    if (!interrupted) cycles.push({ startMs: start.timeMs, endMs: end.timeMs })
  }
  const periods = cycles.map(cycle => cycle.endMs - cycle.startMs).sort((a, b) => a - b)
  return {
    strikes: detectStrikes(lift, times, side, maxGapMs),
    cycles: cycles.length,
    cadence: null,
    periodSec: periods.length ? periods[Math.floor(periods.length / 2)] / 1000 : null,
    method: 'single-side',
    singleSide: { side, cycles },
    periodicityR: null,
    liftAmplitude: liftAmplitude(lift, [])
  }
}
