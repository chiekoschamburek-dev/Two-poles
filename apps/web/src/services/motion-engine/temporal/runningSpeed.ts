import type { MotionFrame, MotionPoint } from '@/services/motionAnalysis'

export type RunningMarkers = readonly [number, number, number]
export type RunningCrossingTimes = readonly [number | null, number | null, number | null]

type HipFrame = { timeMs: number; points: Pick<MotionFrame['points'], 'hip'> }
type Sample = { timeMs: number; x: number }

export interface RunningSpeedMeasurement {
  crossingsMs: [number, number, number]
  segmentSpeedMps: [number, number]
  accelerationMps2: number
}

export interface RunningSplits {
  segments: { from: number; to: number; speedMps: number }[]
  accelerationMps2: number | null
}

const MIN_VISIBILITY = 0.5
const MAX_GAP_MS = 100
const MIN_MARKER_GAP = 0.01
const MIN_SPLIT_MS = 100

export function runningSplits(times: RunningCrossingTimes, spacingMeters: number): RunningSplits | null {
  if (!Number.isFinite(spacingMeters) || spacingMeters <= 0) return null
  const marks = times.flatMap((timeMs, index) => timeMs === null ? [] : [{ timeMs, index }])
  if (marks.length < 2 || marks.some(mark => !Number.isFinite(mark.timeMs) || mark.timeMs < 0)) return null
  const segments: RunningSplits['segments'] = []
  for (let i = 1; i < marks.length; i++) {
    const a = marks[i - 1]
    const b = marks[i]
    const elapsedMs = b.timeMs - a.timeMs
    if (elapsedMs < MIN_SPLIT_MS) return null
    const speedMps = spacingMeters * (b.index - a.index) * 1000 / elapsedMs
    if (!Number.isFinite(speedMps)) return null
    segments.push({ from: a.index, to: b.index, speedMps })
  }
  const accelerationMps2 = segments.length === 2
    ? (segments[1].speedMps - segments[0].speedMps) / ((marks[2].timeMs - marks[0].timeMs) / 2000)
    : null
  return accelerationMps2 !== null && !Number.isFinite(accelerationMps2) ? null : { segments, accelerationMps2 }
}

function visible(point: MotionPoint | null): point is MotionPoint {
  return !!point && point.visibility >= MIN_VISIBILITY && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1
}

export function runningMarkerDirection(markers: RunningMarkers): 1 | -1 | null {
  if (markers.some(x => !Number.isFinite(x) || x < 0 || x > 1)) return null
  const firstGap = markers[1] - markers[0]
  const secondGap = markers[2] - markers[1]
  if (firstGap >= MIN_MARKER_GAP && secondGap >= MIN_MARKER_GAP) return 1
  if (firstGap <= -MIN_MARKER_GAP && secondGap <= -MIN_MARKER_GAP) return -1
  return null
}

/** Return the first continuously observed traversal of the three marks. */
export function measureRunningSpeed(frames: readonly HipFrame[], markers: RunningMarkers, spacingMeters: number): RunningSpeedMeasurement | null {
  const direction = runningMarkerDirection(markers)
  if (direction === null || !Number.isFinite(spacingMeters) || spacingMeters <= 0) return null

  const marks = markers.map(x => x * direction)
  const retreatTolerance = Math.min(marks[1] - marks[0], marks[2] - marks[1]) * 0.15
  let previous: Sample | null = null
  let furthest: number | null = null
  let crossings: number[] = []

  for (const frame of frames) {
    const { left, right } = frame.points.hip
    if (!visible(left) || !visible(right) || !Number.isFinite(frame.timeMs)) continue
    const sample = { timeMs: frame.timeMs, x: direction * (left.x + right.x) / 2 }
    const gap = previous ? sample.timeMs - previous.timeMs : 0

    if (gap <= 0 || gap > MAX_GAP_MS || (furthest !== null && sample.x < furthest - retreatTolerance)) {
      furthest = null
      crossings = []
    }
    if (sample.x < marks[0]) {
      furthest = sample.x
      crossings = []
    } else if (previous && furthest !== null && sample.x > previous.x) {
      furthest = Math.max(furthest, sample.x)
      while (crossings.length < 3 && previous.x <= marks[crossings.length] && sample.x > marks[crossings.length]) {
        const share = (marks[crossings.length] - previous.x) / (sample.x - previous.x)
        crossings.push(previous.timeMs + share * gap)
      }
      if (crossings.length === 3) {
        const [start, middle, end] = crossings
        const splits = runningSplits([start, middle, end], spacingMeters)
        if (splits && splits.accelerationMps2 !== null) {
          return {
            crossingsMs: [start, middle, end],
            segmentSpeedMps: [splits.segments[0].speedMps, splits.segments[1].speedMps],
            accelerationMps2: splits.accelerationMps2
          }
        }
        furthest = null
        crossings = []
      }
    }
    previous = sample
  }
  return null
}
