<template>
  <BaseCard class="panel kinematics">
    <h2>动作曲线</h2>
    <MotionMetricCards
      v-if="kinMetrics.length"
      class="kin-metrics"
      :metrics="kinMetrics"
      :action="action"
      :primary-joint="kinematics?.primaryJoint"
    />

    <div v-if="quantityOptions.length" class="switch-rows">
      <div class="switch-group" role="group" aria-label="选择要看的动作变化">
        <button
          v-for="item in quantityOptions"
          :key="item.id"
          type="button"
          class="switch-chip"
          :class="{ on: activeQuantity === item.id }"
          :aria-pressed="activeQuantity === item.id"
          @click="activeQuantity = item.id"
        >
          {{ item.label }}
        </button>
      </div>
      <div v-if="jointOptions.length > 1" class="switch-group" role="group" aria-label="选择关节">
        <button
          v-for="item in jointOptions"
          :key="item.id"
          type="button"
          class="switch-chip"
          :class="{ on: activeJoint === item.id }"
          :aria-pressed="activeJoint === item.id"
          @click="activeJoint = item.id"
        >
          {{ item.label }}
        </button>
      </div>
    </div>

    <div v-if="hasCurrentData" class="curve-block">
      <div class="curve-head">
        <div>
          <h3>{{ title }}</h3>
          <p>{{ curveExplanation }}</p>
        </div>
        <div class="curve-meta">
          <span v-if="dataLabel">{{ dataLabel }}</span>
          <span>采样画面 {{ coverage }}% 可测</span>
        </div>
      </div>
      <MotionCurve
        :points="currentSeries"
        :unit="unit"
        :title="title"
        :fps="fps"
        :marker-times="markerTimes"
        :domain="domain"
        :zero-line="zeroLine"
        :digits="digits"
        :describe="describePoint"
        :can-replay="canReplay"
        @seek="$emit('seek', $event)"
      />
    </div>
    <p v-else class="muted small">这条曲线需要更多可测的画面。</p>

    <div v-if="repBars.length" class="rep-bars">
      <div class="rep-head">
        <strong>每次{{ upLabel }}最快有多快</strong>
        <span>{{ repBars.length }} 次</span>
      </div>
      <div v-for="bar in repBars" :key="bar.index" class="rep-row">
        <span class="rep-label">第 {{ bar.index }} 次</span>
        <span class="rep-track"><i :style="{ width: `${bar.ratio * 100}%` }"></i></span>
        <span class="rep-value">{{ bar.value.toFixed(1) }} °/秒</span>
      </div>
      <p class="note">条越长，表示那一次的最快伸展速度越高。动作幅度和拍摄角度也会影响读数。</p>
    </div>

    <p v-if="methodNote" class="note">{{ methodNote }}</p>
  </BaseCard>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import BaseCard from '@/components/common/BaseCard.vue'
import MotionCurve from '@/components/analysis/MotionCurve.vue'
import MotionMetricCards from '@/components/analysis/MotionMetricCards.vue'
import { KINEMATICS_CONFIG, isKinematicsMetric } from '@/services/motionKinematics'
import { configForAction } from '@/services/motionConfig'
import type { AnalysisAction, MotionAnalysisMetric, MotionAngleSample, MotionKinematics } from '@/types/domain'

const props = withDefaults(
  defineProps<{
    kinematics: MotionKinematics | null
    angles: MotionAngleSample[]
    metrics: MotionAnalysisMetric[]
    action: AnalysisAction
    fps: number
    markerTimes?: number[]
    canReplay?: boolean
  }>(),
  {
    markerTimes: () => [],
    canReplay: false
  }
)

defineEmits<{ seek: [timeMs: number] }>()

type Quantity = 'angle' | 'angularVelocity' | 'angularAcceleration' | 'linearVelocity' | 'linearAcceleration'
type Joint = 'knee' | 'hip' | 'trunk'

const QUANTITY_LABELS: Record<Quantity, string> = {
  angle: '角度',
  angularVelocity: '弯伸快慢',
  angularAcceleration: '弯伸速度变化',
  linearVelocity: '髋部上下速度',
  linearAcceleration: '髋部上下速度变化'
}
const JOINT_LABELS: Record<Joint, string> = { knee: '膝盖', hip: '髋关节', trunk: '上身' }
const JOINT_ORDER: Joint[] = ['knee', 'hip', 'trunk']

const kinMetrics = computed(() => props.metrics.filter(isKinematicsMetric))

