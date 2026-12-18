<template>
  <div
    class="analysis-page"
    :data-analysis-step="step"
    :data-video-prepared="duration > 0"
    :data-detected-action="precheckResult?.action ?? undefined"
    :data-action-confident="actionConfirmed"
  >
    <PageHeader
      pole="movement"
      seal="析"
      title="动作分析"
      subtitle="从相册选视频，看完整重复次数、步态周期与 AI 动作分析。"
      flush
    >
      <template #actions>
        <span class="an-chip"><i aria-hidden="true"></i>端侧处理</span>
        <StatusBadge
          v-if="step === 'result' && precheckResult"
          :variant="precheckResult.verdict === 'degraded' ? 'warning' : 'success'"
        >
          {{ precheckResult.verdict === 'degraded' ? '低置信度结果' : '分析完成' }}
        </StatusBadge>
      </template>
    </PageHeader>

    <MotionAnalysisProcess
      v-if="processStages.length"
      :stages="processStages"
      :samples="processSamples"
      :action="action"
      :segments="processSegments"
      :report="processReport"
      :can-review="step === 'result' && !!resultTrace"
      :gait-intervals="step === 'result' && comparison?.kind === 'gait' ? comparison.units : undefined"
      @review="reviewProcessFrame"
    />

    <template v-if="step === 'pick' || step === 'error'">
      <BaseCard tone="ink" class="scan-bay">
        <div class="video-picker">
          <div class="video-preview">
            <Video :size="42" aria-hidden="true" />
          </div>
          <div class="pick-actions">
            <div class="video-options">
              <BaseButton :icon="Video" :disabled="busy" aria-describedby="video-constraints" @click="pickFile">
                {{ fileName ? '重新选择' : '选择视频' }}
              </BaseButton>
              <input
                ref="fileInput"
                type="file"
                hidden
                accept="video/mp4,video/webm,video/quicktime,.mov"
                :disabled="busy"
                @change="onFileChange"
              />
            </div>
            <p id="video-constraints" class="note">可上传当前浏览器能播放的 MP4、WebM 或 MOV。1–60 秒，最大 200 MB。</p>
            <p v-if="fileName" class="note video-name">{{ fileName }}</p>
            <div v-if="busy" class="an-progress">
              <span>{{ statusText || '正在检查视频……' }}</span>
              <progress class="bar" :value="phase === 'precheck' ? progress : undefined" aria-label="预检进度" />
            </div>
            <p v-if="errorMessage" class="error-line" role="alert">{{ errorMessage }}</p>
            <div v-if="selectedFile && errorMessage" class="video-options">
              <BaseButton variant="secondary" :disabled="busy" @click="retryFile">重试当前视频</BaseButton>
              <BaseButton variant="ghost" :disabled="busy" @click="resetAll">清除</BaseButton>
            </div>
          </div>
        </div>
      </BaseCard>

      <div class="lab-lower">
        <BaseCard class="panel">
          <h2>可分析动作</h2>
          <ul class="supported-list">
            <li v-for="item in templates" :key="item.id">
              <strong>{{ item.label }}</strong> <small>{{ kindLabel(item.kind) }} · {{ viewsLabel(item.views) }}</small>
            </li>
          </ul>

          <details class="an-guide">
            <summary>拍摄要求</summary>
            <ul>
              <li>手机固定，与髋同高，从正侧方或正前方拍全身（头顶到脚底）。</li>
              <li>深蹲、硬拉拍 3–5 次完整动作；跑姿至少 5 个步态周期，优先跑步机侧拍。</li>
              <li>距离 3–5 米，光线均匀，避免逆光和大面积遮挡。</li>
              <li>视频只在本机处理，不会上传。</li>
            </ul>
          </details>
        </BaseCard>

        <BaseCard class="panel">
          <div class="an-card-head">
            <h2>历史分析</h2>
            <span>{{ store.analyses.length ? `${store.analyses.length} 条` : '暂无记录' }}</span>
          </div>
          <ul v-if="store.analyses.length" class="an-history">
            <li v-for="record in store.analyses" :key="record.id">
              <RouterLink :to="`/analysis/${record.id}`" class="an-history-link">
                <span class="an-h-ic"><Video :size="14" /></span>
                <span class="an-h-main">
                  <strong>{{ record.exerciseName }} · {{ viewLabel(record.view) }}视角</strong>
                  <small>{{ historyLine(record) }}</small>
                </span>
                <StatusBadge v-if="record.status === 'low-confidence'" variant="warning">低置信度</StatusBadge>
                <ChevronRight :size="13" class="an-h-chev" />
              </RouterLink>
            </li>
          </ul>
          <p v-else class="an-empty">还没有分析记录。</p>
        </BaseCard>
      </div>
    </template>

    <template v-else-if="step === 'prechecked' && precheckResult">
      <BaseCard class="panel">
        <h2>视频可分析</h2>
        <dl class="summary">
          <div>
            <dt>动作</dt>
            <dd>
              <template v-if="actionConfirmed">已确认：{{ actionLabel }}</template>
              <template v-else-if="actionTemplate.kind === 'gait'">检测到步态，建议{{ actionLabel }}</template>
              <template v-else>自动识别不确定：请选择实际动作</template>
              <span class="switch-group" role="group" aria-label="切换动作">
                <button
                  v-for="item in actionChoices"
                  :key="item.id"
                  type="button"
                  class="switch-chip"
                  :class="{ on: actionConfirmed && action === item.id }"
                  :aria-pressed="actionConfirmed && action === item.id"
                  @click="chooseAction(item.id)"
                >
                  {{ item.label }}
                </button>
              </span>
            </dd>
          </div>
          <div>
            <dt>视角</dt>
            <dd>{{ viewLabel(precheckResult.view) }}</dd>
          </div>
          <div>
            <dt>{{ countLabel }}</dt>
            <dd>{{ countValue }}</dd>
          </div>
          <div>
            <dt>时长</dt>
            <dd>{{ duration.toFixed(1) }} 秒</dd>
          </div>
          <div v-if="analyzedRangeLabel">
            <dt>分析区间</dt>
            <dd>{{ analyzedRangeLabel }}</dd>
          </div>
        </dl>
        <p v-if="needsActionConfirmation" class="manual-warning" role="status">
          自动识别不确定：请选择一个动作；未选择前不会开始分析。
        </p>
        <ul v-if="precheckResult.verdict === 'degraded'" class="warn-list">
          <li v-for="reason in precheckResult.reasons" :key="reason">{{ reason }}</li>
        </ul>
        <div class="actions">
          <BaseButton :disabled="!canStartAnalysis" @click="startAnalysis()"
            ><Play :size="16" />{{ canStartAnalysis ? '开始分析' : '先选择动作' }}</BaseButton
          >
          <BaseButton v-if="previousAnalysis" variant="ghost" @click="restorePreviousAnalysis">返回上次结果</BaseButton>
          <BaseButton variant="ghost" @click="resetAll">换一个视频</BaseButton>
        </div>
      </BaseCard>
    </template>

    <BaseCard v-else-if="step === 'view-pick' && precheckResult" class="panel">
      <h2>先确认拍摄视角</h2>
      <p class="muted">请按视频的实际拍摄方向选择视角。动作未确认时，也请选择视频中的动作。</p>
      <p v-if="precheckResult.suggestedView" class="muted">
        看起来更接近{{
          viewLabel(precheckResult.suggestedView)
        }}（只是建议，以实际机位为准）；选择后结果按低置信度标注。
      </p>
      <div class="switch-group" role="group" aria-label="切换动作">
        <button
          v-for="item in actionChoices"
          :key="item.id"
          type="button"
          class="switch-chip"
          :class="{ on: actionConfirmed && action === item.id }"
          :aria-pressed="actionConfirmed && action === item.id"
          @click="chooseAction(item.id)"
        >
          {{ item.label }}
        </button>
      </div>
      <div class="actions">
        <BaseButton v-if="actionTemplate.views.includes('side')" variant="secondary" @click="chooseView('side')"
          >按侧面分析</BaseButton
        >
        <BaseButton v-if="actionTemplate.views.includes('front')" variant="secondary" @click="chooseView('front')"
          >按正面分析</BaseButton
        >
        <BaseButton v-if="actionTemplate.views.includes('oblique')" variant="secondary" @click="chooseView('oblique')"
          >按斜侧分析</BaseButton
        >
      </div>
      <div class="actions">
        <BaseButton v-if="previousAnalysis" variant="ghost" @click="restorePreviousAnalysis">返回上次结果</BaseButton>
        <BaseButton variant="ghost" @click="resetAll">换一个视频</BaseButton>
      </div>
    </BaseCard>

    <BaseCard v-else-if="step === 'analyzing'" class="panel">
      <h2>{{ rechecking ? '正在重新检查' : '正在分析' }}</h2>
      <p class="muted">
        {{
          rechecking
            ? '正在按所选动作重新采样视频，完成后才能开始分析……'
            : saving
              ? '正在整理测量结果和对应画面……'
              : statusText || '正在跟踪关节……'
        }}
      </p>
      <progress class="bar big" :value="saving ? undefined : progress" aria-label="本轮分析进度" />
      <div class="actions">
        <BaseButton variant="ghost" @click="stopAnalysis">取消</BaseButton>
      </div>
    </BaseCard>

    <BaseCard v-else-if="step === 'rejected' && precheckResult" class="panel">
      <h2>这段视频无法分析</h2>
      <ul class="error-list">
        <li v-for="reason in precheckResult.reasons" :key="reason">{{ reason }}</li>
      </ul>
      <details class="guide" open>
        <summary>重拍建议</summary>
        <ul>
          <li>固定手机，与髋同高，从正侧方或正前方拍。</li>
          <li>确保头顶到脚底都在画面内，人与镜头距离 3–5 米。</li>
          <li>光线均匀，避免逆光；选择 mp4 / webm / mov，时长 1–60 秒。</li>
        </ul>
      </details>
      <div class="actions">
        <BaseButton v-if="previousAnalysis" variant="ghost" @click="restorePreviousAnalysis">返回上次结果</BaseButton>
        <BaseButton variant="ghost" @click="downloadTrace(capturedTrace())">导出关键点记录</BaseButton>
        <BaseButton variant="secondary" @click="resetAll">重新选择视频</BaseButton>
      </div>
      <div class="actions">
        <span class="muted">或换一个动作重新检查：</span>
        <button
          v-for="item in actionChoices"
          :key="item.id"
          type="button"
          class="switch-chip"
          :class="{ on: action === item.id }"
          :disabled="action === item.id"
          @click="chooseAction(item.id)"
        >
          {{ item.label }}
        </button>
      </div>
    </BaseCard>

    <template v-else-if="step === 'result' && result && precheckResult">
      <BaseCard class="panel result-summary">
        <span class="eyebrow">分析结果</span>
        <h2>{{ actionConfirmed ? actionLabel : `疑似${actionLabel}` }}</h2>
        <div class="result-count">
          <b>{{ countDisplay.number }}</b>
          <span v-if="countDisplay.unit">{{ countDisplay.unit }}</span>
        </div>
        <p class="result-count-label">{{ countDisplay.label }}</p>
        <p v-if="resultViewLabel !== '未知'" class="muted">拍摄角度 {{ resultViewLabel }}</p>
        <p v-if="analyzedRangeLabel" class="muted">统计区间 {{ analyzedRangeLabel }}</p>
        <p v-if="result.partialRepetitions?.length" class="muted">
          另有 {{ result.partialRepetitions.length }} 段未完成或中断的动作，未计入次数。
        </p>
        <BaseButton
          v-if="!actionConfirmed && actionTemplate.kind === 'gait'"
          size="sm"
          variant="secondary"
          @click="chooseAction(action, true)"
          >确认{{ actionLabel }}</BaseButton
        >
        <BaseButton
          v-if="!actionConfirmed && actionTemplate.kind === 'gait'"
          size="sm"
          variant="ghost"
          @click="chooseAction(action === 'running' ? 'walk' : 'running', true)"
        >
          {{ action === 'running' ? '改为步行' : '改为跑姿' }}
        </BaseButton>
        <BaseCard v-if="skippedRules.length || precheckResult.verdict === 'degraded'" class="inline-note">
          <details>
            <summary>结果可能受这些条件影响</summary>
            <ul class="warn-list">
              <li v-for="reason in precheckResult.reasons" :key="reason">{{ reason }}</li>
              <li v-for="item in skippedRules" :key="item.ruleId">
                {{ skippedRuleLabel(item.ruleId) }}：{{ item.reason }}
              </li>
            </ul>
          </details>
        </BaseCard>
      </BaseCard>

      <BaseCard v-if="aiFrames.length" class="panel replay-card">
        <h2>关键画面</h2>
        <p class="muted">点一下回到原片的对应时刻，自己对照看看。</p>
        <div class="keyframe-actions" role="group" aria-label="关键画面回看">
          <BaseButton
            v-for="frame in aiFrames"
            :key="frame.label + frame.timeMs"
            variant="secondary"
            size="sm"
            @click="reviewFrame(frame)"
          >
            {{ frame.label }} · {{ formatTime(frame.timeMs) }}
          </BaseButton>
        </div>
      </BaseCard>

      <BaseCard v-if="reviewSource && reviewTarget" id="motion-review" class="panel" tabindex="-1">
        <MotionReviewPlayer
          :source="reviewSource"
          :duration-seconds="duration"
          :target="reviewTarget"
          :sequence="reviewSequence"
        />
      </BaseCard>

      <BaseCard class="panel ai-analysis">
        <div class="ai-head">
          <div>
            <span class="eyebrow">AI 动作分析</span>
            <h2>这段动作说明了什么</h2>
          </div>
          <label class="ai-switch">
            <input
              type="checkbox"
              :checked="aiEnabled"
              @change="toggleAiEnabled(($event.target as HTMLInputElement).checked)"
            />
            <span>开启 AI 分析</span>
          </label>
        </div>
        <p class="ai-note">
          AI 会结合本次的测量数据（角度、节奏、规则关注项）和关键截图给出分析，只上传文本与截图，不上传原视频。
        </p>

        <template v-if="!aiEnabled && !aiResult">
          <p class="muted">AI 分析已关闭。开启后会把本次测量数据与关键截图发给当前模型。</p>
        </template>
        <template v-else-if="aiStatus === 'unavailable'">
          <p class="muted">还没有可用的模型，暂时无法生成 AI 分析。可在「设置 → 模型接入」配置后重试。</p>
        </template>
        <template v-else-if="aiStatus === 'running'">
          <p class="ai-running" role="status">正在结合测量数据和关键画面生成分析…</p>
        </template>
        <template v-else-if="aiStatus === 'error'">
          <p class="ai-error" role="alert">{{ aiError }}</p>
          <div class="actions">
            <BaseButton size="sm" @click="runAiAnalysis">重试 AI 分析</BaseButton>
          </div>
        </template>
        <template v-else-if="aiResult">
          <p class="ai-summary">{{ aiResult.summary }}</p>
          <article v-for="(item, index) in aiResult.observations" :key="index" class="ai-observation">
            <h3>{{ item.title }}</h3>
            <p>{{ item.detail }}</p>
            <small v-if="item.basis">依据：{{ item.basis }}</small>
          </article>
          <div v-if="aiResult.suggestions.length" class="ai-suggestions">
            <h3>下一步建议</h3>
            <ul>
              <li v-for="(item, index) in aiResult.suggestions" :key="index">{{ item }}</li>
            </ul>
          </div>
          <p v-if="aiResult.limitations" class="muted">{{ aiResult.limitations }}</p>
          <p class="disclaimer">AI 分析基于姿态测量数据和截图，仅供复盘参考，不构成诊断或训练处方。</p>
          <div class="actions">
            <BaseButton size="sm" variant="ghost" @click="runAiAnalysis">重新分析</BaseButton>
          </div>
        </template>
      </BaseCard>

      <p v-if="errorMessage" class="error-line" role="alert">{{ errorMessage }}</p>
      <p class="disclaimer">{{ disclaimer }}</p>
      <div class="actions">
        <details class="rerun-picker">
          <summary class="switch-chip">识别错了？换一个动作重新分析</summary>
          <div class="switch-group">
            <button
              v-for="item in actionChoices"
              :key="item.id"
              type="button"
              class="switch-chip"
              :class="{ on: action === item.id }"
              :disabled="action === item.id"
              @click="chooseAction(item.id, true)"
            >
              {{ item.label }}
            </button>
          </div>
        </details>
        <BaseButton v-if="resultTrace" variant="ghost" @click="downloadTrace(resultTrace)">导出关键点记录</BaseButton>
        <BaseButton variant="secondary" @click="resetAll">换一个视频</BaseButton>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { ChevronRight, Play, Video } from 'lucide-vue-next'
