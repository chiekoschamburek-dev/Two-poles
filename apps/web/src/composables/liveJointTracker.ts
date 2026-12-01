import type { NormalizedLandmark } from '@mediapipe/tasks-vision'
import { jointReadings, type PoseJoint, type PoseSide } from './poseMath'

const switchDelayMs = 150
type JointReading = ReturnType<typeof jointReadings>[PoseSide]

export function createLiveJointTracker(joint: PoseJoint, minVisibility: number) {
  let side: PoseSide | null = null
  let alternativeSince: number | null = null
  let lastTs = -Infinity

  const usable = (reading: JointReading) => reading.inFrame && reading.visibility >= minVisibility
  const sample = (reading: JointReading, switched = false) => ({
    angle: reading.angle,
    visibility: reading.inFrame ? reading.visibility : 0,
    switched
  })

  return {
    read(landmarks: NormalizedLandmark[], timestamp: number, aspect?: number) {
      const readings = jointReadings(landmarks, joint, aspect)
      const { left, right } = readings
      if (!side) {
        const initial = usable(right) && (!usable(left) || right.visibility > left.visibility) ? right : left
        if (usable(initial)) side = initial.side
        lastTs = timestamp
        return sample(initial)
      }

      const current = readings[side]
      const alternative = readings[side === 'left' ? 'right' : 'left']
      if (timestamp - lastTs > 1000 || timestamp <= lastTs) alternativeSince = null
      lastTs = timestamp
      if (usable(current) || !usable(alternative)) {
        alternativeSince = null
        return sample(current)
      }

      alternativeSince ??= timestamp
      if (timestamp - alternativeSince < switchDelayMs) return sample(current)
      side = alternative.side
      alternativeSince = null
      return sample(alternative, true)
    }
  }
}
