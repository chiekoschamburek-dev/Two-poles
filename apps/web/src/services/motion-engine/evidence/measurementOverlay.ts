import type { measurementAt } from './measurementReplay'
import { pointInFrame, type PoseSide } from '@/composables/poseMath'
import { REP_MEASUREMENT_MIN_VISIBILITY } from '@/services/motionConfig'
import type { MotionFrame } from '@/services/motionAnalysis'

type MeasurementReading = NonNullable<ReturnType<typeof measurementAt>>
type Picture = { left: number; top: number; pictureWidth: number; pictureHeight: number }

const poseLinks = [
  ['shoulder', 'elbow'],
  ['elbow', 'wrist'],
  ['shoulder', 'hip'],
  ['hip', 'knee'],
  ['knee', 'ankle'],
  ['ankle', 'heel'],
  ['heel', 'toe']
] as const

export function drawPoseLandmarks(
  ctx: CanvasRenderingContext2D,
  points: MotionFrame['points'],
  { left, top, pictureWidth, pictureHeight }: Picture,
  colorBySide = false,
  onlySide?: PoseSide
) {
  ctx.lineWidth = 1.5
  for (const side of ['left', 'right'] as const) {
    if (onlySide && side !== onlySide) continue
    const color = colorBySide && side === 'right' ? '#e1bafc' : '#b6f4eb'
    ctx.strokeStyle = color
    ctx.fillStyle = color
    const visible = (name: keyof MotionFrame['points']) => {
      const point = points[name]?.[side]
      return point && point.visibility >= REP_MEASUREMENT_MIN_VISIBILITY && pointInFrame(point)
        ? { x: left + point.x * pictureWidth, y: top + point.y * pictureHeight }
        : null
    }
    for (const [from, to] of poseLinks) {
      const a = visible(from)
      const b = visible(to)
      if (!a || !b) continue
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      ctx.stroke()
    }
    for (const name of Object.keys(points) as (keyof MotionFrame['points'])[]) {
      const point = visible(name)
      if (!point) continue
      ctx.beginPath()
      ctx.arc(point.x, point.y, 2.4, 0, 2 * Math.PI)
      ctx.fill()
    }
  }
}

export function drawMeasurementOverlay(
  ctx: CanvasRenderingContext2D,
  reading: MeasurementReading,
  width: number,
  height: number,
  { left, top, pictureWidth, pictureHeight }: Picture,
  showAxis = false
) {
  const points = reading.points.map(point =>
    point ? { x: left + point.x * pictureWidth, y: top + point.y * pictureHeight } : null
  )
  const [a, b, c] = points

  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  if (showAxis && a && c) {
    ctx.beginPath()
    ctx.setLineDash([5, 4])
    ctx.strokeStyle = '#fff9ef'
    ctx.lineWidth = 2
    ctx.moveTo(a.x, a.y)
    ctx.lineTo(c.x, c.y)
    ctx.stroke()
    ctx.setLineDash([])
  }
  ctx.strokeStyle = '#ffbc73'
  ctx.fillStyle = '#ffbc73'
  ctx.lineWidth = 3
  for (const [from, to] of [
    [a, b],
    [b, c]
  ]) {
    if (!from || !to) continue
    ctx.beginPath()
    ctx.moveTo(from.x, from.y)
    ctx.lineTo(to.x, to.y)
    ctx.stroke()
  }
  for (const point of points) {
    if (!point) continue
    ctx.beginPath()
    ctx.arc(point.x, point.y, 4, 0, 2 * Math.PI)
    ctx.fill()
  }
  if (!a || !b || !c || reading.angle === null) return

  const start = Math.atan2(a.y - b.y, a.x - b.x)
  const end = Math.atan2(c.y - b.y, c.x - b.x)
  const sweep = Math.atan2(Math.sin(end - start), Math.cos(end - start))
  const radius = Math.min(22, Math.hypot(a.x - b.x, a.y - b.y) * 0.45, Math.hypot(c.x - b.x, c.y - b.y) * 0.45)
  ctx.beginPath()
  ctx.arc(b.x, b.y, radius, start, start + sweep, sweep < 0)
  ctx.strokeStyle = '#fff9ef'
  ctx.lineWidth = 2
  ctx.stroke()
  ctx.font = '700 15px system-ui'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = '#fff9ef'
  ctx.strokeStyle = '#25160c'
  ctx.lineWidth = 3
  const halfAngle = start + sweep / 2
  const textX = Math.max(22, Math.min(width - 22, b.x + Math.cos(halfAngle) * (radius + 25)))
  const textY = Math.max(12, Math.min(height - 12, b.y + Math.sin(halfAngle) * (radius + 19)))
  const label = reading.angle + '°'
  ctx.strokeText(label, textX, textY)
  ctx.fillText(label, textX, textY)
}