import { pendingAnalysisVideo, takeAnalysisVideo } from '@/services/analysisIntake'
import BaseButton from '@/components/common/BaseButton.vue'
import BaseCard from '@/components/common/BaseCard.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import { useVideoAnalysis, VideoAnalysisError } from '@/composables/useVideoAnalysis'
import type { MotionScanStage } from '@/composables/useMotionAnalysisProcess'
import MotionAnalysisProcess from '@/components/analysis/MotionAnalysisProcess.vue'
import MotionReviewPlayer from '@/components/analysis/MotionReviewPlayer.vue'
import StatusBadge from '@/components/common/StatusBadge.vue'
import { useAppStore } from '@/stores/app'
import { useMotionAiAnalysis, useMotionAiSettings } from '@/composables/useMotionAiAnalysis'
import { pickMotionAiFrames, type MotionAiFrameInput } from '@/services/motionAiAnalysis'
import { buildSeriesRecord, saveMotionSeries, deleteMotionSeries } from '@/services/motionSeries'
import { eventsFromFrames } from '@/services/motionEvents'
import { compactEvidence } from '@/services/motion-engine/evidence/evidence'
import { MOTION_ENGINE_VERSION } from '@/services/motion-engine/core/versions'
import { MOTION_RULES_VERSION } from '@/services/motionRules'
import { toISODate } from '@/utils/time'
import { repRuleForTemplate, templateFor, visibleTemplates } from '@/services/motionTemplates'
import type { MotionReviewTarget, ReplayMeasurement } from '@/services/motion-engine/evidence/measurementReplay'
import { motionComparison } from '@/services/motion-engine/evidence/motionComparison'
import type { MotionSequence, MotionTrace } from '@/services/motion-engine/pipeline/trace'
import { newId } from '@/utils/id'
import type {
  AnalysisAction,
  AnalysisView,
  MotionAnalysis,
  MotionAnalysisResult,
  MotionPrecheckResult
} from '@/types/domain'

