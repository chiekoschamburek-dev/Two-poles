import test from 'node:test'
import assert from 'node:assert/strict'
import { compareRepetitions, scoreUpload } from './upload-score.mjs'
import { evaluateGate } from './gate.mjs'

const full = { startMs: 500, bottomMs: 1000, endMs: 1600 }
const half = { startMs: 2000, endMs: 2800, kind: 'descent-only' }
const falseRep = { startMs: 2100, bottomMs: 2400, endMs: 2700 }
const truth = { action: 'curl', reps: [full], partialRepetitions: [half], annotationStatus: 'provisional' }
const observation = {
  prepared: true,
  step: 'result',
  action: 'curl',
  actionConfident: true,
  trace: { action: 'curl', expected: { repCount: 1, reps: [full] } }
}

test('完整重复横跨半程时间边界时，匹配到完整标注的事件不重复记误判', () => {
  const matched = compareRepetitions([full], [full], [{ startMs: 900, endMs: 1100 }])
  assert.equal(matched.matches.length, 1)
  assert.equal(matched.partials[0].falseComplete, false)
})

test('次数碰巧一致时，仍能识别出把半程当成完整重复的错误', () => {
  const replaced = { ...observation, trace: { action: 'curl', expected: { repCount: 1, reps: [falseRep] } } }
  const scored = scoreUpload('curl', replaced, { truth })
  assert.equal(scored.count.exact, true)
  assert.equal(scored.gate.repetitions, false)
  assert.equal(scored.gate.partial, false)
  assert.equal(scored.repetitions.partials[0].falseComplete, true)
  assert.equal(evaluateGate([scored]).passed, false)
})

test('预检让用户选择时保留媒体通过，完整动作和半程没有合格的结果', () => {
  const unresolved = { prepared: true, step: 'view-pick', action: 'curl', actionConfident: true }
  const scored = scoreUpload('curl', unresolved, { truth })
  assert.equal(scored.gate.media, true)
  assert.equal(scored.gate.result, false)
  assert.equal(scored.count.measured, null)
  assert.equal(scored.repetitions, null)
  assert.equal(scored.gate.partial, false)
})

test('损坏文件按预期拒绝只验收媒体和拒绝状态', () => {
  const error = { prepared: false, step: 'error', action: null, actionConfident: false }
  const scored = scoreUpload('bad.webm', error, { prepared: false, expectedStep: 'error' })
  assert.deepEqual(scored.gate, { media: true, outcome: true })
  assert.equal(scored.count.exact, null)
  assert.equal(evaluateGate([scored]).passed, true)
})
