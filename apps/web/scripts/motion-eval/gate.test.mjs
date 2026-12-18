import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateGate } from './gate.mjs'

const pass = { clip: 'ok', hasTruth: true, gate: { action: true, view: true, count: true } }

test('全部命中才通过', () => {
  assert.equal(evaluateGate([pass]).passed, true)
})

test('单片执行失败不能通过', () => {
  const verdict = evaluateGate([pass, { clip: 'broken', error: 'decode failed' }])
  assert.equal(verdict.passed, false)
  assert.equal(verdict.errored[0].clip, 'broken')
})

test('缺少真值不能通过', () => {
  const verdict = evaluateGate([{ clip: 'no-truth', hasTruth: false, gate: { action: null, view: null, count: null } }])
  assert.equal(verdict.passed, false)
  assert.equal(verdict.invalid[0].clip, 'no-truth')
})

test('gate 维度为 null 或 false 都不能通过', () => {
  assert.equal(
    evaluateGate([{ clip: 'null', hasTruth: true, gate: { action: true, view: null, count: true } }]).passed,
    false
  )
  assert.equal(
    evaluateGate([{ clip: 'miss', hasTruth: true, gate: { action: true, view: false, count: true } }]).passed,
    false
  )
  assert.equal(evaluateGate([{ clip: 'no-gate', hasTruth: true }]).passed, false)
})
