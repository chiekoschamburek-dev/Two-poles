<template>
  <BaseCard class="squat-comparison">
    <h2>深蹲对比</h2>
    <p v-if="!pair" class="muted">至少找到两次清楚的最低点，才能并排对比。</p>
    <template v-else>
      <div class="phase-controls" role="group" aria-label="同时切换两次深蹲的动作阶段">
        <BaseButton v-for="option in SQUAT_REVIEW_PHASES" :key="option.key" size="sm"
          :variant="phase === option.key ? 'primary' : 'ghost'" :aria-pressed="phase === option.key"
          :disabled="!pair.every(item => item.frames[option.key])" @click="phase = option.key">
          {{ option.label }}
        </BaseButton>
      </div>
      <div class="comparison-frames" :aria-busy="loading">
        <figure v-for="(item, index) in shots" :key="index">
          <label v-if="choices.length > 2" class="rep-choice">
            <span>{{ index === 0 ? '左侧画面' : '右侧画面' }}</span>
            <select v-model="selected[index]" @change="ensurePhase">
              <option v-for="choice in choices" :key="choice.rep.index" :value="choice.rep.index"
                :disabled="choice.rep.index === selected[1 - index]">
                第 {{ choice.rep.index }} 次
              </option>
            </select>
          </label>
          <strong v-else>第 {{ item.rep.index }} 次</strong>
          <template v-if="item.frame">
            <div class="comparison-frame" :style="{ aspectRatio: crop.aspect, maxWidth: `${crop.aspect * 390}px` }">
              <div v-if="images[index]" class="frame-content" :style="crop.style">
                <img :src="images[index]" :alt="`第 ${item.rep.index} 次${phaseLabel}的原片画面`" />
                <div class="frame-guides" aria-hidden="true">
                  <span v-if="item.frame.depth" class="knee-level"
                    :style="{ top: percent(item.frame.depth.kneeY) }" />
                  <span v-for="(line, lineIndex) in guides(item.frame)" :key="lineIndex"
                    class="guide-line" :class="line.kind" :style="line.style" />
                  <span v-if="item.frame.depth" class="hip-level"
                    :style="{ left: percent(item.frame.depth.hip.x), top: percent(item.frame.depth.hip.y) }" />
                </div>
              </div>
              <span v-else class="frame-status">{{ loading ? '正在取帧…' : '画面暂不可用' }}</span>
            </div>
            <figcaption>
              <BaseButton size="sm" variant="ghost"
                :aria-label="`回放第 ${item.rep.index} 次深蹲的${phaseLabel}`"
                @click="$emit('review', item.rep, { label: phaseLabel, timeMs: item.frame.timeMs })">
                回放 {{ (item.frame.timeMs / 1000).toFixed(2) }} 秒
              </BaseButton>
              <span class="muted">测量{{ item.frame.side === 'left' ? '左' : '右' }}侧</span>
            </figcaption>
          </template>
        </figure>
      </div>
      <p v-if="measurements.some(frame => frame?.depth)" class="muted">虚线标出膝盖的高度，白点标出髋部。</p>
      <table aria-label="两次深蹲测量值">
        <thead>
          <tr>
            <th scope="col">测量项目</th>
            <th v-for="item in pair" :key="item.rep.index" scope="col">第 {{ item.rep.index }} 次</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.label">
            <th scope="row">{{ row.label }}<small>{{ row.hint }}</small></th>
            <td v-for="(value, index) in row.values" :key="index" :class="{ muted: value === null }">
              {{ value ?? '未测得' }}
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="timingDifference" class="timing-difference">{{ timingDifference }}</p>
      <p class="muted angle-note">角度按视频画面测量。</p>
    </template>
  </BaseCard>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import BaseButton from '@/components/common/BaseButton.vue'
import BaseCard from '@/components/common/BaseCard.vue'
import { SQUAT_REVIEW_PHASES, squatComparisonFrame, type SquatPhaseKey } from '@/services/motion-engine/evidence/squatComparison'
import type { MotionSequence } from '@/services/motion-engine/pipeline/trace'
import type { RepAnalysisRecord } from '@/types/domain'

