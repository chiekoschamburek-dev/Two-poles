import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { planPrecheckSampling } from '@/services/motion-engine/pipeline/sampling'
import {
  evaluateAnalysis,
  evaluatePrecheck,
  motionTraceVersions,
  parseMotionTrace
} from '@/services/motion-engine/pipeline/trace'

const [file, ...flags] = process.argv.slice(2)
if (!file || flags.some(flag => flag !== '--compare') || flags.length > 1) {
  throw new Error('用法：npm run eval:trace -- <动作记录.json> [--compare]')
}
const path = resolve(process.env.INIT_CWD ?? process.cwd(), file)
if (statSync(path).size > 32 * 1024 * 1024) throw new Error('动作记录超过 32 MB')
const trace = parseMotionTrace(JSON.parse(readFileSync(path, 'utf8')))
const plan = planPrecheckSampling(trace.coarse.frames, trace.coarse.fps, trace.durationMs, trace.precheck.templateId)
const precheck = evaluatePrecheck(trace.precheck.sequence, trace.precheck.templateId).expected
const analysis =
  trace.analysis && evaluateAnalysis(trace.analysis.sequence, trace.analysis.action, trace.analysis.view).expected
const normalize = (value: unknown) => JSON.parse(JSON.stringify(value))
const matches = (actual: unknown, expected: unknown) => {
  try {
    assert.deepStrictEqual(normalize(actual), expected)
    return true
  } catch {
    return false
  }
}
const comparison = {
  sampling: matches(
    { fps: plan.fps, range: plan.range, sampling: trace.precheck.sampling && plan.sampling },
    normalize({
      fps: trace.precheck.sequence.fps,
      range: trace.precheck.sequence.range,
      sampling: trace.precheck.sampling
    })
  ),
  precheck: matches(precheck, trace.precheck.expected),
  analysis: trace.analysis ? matches(analysis, trace.analysis.expected) : null
}
const describe = (value: typeof trace.coarse) => ({
  fps: value.fps,
  range: value.range,
  frames: value.frames.length,
  cacheHits: value.sources.filter(source => source === 'cache').length
})
console.log(
  JSON.stringify(
    {
      recordedVersions: trace.versions,
      replayVersions: motionTraceVersions,
      sampling: {
        coarse: describe(trace.coarse),
        precheck: describe(trace.precheck.sequence),
        analysis: trace.analysis && describe(trace.analysis.sequence)
      },
      comparison,
      samplingDecision: plan.sampling,
      precheck,
      analysis
    },
    null,
    2
  )
)
if (flags.includes('--compare') && (!comparison.sampling || !comparison.precheck || comparison.analysis === false))
  process.exitCode = 1
