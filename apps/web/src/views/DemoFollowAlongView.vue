<template>
  <div class="follow-page">
    <PageHeader pole="movement" title="跟练" flush />
    <BaseCard class="follow-card">
      <div class="controls">
        <label for="follow-exercise">动作</label>
        <select id="follow-exercise" v-model="exerciseId">
          <option v-for="item in exercises" :key="item.exerciseId" :value="item.exerciseId">{{ item.name }}</option>
        </select>
        <BaseButton v-if="active" variant="secondary" @click="stopCamera">关闭摄像头</BaseButton>
        <BaseButton v-else @click="startCamera">打开摄像头</BaseButton>
      </div>

      <div class="follow-grid">
        <div class="camera-preview">
          <video ref="video" muted playsinline v-show="status === 'live'" aria-label="实时摄像头画面"></video>
          <canvas ref="canvas" v-show="status === 'live'" aria-hidden="true"></canvas>
          <p v-if="status !== 'live'" role="status">{{ cameraHint }}</p>
        </div>

        <div class="count-panel">
          <span>完成次数</span>
          <strong class="count"><output for="follow-exercise" aria-live="polite">{{ count }}</output> <small>次</small></strong>
          <p role="status">{{ movementHint }}</p>
          <p v-if="repMeasurementHint" class="hint">{{ repMeasurementHint }}</p>
          <div class="controls">
            <BaseButton size="sm" variant="secondary" :disabled="status !== 'live' || calibrating" @click="calibrate">校准起始姿势</BaseButton>
            <BaseButton size="sm" variant="ghost" @click="resetCounter">清零</BaseButton>
          </div>
        </div>
      </div>

      <p v-if="errorMessage" class="camera-error" role="alert">{{ errorMessage }}</p>
      <p class="hint">{{ cues[exercise.exerciseId] }} 摄像头画面在设备上处理。</p>
    </BaseCard>

    <BaseCard v-if="example" class="example">
      <h2>动作示范</h2>
      <video :key="example.file" :src="'/demo-videos/' + example.file" controls playsinline muted preload="metadata" :aria-label="exercise.name + '示范'"></video>
      <p class="hint">{{ example.note }} · <a :href="example.source" target="_blank" rel="noopener">视频来源</a></p>
    </BaseCard>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import BaseButton from '@/components/common/BaseButton.vue'
import BaseCard from '@/components/common/BaseCard.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import { usePoseCamera } from '@/composables/usePoseCamera'
import { useRepCounter } from '@/composables/useRepCounter'
import { createLiveJointTracker } from '@/composables/liveJointTracker'
import { demoVideos } from '@/services/demoVideos'
import { MOTION_CONFIGS, repRuleFor } from '@/services/motionConfig'
import { analyzeRep, extractMotionFrame } from '@/services/motionAnalysis'
import { createFrameBuffer } from '@/services/motionEvents'
import { visibleTemplates } from '@/services/motionTemplates'
import type { RepAnalysisRecord } from '@/types/domain'

const cues: Record<string, string> = {
  'ex-squat': '从侧面拍全身，站稳后开始下蹲。',
  'ex-chair-sitstand': '让椅子和全身入镜，先站直再坐下。',
  'ex-stand-curl': '从侧面拍，确保肩、肘、手腕同侧入镜。'
}
const exercises = MOTION_CONFIGS.filter(item => item.exerciseId in cues)
const templates = visibleTemplates()
const exerciseId = ref('ex-squat')
const exercise = computed(() => exercises.find(item => item.exerciseId === exerciseId.value)!)
const example = computed(() => demoVideos[exercise.value.name])
const counter = shallowRef(useRepCounter(repRuleFor(exercise.value, 'realtime')))
const trackerForExercise = () => createLiveJointTracker(exercise.value.joint, exercise.value.minVisibility)
let jointTracker = trackerForExercise()
let latestJointSample: { angle: number | null; visibility: number; timestamp: number } | null = null
const count = computed(() => counter.value.count.value)
const pose = usePoseCamera()
const { status, errorMessage, startingStage } = pose
const video = ref<HTMLVideoElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
const calibrating = ref(false)
const frames = createFrameBuffer()
const latestRep = shallowRef<RepAnalysisRecord>()
const repMeasurementHint = computed(() => {
  const rep = latestRep.value
  if (!rep) return ''
  if (rep.bottomPrimaryAngle == null) return '最近一次已计数，最低点关节角不可测。'
  const jointLabel = rep.primaryJoint === 'elbow' ? '肘角' : '膝角'
  const timing = rep.quality?.timingObservable === false ? ' · 节奏不可测' : ''
  return `最近一次最小${jointLabel} ${rep.bottomPrimaryAngle}°${timing}`
})
const active = computed(() => status.value === 'starting' || status.value === 'live')
const cameraHint = computed(() => {
  if (status.value !== 'starting') return '打开摄像头后在这里查看实时画面'
  return startingStage.value === 'camera' ? '正在等待摄像头权限……' : '正在加载姿态模型……'
})
const movementHint = computed(() => {
  if (status.value !== 'live') return '计数已停止'
  const current = counter.value
  if (current.phase.value === 'occluded') {
    const joints = exercise.value.joint === 'elbow' ? '肩、肘和手腕' : '髋、膝和脚踝'
    return `暂未稳定识别同侧的${joints}。请调整到侧面，避免关节被遮挡。`
  }
  if (current.gate.value) return current.gate.value
  const instruction = exercise.value.phaseText
  return current.phase.value === 'down' ? instruction.up : instruction.down
})
let calibrationRun = 0