type Step = 'pick' | 'prechecked' | 'view-pick' | 'analyzing' | 'result' | 'rejected' | 'error'

const templates = visibleTemplates()
const actionChoices = [...templates, templateFor('walk')]

const disclaimer = '结果用于复盘参考，不构成诊断或训练处方。'

const {
  phase,
  progress,
  statusText,
  duration,
  prepare,
  precheck,
  analyze,
  captureFrameDataUrls,
  cancel,
  dispose,
  capturedFrames,
  capturedTrace,
  process
} = useVideoAnalysis()
const { stages: processStages, samples: processSamples, segments: processSegments, report: processReport } = process

const store = useAppStore()
const ai = useMotionAiAnalysis()
const { settings: aiSettings, setEnabled: setAiEnabled } = useMotionAiSettings()
const aiEnabled = computed(() => aiSettings.value.enabled)
const aiResult = ai.result
const aiStatus = ai.status
const aiError = ai.error

const savedRecordId = ref<string | null>(null)
const seriesSaved = ref(false)

const step = ref<Step>('pick')
const action = ref<AnalysisAction>('squat')
/** 自动识别不可信时，必须由用户明确选一个动作才能开始分析 */
const actionConfirmed = ref(false)
/** 换动作后正在按新模板重新预检；这期间不允许开始分析，避免拿旧口径起跑 */
const rechecking = ref(false)
const fileName = ref('')
const precheckResult = ref<MotionPrecheckResult | null>(null)
const result = ref<MotionAnalysisResult | null>(null)
const errorMessage = ref('')
const fileInput = ref<HTMLInputElement | null>(null)
const selectedFile = ref<File | null>(null)
const reviewSource = ref('')
const reviewTarget = ref<MotionReviewTarget | null>(null)
const reviewSequence = shallowRef<MotionSequence>()
const saving = ref(false)
/** 取消/换文件/改判都会递增；推理返回后据此判断这次运行是否已被作废 */
let analysisRun = 0
const resultTrace = shallowRef<MotionTrace | null>(null)
/** 关键画面（按时间顺序）与对应截图 data URL：只用于本次结果页与 AI 分析，不落盘 */
const aiFrames = ref<{ timeMs: number; label: string }[]>([])
const aiFrameInputs = ref<MotionAiFrameInput[]>([])

