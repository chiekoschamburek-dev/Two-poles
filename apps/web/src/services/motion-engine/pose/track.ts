import { angleAtExact, pointInFrame, type PoseSide } from '@/composables/poseMath'
import { REP_MEASUREMENT_MIN_VISIBILITY } from '@/services/motionConfig'
import type { MotionFrame, MotionPoint } from '@/services/motionAnalysis'

const sides = ['left', 'right'] as const
const core = ['shoulder', 'hip', 'knee', 'ankle'] as const
const limbs = [
  { anchor: 'hip', joints: ['knee', 'ankle', 'heel', 'toe'], tracked: 2 },
  { anchor: 'shoulder', joints: ['elbow', 'wrist'], tracked: 2 }
] as const
type Joint = keyof MotionFrame['points']
type Position = { x: number; y: number }
type TrackPoint = Position & { timeMs: number; scale: number }

function observed(point: MotionPoint | null | undefined): point is MotionPoint {
  return !!point && point.visibility >= REP_MEASUREMENT_MIN_VISIBILITY && pointInFrame(point)
}

function relativeTo(point: Position, anchor: Position, aspect: number) {
  return { x: (point.x - anchor.x) * aspect, y: point.y - anchor.y }
}

function uprightFalseLeg(frame: MotionFrame, side: PoseSide, torso: Position, scale: number, aspect: number) {
  // Only assess a raised, extended leg when the torso is upright and the opposite leg is visible below the hip.
  if (torso.y < 0.82 * scale) return false
  const other = side === 'left' ? 'right' : 'left'
  const hip = frame.points.hip[side]
  const knee = frame.points.knee[side]
  const ankle = frame.points.ankle[side]
  const otherHip = frame.points.hip[other]
  const otherKnee = frame.points.knee[other]
  const otherAnkle = frame.points.ankle[other]
  if (!observed(hip) || !observed(knee) || !observed(ankle) || !observed(otherHip) || !observed(otherAnkle))
    return false
  if (otherAnkle.y - otherHip.y <= 0.9 * scale) return false
  const leg = relativeTo(ankle, hip, aspect)
  const angle = angleAtExact(hip, knee, ankle, aspect) ?? 0
  const nearlyHorizontal =
    Math.abs(knee.y - hip.y) < 0.25 * scale &&
    Math.abs(leg.y) < 0.25 * scale &&
    Math.abs(leg.x) > 0.8 * scale &&
    angle > 155
  if (nearlyHorizontal) return true

  if (
    !observed(otherKnee) ||
    Math.abs(leg.x) <= 0.65 * scale ||
    Math.abs(leg.y) >= 0.65 * scale ||
    Math.abs(knee.y - hip.y) >= 0.4 * scale ||
    angle <= 140
  )
    return false
  const shank = relativeTo(ankle, knee, aspect)
  const reference = relativeTo(otherAnkle, otherKnee, aspect)
  // A much shorter projected shank makes angles from the raised side unreliable.
  const referenceLength = Math.hypot(reference.x, reference.y)
  return referenceLength > 0.55 * scale && Math.hypot(shank.x, shank.y) < 0.65 * referenceLength
}

/** Drop implausible coordinates, with independent history for each side of the body. */
export function createPoseTrackFilter() {
  const previous = { left: new Map<Joint, TrackPoint>(), right: new Map<Joint, TrackPoint>() }

  return (frame: MotionFrame): MotionFrame => {
    const aspect = frame.aspect ?? 1
    let points = frame.points
    const reject = (joint: Joint, side: PoseSide) => {
      const pair = points[joint]
      if (!pair?.[side]) return
      if (points === frame.points) points = { ...points }
      points[joint] = { ...pair, [side]: null }
    }

    for (const side of sides) {
      const shoulder = frame.points.shoulder[side]
      const hip = frame.points.hip[side]
      if (!observed(shoulder) || !observed(hip)) continue
      const torso = relativeTo(hip, shoulder, aspect)
      const scale = Math.hypot(torso.x, torso.y)
      if (scale < 0.055) continue

      for (const { anchor, joints, tracked } of limbs) {
        let rejectFrom = anchor === 'hip' && uprightFalseLeg(frame, side, torso, scale, aspect) ? 0 : joints.length
        for (let index = 0; index < Math.min(tracked, rejectFrom); index++) {
          const joint = joints[index]
          const point = frame.points[joint]?.[side]
          if (!observed(point)) continue
          const position = relativeTo(point, anchor === 'hip' ? hip : shoulder, aspect)
          const last = previous[side].get(joint)
          if (last) {
            const dt = frame.timeMs - last.timeMs
            // Body-relative motion avoids rejecting a runner translating across the frame.
            const jump = Math.hypot(position.x - last.x, position.y - last.y) / Math.max(scale, last.scale)
            if (dt > 0 && dt <= 120 && jump > 0.52 + dt / 100) {
              rejectFrom = index
              break
            }
          }
          previous[side].set(joint, { ...position, timeMs: frame.timeMs, scale })
        }
        for (const joint of joints.slice(rejectFrom)) reject(joint, side)
      }
    }
    if (points === frame.points) return frame
    const visibility =
      core.reduce(
        (sum, joint) => sum + (points[joint].left?.visibility ?? 0) + (points[joint].right?.visibility ?? 0),
        0
      ) / 8
    return { ...frame, points, visibility, poseOutlier: true }
  }
}
