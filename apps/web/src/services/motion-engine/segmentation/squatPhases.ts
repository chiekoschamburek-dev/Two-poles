import { angleAtExact, jointVisibility, type PoseSide } from '@/composables/poseMath'
import type { RepInterval } from '@/composables/repMachine'
import type { MotionFrame } from '@/services/motionAnalysis'
import { REP_MEASUREMENT_MIN_VISIBILITY } from '@/services/motionConfig'
import { savitzkyGolay } from '@/services/motionKinematics'
import type { SquatRepPhases } from '@/types/domain'

type Reading = { timeMs: number; knee: number | null; hip: number | null; visibility: number }

export interface SquatPhaseMeasurement {
  phases: SquatRepPhases
  bottomHoldMs: number | null
  continuous: boolean
}

const SEARCH_PADDING_MS = 450
const MIN_EXCURSION_DEG = 12
const BOTTOM_BAND_DEG = 5

function read(frame: MotionFrame, side: PoseSide): Reading {
  const { timeMs, points } = frame
  const hip = points.hip[side]
  const knee = points.knee[side]
  const ankle = points.ankle[side]
  const visibility = hip && knee && ankle ? jointVisibility([hip, knee, ankle]) : 0
  if (!hip || !knee || !ankle || visibility < REP_MEASUREMENT_MIN_VISIBILITY) {
    return { timeMs, knee: null, hip: null, visibility: 0 }
  }
  const angle = angleAtExact(hip, knee, ankle, frame.aspect)
  return {
    timeMs,
    knee: angle,
    hip: angle === null ? null : hip.y - ankle.y,
    visibility: angle === null ? 0 : visibility
  }
}

function standingReference(rows: Reading[]) {
  const knees = rows.flatMap(row => (row.knee === null ? [] : [row.knee])).sort((a, b) => b - a)
  const hips = rows.flatMap(row => (row.hip === null ? [] : [row.hip])).sort((a, b) => a - b)
  if (knees.length < 2) return null
  const index = Math.floor(knees.length / 4)
  return { knee: knees[index], hip: hips[index] }
}