const hasRawAngles = computed(() =>
  props.angles.some(sample => sample.kneeAngle !== null || sample.hipAngle !== null || sample.trunkAngle !== null)
)
const hasKinematicAngles = computed(
  () => props.kinematics?.joints.some(joint => joint.samples.some(sample => sample.angle !== null)) ?? false
)
const hasAngle = computed(() => hasRawAngles.value || hasKinematicAngles.value)
const availableQuantities = computed<Quantity[]>(() => {
  const list: Quantity[] = []
  const joints = props.kinematics?.joints ?? []
  const linear = props.kinematics?.linear?.samples ?? []
  if (hasAngle.value) list.push('angle')
  if (joints.some(joint => joint.samples.some(sample => sample.angularVelocity !== null))) list.push('angularVelocity')
  if (joints.some(joint => joint.samples.some(sample => sample.angularAcceleration !== null)))
    list.push('angularAcceleration')
  if (linear.some(sample => sample.velocity !== null)) list.push('linearVelocity')
  if (linear.some(sample => sample.acceleration !== null)) list.push('linearAcceleration')
  return list
})

const quantity = ref<Quantity>('angle')
const activeQuantity = computed<Quantity>({
  get: () =>
    availableQuantities.value.includes(quantity.value) ? quantity.value : (availableQuantities.value[0] ?? 'angle'),
  set: value => {
    quantity.value = value
  }
})

const primaryJoint = computed<Joint>(
  () => props.kinematics?.primaryJoint ?? (props.action === 'deadlift' ? 'hip' : 'knee')
)
const joint = ref<Joint>(primaryJoint.value)
watch(primaryJoint, value => {
  joint.value = value
})

const isLinear = computed(
  () => activeQuantity.value === 'linearVelocity' || activeQuantity.value === 'linearAcceleration'
)

const availableJoints = computed<Joint[]>(() => {
  if (isLinear.value) return []
  if (activeQuantity.value === 'angle') {
    const present = new Set<Joint>()
    for (const sample of props.angles) {
      if (sample.kneeAngle !== null) present.add('knee')
      if (sample.hipAngle !== null) present.add('hip')
      if (sample.trunkAngle !== null) present.add('trunk')
    }
    for (const series of props.kinematics?.joints ?? []) {
      if (series.samples.some(sample => sample.angle !== null)) present.add(series.joint)
    }
    return JOINT_ORDER.filter(item => present.has(item))
  }
  const present = new Set<Joint>()
  for (const series of props.kinematics?.joints ?? []) {
    const key = activeQuantity.value === 'angularAcceleration' ? 'angularAcceleration' : 'angularVelocity'
    if (series.samples.some(sample => sample[key] !== null)) present.add(series.joint)
  }
  return JOINT_ORDER.filter(item => present.has(item))
})

const activeJoint = computed<Joint>({
  get: () =>
    availableJoints.value.includes(joint.value) ? joint.value : (availableJoints.value[0] ?? primaryJoint.value),
  set: value => {
    joint.value = value
  }
})

const quantityOptions = computed(() =>
  availableQuantities.value.map(id => ({
    id,
    label:
      activeJoint.value === 'trunk' && id === 'angularVelocity'
        ? '倾斜快慢'
        : activeJoint.value === 'trunk' && id === 'angularAcceleration'
          ? '倾斜速度变化'
          : QUANTITY_LABELS[id]
  }))
)
const jointOptions = computed(() => availableJoints.value.map(id => ({ id, label: JOINT_LABELS[id] })))

const currentJoint = computed(() => props.kinematics?.joints.find(series => series.joint === activeJoint.value) ?? null)

/** 力量动作只画识别到的重复区间：视频首尾的起身/离开画面不是这次动作的一部分 */
const repRanges = computed<[number, number][] | null>(() => {
  const reps = props.kinematics?.reps ?? []
  if (props.action === 'running' || !reps.length) return null
  const ranges = reps
    .filter(rep => Number.isFinite(rep.startMs) && Number.isFinite(rep.endMs) && rep.endMs > rep.startMs)
    .map(rep => [rep.startMs, rep.endMs] as [number, number])
  return ranges.length ? ranges : null
})

const withinReps = (points: { timeMs: number; value: number | null }[]) => {
  const ranges = repRanges.value
  if (!ranges) return points
  const padding = 100
  return points.filter(point =>
    ranges.some(([start, end]) => point.timeMs >= start - padding && point.timeMs <= end + padding)
  )
}

const angleOf = (sample: MotionAngleSample, target: Joint): number | null =>
  target === 'hip' ? sample.hipAngle : target === 'trunk' ? sample.trunkAngle : sample.kneeAngle

