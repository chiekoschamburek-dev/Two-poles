<template>
  <BaseCard class="analysis-process">
    <div class="process-header">
      <h2>动作分析过程</h2>
      <div class="process-actions">
        <BaseButton v-if="expanded && inspected" size="sm" variant="ghost" @click="follow">{{
          activeStage ? '跟随分析' : '最新取帧'
        }}</BaseButton>
        <BaseButton
          size="sm"
          variant="ghost"
          :aria-expanded="expanded"
          :aria-controls="contentId"
          @click="expanded = !expanded"
        >
          {{ expanded ? '收起过程' : '展开过程' }}
        </BaseButton>
      </div>
    </div>
    <p class="process-status" role="status">{{ activeStage ? '正在' + titles[activeStage.id] : '' }}</p>
    <div :id="contentId" :hidden="!expanded">
      <div v-if="expanded" class="process-layout">
        <ol class="process-stages" aria-label="分析步骤">
          <li
            v-for="stage in stages"
            :key="stage.id"
            :data-stage="stage.id"
            :data-status="stage.status"
            :aria-current="stage.status === 'active' ? 'step' : undefined"
          >
            <span class="stage-mark" aria-hidden="true">{{ stage.status === 'done' ? '✓' : '•' }}</span>
            <div class="stage-body">
              <button
                v-if="canInspect(stage.id)"
                type="button"
                class="stage-link"
                :aria-pressed="inspected === stage.id"
                @click="inspect(stage.id)"
              >
                {{ titles[stage.id] }}
              </button>
              <strong v-else>{{ titles[stage.id] }}</strong>
              <span v-if="stage.status === 'stopped'" class="stage-state">已中止</span>
              <div v-if="stage.scan" class="stage-detail">
                {{ seconds(stage.scan.pass.range.startMs, 1) }}–{{ seconds(stage.scan.pass.range.endMs, 1) }} 秒 ·
                {{ stage.scan.pass.fps }} 帧/秒 <br />已处理 {{ stage.scan.done }}/{{ stage.scan.total }} 帧<span
                  v-if="stage.scan.reused"
                  >，复用 {{ stage.scan.reused }} 帧</span
                >
                <br v-if="stage.scan.rejected" /><span v-if="stage.scan.rejected"
                  >{{ stage.scan.rejected }} 帧有异常点被剔除</span
                >
                <progress
                  v-if="stage.status === 'active'"
                  :value="stage.scan.done"
                  :max="Math.max(1, stage.scan.total)"
                  :aria-label="titles[stage.id] + '进度'"
                />
              </div>
              <div v-if="stage.detail" class="stage-detail">{{ stage.detail }}</div>
              <p v-if="stage.id === 'report' && report" class="stage-detail">
                人体关键点足够清楚的画面占 {{ Math.round(report.usableRatio * 100) }}%。整理出
                {{ report.metricCount }} 项测量、{{ report.findingCount }} 项观察<span v-if="report.skippedCount"
                  >，{{ report.skippedCount }} 项因条件不足跳过</span
                >。
              </p>
            </div>
          </li>
        </ol>

        <div v-if="sample" class="process-evidence">
          <p class="current-sample">
            {{ titles[sample.id] }} · 第 {{ seconds(sample.timeMs) }} 秒<span v-if="sample.reused">
              · 复用已有关键点</span
            >
          </p>
          <p v-if="fixedSide" class="stage-detail">
            侧拍一侧持续缺少清楚的关键点，已固定测量{{ fixedSide === 'left' ? '左' : '右' }}侧。
          </p>
          <div class="process-images" :data-time-ms="sample.timeMs">
            <figure>
              <div class="frame-picture"><img :src="sample.src" alt="从用户视频抽取的画面" /></div>
              <figcaption>原始取帧</figcaption>
            </figure>
            <figure>
              <div class="frame-picture">
                <img ref="picture" :src="sample.src" alt="同一帧的人体关键点与测量连线" @load="draw" />
                <canvas ref="canvas" class="process-overlay" aria-hidden="true" />
              </div>
              <figcaption>人体关键点与三点连线</figcaption>
            </figure>
          </div>
          <p v-if="sample.frame && reading?.angle != null" class="process-reading">
            <strong>{{ side }}{{ angleName }} {{ reading.angle }}°</strong>
            <span>{{ reading.joints.map(joint => REPLAY_POINT_LABELS[joint]).join(' → ') }}</span>
          </p>
          <p v-else-if="sample.frame && checkingGaitSide" class="process-reading stage-detail">
            正在核对一侧关节是否持续可见。
          </p>
          <p v-else-if="sample.frame && fixedSide" class="process-reading stage-detail">
            {{ side
            }}{{ reading?.missing.map(joint => REPLAY_POINT_LABELS[joint]).join('、') || '关节' }}看不清，本帧角度留空。
          </p>
          <p v-else-if="sample.frame && !sample.frame.poseOutlier" class="process-reading stage-detail">
            这帧的测量点不够清楚，暂未取得角度。
          </p>
          <p v-else-if="!sample.frame" class="process-reading stage-detail">
            {{ sampleStopped ? '已取帧，人体关键点识别未完成。' : '已取帧，正在识别人体关键点。' }}
          </p>
          <p v-if="sample.frame?.poseOutlier" class="stage-detail">
            已剔除位置异常的关键点<span v-if="reading?.angle == null">，这帧角度留空</span>。
          </p>
          <div v-if="filmstrip.length > 1" class="process-filmstrip" role="group" aria-label="本阶段的代表帧">
            <button
              v-for="shot in filmstrip"
              :key="shot.timeMs"
              type="button"
              :aria-pressed="shot === sample"
              :aria-label="'查看第 ' + seconds(shot.timeMs) + ' 秒的分析数据'"
              @click="selectShot(shot)"
            >
              <img :src="shot.src" alt="" />
              <span>{{ seconds(shot.timeMs) }} 秒</span>
            </button>
          </div>
          <BaseButton
            v-if="canReview && sample.frame && measurement"
            class="process-review"
            size="sm"
            variant="ghost"
            @click="emit('review', sample.id, sample.timeMs, measurement)"
            >核对前后帧</BaseButton
          >
        </div>
        <p v-else-if="activeStage?.scan" class="stage-detail">等待本轮的第一张取样画面。</p>
      </div>

      <div v-if="expanded && segments" class="process-segments">
        <template v-if="segments.repCount !== null">
          <h3>将连续画面分成 {{ segments.repCount }} 次完整动作</h3>
          <p v-if="segments.partialRepetitions?.length" class="stage-detail">
            另识别到 {{ segments.partialRepetitions.length }} 段不完整动作，完整次数只统计往返完成的动作。
          </p>
          <ol v-if="segments.reps?.length" class="segment-list" aria-label="完整动作的时间区间">
            <li v-for="rep in segments.reps" :key="rep.index">
              <strong>第 {{ rep.index }} 次</strong>
              <span
                >{{ seconds(rep.phases?.startMs ?? rep.startMs) }}–{{
                  seconds(rep.phases?.endMs ?? rep.endMs)
                }}
                秒</span
              >
              <span
                v-if="rep.phases?.bottomMs != null || (!rep.phases && rep.bottomPrimaryAngle != null)"
                class="stage-detail"
              >
                {{ repetitionComparisonPhases(action)[1].label }} {{ seconds(rep.phases?.bottomMs ?? rep.bottomMs) }} 秒
              </span>
            </li>
          </ol>
          <p v-if="segments.repValidation?.dropped.length" class="stage-detail">
            校验时排除 {{ segments.repValidation.dropped.length }} 个候选区间。{{ rejectedReasons }}
          </p>
        </template>
        <template v-else-if="segments.gaitReplay">
          <h3 v-if="segments.gaitReplay.singleSide">
            按{{ segments.gaitReplay.singleSide.side === 'left' ? '左' : '右' }}脚连续摆动高点划分步态周期
          </h3>
          <h3 v-else>
            {{
              segments.gaitReplay.method === 'periodicity'
                ? '根据双腿交替节奏估计步态周期'
                : `定位到 ${segments.gaitReplay.strikes.length} 个落地时刻`
            }}
          </h3>
          <p v-if="segments.gaitCycles !== null" class="stage-detail">共 {{ segments.gaitCycles }} 个步态周期。</p>
          <p v-if="gaitIntervals?.length" class="stage-detail">以下同脚周期可用于比较画面。</p>
          <ol v-if="gaitIntervals?.length" class="segment-list" aria-label="同脚步态周期的时间区间">
            <li v-for="cycle in gaitIntervals" :key="cycle.index">
              <strong>{{ cycle.label }}</strong><span>{{ seconds(cycle.startMs) }}–{{ seconds(cycle.endMs) }} 秒</span>
            </li>
          </ol>
          <ol v-else-if="segments.gaitReplay.strikes.length" class="segment-list" aria-label="落地时刻">
            <li v-for="strike in segments.gaitReplay.strikes" :key="strike.timeMs + strike.side">
              <strong>{{ strike.side === 'left' ? '左脚' : '右脚' }}</strong><span
                >{{ seconds(strike.timeMs) }} 秒</span
              >
            </li>
          </ol>
        </template>
        <template v-else>
          <h3>确定身体保持支撑的区间</h3>
          <p v-if="segments.holdRange" class="stage-detail">
            第 {{ seconds(segments.holdRange.startMs) }}–{{ seconds(segments.holdRange.endMs) }} 秒<span
              v-if="segments.holdSeconds != null"
              >，共 {{ segments.holdSeconds.toFixed(2) }} 秒</span
            >。
          </p>
          <p v-else class="stage-detail">没有找到可连续测量的支撑区间。</p>
        </template>
      </div>
    </div>
  </BaseCard>