export function measureSquatPhases(
  frames: MotionFrame[],
  intervals: readonly RepInterval[],
  index: number,
  fps: number
): SquatPhaseMeasurement {
  const interval = intervals[index]
  const previous = intervals[index - 1]
  const next = intervals[index + 1]
  const { startMs, endMs } = interval
  const from = Math.max(startMs - SEARCH_PADDING_MS, Math.min(startMs, previous?.endMs ?? -Infinity))
  const to = Math.min(endMs + SEARCH_PADDING_MS, Math.max(endMs, next?.startMs ?? Infinity))
  const local = frames.filter(frame => frame.timeMs >= from && frame.timeMs <= to)
  const left = local.map(frame => read(frame, 'left'))
  const right = local.map(frame => read(frame, 'right'))
  const coverage = (rows: Reading[]) => {
    const valid = rows.filter(row => row.timeMs >= startMs && row.timeMs <= endMs && row.knee !== null)
    return { count: valid.length, visibility: valid.reduce((sum, row) => sum + row.visibility, 0) }
  }
  const leftCoverage = coverage(left)
  const rightCoverage = coverage(right)
  const preferRight =
    rightCoverage.count > leftCoverage.count ||
    (rightCoverage.count === leftCoverage.count && rightCoverage.visibility > leftCoverage.visibility)
  const side = leftCoverage.count || rightCoverage.count ? (preferRight ? 'right' : 'left') : null
  const measurement: SquatPhaseMeasurement = {
    phases: { side, startMs: null, bottomMs: null, endMs: null },
    bottomHoldMs: null,
    continuous: false
  }
  if (side === null) return measurement
  const raw = side === 'left' ? left : right
  const step = 1000 / fps
  const maxGapMs = step * 1.6 + 1
  const smooth = (key: 'knee' | 'hip') =>
    savitzkyGolay(
      raw.map(row => ({ timeMs: row.timeMs, value: row[key] })),
      {
        windowSec: 0.22,
        minPoints: 3,
        maxGapMs
      }
    )
  const knee = smooth('knee')
  const hip = smooth('hip')
  const rows = raw.map((row, i) => ({ ...row, knee: knee[i].value ?? row.knee, hip: hip[i].value ?? row.hip }))
  const first = standingReference(raw.filter(row => row.timeMs <= startMs + step))
  const last = standingReference(raw.filter(row => row.timeMs >= endMs - 2 * step))

  let deepest = -1
  for (const [i, row] of rows.entries()) {
    if (row.timeMs < startMs || row.timeMs > endMs || row.knee === null) continue
    if (deepest < 0 || row.knee < (rows[deepest].knee ?? Infinity)) deepest = i
  }
  const minimum = rows[deepest]?.knee
  if (minimum == null) return measurement
  const linked = (a: number, b: number) =>
    rows[a]?.knee != null && rows[b]?.knee != null && Math.abs(rows[b].timeMs - rows[a].timeMs) <= maxGapMs

  // A minimum next to an occlusion has only one measured flank.
  let entry = deepest
  let exit = deepest
  const nearBottom = (i: number) => (rows[i]?.knee ?? Infinity) <= minimum + BOTTOM_BAND_DEG
  while (linked(entry, entry - 1) && nearBottom(entry - 1)) entry--
  while (linked(exit, exit + 1) && nearBottom(exit + 1)) exit++
  if (linked(entry, entry - 1) && linked(exit, exit + 1)) {
    // The filtered curve identifies the bottom window. Use the visible original
    // frames in that window to place the keyframe, including flat bottoms.
    const near = raw.slice(entry, exit + 1).flatMap((row, offset) => {
      const filtered = rows[entry + offset].knee
      return row.knee !== null && filtered !== null && Math.abs(row.knee - filtered) <= 10
        ? [{ timeMs: row.timeMs, knee: row.knee }]
        : []
    })
    const best = Math.min(...near.map(row => row.knee))
    const bottom = near.find(row => row.knee <= best + 1)
    if (bottom) {
      measurement.phases.bottomMs = bottom.timeMs
      measurement.bottomHoldMs = Math.round(rows[exit].timeMs - rows[entry].timeMs)
    }
  }

  const standingEdge = (reference: ReturnType<typeof standingReference>, direction: -1 | 1) => {
    if (!reference) return null
    const excursion = reference.knee - minimum
    if (excursion < MIN_EXCURSION_DEG) return null
    const kneeBand = Math.max(6, excursion * 0.12)
    const hipDrop = (rows[deepest].hip ?? reference.hip) - reference.hip
    const hipBand = Math.max(0.012, hipDrop * 0.2)
    const nearStanding = (i: number) => {
      const row = rows[i]
      return (
        row?.knee != null &&
        row.knee >= reference.knee - kneeBand &&
        (hipDrop < 0.025 || (row.hip !== null && row.hip <= reference.hip + hipBand))
      )
    }
    for (let i = deepest + direction; i >= 0 && i < rows.length; i += direction) {
      if (!nearStanding(i) || !nearStanding(i + direction) || !linked(i, i + direction)) continue
      const moving = i - direction
      if (linked(i, moving) && !nearStanding(moving)) return direction === -1 ? moving : i
    }
    return null
  }

  const start = standingEdge(first, -1)
  const end = standingEdge(last, 1)
  measurement.phases.startMs = start === null ? null : rows[start].timeMs
  measurement.phases.endMs = end === null ? null : rows[end].timeMs
  if (start !== null && end !== null && measurement.phases.bottomMs !== null && start < entry && exit < end) {
    measurement.continuous = rows.slice(start + 1, end + 1).every((_, i) => linked(start + i, start + i + 1))
  }
  return measurement
}
