<template>
  <section class="motion-review">
    <div class="review-heading">
      <h2>{{ target.showPose ? '逐帧核对姿态' : measurement ? '测量回放' : '原片回放' }}</h2>
      <label v-if="measurement" class="overlay-toggle">
        <input v-model="showOverlay" type="checkbox" />
        显示测量标记
      </label>
    </div>
    <figure class="rep-review">
      <div class="review-media">
        <video
          ref="video"
          :src="source"
          :controls="!measurement || !showOverlay"
          playsinline
          preload="metadata"
          aria-label="原视频回放"
          @loadedmetadata="seekToTarget"
          @loadeddata="syncFrame"
          @seeking="syncFrame"
          @seeked="syncFrame"
          @timeupdate="syncFrame"
          @play="startUpdates"
          @pause="stopUpdates"
          @ended="stopUpdates"
          @error="failed = true"
        />
        <canvas v-if="measurement && showOverlay" ref="overlay" class="review-overlay" aria-hidden="true" />
      </div>
      <div v-if="measurement && showOverlay" class="review-controls">
        <BaseButton variant="ghost" size="sm" :disabled="!durationMs" @click="togglePlayback">
          {{ playing ? '暂停' : '播放' }}
        </BaseButton>
        <input
          type="range"
          min="0"
          step="1"
          :max="durationMs || 1"
          :value="elapsedMs"
          :disabled="!durationMs"
          aria-label="原片进度"
          :aria-valuetext="formatSeconds(elapsedMs) + ' 秒'"
          @input="seekFromControl"
        />
        <span>{{ formatSeconds(elapsedMs) }} / {{ formatSeconds(durationMs) }} 秒</span>
      </div>
      <div v-if="measurement" class="review-step-controls" role="group" aria-label="逐帧核对控件">
        <BaseButton
          variant="ghost"
          size="sm"
          :disabled="!durationMs"
          :aria-pressed="slowPlayback"
          @click="toggleSlowPlayback"
        >
          0.5× 慢放
        </BaseButton>
        <template v-if="sampleTimes.length > 1">
          <BaseButton
            variant="ghost"
            size="sm"
            :disabled="adjacentTimes.previous === undefined"
            @click="stepToSample(adjacentTimes.previous)"
          >
            上一采样帧
          </BaseButton>
          <BaseButton
            variant="ghost"
            size="sm"
            :disabled="adjacentTimes.next === undefined"
            @click="stepToSample(adjacentTimes.next)"
          >
            下一采样帧
          </BaseButton>
        </template>
        <span v-if="showOverlay && frame" class="sample-time">采样 {{ (frame.timeMs / 1000).toFixed(3) }} 秒</span>
      </div>
      <div v-if="target.showPose && showOverlay" class="pose-legend">
        <span class="pose-side-left">左侧关键点</span>
        <span class="pose-side-right">右侧关键点</span>
      </div>
      <figcaption v-if="!target.showPose" aria-live="polite">
        <span v-if="target.repIndex !== undefined">第 {{ target.repIndex }} 次 · </span>
        {{ target.label }} · {{ (target.timeMs / 1000).toFixed(2) }} 秒
        <template v-if="measurement?.kind === 'strike'">
          · {{ contactDuration === null ? '触地用时未测出' : '估计触地用时约 ' + contactDuration + ' 秒' }}
        </template>
      </figcaption>
    </figure>
    <p v-if="failed" class="error" role="alert">浏览器无法加载原片回放。</p>
    <p v-else-if="playbackError" class="error" role="alert">当前无法播放原片，请重试。</p>
    <div v-else-if="measurement && showOverlay" class="review-reading">
      <strong v-if="currentTimeMs === null">正在定位对应画面</strong>
      <template v-else-if="measurement.kind === 'strike' && evidence && !evidence.missing.length">
        <strong>已标出{{ sideLabel }}脚对应的髋和踝</strong>
        <span>通过脚踝相对髋部的上下变化，估计脚什么时候落地。</span>
      </template>
      <template v-else-if="evidence?.angle != null">
        <strong>{{ measurement.kind === 'hold' ? '身体对齐角' : sideLabel + angleName }} {{ evidence.angle }}°</strong>
        <span v-if="measurement.kind === 'hold'">肩、髋、踝越接近一条直线，角度越接近 180°。</span>
        <span v-else
          >由{{ sideLabel }}侧{{
            evidence.joints.map(joint => REPLAY_POINT_LABELS[joint]).join('、')
          }}三点在画面中构成。</span
        >
      </template>
      <template v-else>
        <strong>{{
          measurement.kind === 'strike' ? '这一刻没有可用的落地标记' : '这一刻没有可读的' + angleName
        }}</strong>
        <span v-if="evidence?.missing.length">
          {{ sideLabel }}侧{{ evidence.missing.map(joint => REPLAY_POINT_LABELS[joint]).join('、') }}看不清。
        </span>
        <span v-else-if="frame && !evidence">这一刻缺少清楚的测量侧。</span>
        <span v-else-if="!frame">这一刻没有对应的测量记录。</span>
        <span v-else-if="measurement.kind === 'joint' && measurement.joint === 'elbow'">
          这一刻的手臂轮廓在画面中重叠或明显变短，肘角不足以确认。
        </span>
        <span v-else>这三个点的读数不足以计算角度。</span>
      </template>
    </div>
    <p v-if="measurement && showOverlay && frame?.poseOutlier" class="pose-quality-note">
      这一帧有位置异常的关键点被剔除。
    </p>
  </section>