const comparison = computed(() => {
  const analysis = resultTrace.value?.analysis
  return result.value && analysis ? motionComparison(analysis.action, analysis.sequence, result.value, false) : null
})

let previousAnalysis: {
  action: AnalysisAction
  confirmed: boolean
  precheck: MotionPrecheckResult
} | null = null

const skippedRules = computed(() => result.value?.skippedRules ?? [])
const skippedRuleLabel = (ruleId: string): string => {
  const titles: Record<string, string> = {
    'SQ-SE-01': '下蹲深度',
    'SQ-SE-02': '最低点膝角',
    'SQ-SE-03': '躯干前倾',
    'SQ-FR-01': '膝内扣',
    'DL-SE-02': '锁定躯干',
    'DL-SE-03': '锁定伸髋',
    'RUN-SE-01': '跑步躯干前倾',
    'RUN-SE-02': '触地膝角',
    'RUN-FR-01': '触地膝内扣',
    'SQ-CN-01': '组内幅度一致性',
    'SQ-CN-02': '组内节奏一致性',
    'DL-CN-01': '组内锁定一致性'
  }
  return titles[ruleId] ?? ruleId
}

function openReview(target: MotionReviewTarget, sequence = resultTrace.value?.analysis?.sequence) {
  if (!selectedFile.value) return
  if (!reviewSource.value) reviewSource.value = URL.createObjectURL(selectedFile.value)
  reviewSequence.value = sequence
  reviewTarget.value = target
}

function clearReviewVideo() {
  if (reviewSource.value) URL.revokeObjectURL(reviewSource.value)
  reviewSource.value = ''
  reviewTarget.value = null
  reviewSequence.value = undefined
}

/** 从「动作分析过程」里点某一帧核对时，定位到对应扫描阶段的画面序列 */
async function reviewProcessFrame(
  stage: MotionScanStage,
  timeMs: number,
  measurement: Exclude<ReplayMeasurement, { kind: 'strike' }>
) {
  const trace = resultTrace.value
  if (!trace) return
  const sequence =
    stage === 'coarse' ? trace.coarse : stage === 'fine' ? trace.precheck.sequence : trace.analysis?.sequence
  if (!sequence) return
  openReview(
    { timeMs, label: '核对取帧', measurement: { ...measurement, range: sequence.range }, showPose: true },
    sequence
  )
  await nextTick()
  const player = document.getElementById('motion-review')
  player?.focus({ preventScroll: true })
  player?.scrollIntoView({ block: 'start' })
}

const busy = computed(
  () =>
    phase.value === 'precheck' || process.stages.value.some(stage => stage.id === 'read' && stage.status === 'active')
)
const actionTemplate = computed(() => templateFor(action.value))
const actionLabel = computed(() => actionTemplate.value.label)
const needsActionConfirmation = computed(() => !actionConfirmed.value)
const canStartAnalysis = computed(() => !needsActionConfirmation.value && !rechecking.value)
const countLabel = computed(() =>
  actionTemplate.value.kind === 'gait' ? '步态周期' : actionTemplate.value.kind === 'hold' ? '保持时长' : '完整重复'
)
const countValue = computed(() => {
  if (!precheckResult.value) return '—'
  if (precheckResult.value.gaitCycles !== null) return `${precheckResult.value.gaitCycles} 个`
  if (precheckResult.value.holdSeconds !== null && precheckResult.value.holdSeconds !== undefined) {
    return `${precheckResult.value.holdSeconds} 秒`
  }
  if (precheckResult.value.repCount !== null) return `${precheckResult.value.repCount} 次`
  return '—'
})
/** 结果页只突出一个主数字：重复次数、步态周期或保持时长 */
const countDisplay = computed(() => {
  const current = result.value
  if (!current) return { number: '—', unit: '', label: countLabel.value }
  if (actionTemplate.value.kind === 'gait') {
    return { number: current.gaitCycles ?? '—', unit: '个周期', label: `${actionLabel.value}步态周期` }
  }
  if (actionTemplate.value.kind === 'hold') {
    const seconds =
      current.holdSeconds !== null && current.holdSeconds !== undefined
        ? Math.round(current.holdSeconds * 10) / 10
        : '—'
    return { number: seconds, unit: '秒', label: `${actionLabel.value}保持时长` }
  }
  return { number: current.repCount ?? '—', unit: '次', label: `${actionLabel.value}完整重复` }
})
const viewLabel = (view: AnalysisView | null) =>
  view === 'side' ? '侧面' : view === 'front' ? '正面' : view === 'oblique' ? '斜侧' : '未知'
