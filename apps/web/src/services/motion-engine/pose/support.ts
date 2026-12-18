import type { MotionFrame } from '@/services/motionAnalysis'

/** 侧向二维画面中，至少一侧可见的肘或手应位于肩下方。 */
export function hasPlankSupport(frame: MotionFrame): boolean {
  const aspect = frame.aspect ?? 1
  return (['left', 'right'] as const).some(side => {
    const shoulder = frame.points.shoulder[side]
    const hip = frame.points.hip[side]
    if (!shoulder || !hip || Math.min(shoulder.visibility, hip.visibility) < 0.5) return false
    const torso = Math.hypot((hip.x - shoulder.x) * aspect, hip.y - shoulder.y)
    if (torso < 0.04) return false
    return [frame.points.elbow?.[side], frame.points.wrist?.[side]].some(
      point =>
        !!point &&
        point.visibility >= 0.5 &&
        point.y - shoulder.y >= torso * 0.25 &&
        Math.abs(point.x - shoulder.x) * aspect <= torso * 0.65
    )
  })
}
