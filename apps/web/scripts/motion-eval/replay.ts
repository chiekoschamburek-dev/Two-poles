// 用已 dump 的真实视频帧重跑引擎：换阈值/换策略后不必重推理。
// M0 起：读 truth/*.json，逐片报告动作/视角/计数/步态，可选 --gate 做回归门禁。
//
// 用法：
//   npm run eval:replay
//   npm run eval:replay -- --clip sit-to-stand
//   npm run eval:replay -- --oracle
//   npm run eval:replay -- --gate
//   npm run eval:replay -- --features            # 导出 M1 共享特征/质量/活跃区间（真实素材可复查）
//   npm run eval:replay -- --phases              # 对照初标评估逐次阶段和半程
//   npm run eval:replay -- --freeze scripts/motion-eval/baseline/v1-frozen.json
import { readdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { analyzeMotion, analyzeRep, classifyTemplate, type MotionFrame } from '@/services/motionAnalysis'
import { buildMotionFeatureSeries, detectActiveWindows, planAnalysisWindow } from '@/services/motion-engine'
import { estimateView, viewToAnalysisView } from '@/services/motion-engine/view/estimate'
import { recognizeAction } from '@/services/motion-engine/recognition/actions'
import type { AnalysisAction, AnalysisView, SquatRepPhases } from '@/types/domain'

// esbuild 把产物放到 apps/web 根，import.meta.url 会失真；npm 脚本的 cwd 就是 apps/web 根
const BASELINE = resolve(process.cwd(), 'scripts/motion-eval/baseline')
/** replay 优先读冻结夹具；fixtures/manifest.json 记录 sha256，gate 会校验没有被篡改 */
const FIXTURES = resolve(process.cwd(), 'scripts/motion-eval/fixtures')
const FIXTURE_MANIFEST = resolve(FIXTURES, 'manifest.json')
const TRUTH_DIR = resolve(process.cwd(), 'scripts/motion-eval/truth')
const args = process.argv.slice(2)
const flag = (name: string, fallback: string) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}
const has = (name: string) => args.includes(`--${name}`)
const onlyClip = flag('clip', '')
const actionOverride = flag('action', '')
const viewOverride = flag('view', '')
const oracle = has('oracle')
const gate = has('gate')
const jsonOut = has('json')
const featuresOut = has('features')
const phasesOut = has('phases')
const freezePath = flag('freeze', '')

type TruthView = 'side' | 'front' | 'oblique'

interface TruthRep {
  startMs: number
  bottomMs: number
  endMs: number
}

interface TruthPartial {
  startMs: number
  endMs: number
  kind: string
  note?: string
}

interface Truth {
  schemaVersion?: number
  clip: string
  annotationStatus?: 'pending' | 'provisional' | 'reviewed'
  annotator?: string | null
  reviewedBy?: string | null
  /** 画面宽高比：V2 视角估计要把归一化坐标还原成像素比例 */
  aspect?: number
  action?: string | null
  movementFamily?: 'strength' | 'locomotion' | 'isometric' | 'other' | null
  view?: TruthView | null
  viewNote?: string
  reps?: TruthRep[]
  partialRepetitions?: TruthPartial[]
  gaitCycles?: number | null
  /** 步态周期的人工标注容差：2D 姿态下 ±1–2 个周期属于标注不确定范围；重复次数不允许容差 */
  gaitCyclesTolerance?: number
  gaitSubtype?: 'run' | 'walk' | null
  issues?: unknown[]
  angleKeys?: unknown[]
  notes?: string
}

interface ModeResult {
  action: string
  analysisAction: AnalysisAction
  view: TruthView | null
  analysisView: AnalysisView
  repCount: number | null
  gaitCycles: number | null
  findings: number
  /** 计数明细：自适应分段出来的每次重复起止与主信号参数 */
  intervals?: { startMs: number; endMs: number }[]
  phases?: { legacy: TruthRep; measured: SquatRepPhases; timingObservable: boolean }[]
  partials?: { startMs: number; endMs: number; kind: string }[]
  segmentation?: { signal: string; neutral: number; bottom: number; amplitude: number; noise: number }
}