/** 换动作重跑时，只保留与具体动作无关的原因（可见度、手动视角等） */
function carryOverReasons(reasons: string[]): string[] {
  const actionMarkers = [
    '未识别到完整重复',
    '深蹲与硬拉',
    '步态周期不足',
    '跑步步态特征',
    '静态保持区间不足',
    '动作特征不明确',
    '已按深蹲预检'
  ]
  return reasons.filter(reason => !actionMarkers.some(marker => reason.includes(marker)))
}
const resultViewLabel = computed(() => {
  const view = precheckResult.value?.view ?? null
  return view === 'front' && actionTemplate.value.kind === 'gait' ? '正面或背面' : viewLabel(view)
})
const kindLabel = (kind: string) => (kind === 'gait' ? '步态' : kind === 'hold' ? '静态保持' : '计次')
const viewsLabel = (views: AnalysisView[]) => views.map(view => viewLabel(view)).join(' / ')
/** 分析区间：先粗扫找活跃段，结果要如实说明统计了哪几秒 */
const analyzedRangeLabel = computed(() => {
  const range = result.value?.analyzedRange ?? precheckResult.value?.analyzedRange ?? null
  if (!range) return ''
  const seconds = (ms: number) => (Math.max(0, ms) / 1000).toFixed(1)
  return `${seconds(range.startMs)}–${seconds(range.endMs)} 秒`
})
const historyLine = (record: MotionAnalysis): string => {
  const when = record.date.slice(5)
  if (record.aiAnalysis) return `${when} · 有 AI 分析`
  if (record.gaitCycles !== null) return `${when} · ${record.gaitCycles} 个周期`
  if (record.repCount !== null) return `${when} · ${record.repCount} 次`
  return when
}

/**
 * 自动视角判不准时的兜底：用户点一下机位，按所选视角继续。
 * 这不是「猜对了」——降级标注保留，结果页会写明视角由用户指定。
 */
function chooseView(view: AnalysisView) {
  if (!precheckResult.value) return
  precheckResult.value = {
    ...precheckResult.value,
    view,
    verdict: 'degraded',
    reasons: [
      ...precheckResult.value.reasons.filter(reason => !reason.includes('无法自动判定拍摄视角')),
      `视角由你手动指定为${viewLabel(view)}，结果按低置信度标注`
    ]
  }
  step.value = 'prechecked'
}

/**
 * 选动作：预检阶段重新预检，保证次数/步态/保持区间与所选模板一致；
 * 结果页换动作则保留当前结果，直到重跑成功。
 */
async function chooseAction(next: AnalysisAction, rerun = false) {
  if (next === action.value && actionConfirmed.value) return
  const current = precheckResult.value
  const nextTemplate = templateFor(next)
  // 跑走共用同一份步态预检，确认时可以直接保留已有帧和计数。
  if (
    !rerun &&
    current &&
    current.verdict !== 'rejected' &&
    actionTemplate.value.kind === 'gait' &&
    nextTemplate.kind === 'gait'
  ) {
    action.value = next
    actionConfirmed.value = true
    const reasons = current.reasons.filter(reason => !reason.includes('请确认视频中是跑步还是步行'))
    precheckResult.value = {
      ...current,
      action: next,
      actionConfident: true,
      reasons,
      verdict: current.view ? (reasons.length ? 'degraded' : 'ok') : 'view-unclear'
    }
    return
  }
  const run = ++analysisRun
  if (rerun && current && result.value) {
    previousAnalysis = { action: action.value, confirmed: actionConfirmed.value, precheck: current }
  }
  errorMessage.value = ''
  action.value = next
  actionConfirmed.value = true
  if (!selectedFile.value || !precheckResult.value) return
  if (rerun && precheckResult.value.view && nextTemplate.views.includes(precheckResult.value.view)) {
    const carried = carryOverReasons(precheckResult.value.reasons)
    precheckResult.value = {
      ...precheckResult.value,
      action: next,
      actionConfident: true,
      repCount: null,
      gaitCycles: null,
      holdSeconds: null,
      reasons: carried,
      verdict: carried.length ? 'degraded' : 'ok'
    }
    await startAnalysis()
    return
  }
  // 先清掉上一模板的次数/原因，避免重新预检期间继续显示“深蹲 0 次”这类旧口径
  precheckResult.value = {
    ...precheckResult.value,
    action: next,
    actionConfident: true,
    repCount: null,
    gaitCycles: null,
    holdSeconds: null,
    reasons: [],
    verdict: 'ok'
  }
  rechecking.value = true
  step.value = 'analyzing'
  try {
    const updated = await precheck(next)
    if (run !== analysisRun) return
    precheckResult.value = updated
    actionConfirmed.value = true
    const verdict = precheckResult.value.verdict
    step.value = verdict === 'rejected' ? 'rejected' : verdict === 'view-unclear' ? 'view-pick' : 'prechecked'
  } catch (error) {
    if (run !== analysisRun) return
    handleAnalysisError(error)
  } finally {
    if (run === analysisRun) rechecking.value = false
  }
}

function pickFile() {
  fileInput.value?.click()
}

function messageOf(error: unknown): string {
  return error instanceof VideoAnalysisError ? error.message : (error as Error)?.message || '分析失败，请重试'
}

function isCancelled(error: unknown): boolean {
  return error instanceof VideoAnalysisError && error.code === 'cancelled'
}

function resetState() {
  analysisRun++
  clearReviewVideo()
  ai.reset()
  savedRecordId.value = null
  seriesSaved.value = false
  step.value = 'pick'
  precheckResult.value = null
  result.value = null
  errorMessage.value = ''
  fileName.value = ''
  selectedFile.value = null
  actionConfirmed.value = false
  rechecking.value = false
  saving.value = false
  previousAnalysis = null
  resultTrace.value = null
  aiFrames.value = []
  aiFrameInputs.value = []
}

function resetAll() {
  if (phase.value !== 'idle') cancel()
  dispose()
  resetState()
}

async function runFile(file: File) {
  dispose()
  resetState()
  const run = analysisRun
  selectedFile.value = file
  fileName.value = file.name
  errorMessage.value = ''
  try {
    await prepare(file)
    if (run !== analysisRun) return
    const checked = await precheck()
    if (run !== analysisRun) return
    precheckResult.value = checked
    action.value = checked.action ?? 'squat'
    actionConfirmed.value = checked.actionConfident
    const { verdict, view } = checked
    step.value = verdict === 'rejected' ? 'rejected' : verdict === 'view-unclear' ? 'view-pick' : 'prechecked'
    if (verdict === 'rejected') return
    const gait = actionTemplate.value.kind === 'gait'
    const tentativeGait = gait && (checked.gaitCycles ?? 0) > 0
    if (view && (actionConfirmed.value || tentativeGait)) {
      await startAnalysis({ view, allowTentative: tentativeGait })
    } else if (gait && actionConfirmed.value && verdict === 'view-unclear') {
      await startAnalysis({ view: 'oblique' })
    }
  } catch (error) {
    if (run !== analysisRun || isCancelled(error)) return
    process.stop()
    errorMessage.value = messageOf(error)
    const fileError =
      error instanceof VideoAnalysisError && ['invalid-type', 'too-large', 'too-long', 'too-short'].includes(error.code)
    step.value = fileError ? 'pick' : 'error'
  }
}

