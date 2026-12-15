import { readFileSync } from 'node:fs'
import { analyzeMotion, measureJointAngle } from '@/services/motionAnalysis'
import type { MotionFrame } from '@/services/motionAnalysis'
import { createRepMachine } from '@/composables/repMachine'
import { templateFor, repRuleForTemplate } from '@/services/motionTemplates'
import { validateRepIntervalsDebug } from './src/services/motionAnalysis'

const fixture = JSON.parse(readFileSync('scripts/motion-eval/fixtures/deadlift-demo.series.json', 'utf8'))
const point = (landmarks: { x: number; y: number; v: number }[], index: number) => {
  const raw = landmarks[index]
  return raw ? { x: raw.x, y: raw.y, visibility: raw.v } : null
}
const aspect = fixture.aspect
const frames: MotionFrame[] = fixture.frames.map((row: any) => {
  const landmarks = row.landmarks
  const pair = (left: number, right: number) => ({ left: point(landmarks, left), right: point(landmarks, right) })
  return {
    timeMs: row.timeMs,
    visibility: row.visibility,
    aspect,
    points: {
      shoulder: pair(11, 12),
      elbow: pair(13, 14),
      wrist: pair(15, 16),
      hip: pair(23, 24),
      knee: pair(25, 26),
      ankle: pair(27, 28),
      heel: pair(29, 30),
      toe: pair(31, 32)
    }
  }
})
const template = templateFor('deadlift')
const rule = repRuleForTemplate(template)!
const machine = createRepMachine({ ...rule, armOnFirstSample: true })
const intervals: any[] = []
for (const f of frames) {
  const s = measureJointAngle(f, 'hip')
  const snap = machine.feed(s.angle, s.visibility, f.timeMs)
  if (snap.counted && snap.lastRep) intervals.push(snap.lastRep)
}
console.log('fixed intervals', JSON.stringify(intervals))
try {
  const debug = (validateRepIntervalsDebug as any)(frames, template, intervals, false)
  console.log('validate debug', JSON.stringify(debug, null, 1))
} catch (e) {
  console.log('no debug export', String(e))
}
const res = analyzeMotion({ action: 'deadlift', view: 'oblique', fps: fixture.fps, frames })
console.log('repCount', res.repCount, 'partials', JSON.stringify(res.partialRepetitions))
console.log('analyzedRange', JSON.stringify(res.analyzedRange))
console.log('evidence event', JSON.stringify(res.evidence?.action), JSON.stringify(res.evidence?.event))
