<template>
  <BaseCard class="speed-panel">
    <div class="speed-heading">
      <h2>跑步测速</h2>
      <BaseButton variant="ghost" size="sm" @click="emit('back')">返回动作分析</BaseButton>
    </div>
    <p class="speed-note">用固定机位正侧拍一趟直线跑。三个等距标记需同时入镜，视频从跑者过起点前录到过终点后。</p>
    <div class="speed-actions">
      <BaseButton variant="secondary" :disabled="loading || scanning" @click="fileInput?.click()">
        {{ videoSrc ? '更换视频' : '选择测速视频' }}
      </BaseButton>
      <input ref="fileInput" type="file" hidden accept="video/mp4,video/webm,video/quicktime,.mov" @change="onFileChange" />
    </div>
    <p v-if="loading" role="status">正在读取视频……</p>

    <template v-if="videoSrc">
      <div class="speed-preview">
        <video ref="preview" :src="videoSrc" preload="auto" muted playsinline aria-label="用于标记跑道位置的视频画面" />
        <div class="marker-surface" :class="{ disabled: scanning }" aria-hidden="true" @click="markAtPointer">
          <span
            v-for="marker in placedMarkers"
            :key="marker.index"
            class="marker-line"
            :class="{ selected: marker.index === activeMarker }"
            :style="{ left: `${marker.x * 100}%` }"
          ><span>{{ markerDistance(marker.index) }} 米</span></span>
        </div>
      </div>
      <div class="slider-row timeline">
        <label :for="`${id}-time`">视频定位</label>
        <input :id="`${id}-time`" type="range" min="0" :max="duration" step="0.01" :value="previewTime"
          :aria-valuetext="`${previewTime.toFixed(2)} 秒`" @input="seekPreview(readNumber($event))" />
        <span>{{ previewTime.toFixed(2) }} 秒</span>
      </div>

      <div class="speed-calibration">
        <label class="distance-label" :for="`${id}-spacing`">相邻标记间距（米）</label>
        <input :id="`${id}-spacing`" v-model.number="spacing" class="distance-input" type="number" min="0.01" step="any" :disabled="scanning" />
        <p :id="`${id}-hint`" class="speed-note">选中一个距离，再点画面标出对应位置。可用滑块微调。</p>
        <div class="speed-actions" role="group" aria-label="选择要标定的距离">
          <BaseButton v-for="(position, index) in markers" :key="index" size="sm"
            :variant="index === activeMarker ? 'primary' : 'secondary'"
            :aria-pressed="index === activeMarker" :disabled="scanning" @click="activeMarker = index">
            {{ markerDistance(index) }} 米 · {{ position === null ? '待标定' : '已标定' }}
          </BaseButton>
        </div>
        <div class="slider-row">
          <label :for="`${id}-position`">{{ markerDistance(activeMarker) }} 米标记位置</label>
          <input :id="`${id}-position`" type="range" min="0" max="1000" step="1" :value="sliderValue"
            :aria-describedby="`${id}-hint`" :aria-valuetext="positionLabel" :disabled="scanning"
            @input="setMarker(readNumber($event) / 1000)" />
          <span>{{ markers[activeMarker] === null ? '待标定' : positionLabel }}</span>
        </div>
        <p class="speed-note" role="status">{{ calibrationMessage }}</p>
      </div>

      <div v-if="scanning" class="speed-actions">
        <span role="status">正在读取髋部轨迹</span>
        <progress :value="progress" max="1" aria-label="髋部轨迹采样进度" />
        <BaseButton variant="ghost" size="sm" @click="cancel">取消测速</BaseButton>
      </div>
      <BaseButton v-else-if="!frames" :disabled="!calibration" @click="measure">计算速度和加速度</BaseButton>

      <div v-if="frames && calibration" class="speed-result" aria-live="polite">
        <template v-if="measurement">
          <dl class="speed-metrics">
            <div><dt>0–{{ markerDistance(1) }} 米平均速度</dt><dd>{{ measurement.segmentSpeedMps[0].toFixed(2) }} <small>m/s</small></dd></div>
            <div><dt>{{ markerDistance(1) }}–{{ markerDistance(2) }} 米平均速度</dt><dd>{{ measurement.segmentSpeedMps[1].toFixed(2) }} <small>m/s</small></dd></div>
            <div><dt>平均前向加速度估计</dt><dd>{{ measurement.accelerationMps2.toFixed(2) }} <small>m/s²</small></dd></div>
          </dl>
          <div class="speed-actions" aria-label="定位过线时刻" role="group">
            <BaseButton v-for="(timeMs, index) in measurement.crossingsMs" :key="index" variant="ghost" size="sm"
              @click="seekPreview(timeMs / 1000)">{{ markerDistance(index) }} 米 · {{ (timeMs / 1000).toFixed(2) }} 秒</BaseButton>
          </div>
          <p class="speed-note">过线时刻由相邻采样帧插值得到。加速度按两段平均速度估算，负值表示减速。</p>
        </template>
        <p v-else>未找到髋部连续可见、依次通过三个标记的一趟跑动。请检查标记位置，或换一段完整侧拍视频。</p>
      </div>
    </template>
    <p v-if="error" class="speed-error" role="alert">{{ error }}</p>
  </BaseCard>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, useId } from 'vue'