async function retryFile() {
  if (selectedFile.value) await runFile(selectedFile.value)
}

async function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  await runFile(file)
}

async function persistResult(analysisResult: MotionAnalysisResult, view: AnalysisView, run: number, userId: string) {
  const stillCurrent = () => run === analysisRun && userId === (store.userProfile?.id || 'demo-user')
  const id = newId()
  reconcilePrecheck(analysisResult)
  const localSeriesSaved = await persistSeries(id, analysisResult, view)
  if (!stillCurrent()) {
    if (localSeriesSaved) void deleteMotionSeries([id]).catch(() => {})
    return null
  }
  const previousId = savedRecordId.value
  const sessionId = store.analyses.find(record => record.id === previousId)?.sessionId
  // 关键帧截图不再逐条存档：只取少量关键画面供 AI 分析，记录本身保存文字分析结果
  const record: MotionAnalysis = {
    id,
    userId,
    date: toISODate(new Date()),
    action: action.value,
    exerciseName: actionLabel.value,
    view,
    status: precheckResult.value?.verdict === 'degraded' ? 'low-confidence' : 'completed',
    lowConfidenceReasons: precheckResult.value?.reasons ?? [],
    findings: actionConfirmed.value
      ? analysisResult.findings.map((finding, index) => ({ ...finding, id: `${id}-f${index}` }))
      : [],
    metrics: analysisResult.metrics,
    repCount: analysisResult.repCount,
    gaitCycles: analysisResult.gaitCycles,
    usableRatio: Math.round(analysisResult.usableRatio * 100) / 100,
    ruleVersion: MOTION_RULES_VERSION,
    engineVersion: MOTION_ENGINE_VERSION,
    ...(sessionId ? { sessionId } : {}),
    ...(analysisResult.skippedRules?.length ? { skippedRules: analysisResult.skippedRules } : {}),
    ...(analysisResult.analyzedRange ? { analyzedRange: analysisResult.analyzedRange } : {}),
    ...(analysisResult.evidence ? { evidence: compactEvidence(analysisResult.evidence) } : {}),
    createdAt: new Date().toISOString(),
    _sync: 'pending'
  }
  store.addAnalysis(record)
  if (previousId) store.removeAnalysis(previousId)
  savedRecordId.value = id
  seriesSaved.value = localSeriesSaved
  result.value = analysisResult
  return id
}

async function persistSeries(id: string, analysisResult: MotionAnalysisResult, view: AnalysisView) {
  if (!store.privacy.saveMotionSeriesLocally) return false
  const frames = capturedFrames()
  const fps = analysisResult.fps
  if (!frames.length || !fps) return false
  const template = templateFor(action.value)
  const rule = repRuleForTemplate(template)
  const events = rule && template.segmentation ? eventsFromFrames(frames, rule, template.segmentation.joint).events : []
  try {
    return await saveMotionSeries(
      buildSeriesRecord({
        key: id,
        savedAt: new Date().toISOString(),
        fps,
        action: action.value,
        view,
        ruleVersion: MOTION_RULES_VERSION,
        usableRatio: analysisResult.usableRatio,
        frames,
        angles: analysisResult.angles ?? [],
        reps: analysisResult.reps ?? [],
        events,
        ...(analysisResult.kinematics ? { kinematics: analysisResult.kinematics } : {})
      })
    )
  } catch {
    return false
  }
}

function reconcilePrecheck(analysisResult: MotionAnalysisResult) {
  if (!precheckResult.value) return
  const template = templateFor(action.value)
  let reasons = precheckResult.value.reasons
  if (template.kind === 'gait' && analysisResult.gaitCycles !== null) {
    reasons = reasons.filter(
      reason =>
        !/步态周期不足|无法自动判定拍摄视角/.test(reason) &&
        (!actionConfirmed.value || !reason.includes('请确认视频中是跑步还是步行'))
    )
    if (!actionConfirmed.value && !reasons.some(reason => reason.includes('请确认视频中是跑步还是步行'))) {
      reasons.push('已检测到步态，请确认视频中是跑步还是步行。')
    }
    if (!precheckResult.value.view) reasons.push('拍摄角度不明确，已保留可测的步频和动作数据。')
    if (analysisResult.gaitCycles < 5) {
      reasons.push(`步态周期不足（识别到 ${analysisResult.gaitCycles} 个，至少 5 个），结果置信度低`)
    }
  } else if (template.kind === 'reps' && analysisResult.repCount !== null) {
    reasons = reasons.filter(reason => !reason.includes('未识别到完整重复'))
    if (analysisResult.repCount === 0) {
      reasons.push('未识别到完整重复动作：请完整拍摄至少 1 次动作后重试')
    }
  } else if (
    template.kind === 'hold' &&
    analysisResult.holdSeconds !== null &&
    analysisResult.holdSeconds !== undefined
  ) {
    reasons = reasons.filter(reason => !reason.includes('静态保持区间不足'))
    if (analysisResult.holdSeconds < 3) {
      reasons.push('静态保持区间不足 3 秒：请拍摄完整的支撑过程后重试')
    }
  }
  precheckResult.value = {
    ...precheckResult.value,
    action: action.value,
    actionConfident: actionConfirmed.value,
    gaitCycles: analysisResult.gaitCycles ?? precheckResult.value.gaitCycles,
    repCount: analysisResult.repCount ?? precheckResult.value.repCount,
    holdSeconds: analysisResult.holdSeconds ?? precheckResult.value.holdSeconds,
    reasons,
    verdict: reasons.length ? 'degraded' : 'ok'
  }
}

/** 选代表截图并转成 data URL；只保留在内存，用于本次 AI 分析 */
async function captureAiFrames() {
  if (!result.value) return { frames: [] as { timeMs: number; label: string }[], inputs: [] as MotionAiFrameInput[] }
  const picks = pickMotionAiFrames(result.value, comparison.value)
  if (!picks.length) return { frames: [], inputs: [] }
  const urls = await captureFrameDataUrls(picks.map(frame => frame.timeMs))
  const frames = picks.filter((_, index) => !!urls[index])
  const inputs: MotionAiFrameInput[] = picks.map((frame, index) => ({
    label: frame.label,
    dataUrl: urls[index] ?? null
  }))
  return { frames, inputs }
}