const props = defineProps<{
  reps: RepAnalysisRecord[]
  sequence: MotionSequence
  showDepth: boolean
  capture: (timesMs: number[]) => Promise<(Blob | null)[]>
}>()
defineEmits<{ review: [rep: RepAnalysisRecord, point: { label: string; timeMs: number }] }>()

type Observation = NonNullable<ReturnType<typeof squatComparisonFrame>>
const choices = computed(() => props.reps.flatMap(rep => {
  const bottomMs = squatComparisonFrame(props.sequence, rep, 'bottomMs', props.showDepth)
  if (bottomMs?.kneeAngle == null) return []
  return [{ rep, frames: {
    bottomMs,
    startMs: squatComparisonFrame(props.sequence, rep, 'startMs', false),
    endMs: squatComparisonFrame(props.sequence, rep, 'endMs', false)
  } }]
}))
const selected = ref([choices.value[0]?.rep.index, choices.value[choices.value.length - 1]?.rep.index])
const phase = ref<SquatPhaseKey>('bottomMs')
const phaseLabel = computed(() => SQUAT_REVIEW_PHASES.find(option => option.key === phase.value)?.label ?? SQUAT_REVIEW_PHASES[1].label)
const pair = computed(() => {
  const left = choices.value.find(item => item.rep.index === selected.value[0])
  const right = choices.value.find(item => item.rep.index === selected.value[1])
  return left && right && left !== right ? [left, right] as const : null
})
const shots = computed(() => pair.value?.map(item => ({ rep: item.rep, frame: item.frames[phase.value] })) ?? [])
const measurements = computed(() => shots.value.map(item => item.frame))

const crop = computed(() => {
  const candidates = pair.value?.flatMap(item => Object.values(item.frames)) ?? []
  const points = candidates.flatMap(frame => frame?.body ?? [])
  const aspect = pair.value?.[0].frames.bottomMs.aspect ?? 1
  if (!points.length) return { aspect, style: { inset: '0' } }

  // 两次动作共用画幅，切换阶段时也维持同一比例。上缘留出头部空间。
  const xPadding = 0.16 / aspect
  const xs = points.map(point => point.x)
  const ys = points.map(point => point.y)
  const left = Math.max(0, Math.min(...xs) - xPadding)
  const top = Math.max(0, Math.min(...ys) - 0.15)
  const width = Math.min(1, Math.max(...xs) + xPadding) - left
  const height = Math.min(1, Math.max(...ys) + 0.08) - top
  return {
    aspect: aspect * width / height,
    style: { left: percent(-left / width), top: percent(-top / height), width: percent(1 / width), height: percent(1 / height) }
  }
})

function ensurePhase() {
  if (measurements.value.some(frame => !frame)) phase.value = 'bottomMs'
}

function angle(value: number | null | undefined) {
  return value == null ? null : `${Math.round(value)}°`
}

const rows = computed(() => {
  const duration = pair.value?.map(({ rep }) => rep.eccentricMs === null ? null : `${(rep.eccentricMs / 1000).toFixed(2)} 秒`) ?? []
  const rows = [
    { label: '膝盖弯曲', hint: '角度越小，弯得越多', values: measurements.value.map(frame => angle(frame?.kneeAngle)) },
    { label: '髋部弯曲', hint: '角度越小，弯得越多', values: measurements.value.map(frame => angle(frame?.hipAngle)) },
    { label: '上身倾斜', hint: '离竖直方向的角度', values: measurements.value.map(frame => angle(frame?.trunkAngle)) },
    { label: '下蹲用时', hint: '从开始到最低点', values: duration }
  ]
  const depth = measurements.value.map(frame => {
    const offset = frame?.depth?.offset
    if (offset == null) return null
    if (Math.abs(offset) <= 0.1) return '接近膝线'
    return offset > 0 ? '低于膝线' : '高于膝线'
  })
  if (depth.some(value => value !== null)) rows.unshift({ label: '髋部高度', hint: '以膝盖为参照', values: depth })
  return rows
})

