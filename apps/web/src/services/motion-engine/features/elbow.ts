import { JOINT_POINTS, pointInFrame, type PoseSide } from '@/composables/poseMath'
import type { MotionFrame, MotionPoint } from '@/services/motionAnalysis'
import { REP_MEASUREMENT_MIN_VISIBILITY } from '@/services/motionConfig'

export function measurableElbowPoints(
  frame: MotionFrame,
  side: PoseSide
): readonly [MotionPoint, MotionPoint, MotionPoint] | null {
  const [shoulder, elbow, wrist] = JOINT_POINTS.elbow.map(joint => frame.points[joint]?.[side])
  if (!shoulder || !elbow || !wrist) return null
  const points = [shoulder, elbow, wrist] as const
  if (!points.every(point => pointInFrame(point) && point.visibility >= REP_MEASUREMENT_MIN_VISIBILITY)) return null

  const aspect = frame.aspect && Number.isFinite(frame.aspect) && frame.aspect > 0 ? frame.aspect : 1
  const upperX = (shoulder.x - elbow.x) * aspect
  const upperY = shoulder.y - elbow.y
  const forearmX = (wrist.x - elbow.x) * aspect
  const forearmY = wrist.y - elbow.y
  const upperLength = Math.hypot(upperX, upperY)
  const forearmLength = Math.hypot(forearmX, forearmY)
  // 过短的投影和同向重叠的两节手臂都容易被错跟为一次弯举。
  // 这是画面质量条件，和实际肘关节活动范围无关。
  if (
    !upperLength ||
    !forearmLength ||
    Math.min(upperLength, forearmLength) < 0.3 * Math.max(upperLength, forearmLength)
  )
    return null
  const overlap =
    upperX * forearmX + upperY * forearmY > 0 &&
    Math.abs(upperX * forearmY - upperY * forearmX) < 0.2 * upperLength * forearmLength
  return overlap ? null : points
}

export function selectElbowSide(frames: readonly MotionFrame[]): PoseSide | null {
  const counts = { left: 0, right: 0 }
  for (const frame of frames) {
    if (measurableElbowPoints(frame, 'left')) counts.left++
    if (measurableElbowPoints(frame, 'right')) counts.right++
  }
  if (!counts.left && !counts.right) return null
  return counts.right > counts.left ? 'right' : 'left'
}