</template>

<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import BaseButton from '@/components/common/BaseButton.vue'
import BaseCard from '@/components/common/BaseCard.vue'
import type {
  MotionProcessReport,
  MotionProcessSample,
  MotionProcessStage,
  MotionScanStage
} from '@/composables/useMotionAnalysisProcess'
import type { MotionAnalysisSegments } from '@/services/motionAnalysis'
import { templateFor } from '@/services/motionTemplates'
import { drawMeasurementOverlay, drawPoseLandmarks } from '@/services/motion-engine/evidence/measurementOverlay'
import { repetitionComparisonPhases, type ComparisonUnit } from '@/services/motion-engine/evidence/motionComparison'
import {
  measurementAt,
  REPLAY_POINT_LABELS,
  type ReplayMeasurement
} from '@/services/motion-engine/evidence/measurementReplay'

const props = defineProps<{
  stages: MotionProcessStage[]
  samples: MotionProcessSample[]
  segments: MotionAnalysisSegments | null
  report: MotionProcessReport | null
  canReview: boolean
  action: string
  gaitIntervals?: Pick<ComparisonUnit, 'index' | 'label' | 'startMs' | 'endMs'>[]
}>()
type FrameMeasurement = Exclude<ReplayMeasurement, { kind: 'strike' }>
const emit = defineEmits<{ review: [stage: MotionScanStage, timeMs: number, measurement: FrameMeasurement] }>()