const timingDifference = computed(() => {
  if (!pair.value) return ''
  const [left, right] = pair.value.map(item => item.rep)
  if (left.eccentricMs === null || right.eccentricMs === null) return ''
  const difference = right.eccentricMs - left.eccentricMs
  if (Math.abs(difference) < 1000 / props.sequence.fps) return '两次下蹲用时接近。'
  const [longer, shorter] = difference > 0 ? [right, left] : [left, right]
  return `第 ${longer.index} 次下蹲比第 ${shorter.index} 次多用 ${(Math.abs(difference) / 1000).toFixed(2)} 秒。`
})

function percent(fraction: number) {
  return `${fraction * 100}%`
}

function guides({ points, aspect }: Observation) {
  return points.slice(0, -1).flatMap((from, index) => {
    const to = points[index + 1]
    if (!from || !to) return []
    const dx = to.x - from.x
    const dy = (to.y - from.y) / aspect
    return [{ kind: index === 0 ? 'torso' : 'leg', style: {
      left: percent(from.x), top: percent(from.y), width: percent(Math.hypot(dx, dy)),
      transform: `rotate(${Math.atan2(dy, dx)}rad)`
    } }]
  })
}

const images = ref<(string | null)[]>([])
const loading = ref(false)
let captureVersion = 0
let capturing = false
let disposed = false

function clearImages() {
  for (const url of images.value) if (url) URL.revokeObjectURL(url)
  images.value = []
}

watch(measurements, async () => {
  captureVersion++
  clearImages()
  if (capturing) return
  capturing = true
  try {
    // 两张画面共用分析时的视频元素。等上一次定位结束，再处理最新选择。
    while (!disposed) {
      const version = captureVersion
      const [left, right] = measurements.value
      if (!left || !right) break
      loading.value = true
      const blobs = await props.capture([left.timeMs, right.timeMs]).catch(() => [])
      if (disposed) break
      if (version !== captureVersion) continue
      images.value = blobs.map(blob => blob ? URL.createObjectURL(blob) : null)
      break
    }
  } finally {
    capturing = false
    loading.value = false
  }
}, { immediate: true })

onBeforeUnmount(() => {
  disposed = true
  clearImages()
})
</script>

<style scoped>
.squat-comparison h2 { margin: 0 0 12px; font-size: 1.2rem; }
.muted { color: var(--color-text-secondary); font-size: .83rem; }
.phase-controls { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
.comparison-frames { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px clamp(8px, 2vw, 18px); }
figure { min-width: 0; margin: 0; text-align: center; }
.rep-choice { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 4px 8px; font-size: .84rem; }
.rep-choice select { max-width: 100%; min-height: 38px; padding: 4px 8px; color: var(--color-ink); background: var(--color-card); border: 1px solid var(--hair-strong); border-radius: var(--radius-base); }
.comparison-frame { position: relative; display: grid; place-items: center; width: 100%; margin: 8px auto 0; overflow: hidden; border-radius: var(--radius-base); background: var(--color-neutral-soft); }
.frame-content { position: absolute; }
.comparison-frame img { display: block; width: 100%; height: 100%; }
.frame-status { padding: 4px; color: var(--color-text-secondary); font-size: .75rem; }
.frame-guides { position: absolute; inset: 0; pointer-events: none; }
.guide-line { position: absolute; height: 2px; transform-origin: left center; box-shadow: 0 0 3px #10151c; }
.guide-line.torso { background: #87e6de; }
.guide-line.leg { background: #ffd0a4; }
.knee-level { position: absolute; inset-inline: 0; border-top: 2px dashed #fff; filter: drop-shadow(0 0 2px #10151c); }
.hip-level { position: absolute; width: 8px; height: 8px; transform: translate(-50%, -50%); border: 1px solid #10151c; border-radius: 50%; background: #fff; }
figcaption { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 4px 8px; margin-top: 8px; }
table { width: 100%; margin-top: 12px; border-collapse: collapse; font-variant-numeric: tabular-nums; }
th, td { padding: 8px 4px; text-align: center; border-bottom: 1px solid var(--color-divider); }
th { font-size: .86rem; }
table tr > :first-child { text-align: left; width: 40%; }
table tr > :not(:first-child) { width: 30%; }
th small { display: block; color: var(--color-text-secondary); font-size: .74rem; font-weight: normal; }
tbody tr:last-child > * { border-bottom: 0; }
.timing-difference, .angle-note { margin: 8px 0 0; }
.timing-difference { font-size: .88rem; }
</style>