function resetCounter() {
  calibrationRun++
  calibrating.value = false
  frames.clear()
  latestRep.value = undefined
  counter.value.reset()
}

watch(exerciseId, () => {
  resetCounter()
  jointTracker = trackerForExercise()
  latestJointSample = null
  counter.value = useRepCounter(repRuleFor(exercise.value, 'realtime'))
})

watch(pose.sample, sample => {
  if (!sample || status.value !== 'live') return
  const element = video.value
  const aspect = element?.videoHeight ? element.videoWidth / element.videoHeight : undefined
  const landmarks = pose.landmarks.value ?? []
  const { angle, visibility, switched } = jointTracker.read(landmarks, sample.timestamp, aspect)
  latestJointSample = { angle, visibility, timestamp: sample.timestamp }
  const current = counter.value
  if (switched) {
    frames.clear()
    current.interrupt('已切换到更清楚的一侧，请回到起始姿势', { clearCalibration: true })
  }
  if (calibrating.value) return
  frames.push(extractMotionFrame(landmarks, sample.timestamp, aspect))
  const { counted } = current.feed(angle, visibility, sample.timestamp)
  const interval = current.lastRep.value
  if (!counted || !interval) return
  const action = templates.find(template => template.exerciseId === exerciseId.value)?.id
  if (action) {
    latestRep.value = analyzeRep(frames.since(interval.startMs), interval, current.count.value, pose.fps.value || 15, action)
  }
}, { flush: 'sync' })

watch(status, (next, previous) => {
  if (previous !== 'live' || next === 'live') return
  calibrationRun++
  calibrating.value = false
  jointTracker = trackerForExercise()
  latestJointSample = null
  frames.clear()
  counter.value.interrupt(null, { clearCalibration: true })
})

async function startCamera() {
  if (video.value && canvas.value) await pose.start(video.value, canvas.value)
}

function stopCamera() {
  pose.stop()
}

async function calibrate() {
  const run = ++calibrationRun
  calibrating.value = true
  frames.clear()
  try {
    await counter.value.calibrate(() => {
      const joint = latestJointSample
      return joint && joint.angle !== null ? { ...joint, angle: joint.angle } : null
    })
  } finally {
    if (run === calibrationRun) calibrating.value = false
  }
}
</script>

<style scoped>
.follow-page { display: grid; gap: 12px; max-width: var(--page-max-width); margin-inline: auto; }
.follow-card, .example { display: grid; gap: 14px; }
.controls { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
select { min-height: 42px; border: 1px solid var(--color-border); border-radius: var(--radius-md); padding: 5px 9px; color: var(--color-ink); background: var(--color-card); }
.follow-grid { display: grid; grid-template-columns: minmax(0, 2fr) minmax(12rem, 1fr); gap: 14px; }
.camera-preview { position: relative; display: grid; place-items: center; aspect-ratio: 4/3; overflow: hidden; border-radius: var(--radius-lg); background: var(--pole-movement-soft); }
.camera-preview video, .camera-preview canvas { position: absolute; width: 100%; height: 100%; object-fit: contain; transform: scaleX(-1); }
.camera-preview p { margin: 0; padding-inline: 12px; text-align: center; }
.count-panel { display: grid; align-content: center; gap: 5px; }
.count-panel p, .hint, .camera-error { margin: 0; }
.count { font: 700 3rem/1.15 var(--font-num); color: var(--pole-movement-strong); }
.count small, .hint { font: .85rem var(--font-family); color: var(--color-text-secondary); }
.camera-error { color: var(--color-danger); }
.example h2 { font-size: 1.12rem; }
.example video { width: 100%; max-height: 320px; border-radius: var(--radius-lg); background: #17191b; }
@media (max-width: 635px) { .follow-grid { grid-template-columns: 1fr; } }
</style>