const titles: Record<MotionProcessStage['id'], string> = {
  read: '读取视频',
  coarse: '抽帧，寻找动作片段',
  window: '确定分析区间',
  fine: '加密取帧，追踪人体关键点',
  recognize: '识别动作和拍摄角度',
  measure: '追踪关节并测量',
  segment: '定位动作阶段',
  report: '计算指标并生成观察',
  capture: '截取观察对应画面'
}
const seconds = (ms: number, digits = 2) => (ms / 1000).toFixed(digits)
const contentId = useId()
const expanded = ref(true)
const inspected = ref<MotionScanStage | null>(null)
const inspectedTime = ref<number | null>(null)
const activeStage = computed(() => props.stages.find(stage => stage.status === 'active'))
const rejectedReasons = computed(() =>
  [...new Set(props.segments?.repValidation?.dropped.map(interval => interval.reason))].join('；')
)
const latestPass = computed(() => props.samples[props.samples.length - 1]?.id)
const filmstrip = computed(() => props.samples.filter(shot => shot.id === (inspected.value ?? latestPass.value)))
const sample = computed(
  () => filmstrip.value.find(shot => shot.timeMs === inspectedTime.value) ?? filmstrip.value[filmstrip.value.length - 1]
)
const sampleStopped = computed(() =>
  props.stages.some(stage => stage.id === sample.value?.id && stage.status === 'stopped')
)

function canInspect(id: MotionProcessStage['id']): id is MotionScanStage {
  return props.samples.some(shot => shot.id === id)
}

function inspect(id: MotionProcessStage['id']) {
  if (!canInspect(id)) return
  inspected.value = id
  inspectedTime.value = null
}

function selectShot(shot: MotionProcessSample) {
  inspected.value = shot.id
  inspectedTime.value = shot.timeMs
}

function follow() {
  inspected.value = null
  inspectedTime.value = null
}

watch(
  () => props.samples,
  () => {
    if (inspected.value && !canInspect(inspected.value)) follow()
  }
)

const template = computed(() => (sample.value?.action ? templateFor(sample.value.action) : null))
const joint = computed(() => template.value?.segmentation?.joint ?? 'knee')
const isHold = computed(() => template.value?.kind === 'hold')
const fixedSide = computed(() =>
  sample.value?.id === 'measure' ? props.segments?.gaitReplay?.singleSide?.side : undefined
)
const checkingGaitSide = computed(
  () =>
    sample.value?.id === 'measure' &&
    template.value?.kind === 'gait' &&
    (activeStage.value?.id === 'measure' || activeStage.value?.id === 'segment') &&
    props.stages.some(stage => stage.id === 'measure' && stage.scan?.pass.view === 'side')
)
const measurement = computed<FrameMeasurement | null>(() => {
  const shot = sample.value
  if (!shot?.frame || checkingGaitSide.value) return null
  const range = { startMs: shot.timeMs, endMs: shot.timeMs }
  if (isHold.value) return { kind: 'hold', range }
  if (fixedSide.value) return { kind: 'joint', joint: joint.value, range, side: fixedSide.value, singleSide: true }
  const elbowSide = shot.id === 'measure' ? props.segments?.elbowMeasurementSide : undefined
  return { kind: 'joint', joint: joint.value, range, side: joint.value === 'elbow' ? elbowSide : undefined }
})
const reading = computed(() =>
  sample.value?.frame && measurement.value ? measurementAt(sample.value.frame, measurement.value) : null
)
const side = computed(() => (reading.value?.side === 'left' ? '左侧' : '右侧'))
const angleName = computed(() => (isHold.value ? '身体支撑夹角' : `${REPLAY_POINT_LABELS[joint.value]}角`))