async function runAiAnalysis() {
  const current = result.value
  if (!current) return
  const aiOutput = await ai.run({
    actionLabel: actionLabel.value,
    viewLabel: viewLabel(precheckResult.value?.view ?? null),
    actionConfirmed: actionConfirmed.value,
    action: action.value,
    analysis: {
      ...current,
      findings: actionConfirmed.value ? current.findings : []
    },
    lowConfidenceReasons: precheckResult.value?.reasons ?? [],
    frames: aiFrameInputs.value
  })
  if (aiOutput && savedRecordId.value) {
    store.setAnalysisAiAnalysis(savedRecordId.value, aiOutput)
  }
}

async function toggleAiEnabled(enabled: boolean) {
  setAiEnabled(enabled)
  if (!enabled || !result.value || aiResult.value || aiStatus.value === 'running') return
  if (!aiFrameInputs.value.length) {
    const captured = await captureAiFrames()
    aiFrames.value = captured.frames
    aiFrameInputs.value = captured.inputs
  }
  await runAiAnalysis()
}

function reviewFrame(frame: { timeMs: number; label: string }) {
  openReview({ timeMs: frame.timeMs, label: frame.label })
}

async function startAnalysis(options: { view?: AnalysisView; allowTentative?: boolean } = {}) {
  const view = options.view ?? precheckResult.value?.view
  if (!view || (needsActionConfirmation.value && !options.allowTentative)) return
  const run = ++analysisRun
  rechecking.value = false
  step.value = 'analyzing'
  errorMessage.value = ''
  const userId = store.userProfile?.id || 'demo-user'
  try {
    const analysisResult = await analyze(action.value, view)
    if (run !== analysisRun) return
    saving.value = true
    if (!(await persistResult(analysisResult, view, run, userId))) {
      if (run === analysisRun) stopAnalysis()
      return
    }
    if (run !== analysisRun) return
    resultTrace.value = capturedTrace()
    clearReviewVideo()
    previousAnalysis = null
    ai.reset()
    aiFrames.value = []
    aiFrameInputs.value = []
    step.value = 'result'
    // 结果页先渲染次数/周期；AI 分析在后台自动开始
    if (aiEnabled.value) {
      const captured = await captureAiFrames()
      if (run !== analysisRun) return
      aiFrames.value = captured.frames
      aiFrameInputs.value = captured.inputs
      void runAiAnalysis()
    }
  } catch (error) {
    if (run !== analysisRun) return
    handleAnalysisError(error)
  } finally {
    if (run === analysisRun) saving.value = false
  }
}

function restorePreviousAnalysis(): boolean {
  if (!previousAnalysis) return false
  action.value = previousAnalysis.action
  precheckResult.value = previousAnalysis.precheck
  actionConfirmed.value = previousAnalysis.confirmed
  previousAnalysis = null
  step.value = 'result'
  return true
}

function handleAnalysisError(error: unknown) {
  process.stop()
  if (!isCancelled(error)) errorMessage.value = messageOf(error)
  if (restorePreviousAnalysis()) return
  step.value = isCancelled(error) ? (precheckResult.value?.view ? 'prechecked' : 'view-pick') : 'error'
}

function stopAnalysis() {
  analysisRun++
  rechecking.value = false
  saving.value = false
  cancel()
  if (!restorePreviousAnalysis())
    step.value = !precheckResult.value ? 'pick' : precheckResult.value.view ? 'prechecked' : 'view-pick'
}

function downloadTrace(trace: MotionTrace | null) {
  if (!trace) return
  const url = URL.createObjectURL(new Blob([JSON.stringify(trace)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'twopoles-motion-trace.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function formatTime(ms: number | null): string {
  if (ms === null) return '—'
  const seconds = ms / 1000
  const minutes = Math.floor(seconds / 60)
  const rest = (seconds % 60).toFixed(1).padStart(4, '0')
  return `${minutes}:${rest}`
}

onMounted(() => consumeAnalysisIntake())
watch(pendingAnalysisVideo, () => consumeAnalysisIntake())

/** 助手带视频过来：同一路由时 watch 触发，换路由时 onMounted 触发 */
function consumeAnalysisIntake() {
  const file = takeAnalysisVideo()
  if (file) void runFile(file)
}

onUnmounted(() => {
  analysisRun++
  clearReviewVideo()
})
</script>

<style scoped>
.analysis-page {
  display: grid;
  gap: 12px;
  max-width: var(--page-max-width);
  margin-inline: auto;
}
.scan-bay {
  padding: 22px;
}
.video-picker {
  display: grid;
  grid-template-columns: minmax(260px, 42%) minmax(0, 1fr);
  gap: 22px;
  align-items: center;
}
.video-preview {
  position: relative;
  display: grid;
  place-items: center;
  aspect-ratio: 16/10;
  border-radius: var(--radius-lg);
  border: 1px solid var(--ink-panel-line);
  background:
    radial-gradient(100% 100% at 50% 0%, color-mix(in srgb, var(--pole-movement) 20%, transparent), transparent 66%),
    linear-gradient(160deg, var(--ink-panel-top), var(--ink-panel-bottom));
  color: var(--brand-pole-a-dark);
  overflow: hidden;
}
.video-preview::before,
.video-preview::after {
  content: '';
  position: absolute;
  width: 24px;
  height: 24px;
  border-color: var(--brand-pole-a-dark);
  border-style: solid;
  opacity: 0.7;
}
.video-preview::before {
  top: 14px;
  left: 14px;
  border-width: 1px 0 0 1px;
}
.video-preview::after {
  right: 14px;
  bottom: 14px;
  border-width: 0 1px 1px 0;
}
.scan-bay .note,
.scan-bay .an-progress {
  color: var(--ink-panel-muted);
}
.scan-bay .error-line {
  color: var(--stage-on);
}
.lab-lower {
  display: grid;
  grid-template-columns: 1.05fr 1fr;
  gap: 12px;
  align-items: start;
}
.pick-actions {
  display: grid;
  gap: 10px;
  min-inline-size: 0;
}
.video-options {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.note {
  margin: 0;
  color: var(--color-text-secondary);
  font-size: 14px;
}
.video-name {
  overflow-wrap: anywhere;
}
.pick-actions .error-line {
  margin: 0;
}
.an-progress {
  display: grid;
  gap: 6px;
  color: var(--color-text-secondary);
  font-size: 14px;
}

.switch-group {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-left: 8px;
  vertical-align: middle;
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
.switch-chip:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.supported-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr));
  gap: 8px;
  margin: 0;
}
.supported-list li {
  display: grid;
  gap: 2px;
  padding: 7px 10px;
  border-radius: var(--radius-md);
  background: var(--color-neutral-soft);
}
.supported-list strong {
  font-size: 14px;
}
.supported-list small {
  color: var(--color-text-secondary);
  font-size: 12px;
}
.manual-warning {
  margin: 8px 0 0;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--color-caution-soft);
  color: var(--color-caution);
  font-size: 12px;
  line-height: 1.7;
}
.rerun-picker {
  display: inline-block;
}
.rerun-picker summary {
  list-style: none;
  display: inline-flex;
  align-items: center;
}
.rerun-picker summary::-webkit-details-marker {
  display: none;
}
.rerun-picker .switch-group {
  display: flex;
  flex-wrap: wrap;
  margin: 8px 0 0;
}
.bar {
  display: block;
  width: 100%;
  height: 6px;
  accent-color: var(--pole-movement-strong);
}
.bar.big {
  height: 10px;
  margin: 14px 0;
}
.error-line {
  margin: 10px 0 0;
  color: var(--color-danger);
  font-size: 11px;
  line-height: 1.6;
}
.error-list {
  margin: 0 0 12px;
  padding-left: 18px;
  color: var(--color-danger);
  font-size: 13px;
  line-height: 1.8;
}
.an-guide {
  margin-top: 12px;
  border-top: 1px solid var(--color-divider);
  font-size: 14px;
  color: var(--color-text-secondary);
}
.an-guide summary {
  min-block-size: 44px;
  padding-block: 12px;
  cursor: pointer;
  font-weight: 600;
}
.an-guide ul {
  padding-inline-start: 18px;
  list-style: disc;
  line-height: 1.8;
}

.panel h2 {
  margin: 0 0 12px;
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
  letter-spacing: var(--tracking-tight);
}
.eyebrow {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: var(--tracking-normal);
  color: var(--color-text-muted);
}
.muted {
  margin: 0;
  color: var(--color-text-muted);
  font-size: 13px;
  line-height: 1.7;
}
.guide {
  margin-top: 14px;
  font-size: 12px;
  color: var(--color-text-secondary);
}
.guide summary {
  cursor: pointer;
  font-weight: 600;
}
.guide ul {
  margin: 8px 0 0;
  padding-left: 18px;
  line-height: 1.8;
  color: var(--color-text-muted);
}
.summary {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 12px;
  margin: 0 0 12px;
}
.summary div {
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--color-neutral-soft);
}
.summary dt {
  font-size: 11px;
  color: var(--color-text-muted);
}
.summary dd {
  margin: 3px 0 0;
  font-size: 16px;
  font-weight: 700;
}
.warn-list {
  margin: 8px 0 0;
  padding-left: 18px;
  color: var(--color-caution);
  font-size: 13px;
  line-height: 1.8;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 14px;
}
.result-summary p {
  margin: 4px 0 0;
}
.disclaimer {
  margin: 2px 2px 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--color-text-muted);
}