</template>

<script setup lang="ts">
import { drawMeasurementOverlay, drawPoseLandmarks } from '@/services/motion-engine/evidence/measurementOverlay'
import { computed, onUnmounted, ref, watch } from 'vue'
import BaseButton from '@/components/common/BaseButton.vue'
import {
  measurementAt,
  replayFrameAt,
  replayRange,
  REPLAY_POINT_LABELS,
  type MotionReviewTarget
} from '@/services/motion-engine/evidence/measurementReplay'
import type { MotionSequence } from '@/services/motion-engine/pipeline/trace'

const props = defineProps<{
  source: string
  durationSeconds: number
  target: MotionReviewTarget
  sequence?: MotionSequence
}>()

const video = ref<HTMLVideoElement | null>(null)
const overlay = ref<HTMLCanvasElement | null>(null)
const currentTimeMs = ref<number | null>(null)
const elapsedMs = ref(0)
const durationMs = ref(0)
const playing = ref(false)
const slowPlayback = ref(false)
const showOverlay = ref(true)
const failed = ref(false)
const playbackError = ref(false)
const formatSeconds = (ms: number) => (ms / 1000).toFixed(1)
let animation = 0

const measurement = computed(() => props.target.measurement)
const angleName = computed(() =>
  measurement.value?.kind === 'joint' ? REPLAY_POINT_LABELS[measurement.value.joint] + '角' : '身体对齐角'
)
const contactDuration = computed(() =>
  measurement.value?.kind === 'strike' && measurement.value.strike.contactTimeMs !== null
    ? (measurement.value.strike.contactTimeMs / 1000).toFixed(2)
    : null
)
const frame = computed(() => {
  const { sequence } = props
  if (!measurement.value || !sequence || currentTimeMs.value === null) return null
  return replayFrameAt(sequence.frames, sequence.fps, currentTimeMs.value, replayRange(measurement.value))
})
const evidence = computed(() =>
  frame.value && measurement.value ? measurementAt(frame.value, measurement.value) : null
)
const sideLabel = computed(() => (evidence.value?.side === 'left' ? '左' : '右'))
const sampleTimes = computed(() => {
  if (!measurement.value || !props.sequence || !durationMs.value) return []
  const { startMs, endMs } = replayRange(measurement.value)
  const end = Math.min(endMs, durationMs.value)
  return props.sequence.frames
    .filter(sample => sample.timeMs >= startMs && sample.timeMs <= end)
    .map(sample => sample.timeMs)
})
const adjacentTimes = computed(() => {
  const samples = sampleTimes.value
  const anchor = frame.value?.timeMs ?? elapsedMs.value
  const index = samples.findIndex(time => time >= anchor)
  if (index < 0) return { previous: samples[samples.length - 1], next: undefined }
  const nextIndex = samples[index] === anchor ? index + 1 : index
  return { previous: samples[index - 1], next: samples[nextIndex] }
})

function seekToTarget() {
  const element = video.value
  if (!element || element.readyState < HTMLMediaElement.HAVE_METADATA) return
  element.pause()
  const duration = Number.isFinite(element.duration) ? element.duration : props.durationSeconds
  durationMs.value = Math.round(duration * 1000)
  element.playbackRate = slowPlayback.value ? 0.5 : 1
  playbackError.value = false
  element.currentTime = Math.min(duration, props.target.timeMs / 1000)
  syncFrame()
  drawOverlay()
  element.scrollIntoView({ block: 'nearest' })
}

function syncFrame() {
  const element = video.value
  playing.value = !!element && !element.paused
  elapsedMs.value = Math.round((element?.currentTime ?? 0) * 1000)
  currentTimeMs.value =
    element && !element.seeking && element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
      ? element.currentTime * 1000
      : null
}

function seekFromControl(event: Event) {
  const element = video.value
  const input = event.target as HTMLInputElement
  if (element) element.currentTime = input.valueAsNumber / 1000
  syncFrame()
}

function toggleSlowPlayback() {
  if (!video.value) return
  slowPlayback.value = !slowPlayback.value
  video.value.playbackRate = slowPlayback.value ? 0.5 : 1
}

