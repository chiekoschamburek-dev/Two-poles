<template>
  <BaseCard class="arms-panel">
    <h2>跑步摆臂</h2>
    <p v-if="singleSide" class="muted">本段按{{ names[singleSide.side] }}测量。</p>
    <p v-if="!measuredCount" class="muted">这段视频里没有清楚拍到可测的摆臂。</p>
    <details v-else class="arms-details">
      <summary>查看 {{ measuredCount }} 个可测周期</summary>
      <details v-for="(cycle, index) in cycles" :key="cycle.startMs" class="cycle">
        <summary>
          第 {{ index + 1 }} 个周期
          <span>{{ seconds(cycle.startMs) }}–{{ seconds(cycle.endMs) }} 秒 · {{ viewLabel[cycle.view] }}</span>
        </summary>
        <p v-if="cycle.view === 'skipped'" class="muted">{{ reasonLabel[cycle.reason] }}</p>
        <template v-else-if="cycle.view === 'side'">
          <div class="arm-grid">
            <div v-for="side in sides" :key="side" class="arm">
              <strong>{{ names[side] }}</strong>
              <template v-if="cycle[side]">
                <p>前后摆幅 {{ degrees(cycle[side].rangeDeg) }}</p>
                <p v-if="cycle[side].forwardDeg !== null" class="muted">
                  前摆 {{ degrees(cycle[side].forwardDeg) }} · 后摆 {{ degrees(cycle[side].backwardDeg) }}
                </p>
                <p v-if="cycle[side].elbowDeg" class="muted">
                  肘角 {{ degrees(cycle[side].elbowDeg[0]) }}–{{ degrees(cycle[side].elbowDeg[1]) }}
                </p>
                <div class="arm-actions">
                  <BaseButton
                    v-for="(time, key) in cycle[side].keyframesMs"
                    :key="key"
                    size="sm"
                    variant="ghost"
                    :disabled="busy"
                    @click="showFrame(cycle.startMs, time)"
                    >{{
                      cycle[side].forwardDeg === null ? `摆幅端点 ${key + 1}` : key === 0 ? '前摆关键帧' : '后摆关键帧'
                    }}</BaseButton
                  >
                </div>
              </template>
              <p v-else class="muted">可见度不足</p>
            </div>
          </div>
          <p v-if="cycle.differenceDeg !== null" class="muted">左右摆幅差 {{ degrees(cycle.differenceDeg) }}</p>
        </template>
        <div v-else class="arm-grid">
          <div v-for="side in sides" :key="side" class="arm">
            <strong>{{ names[side] }}</strong>
            <template v-if="cycle[side]">
              <p>手腕跨中线 {{ cycle[side].events }} 次</p>
              <p v-if="cycle[side].events" class="muted">
                最多超过肩宽的 {{ Math.round(cycle[side].peakShoulderWidths * 100) }}%
              </p>
              <BaseButton
                v-if="cycle[side].keyframeMs !== null"
                size="sm"
                variant="ghost"
                :disabled="busy"
                @click="showFrame(cycle.startMs, cycle[side].keyframeMs)"
                >跨中线关键帧</BaseButton
              >
            </template>
            <p v-else class="muted">可见度不足</p>
          </div>
        </div>
        <template v-if="activeCycle === cycle.startMs">
          <p v-if="busy" role="status">正在定位关键帧……</p>
          <p v-if="error" role="alert">{{ error }}</p>
          <figure v-if="frameUrl" class="arm-figure">
            <figcaption>摆臂关键帧 · {{ seconds(frameTime) }} 秒</figcaption>
            <img :src="frameUrl" alt="所选跑步摆臂关键帧" />
          </figure>
        </template>
      </details>
      <p v-if="measuredCount" class="muted">
        摆幅取一周期内第 10 至 90 百分位的角度差。<template v-if="!singleSide"
          >左右差基于双臂同时可测的帧。跨中线距离按画面中的肩宽换算。</template
        >
      </p>
    </details>
  </BaseCard>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import BaseButton from '@/components/common/BaseButton.vue'
import BaseCard from '@/components/common/BaseCard.vue'
import type { MotionSequence } from '@/services/motion-engine/pipeline/trace'
import { estimateGaitEvents, type SingleSideGait } from '@/services/motion-engine/temporal/gait'
import { analyzeRunningArms } from '@/services/motion-engine/temporal/runningArms'

const props = defineProps<{
  sequence: MotionSequence
  singleSide?: SingleSideGait
  capture: (timesMs: number[]) => Promise<(Blob | null)[]>
}>()
const sides = computed(() => (props.singleSide ? [props.singleSide.side] : (['left', 'right'] as const)))
const names = { left: '左臂', right: '右臂' }
const viewLabel = { side: '侧面', front: '正面', skipped: '未测' }
const reasonLabel = {
  view: '视角在变化、跑者背向镜头，或本周期的视角证据不足。',
  landmarks: '肩、肘或腕的可见帧不足。',
  gap: '本周期的关键点采样不连续。'
}
const cycles = computed(() => {
  const { frames, fps } = props.sequence
  const { singleSide } = props
  return analyzeRunningArms(frames, singleSide ? [] : estimateGaitEvents(frames, fps).strikes, singleSide)
})
const measuredCount = computed(() => cycles.value.filter(cycle => cycle.view !== 'skipped').length)
const seconds = (ms: number) => (ms / 1000).toFixed(2)
const degrees = (angle: number | null) => (angle === null ? '—' : `${Math.round(angle)}°`)
const frameUrl = ref('')
const frameTime = ref(0)
const activeCycle = ref<number | null>(null)
const busy = ref(false)
const error = ref('')
let disposed = false

async function showFrame(cycleStartMs: number, timeMs: number) {
  if (busy.value) return
  activeCycle.value = cycleStartMs
  if (frameUrl.value) URL.revokeObjectURL(frameUrl.value)
  frameUrl.value = ''
  busy.value = true
  error.value = ''
  try {
    const [blob] = await props.capture([timeMs])
    if (disposed) return
    if (!blob) {
      error.value = '关键帧读取失败，请重试。'
      return
    }
    frameTime.value = timeMs
    frameUrl.value = URL.createObjectURL(blob)
  } catch {
    if (!disposed) error.value = '关键帧读取失败，请重试。'
  } finally {
    if (!disposed) busy.value = false
  }
}

onUnmounted(() => {
  disposed = true
  if (frameUrl.value) URL.revokeObjectURL(frameUrl.value)
})
</script>

<style scoped>
.arms-panel {
  display: grid;
  gap: 10px;
}
.arms-panel h2,
.arms-panel p,
.arm-figure {
  margin: 0;
}
.muted,
.cycle summary span {
  color: var(--color-text-secondary);
  font-size: 14px;
}
.cycle {
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}
.arms-details > summary,
.cycle summary {
  cursor: pointer;
}
.arms-details > :not(summary) {
  margin-top: 10px;
}
.cycle summary span {
  margin-inline-start: 6px;
}
.cycle[open] > :not(summary) {
  margin-top: 10px;
}
.arm-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
  gap: 8px;
}
.arm {
  display: grid;
  gap: 6px;
  align-content: start;
  padding: 10px;
  border-radius: var(--radius-md);
  background: var(--color-neutral-soft);
}
.arm-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.arm-figure img {
  display: block;
  width: min(100%, 36rem);
  margin-top: 6px;
  border-radius: var(--radius-md);
}
</style>