import BaseButton from '@/components/common/BaseButton.vue'
import BaseCard from '@/components/common/BaseCard.vue'
import { useVideoAnalysis, VideoAnalysisError } from '@/composables/useVideoAnalysis'
import type { MotionFrame } from '@/services/motionAnalysis'
import { measureRunningSpeed, runningMarkerDirection, type RunningMarkers } from '@/services/motion-engine/temporal/runningSpeed'

const props = defineProps<{ initialFile?: File | null }>()
const emit = defineEmits<{ back: [] }>()
const id = useId()
const { phase, progress, duration, prepare, scanRunningTrack, previewUrl, cancel, dispose } = useVideoAnalysis()
const fileInput = ref<HTMLInputElement | null>(null)
const preview = ref<HTMLVideoElement | null>(null)
const previewTime = ref(0)
const videoSrc = ref('')
const error = ref('')
const loading = ref(false)
const markers = ref<[number | null, number | null, number | null]>([null, null, null])
const activeMarker = ref(0)
const spacing = ref<number | string>(5)
const frames = shallowRef<MotionFrame[] | null>(null)
let disposed = false

const scanning = computed(() => phase.value === 'analyzing')
const validSpacing = computed(() => typeof spacing.value === 'number' && Number.isFinite(spacing.value) && spacing.value >= 0.01)
const positions = computed<RunningMarkers | null>(() => {
  const [start, middle, end] = markers.value
  return start === null || middle === null || end === null ? null : [start, middle, end]
})
const calibration = computed(() => {
  if (!validSpacing.value || !positions.value || !runningMarkerDirection(positions.value)) return null
  return { markers: positions.value, spacing: Number(spacing.value) }
})
const calibrationMessage = computed(() => {
  if (!validSpacing.value) return '请输入正确的相邻标记间距。'
  if (positions.value && !calibration.value) return '请按跑动方向依次标定三处位置，并让相邻位置在画面中有足够间隔。'
  return ''
})
const placedMarkers = computed(() => markers.value.flatMap((x, index) => x === null ? [] : [{ x, index }]))
const sliderValue = computed(() => Math.round(1000 * (markers.value[activeMarker.value] ?? 0.5)))
const positionLabel = computed(() => `距画面左侧 ${(sliderValue.value / 10).toFixed(1)}%`)
const measurement = computed(() => frames.value && calibration.value
  ? measureRunningSpeed(frames.value, calibration.value.markers, calibration.value.spacing)
  : null)

function markerDistance(index: number) {
  if (!index) return '0'
  return validSpacing.value ? String(Number((index * Number(spacing.value)).toFixed(3))) : '—'
}

function readNumber(event: Event) {
  return (event.target as HTMLInputElement).valueAsNumber
}

function seekPreview(seconds: number) {
  if (!preview.value || !Number.isFinite(seconds)) return
  previewTime.value = Math.min(seconds, Math.max(0, duration.value - 0.001))
  preview.value.currentTime = previewTime.value
}