const currentSeries = computed<{ timeMs: number; value: number | null }[]>(() => {
  const quantityNow = activeQuantity.value
  if (quantityNow === 'angle') {
    if (props.angles.some(sample => angleOf(sample, activeJoint.value) !== null)) {
      return withinReps(
        props.angles.map(sample => ({ timeMs: sample.timeMs, value: angleOf(sample, activeJoint.value) }))
      )
    }
    return withinReps(currentJoint.value?.samples.map(sample => ({ timeMs: sample.timeMs, value: sample.angle })) ?? [])
  }
  if (quantityNow === 'angularVelocity' || quantityNow === 'angularAcceleration') {
    return withinReps(
      currentJoint.value?.samples.map(sample => ({
        timeMs: sample.timeMs,
        value: quantityNow === 'angularVelocity' ? sample.angularVelocity : sample.angularAcceleration
      })) ?? []
    )
  }
  const linear = props.kinematics?.linear
  if (!linear) return []
  return withinReps(
    linear.samples.map(sample => ({
      timeMs: sample.timeMs,
      value: quantityNow === 'linearVelocity' ? sample.velocity : sample.acceleration
    }))
  )
})

const hasCurrentData = computed(() => currentSeries.value.some(point => point.value !== null))
const coverage = computed(() => {
  const points = currentSeries.value
  return points.length ? Math.round((points.filter(point => point.value !== null).length / points.length) * 100) : 0
})

const unit = computed(() => {
  switch (activeQuantity.value) {
    case 'angle':
      return '°'
    case 'angularVelocity':
      return '°/秒'
    case 'angularAcceleration':
      return '°/秒²'
    case 'linearVelocity':
      return '躯干长/秒'
    default:
      return '躯干长/秒²'
  }
})

const digits = computed(() => (activeQuantity.value === 'angle' ? 0 : isLinear.value ? 2 : 1))
const zeroLine = computed(() => activeQuantity.value !== 'angle')
const domain = computed<[number, number] | null>(() =>
  activeQuantity.value === 'angle' ? [0, activeJoint.value === 'trunk' ? 90 : 180] : null
)

const title = computed(() => {
  if (isLinear.value)
    return activeQuantity.value === 'linearVelocity' ? '髋部上下移动有多快' : '髋部上下移动的速度怎样变化'
  const body = JOINT_LABELS[activeJoint.value]
  if (activeQuantity.value === 'angle') return body + (activeJoint.value === 'trunk' ? '倾斜了多少' : '弯曲了多少')
  if (activeJoint.value === 'trunk')
    return '上身' + (activeQuantity.value === 'angularVelocity' ? '倾斜得有多快' : '倾斜速度怎样变化')
  return body + (activeQuantity.value === 'angularVelocity' ? '弯曲或伸直有多快' : '弯伸速度怎样变化')
})

const curveExplanation = computed(() => {
  if (activeQuantity.value === 'angle') {
    if (activeJoint.value === 'trunk') return '接近 0° 时上身接近竖直。数值越大，倾斜越明显。'
    if (activeJoint.value === 'hip') return '角度越小，大腿和上身越靠近。'
    return '角度越小，膝盖越弯。腿伸直时接近 180°。'
  }
  if (activeQuantity.value === 'linearVelocity') return '零线上方在上升，下方在下降。离零线越远，移动越快。'
  if (activeQuantity.value === 'linearAcceleration')
    return '零线上方表示速度正朝上变化，比如上升变快或下降变慢。下方表示朝下变化。'
  if (activeQuantity.value === 'angularAcceleration') {
    return activeJoint.value === 'trunk'
      ? '零线上方表示速度朝更倾斜的方向变化，下方表示朝回正的方向变化。'
      : '零线上方表示速度朝伸直方向变化，下方表示朝弯曲方向变化。实际在弯还是伸，可看「弯伸快慢」。'
  }
  return activeJoint.value === 'trunk'
    ? '零线上方表示倾斜增大，下方表示上身正在回正。离零线越远，变化越快。'
    : '零线上方在伸直，下方在弯曲。离零线越远，弯伸越快。'
})

function describePoint(value: number) {
  const trunk = activeJoint.value === 'trunk'
  if (activeQuantity.value === 'angle') return JOINT_LABELS[activeJoint.value] + '在这一刻的角度'
  if (Number(value.toFixed(digits.value)) === 0) {
    return activeQuantity.value.endsWith('Acceleration') ? '这一刻速度变化很小' : '这一刻的变化很小'
  }
  const positive = value > 0
  if (activeQuantity.value === 'linearVelocity') return positive ? '髋部正在上升' : '髋部正在下降'
  if (activeQuantity.value === 'linearAcceleration') return positive ? '速度朝上变化' : '速度朝下变化'
  if (activeQuantity.value === 'angularAcceleration') {
    if (trunk) return positive ? '速度朝更倾斜的方向变化' : '速度朝回正的方向变化'
    return positive ? '速度朝伸直方向变化' : '速度朝弯曲方向变化'
  }
  if (trunk) return positive ? '上身倾斜正在增大' : '上身正在回正'
  return positive ? '正在伸直' : '正在弯曲'
}