const picture = ref<HTMLImageElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
function draw() {
  const image = picture.value
  const overlay = canvas.value
  if (!image || !overlay) return
  const width = image.naturalWidth
  const height = image.naturalHeight
  if (overlay.width !== width) overlay.width = width
  if (overlay.height !== height) overlay.height = height
  const ctx = overlay.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, width, height)
  if (!sample.value?.frame || image.currentSrc !== sample.value.src || !width || !height) return
  if (checkingGaitSide.value) return
  const bounds = { left: 0, top: 0, pictureWidth: width, pictureHeight: height }
  drawPoseLandmarks(ctx, sample.value.frame.points, bounds, false, fixedSide.value)
  if (reading.value && (!fixedSide.value || reading.value.angle !== null))
    drawMeasurementOverlay(ctx, reading.value, width, height, bounds, isHold.value)
}

watch([sample, reading, checkingGaitSide], draw, { flush: 'post' })
</script>

<style scoped>
.analysis-process,
.process-evidence,
.process-images figure {
  min-width: 0;
}
.process-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 14px;
}
.process-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: end;
  gap: 4px;
}
h2,
h3,
p,
figure {
  margin: 0;
}
h2 {
  font-size: 18px;
}
h3 {
  font-size: 16px;
}
.process-status:not(:empty) {
  margin-bottom: 10px;
  color: var(--color-text-secondary);
  font-size: 14px;
}
.process-layout {
  display: grid;
  grid-template-columns: minmax(190px, 1fr) minmax(0, 2.3fr);
  gap: 18px;
  align-items: start;
}
.process-stages {
  list-style: none;
  display: grid;
  gap: 6px;
  margin: 0;
  padding: 0;
}
.process-stages li {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr);
  align-items: start;
  gap: 8px;
  padding: 7px 8px;
  border-radius: var(--radius-base);
  font-size: 14px;
}
.process-stages li[aria-current='step'] {
  background: var(--pole-movement-soft);
  box-shadow: inset 3px 0 var(--pole-movement-strong);
}
.stage-mark,
.stage-state {
  color: var(--color-text-secondary);
}
.stage-state {
  margin-left: 8px;
  font-size: 12px;
}
.stage-detail {
  color: var(--color-text-secondary);
  font-size: 13px;
  line-height: 1.5;
}
.stage-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font-weight: 600;
  text-align: left;
  text-decoration: underline;
  text-underline-offset: 3px;
}
progress {
  display: block;
  width: 100%;
  height: 5px;
  margin-top: 5px;
  accent-color: var(--pole-movement-strong);
}
.current-sample {
  color: var(--color-text-secondary);
  font-size: 14px;
  margin-bottom: 8px;
}
.process-images {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.frame-picture {
  position: relative;
  display: grid;
  place-items: center;
  margin: auto;
  width: fit-content;
  max-width: 100%;
  border-radius: var(--radius-base);
  overflow: hidden;
  background: var(--stage-bg);
}
.frame-picture img {
  display: block;
  max-width: 100%;
  max-height: 300px;
}
.process-overlay {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
figcaption {
  margin: 5px 0 0;
  color: var(--color-text-secondary);
  text-align: center;
  font-size: 13px;
}
.process-reading {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin: 9px 0;
  min-height: 1.5em;
}
.process-reading span {
  color: var(--color-text-secondary);
  font-size: 13px;
}
.process-filmstrip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}
.process-filmstrip button {
  min-width: 0;
  padding: 3px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-base);
  background: var(--color-card);
  color: var(--color-text-secondary);
  font-size: 12px;
}
.process-filmstrip button[aria-pressed='true'] {
  border-color: var(--color-ink);
  color: var(--color-ink);
}
.process-filmstrip img {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  object-fit: contain;
  background: var(--stage-bg);
  border-radius: var(--radius-sm);
}
.process-review {
  margin-top: 8px;
}
.process-segments {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--color-divider);
}
.segment-list {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  list-style: none;
  padding: 0 0 6px;
  margin: 8px 0 0;
}
.segment-list li {
  display: grid;
  flex: 0 0 auto;
  padding: 7px 10px;
  border-radius: var(--radius-base);
  background: var(--color-neutral-soft);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
@media (max-width: 680px) {
  .process-layout {
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }
  .process-evidence {
    order: -1;
  }
}
</style>