function setMarker(x: number) {
  if (!scanning.value && Number.isFinite(x)) markers.value[activeMarker.value] = Math.min(1, Math.max(0, x))
}

function markAtPointer(event: MouseEvent) {
  if (scanning.value) return
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  if (!box.width) return
  setMarker((event.clientX - box.left) / box.width)
  const next = markers.value.indexOf(null)
  if (next >= 0) activeMarker.value = next
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void loadVideo(file)
}

async function loadVideo(file: File) {
  loading.value = true
  error.value = ''
  videoSrc.value = ''
  frames.value = null
  markers.value = [null, null, null]
  activeMarker.value = 0
  previewTime.value = 0
  try {
    await prepare(file)
    if (!disposed) videoSrc.value = previewUrl()
  } catch (cause) {
    if (!disposed) {
      dispose()
      error.value = cause instanceof Error ? cause.message : '无法读取测速视频，请换一个视频。'
    }
  } finally {
    if (!disposed) loading.value = false
  }
}

async function measure() {
  if (!calibration.value || scanning.value) return
  error.value = ''
  try {
    frames.value = await scanRunningTrack()
  } catch (cause) {
    if (!disposed && !(cause instanceof VideoAnalysisError && cause.code === 'cancelled')) {
      error.value = cause instanceof Error ? cause.message : '测速失败，请重试。'
    }
  }
}

onMounted(() => { if (props.initialFile) void loadVideo(props.initialFile) })
onUnmounted(() => { disposed = true })
</script>

<style scoped>
.speed-panel, .speed-calibration, .speed-result { display: grid; gap: 12px; }
.speed-heading, .speed-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.speed-heading { justify-content: space-between; }
.speed-heading h2, .speed-panel p, .speed-metrics { margin: 0; }
.speed-note { font-size: .875rem; color: var(--color-text-secondary); }
.speed-preview { position: relative; overflow: hidden; border-radius: var(--radius-lg); background: var(--color-neutral-soft); }
.speed-preview video { display: block; width: 100%; height: auto; }
.marker-surface { position: absolute; inset: 0; cursor: crosshair; }
.marker-surface.disabled { cursor: default; }
.marker-line { position: absolute; inset-block: 0; width: 2px; background: #fff; box-shadow: 0 0 0 1px #171a1d; pointer-events: none; }
.marker-line.selected { background: #ffbc98; }
.marker-line span { position: absolute; top: 8px; left: 0; transform: translateX(-50%); white-space: nowrap; border-radius: 4px; padding: 2px 5px; color: #fff; background: #171a1d; font-size: .75rem; }
.slider-row { display: grid; grid-template-columns: minmax(6rem, max-content) minmax(5rem, 1fr) minmax(5rem, max-content); gap: 8px; align-items: center; }
.slider-row input { width: 100%; margin: 0; min-height: 40px; accent-color: var(--pole-movement-strong); }
.slider-row span { color: var(--color-text-secondary); font-size: .8rem; text-align: right; }
.distance-label { width: fit-content; }
.distance-input { width: min(9rem, 100%); min-height: 44px; padding: 0 10px; border: 1px solid var(--hair-strong); border-radius: var(--radius-md); background: var(--color-card); color: var(--color-ink); font: inherit; }
.speed-panel > button { justify-self: start; }
.speed-actions progress { accent-color: var(--pole-movement-strong); }
.speed-error { color: var(--color-danger); }
.speed-metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr)); gap: 8px; }
.speed-metrics > div { padding: 12px; border-radius: var(--radius-md); background: var(--color-neutral-soft); }
.speed-metrics dt { font-size: .85rem; color: var(--color-text-secondary); }
.speed-metrics dd { margin: 3px 0 0; font-size: 1.4rem; font-weight: 700; }
.speed-metrics small { font-size: .8rem; font-weight: 500; }
@media (max-width: 480px) { .slider-row { grid-template-columns: 1fr auto; } .slider-row label { grid-column: 1 / -1; } }
</style>