const dataLabel = computed(() => {
  if (isLinear.value || activeQuantity.value === 'angle') return null
  const side = currentJoint.value?.side
  return side === 'left' ? '左侧曲线' : side === 'right' ? '右侧曲线' : null
})

const config = computed(() => configForAction(props.action))
const upLabel = computed(() => config.value?.phaseText.up ?? '起身')

const repBars = computed(() => {
  const reps = props.kinematics?.reps ?? []
  if (reps.length < 2) return []
  const values = reps.flatMap(rep => {
    const value = rep.peakExtensionVelocity
    return value === null || !Number.isFinite(value) ? [] : [{ index: rep.index, value }]
  })
  if (values.length < 2) return []
  const max = Math.max(...values.map(item => item.value), 0.1)
  return values.map(item => ({
    index: item.index,
    value: item.value,
    ratio: Math.max(0, Math.min(1, item.value / max))
  }))
})

const methodNote = computed(() => {
  if (!hasCurrentData.value) return ''
  if (activeQuantity.value === 'angle') return '曲线取自逐帧测量。空白处表示该时段缺少可靠数据。'
  const scaleNote = isLinear.value ? '髋部上下位移以画面里的躯干长度为参照。镜头上下移动也会计入位移。' : ''
  const windowSec = props.kinematics?.quality.windowSec ?? KINEMATICS_CONFIG.windowSec
  const derivativeNote = '速度和加速度从 ' + windowSec + ' 秒拟合窗口计算（Savitzky–Golay）。'
  const noiseNote = activeQuantity.value.endsWith('Acceleration') ? '关键点抖动会影响加速度的读数。' : ''
  return scaleNote + derivativeNote + noiseNote
})
</script>

<style scoped>
.kinematics {
  padding: 16px 18px;
}
.kinematics > h2 {
  margin: 0 0 14px;
  font-size: 18px;
}
.kin-metrics {
  margin-block-end: 18px;
}
.curve-block {
  margin-top: 14px;
}
.curve-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.curve-head h3 {
  margin: 0 0 4px;
  font-size: 16px;
}
.curve-head p {
  margin: 0;
  color: var(--color-text-secondary);
  font-size: 14px;
  line-height: 1.5;
}
.curve-meta {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 2px 8px;
  flex-shrink: 0;
}
.curve-meta span {
  color: var(--color-text-secondary);
  font-size: 12px;
}
.switch-rows {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 10px;
  margin-bottom: 8px;
}
.switch-group {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.switch-chip {
  padding: 3px 10px;
  min-height: var(--target-size);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
  background: var(--color-card);
  color: var(--color-text-secondary);
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition:
    border-color var(--motion-fast),
    background var(--motion-fast);
}
.switch-chip:hover {
  border-color: var(--pole-movement-line);
}
.switch-chip.on {
  border-color: var(--pole-movement-line);
  background: var(--pole-movement-soft);
  color: var(--pole-movement-strong);
}
.muted {
  margin: 0;
  color: var(--color-text-muted);
  font-size: 13px;
  line-height: 1.7;
}
.small {
  font-size: 12px;
}
.rep-bars {
  margin: 12px 0 2px;
  padding-top: 10px;
  border-top: 1px solid var(--color-divider);
}
.rep-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 7px;
}
.rep-head strong {
  font-size: 13px;
}
.rep-head span {
  font-family: var(--font-num);
  font-size: 11px;
  color: var(--color-text-muted);
}
.rep-row {
  display: grid;
  grid-template-columns: 58px 1fr 84px;
  align-items: center;
  gap: 8px;
  margin: 5px 0;
}
.rep-label {
  font-size: 11px;
  color: var(--color-text-muted);
}
.rep-track {
  display: block;
  height: 8px;
  overflow: hidden;
  border-radius: var(--radius-pill);
  background: var(--color-neutral-soft);
}
.rep-track i {
  display: block;
  height: 100%;
  border-radius: var(--radius-pill);
  background: var(--pole-movement);
}
.rep-value {
  font-family: var(--font-num);
  font-size: 11px;
  font-weight: 600;
  text-align: right;
  color: var(--color-text-secondary);
}
.note {
  margin: 8px 0 0;
  font-size: 11px;
  line-height: 1.7;
  color: var(--color-text-muted);
}
.note.warn {
  color: var(--color-caution);
}
@media (max-width: 767px) {
  .kinematics {
    padding: 14px;
  }
  .curve-head {
    flex-direction: column;
    gap: 4px;
  }
  .rep-row {
    grid-template-columns: 52px 1fr 78px;
  }
}
</style>