function stepToSample(timeMs: number | undefined) {
  const element = video.value
  if (!element || timeMs === undefined) return
  element.pause()
  element.currentTime = timeMs / 1000
  syncFrame()
}

async function togglePlayback() {
  const element = video.value
  if (!element) return
  playbackError.value = false
  if (!element.paused) {
    element.pause()
    return
  }
  try {
    await element.play()
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) playbackError.value = true
  }
}

function stopUpdates() {
  cancelAnimationFrame(animation)
  animation = 0
  syncFrame()
}

function startUpdates() {
  stopUpdates()
  if (!measurement.value || !showOverlay.value) return
  const update = () => {
    syncFrame()
    if (video.value && !video.value.paused) animation = requestAnimationFrame(update)
    else animation = 0
  }
  update()
}

function drawOverlay() {
  const canvas = overlay.value
  const element = video.value
  if (!canvas || !element) return
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 2)
  const bufferWidth = Math.round(width * pixelRatio)
  const bufferHeight = Math.round(height * pixelRatio)
  if (canvas.width !== bufferWidth) canvas.width = bufferWidth
  if (canvas.height !== bufferHeight) canvas.height = bufferHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
  ctx.clearRect(0, 0, width, height)
  if (!width || !height || !element.videoWidth || !element.videoHeight) return

  // Match object-fit: contain, including the bars around wide or portrait videos.
  const scale = Math.min(width / element.videoWidth, height / element.videoHeight)
  const pictureWidth = element.videoWidth * scale
  const pictureHeight = element.videoHeight * scale
  const left = (width - pictureWidth) / 2
  const top = (height - pictureHeight) / 2
  const bounds = { left, top, pictureWidth, pictureHeight }
  const fixed = measurement.value?.kind === 'joint' && measurement.value.singleSide
  if (props.target.showPose && frame.value)
    drawPoseLandmarks(ctx, frame.value.points, bounds, true, fixed ? evidence.value?.side : undefined)
  if (evidence.value && (!fixed || evidence.value.angle !== null))
    drawMeasurementOverlay(ctx, evidence.value, width, height, bounds, measurement.value?.kind === 'hold')
}

watch(() => props.target, seekToTarget, { flush: 'post' })
watch(
  () => props.source,
  () => {
    currentTimeMs.value = null
    elapsedMs.value = 0
    durationMs.value = 0
    playing.value = false
    slowPlayback.value = false
    failed.value = false
    playbackError.value = false
  }
)
watch(showOverlay, startUpdates)
watch([frame, evidence, () => props.target.showPose], drawOverlay, { flush: 'post' })
watch(
  overlay,
  (canvas, _, onCleanup) => {
    if (!canvas) return
    drawOverlay()
    const observer = new ResizeObserver(drawOverlay)
    observer.observe(canvas)
    onCleanup(() => observer.disconnect())
  },
  { flush: 'post' }
)
onUnmounted(() => cancelAnimationFrame(animation))
</script>

<style scoped>
.review-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.review-heading h2 {
  margin: 0;
  font-size: 18px;
}
.overlay-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  cursor: pointer;
}
.overlay-toggle input {
  accent-color: var(--pole-movement);
}
.rep-review {
  margin: 0;
}
.review-media {
  position: relative;
  background: var(--stage-bg-raised);
  border-radius: var(--radius-md);
  overflow: hidden;
}
.review-media video {
  display: block;
  width: 100%;
  max-height: 360px;
  object-fit: contain;
}
.review-overlay {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
figcaption,
.review-reading span {
  color: var(--color-text-secondary);
  font-size: 13px;
  line-height: 1.6;
}
figcaption {
  margin-top: 6px;
}
.review-controls {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}
.review-controls input {
  width: 100%;
  margin: 0;
  accent-color: var(--pole-movement);
}
.review-controls span {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-secondary);
}
.review-step-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}
.review-step-controls [aria-pressed='true'] {
  color: var(--color-ink);
  background: var(--pole-movement-soft);
}
.sample-time {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-secondary);
}
.pose-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  margin-top: 8px;
  color: var(--color-text-secondary);
  font-size: 12px;
}
.pose-legend span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.pose-legend span::before {
  content: '';
  width: 10px;
  height: 10px;
  border: 1px solid var(--color-text-secondary);
  border-radius: 50%;
}
.pose-side-left::before {
  background: var(--brand-pole-b-dark);
}
.pose-side-right::before {
  background: var(--brand-pole-a-dark);
}
.review-reading {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 3px 10px;
  margin-top: 6px;
}
.review-reading strong {
  font-size: 16px;
}
.pose-quality-note {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--color-text-secondary);
}
.error {
  color: var(--color-danger);
}
</style>