/** series.json 里只存了角度、可见度与 33 个 landmarks；重建 MotionFrame 需要坐标。 */
function framesFromSeries(
  series: { frames: Record<string, unknown>[]; aspect?: number | null },
  aspectOverride?: number
): MotionFrame[] {
  const point = (landmarks: { x: number; y: number; v: number }[], index: number) => {
    const raw = landmarks[index]
    return raw ? { x: raw.x, y: raw.y, visibility: raw.v } : null
  }
  const aspect =
    typeof aspectOverride === 'number' ? aspectOverride : typeof series.aspect === 'number' ? series.aspect : undefined
  return series.frames.map(row => {
    const landmarks = row.landmarks as { x: number; y: number; v: number }[]
    const pair = (left: number, right: number) => ({ left: point(landmarks, left), right: point(landmarks, right) })
    return {
      timeMs: row.timeMs as number,
      ...(typeof aspect === 'number' && Number.isFinite(aspect) && aspect > 0 ? { aspect } : {}),
      visibility: row.visibility as number,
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
}

function loadTruth(): Map<string, Truth> {
  if (!existsSync(TRUTH_DIR)) return new Map()
  return new Map(
    readdirSync(TRUTH_DIR)
      .filter(file => file.endsWith('.json'))
      .map(file => [file.replace(/\.json$/, ''), JSON.parse(readFileSync(resolve(TRUTH_DIR, file), 'utf8')) as Truth])
  )
}

/** M4 起 sit-to-stand / walk 都有正式模板，不再借用 squat / running 代跑 */
function analysisActionFor(action: string | null | undefined, fallback: AnalysisAction): AnalysisAction {
  if (!action) return fallback
  if (action === 'sit_to_stand') return 'sit-to-stand'
  if (action === 'run') return 'running'
  return action
}

function safeView(view: TruthView | null | undefined, fallback: AnalysisView = 'side'): AnalysisView {
  if (view === 'side' || view === 'front') return view
  return fallback
}

function canonicalAction(value: string | null | undefined): string | null {
  if (!value) return null
  if (value === 'sit_to_stand') return 'sit-to-stand'
  if (value === 'run') return 'running'
  return value
}

function runMode(frames: MotionFrame[], fps: number, action: string, view: TruthView | null): ModeResult {
  const analysisAction = analysisActionFor(action, action)
  const analysisView = safeView(view)
  const result = analyzeMotion({ action: analysisAction, view: analysisView, fps, frames })
  return {
    action,
    analysisAction,
    view,
    analysisView,
    repCount: result.repCount,
    // 必须读管道实际产出的步态周期：如果自动分类成 curl，这里就是 null，
    // 不能另外调 analyzeGait 把「管道根本没跑步态」掩盖成通过。
    gaitCycles: result.gaitCycles,
    findings: result.findings.length,
    intervals: (result.reps ?? []).map(rep => ({
      startMs: Math.round(rep.startMs),
      endMs: Math.round(rep.endMs)
    })),
    ...((phasesOut || jsonOut) && analysisAction === 'squat'
      ? {
          phases: (result.reps ?? []).flatMap(rep => {
            if (!rep.phases) return []
            const { startMs, bottomMs, endMs } = analyzeRep(frames, rep, rep.index, fps, analysisAction)
            return [
              {
                legacy: { startMs, bottomMs, endMs },
                measured: rep.phases,
                timingObservable: rep.quality?.timingObservable === true
              }
            ]
          })
        }
      : {}),
    partials: (result.partialRepetitions ?? []).map(partial => ({
      startMs: Math.round(partial.startMs),
      endMs: Math.round(partial.endMs),
      kind: partial.kind
    })),
    ...(result.segmentation ? { segmentation: result.segmentation } : {})
  }
}

function matchIntervals<T extends { startMs: number; endMs: number }>(
  references: readonly T[],
  candidates: readonly T[],
  compatible: (reference: T, candidate: T) => boolean = () => true
) {
  const used = new Set<number>()
  return references.flatMap((reference, referenceIndex) => {
    let best = -1
    let bestOverlap = 0.3
    for (const [i, candidate] of candidates.entries()) {
      if (used.has(i) || !compatible(reference, candidate)) continue
      const intersection = Math.min(reference.endMs, candidate.endMs) - Math.max(reference.startMs, candidate.startMs)
      const union = Math.max(reference.endMs, candidate.endMs) - Math.min(reference.startMs, candidate.startMs)
      if (union > 0 && intersection / union > bestOverlap) {
        best = i
        bestOverlap = intersection / union
      }
    }
    if (best < 0) return []
    used.add(best)
    return [{ referenceIndex, candidateIndex: best }]
  })
}

function phaseAgreement(reference: readonly TruthRep[], phases: NonNullable<ModeResult['phases']>) {
  const matched = matchIntervals(
    reference,
    phases.map(rep => rep.legacy)
  )
  const summarize = (errors: number[]) => {
    if (!errors.length) return null
    const round = (value: number) => Math.round(value * 10) / 10
    const abs = errors.map(Math.abs).sort((a, b) => a - b)
    return {
      n: errors.length,
      maeMs: round(abs.reduce((sum, error) => sum + error, 0) / errors.length),
      p90Ms: round(abs[Math.ceil(abs.length * 0.9) - 1]),
      biasMs: round(errors.reduce((sum, error) => sum + error, 0) / errors.length)
    }
  }
  const report = (key: keyof TruthRep) => {
    const pairs = matched.flatMap(({ referenceIndex, candidateIndex }) => {
      const actual = phases[candidateIndex].measured[key]
      if (actual === null) return []
      const expected = reference[referenceIndex][key]
      return [{ legacy: phases[candidateIndex].legacy[key] - expected, measured: actual - expected }]
    })
    return { legacy: summarize(pairs.map(pair => pair.legacy)), measured: summarize(pairs.map(pair => pair.measured)) }
  }
  return {
    reference: reference.length,
    detected: phases.length,
    matched: matched.length,
    timingObservable: phases.filter(rep => rep.timingObservable).length,
    start: report('startMs'),
    bottom: report('bottomMs'),
    end: report('endMs')
  }
}

function pct(value: number | null): string {
  return value === null ? '—' : String(value)
}

function mark(value: boolean | null): string {
  return value === null ? '?' : value ? '✓' : '✗'
}

const truth = loadTruth()
const fixtureSource = existsSync(FIXTURES) && existsSync(FIXTURE_MANIFEST) ? FIXTURES : BASELINE
if (!existsSync(fixtureSource)) {
  console.error('还没有评测夹具：先跑 npm run eval:motion -- --recapture && npm run eval:fixtures')
  process.exitCode = 1
} else {
  const files = readdirSync(fixtureSource).filter(
    file => file.endsWith('.series.json') && (!onlyClip || file.startsWith(onlyClip))
  )
  // 真值覆盖：有真值但没夹具的片（素材只在本地、未冻结）必须显式报出来，
  // 否则门禁只跑有夹具的几条，覆盖缺口在日志里看不出来。
  const uncovered = [...truth.keys()].filter(clip => !files.includes(`${clip}.series.json`))
  if (uncovered.length && !jsonOut) {
    console.warn(`未覆盖真值 ${uncovered.length} 条（缺夹具，不计入门禁）：${uncovered.join(', ')}`)
  }
  // 0 条序列时 failures 恒为 0，门禁会退化成"空跑即通过"；所以必须显式失败，
  // 否则干净签出（序列不入库）的 CI 永远是绿灯，等于没验。
  if (!files.length) {
    console.error(
      `没有可 replay 的序列（${fixtureSource}）：先跑 npm run eval:motion -- --recapture && npm run eval:fixtures`
    )
    if (gate) process.exitCode = 1
  }
  if (fixtureSource === FIXTURES) {
    const manifest = JSON.parse(readFileSync(FIXTURE_MANIFEST, 'utf8')) as { clips: { file: string; sha256: string }[] }
    const expected = new Map(manifest.clips.map(entry => [entry.file, entry.sha256]))
    const tampered = files.filter(file => {
      const want = expected.get(file)
      if (!want) return true
      return (
        createHash('sha256')
          .update(readFileSync(resolve(FIXTURES, file)))
          .digest('hex') !== want
      )
    })
    // 只核对"存在的文件是否被改"不够：少几条夹具同样会让门禁变松，必须按 manifest 对齐
    const missing = [...expected.keys()].filter(
      file => !files.includes(file) && (!onlyClip || file.startsWith(onlyClip))
    )
    if (missing.length) {
      console.error(`manifest 记着但夹具缺失（${missing.join(', ')}）：需在有素材的机器上重新 freeze`)
      if (gate) process.exitCode = 1
    }
    if (tampered.length) {
      console.error(
        `夹具与 manifest 不一致（${tampered.join(', ')}）：评测数据被改过。若是有意刷新，重跑 npm run eval:fixtures`
      )
      if (gate) process.exitCode = 1
    }
    if (!jsonOut && files.length) console.log(`夹具：scripts/motion-eval/fixtures（${files.length} 条，sha256 已校验）`)
  } else if (!jsonOut) {
    console.log('夹具：baseline/（未冻结；建议 npm run eval:fixtures 冻结成不可变夹具）')
  }
  const rows: Record<string, unknown>[] = []
  let failures = 0

  console.log(
    'clip'.padEnd(18) +
      'action T/A'.padEnd(22) +
      'view T/A'.padEnd(18) +
      'reps T/E'.padEnd(11) +
      'gait T/E'.padEnd(11) +
      'part T/E'.padEnd(9) +
      'result'
  )
  console.log('-'.repeat(100))

  for (const file of files) {
    // 必须读 fixtureSource：之前固定读 BASELINE，导致 sha256 校验的是 fixtures/、分析的却是 baseline/，
    // 防篡改形同虚设；干净签出（baseline/ 无序列）时还会直接 ENOENT 崩掉。
    const series = JSON.parse(readFileSync(resolve(fixtureSource, file), 'utf8')) as {
      clip: string
      fps: number
      aspect?: number | null
      view?: TruthView | null
      action?: string
      frames: Record<string, unknown>[]
    }
    const clipTruth = truth.get(series.clip) ?? null
    const aspect = (typeof series.aspect === 'number' ? series.aspect : clipTruth?.aspect) ?? undefined
    const frames = framesFromSeries(series, aspect)
    const fps = series.fps

    // M3：多证据视角估计（宽高比校正 + 直立帧 + 远侧可见度差）
    const viewEstimate = estimateView(frames, fps, { aspect })
    const autoView = (viewToAnalysisView(viewEstimate.category) ?? series.view ?? null) as TruthView | null
    const autoClass = classifyTemplate(frames, fps)
    const autoAction = actionOverride || autoClass.action
    const chosenView = (viewOverride || autoView) as TruthView | null

    // M1：共享特征与活跃区间；--features 时导出，供人工复查真实素材的特征口径
    const featureSeries = featuresOut || jsonOut ? buildMotionFeatureSeries(frames, fps) : null
    const activeResult = featuresOut || jsonOut ? detectActiveWindows(frames, fps) : null
    // M2：模拟预检的两阶段规划——降采样到约 5fps 粗扫，再规划精扫区间
    const durationMs = frames.length ? frames[frames.length - 1].timeMs : 0
    const stride = Math.max(1, Math.round(fps / 5))
    const coarseFrames = frames
      .filter((_, index) => index % stride === 0)
      .map(frame => ({ ...frame, timeMs: Math.round(frame.timeMs) }))
    const plan = planAnalysisWindow(coarseFrames, 5, durationMs)
    const truthRepWindows = (clipTruth?.reps ?? []).map(rep => ({ startMs: rep.startMs, endMs: rep.endMs }))
    const rangeCoversTruth =
      truthRepWindows.length === 0
        ? null
        : truthRepWindows.every(
            window => window.startMs >= plan.range.startMs - 50 && window.endMs <= plan.range.endMs + 50
          )

    const auto = runMode(frames, fps, autoAction, chosenView)
    const truthActionAnalysis = clipTruth?.action ? runMode(frames, fps, clipTruth.action, chosenView) : null
    const truthFullAnalysis = clipTruth?.action
      ? runMode(frames, fps, clipTruth.action, clipTruth.view ?? chosenView)
      : null

    const truthAction = canonicalAction(clipTruth?.action)
    const truthView = clipTruth?.view ?? null
    const actionMatch = truthAction === null ? null : truthAction === canonicalAction(autoAction)
    const viewMatch = truthView === null ? null : truthView === autoView

    const truthReps = clipTruth?.reps?.length ?? null
    const truthGait = clipTruth?.gaitCycles ?? null
    const countKind = truthGait !== null ? 'gait' : 'reps'
    const countMeasured = countKind === 'gait' ? auto.gaitCycles : auto.repCount
    const countTruth = countKind === 'gait' ? truthGait : truthReps
    const countTolerance = countKind === 'gait' ? (clipTruth?.gaitCyclesTolerance ?? 0) : 0
    const countMatch =
      countTruth === null
        ? null
        : countKind === 'gait'
          ? Math.abs((countMeasured ?? -Infinity) - countTruth) <= countTolerance
          : countTruth === countMeasured
    const partialTruth = clipTruth?.partialRepetitions
    const partialDetected = auto.partials ?? []
    const partialAgreement = partialTruth
      ? {
          reference: partialTruth.length,
          detected: partialDetected.length,
          matched: matchIntervals(partialTruth, partialDetected, (a, b) => a.kind === b.kind).length
        }
      : null
    const timing = auto.phases && clipTruth?.reps ? phaseAgreement(clipTruth.reps, auto.phases) : null

    const resultLabel =
      [
        actionMatch === false ? 'action' : '',
        viewMatch === false ? 'view' : '',
        countMatch === false ? 'count' : '',
        rangeCoversTruth === false ? 'range' : ''
      ]
        .filter(Boolean)
        .join('+') || 'ok'
    if (actionMatch === false || viewMatch === false || countMatch === false || rangeCoversTruth === false) failures++

    console.log(
      series.clip.padEnd(18) +
        `${truthAction ?? '—'}/${autoAction}${autoClass.confident ? '' : '?'}`.padEnd(22) +
        `${truthView ?? '—'}/${autoView ?? '—'}`.padEnd(18) +
        `${truthReps ?? '—'}/${countKind === 'reps' ? pct(countMeasured) : '—'}`.padEnd(11) +
        `${truthGait ?? '—'}${countKind === 'gait' && countTolerance ? '±' + countTolerance : ''}/${countKind === 'gait' ? pct(countMeasured) : '—'}`.padEnd(
          11
        ) +
        `${pct(partialAgreement?.reference ?? null)}/${partialDetected.length}`.padEnd(9) +
        `${resultLabel} ${mark(actionMatch)}${mark(viewMatch)}${mark(countMatch)}`
    )
    if (phasesOut && timing) console.log('  阶段对照 ' + JSON.stringify(timing))
    if (phasesOut && partialAgreement && (partialAgreement.reference || partialAgreement.detected)) {
      console.log('  半程对照 ' + JSON.stringify(partialAgreement))
    }

    if (oracle && clipTruth?.action) {
      console.log(
        '  oracle: auto=' +
          JSON.stringify(auto) +
          ' truthAction=' +
          JSON.stringify(truthActionAnalysis) +
          ' truthFull=' +
          JSON.stringify(truthFullAnalysis)
      )
    }

    if (featuresOut && featureSeries && activeResult) {
      const numbers = (values: (number | null)[]) => values.filter((value): value is number => value !== null)
      const knee = numbers(featureSeries.frames.map(frame => frame.kneeAngle))
      const hipHeight = numbers(featureSeries.frames.map(frame => frame.hipHeightNorm))
      const wrist = numbers(featureSeries.frames.map(frame => frame.wristBelowKnee))
      const round = (value: number) => Math.round(value)
      console.log(
        '  recognition ' +
          series.clip +
          ` family=${autoClass.signals.family ?? '—'} margin=${autoClass.signals.margin ?? '—'}` +
          ` reasons=${JSON.stringify(autoClass.signals.reasons ?? [])}`
      )
      if (process.env.DEBUG_RECOG) {
        const debug = recognizeAction(frames, fps)
        console.log(
          '  recognition-debug ' +
            JSON.stringify({
              action: debug.action,
              confident: debug.confident,
              candidates: debug.candidates,
              features: {
                kneeSync: debug.features.kneeSync,
                kneeRange: debug.features.kneeRange,
                hipRange: debug.features.hipRange,
                kneeBottom: debug.features.kneeBottom,
                trunkBottom: debug.features.trunkBottom,
                hipDrop: debug.features.hipDrop,
                wristBelowKneeMax: debug.features.wristBelowKneeMax,
                startKnee: debug.features.startKnee,
                endKnee: debug.features.endKnee,
                startHipHeight: debug.features.startHipHeight,
                endHipHeight: debug.features.endHipHeight,
                seatedEnd: debug.features.seatedEnd,
                oneWayTrip: debug.features.oneWayTrip,
                bottomPlateauMs: debug.features.bottomPlateauMs,
                cycleCount: debug.features.cycleCount,
                hipKneeRomRatio: debug.features.hipKneeRomRatio
              }
            })
        )
      }
      console.log(
        '  features ' +
          series.clip +
          ` usable=${Math.round(featureSeries.quality.usableRatio * 100)}%` +
          ` meanRel=${featureSeries.quality.meanReliability}` +
          ` gaps=${featureSeries.quality.gaps.length}` +
          ` active=${JSON.stringify(activeResult.windows.map(window => [round(window.startMs), round(window.endMs)]))}` +
          ` plan=${plan.fallback ?? 'active'} [${round(plan.range.startMs)},${round(plan.range.endMs)}]` +
          ` knee=${round(Math.min(...knee))}~${round(Math.max(...knee))}` +
          ` hipHeight=${hipHeight.length ? `${Math.min(...hipHeight).toFixed(2)}~${Math.max(...hipHeight).toFixed(2)}` : '—'}` +
          ` wristBelowKnee=${wrist.length ? `${Math.min(...wrist).toFixed(2)}~${Math.max(...wrist).toFixed(2)}` : '—'}`
      )
      if (auto.segmentation || auto.intervals?.length || auto.partials?.length) {
        console.log(
          '  segmentation ' +
            series.clip +
            ` signal=${auto.segmentation?.signal ?? '—'}` +
            ` neutral=${auto.segmentation?.neutral ?? '—'} bottom=${auto.segmentation?.bottom ?? '—'}` +
            ` amplitude=${auto.segmentation?.amplitude ?? '—'} noise=${auto.segmentation?.noise ?? '—'}` +
            ` intervals=${JSON.stringify(auto.intervals ?? [])}` +
            ` partials=${JSON.stringify(auto.partials ?? [])}`
        )
      }
    }

    rows.push({
      clip: series.clip,
      annotationStatus: clipTruth?.annotationStatus ?? 'pending',
      hasTruth: Boolean(clipTruth),
      truth: {
        action: truthAction,
        movementFamily: clipTruth?.movementFamily ?? null,
        view: truthView,
        viewNote: clipTruth?.viewNote ?? null,
        repCount: truthReps,
        gaitCycles: truthGait,
        gaitSubtype: clipTruth?.gaitSubtype ?? null,
        partialRepetitions: clipTruth?.partialRepetitions ?? [],
        notes: clipTruth?.notes ?? null
      },
      auto: {
        action: autoAction,
        actionConfident: autoClass.confident,
        view: autoView,
        viewConfidence: viewEstimate.reliability,
        viewEstimate: {
          category: viewEstimate.category,
          yawDeg: viewEstimate.yawDeg,
          reliability: viewEstimate.reliability,
          temporalStability: viewEstimate.temporalStability,
          evidence: viewEstimate.evidence,
          observability: viewEstimate.observability
        },
        mode: auto
      },
      match: { action: actionMatch, view: viewMatch, count: countMatch, range: rangeCoversTruth },
      ...(timing ? { phaseAgreement: timing } : {}),
      partialAgreement,
      plan: {
        range: plan.range,
        windows: plan.windows,
        coverage: Math.round(plan.coverage * 1000) / 1000,
        fallback: plan.fallback,
        threshold: plan.threshold,
        coversTruthReps: rangeCoversTruth
      },
      features:
        featureSeries && activeResult
          ? {
              version: featureSeries.version,
              quality: featureSeries.quality,
              activeWindows: activeResult.windows,
              activeThreshold: activeResult.threshold,
              scale: featureSeries.scale
            }
          : null,
      oracle:
        oracle && truthActionAnalysis && truthFullAnalysis
          ? { truthAction: truthActionAnalysis, truthFull: truthFullAnalysis }
          : null,
      seriesFps: fps
    })
  }

  if (!jsonOut) {
    console.log('\n注：T=真值（truth/*.json），E=当前引擎实测；reps 只数完整重复，partial 含半程/遮挡。')
    console.log('     action 列的 ? = 自动识别不自信；count 用管道实际产出，自动分成 curl 时步态周期为 —。')
    console.log('     action/view/count/range 任一 ✗ 时，--gate 会以非零退出码结束。')
  }

  const report = {
    generatedAt: new Date().toISOString(),
    engine: 'v2',
    caveats: [
      'truth 为 provisional：关键帧初标，尚未由用户逐条复核',
      '夹具是 scripts/motion-eval/fixtures/ 下冻结的逐帧序列（sha256 记录在 manifest.json），replay 只读；刷新夹具必须显式 npm run eval:fixtures',
      '库存素材机位/人物任意，只能逐片报告，不能聚合成单一准确率',
      'reps 只含完整重复；partialRepetitions 单独记录，不参与计数',
      '步态周期允许真值标注容差（gaitCyclesTolerance=±1–2，2D 姿态步态事件本身有标注不确定度）；重复次数仍要求精确',
      '动作/视角/计数与冻结真值逐片对比；fail 的片子必须逐条修，不能只用放宽阈值换通过'
    ],
    coverage: {
      fixtures: files.length,
      truthClips: truth.size,
      uncovered
    },
    rows
  }

  if (jsonOut) console.log(JSON.stringify(report, null, 2))
  if (freezePath) {
    writeFileSync(resolve(process.cwd(), freezePath), JSON.stringify(report, null, 2))
    console.log(`\n已冻结报告：${resolve(process.cwd(), freezePath)}`)
  }
  if (gate && failures > 0) {
    console.error(`\n门禁失败：${failures} 条素材存在 action/view/count/range 不匹配`)
    process.exitCode = 1
  }
}