@media (max-width: 1099px) {
  .video-picker {
    grid-template-columns: 1fr;
  }
  .video-preview {
    max-height: 260px;
  }
  .lab-lower {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 767px) {
  .scan-bay {
    padding: 14px;
  }
  .video-picker {
    gap: 14px;
  }
  .video-preview {
    aspect-ratio: 16/11;
  }
}

.an-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--color-divider);
  margin-bottom: 10px;
}
.an-card-head h2 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: var(--tracking-tight);
}
.an-card-head > span {
  font-family: var(--font-num);
  font-size: 9px;
  letter-spacing: var(--tracking-normal);
  color: var(--color-text-muted);
  white-space: nowrap;
}
.an-history {
  list-style: none;
  margin: 0;
  padding: 0;
}
.an-history li {
  border-top: 1px solid var(--color-divider);
}
.an-history li:first-child {
  border-top: 0;
}
.an-history-link {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 0;
  color: inherit;
  text-decoration: none;
}
.an-history-link:hover .an-h-main strong {
  color: var(--pole-movement-strong);
}
.an-h-ic {
  width: 28px;
  height: 28px;
  flex: none;
  display: grid;
  place-items: center;
  border: 1px solid var(--pole-movement-line);
  border-radius: var(--radius-base);
  background: var(--pole-movement-soft);
  color: var(--pole-movement-strong);
}
.an-h-main {
  flex: 1;
  min-width: 0;
}
.an-h-main strong {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  font-weight: 600;
}
.an-h-main small {
  display: block;
  margin-top: 1px;
  font-size: 9px;
  color: var(--color-text-muted);
}
.an-h-chev {
  flex: none;
  color: var(--color-text-muted);
}
.an-empty {
  margin: 2px 0 0;
  font-size: 11px;
  color: var(--color-text-muted);
}
.an-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 23px;
  padding: 0 8px;
  flex: none;
  border: 1px solid var(--pole-movement-line);
  border-radius: var(--radius-sm);
  background: var(--pole-movement-soft);
  font-family: var(--font-num);
  font-size: 9px;
  font-weight: 600;
  color: var(--pole-movement-strong);
  white-space: nowrap;
}
.an-chip i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
}

.result-count {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-top: 6px;
}
.result-count b {
  font-family: var(--font-num);
  font-size: 44px;
  line-height: 1;
  letter-spacing: var(--tracking-display);
}
.result-count span {
  font-size: 14px;
  color: var(--color-text-secondary);
}
.result-count-label {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--color-text-muted);
}
.inline-note {
  margin-top: 12px;
  padding: 0;
  background: transparent;
  font-size: 12px;
  color: var(--color-text-secondary);
}
.inline-note summary {
  cursor: pointer;
  font-weight: 600;
}
.keyframe-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}
.ai-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.ai-head h2 {
  margin: 4px 0 0;
}
.ai-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--color-text-secondary);
  white-space: nowrap;
  cursor: pointer;
}
.ai-note {
  margin: 6px 0 12px;
  font-size: 12px;
  color: var(--color-text-muted);
  line-height: 1.6;
}
.ai-summary {
  font-size: 16px;
  line-height: 1.75;
  color: var(--color-ink);
  margin: 0 0 12px;
}
.ai-observation {
  padding: 12px 0;
  border-top: 1px dashed var(--color-divider);
}
.ai-observation h3 {
  font-size: 14px;
  margin: 0 0 4px;
}
.ai-observation p {
  margin: 0 0 4px;
  font-size: 13px;
  line-height: 1.7;
  color: var(--color-text-secondary);
}
.ai-observation small {
  font-size: 11px;
  color: var(--color-text-muted);
}
.ai-suggestions {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--color-divider);
}
.ai-suggestions h3 {
  font-size: 13px;
  margin: 0 0 6px;
}
.ai-suggestions ul {
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
  line-height: 1.8;
  color: var(--color-text-secondary);
}
.ai-running,
.ai-error {
  margin: 8px 0;
  font-size: 13px;
}
.ai-error {
  color: var(--color-danger);
}
</style>
