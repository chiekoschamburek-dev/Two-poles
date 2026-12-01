<template>
  <div class="analysis-page">
    <PageHeader pole="movement" title="动作分析" flush />

    <RunningSpeedPanel v-if="showRunningSpeed" :initial-file="step === 'result' ? selectedFile : null" @back="showRunningSpeed = false" />

    <template v-else-if="step === 'pick' || step === 'error'">
      <BaseCard>
        <div class="video-picker">
          <div class="video-preview">
            <Video :size="42" aria-hidden="true" />
          </div>
          <div class="pick-actions">
            <div class="video-options">
              <BaseButton :icon="Video" :disabled="busy" aria-describedby="video-constraints" @click="pickFile">
                {{ fileName ? '重新选择' : '选择视频' }}
              </BaseButton>
              <BaseButton variant="secondary" :disabled="busy" @click="showRunningSpeed = true">跑步测速</BaseButton>
              <input
                ref="fileInput"
                type="file"
                hidden
                accept="video/mp4,video/webm,video/quicktime,.mov"
                :disabled="busy"
                @change="onFileChange"
              />
            </div>
            <p id="video-constraints" class="note">MP4、WebM 或 MOV，1–60 秒，最大 200 MB。</p>
            <p v-if="fileName" class="note video-name">{{ fileName }}</p>
            <div v-if="busy" class="an-progress" role="status">
              <span>{{ statusText || '正在检查视频……' }}</span>
              <div class="bar"><i :style="{ width: `${Math.round(progress * 100)}%` }"></i></div>
            </div>
            <p v-if="errorMessage" class="error-line" role="alert">{{ errorMessage }}</p>
            <div v-if="selectedFile && errorMessage" class="video-options">
              <BaseButton variant="secondary" :disabled="busy" @click="retryFile">重试当前视频</BaseButton>
              <BaseButton variant="ghost" :disabled="busy" @click="resetAll">清除</BaseButton>
            </div>
          </div>
        </div>
      </BaseCard>

      <BaseCard class="panel">
        <h2>可分析动作</h2>
        <ul class="supported-list">
          <li v-for="item in templates" :key="item.id">
            <strong>{{ item.label }}</strong>
            <small>{{ kindLabel(item.kind) }} · {{ viewsLabel(item.views) }} · {{ item.findingsReady ? '关注项' : '只测量' }}</small>
          </li>
        </ul>

        <details class="an-guide">
          <summary>拍摄要求</summary>
          <ul>
            <li>手机固定，与髋同高，从正侧方或正前方拍全身（头顶到脚底）。</li>
            <li>深蹲、硬拉拍 3–5 次完整动作；跑姿至少 5 个步态周期，优先跑步机侧拍。</li>
            <li>距离 3–5 米，光线均匀，避免逆光和大面积遮挡。</li>
            <li>视频在本机处理。可按需导出关键点坐标和采样参数用于回放。</li>
          </ul>
        </details>
      </BaseCard>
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
                >{{ item.label }}<small v-if="!item.findingsReady" class="chip-note">只测量</small></button>
              </span>
            </dd>
          </div>
          <div><dt>视角</dt><dd>{{ viewLabel(precheckResult.view) }}</dd></div>
          <div><dt>{{ countLabel }}</dt><dd>{{ countValue }}</dd></div>
          <div><dt>时长</dt><dd>{{ duration.toFixed(1) }} 秒</dd></div>
          <div v-if="analyzedRangeLabel"><dt>分析区间</dt><dd>{{ analyzedRangeLabel }}</dd></div>
        </dl>
        <p v-if="needsActionConfirmation" class="manual-warning" role="status">自动识别不确定：请选择一个动作；未选择前不会开始分析。</p>
        <p v-if="!supportsFindings" class="muted">该动作目前只提供测量值，未配置文献阈值，不出关注项。</p>
        <ul v-if="precheckResult.verdict === 'degraded'" class="warn-list">
          <li v-for="reason in precheckResult.reasons" :key="reason">{{ reason }}</li>
        </ul>
        <div class="actions">
          <BaseButton :disabled="!canStartAnalysis" @click="startAnalysis"><Play :size="16" />{{ canStartAnalysis ? '开始分析' : '先选择动作' }}</BaseButton>
          <BaseButton v-if="previousAnalysis" variant="ghost" @click="restorePreviousAnalysis">返回上次结果</BaseButton>
          <BaseButton variant="ghost" @click="resetAll">换一个视频</BaseButton>
        </div>
      </BaseCard>
    </template>

    <BaseCard v-else-if="step === 'view-pick' && precheckResult" class="panel">
      <h2>先确认拍摄视角</h2>
      <p class="muted">请按视频的实际拍摄方向选择视角。动作未确认时，也请选择视频中的动作。</p>
      <p v-if="precheckResult.suggestedView" class="muted">
        看起来更接近{{ viewLabel(precheckResult.suggestedView) }}（只是建议，以实际机位为准）；选择后结果按低置信度标注。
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
        >{{ item.label }}</button>
      </div>
      <div class="actions">
        <BaseButton v-if="actionTemplate.views.includes('side')" variant="secondary" @click="chooseView('side')">按侧面分析</BaseButton>
        <BaseButton v-if="actionTemplate.views.includes('front')" variant="secondary" @click="chooseView('front')">按正面分析</BaseButton>
        <BaseButton v-if="actionTemplate.views.includes('oblique')" variant="secondary" @click="chooseView('oblique')">按斜侧分析</BaseButton>
      </div>
      <div class="actions">
        <BaseButton v-if="previousAnalysis" variant="ghost" @click="restorePreviousAnalysis">返回上次结果</BaseButton>
        <BaseButton variant="ghost" @click="resetAll">换一个视频</BaseButton>
      </div>
    </BaseCard>

    <BaseCard v-else-if="step === 'analyzing'" class="panel" aria-live="polite">
      <h2>{{ rechecking ? '正在重新检查' : '正在分析' }}</h2>
      <p class="muted">{{ rechecking
        ? '正在按所选动作重新采样视频，完成后才能开始分析……'
        : (saving ? '正在生成关键帧……' : (statusText || '正在逐帧分析……')) }}</p>
      <div class="bar big"><i :style="{ width: `${Math.round(progress * 100)}%` }"></i></div>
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
        >{{ item.label }}</button>
      </div>
    </BaseCard>

    <template v-else-if="step === 'result' && result && precheckResult">
      <BaseCard class="panel result-summary">
        <h2>{{ actionLabel }} · {{ viewLabel(precheckResult.view) }}视角</h2>
        <p>{{ resultSummary }}</p>
        <p v-if="analyzedRangeLabel" class="muted">分析区间 {{ analyzedRangeLabel }}{{ analyzedRangeNote }}</p>
        <p v-if="!supportsFindings && actionTemplate.note" class="muted">{{ actionTemplate.note }}</p>
        <BaseButton v-if="action === 'running' && selectedFile" size="sm" variant="secondary" @click="showRunningSpeed = true">用这段视频测速</BaseButton>
        <details v-if="result.reps?.some(rep => rep.quality)" class="an-guide">
          <summary>逐次测量</summary>
          <ol class="rep-measurements">
            <li v-for="rep in result.reps" :key="rep.index">
              <strong>第 {{ rep.index }} 次</strong>
              <span v-if="rep.quality" class="muted">主关节可测帧 {{ Math.round(rep.quality.primaryCoverage * 100) }}%</span>
              <span v-if="rep.bottomPrimaryAngle != null" class="muted">最小主关节角 {{ rep.bottomPrimaryAngle }}°</span>
              <span v-if="rep.endPrimaryAngle != null" class="muted">回位主关节角 {{ rep.endPrimaryAngle }}°</span>
              <p v-if="rep.quality && (rep.quality.withheld.length || !rep.quality.timingObservable)" class="muted">
                {{ rep.quality.hasSampleGap ? '采样有缺口，' : '' }}部分测量的关键点证据不足。
              </p>
            </li>
          </ol>
        </details>
      </BaseCard>

      <RunningArmSwingPanel v-if="action === 'running' && resultTrace?.analysis"
        :sequence="resultTrace.analysis.sequence" :capture="captureKeyframes" />

      <MotionGlmCard
        :result="result"
        :action="actionLabel"
        :view="viewLabel(precheckResult.view)"
        :supports-findings="supportsFindings"
        :low-confidence="precheckResult.verdict === 'degraded'"
        :limitations="precheckResult.reasons"
      />

      <BaseCard v-if="precheckResult.verdict === 'degraded'" class="panel warn-panel">
        <strong>低置信度结果</strong>
        <ul class="warn-list">
          <li v-for="reason in precheckResult.reasons" :key="reason">{{ reason }}</li>
        </ul>
      </BaseCard>

      <BaseCard class="panel">
        <h2>关注项</h2>
        <p v-if="!supportsFindings" class="muted">该动作目前只提供测量值，未配置文献阈值，不出关注项。下面是对这次动作的客观测量。</p>
        <p v-else-if="!officialFindings.length" class="muted">本次没有命中正式关注项。下面是对这次动作的客观测量。</p>
        <article v-for="(finding, index) in officialFindings" :key="`${finding.ruleId}-${index}`" class="finding">
          <header>
            <strong>{{ finding.title }}</strong>
            <span>{{ formatTime(finding.timeMs) }}</span>
          </header>
          <p>{{ finding.detail }}</p>
          <img
            v-if="finding.keyframeRef && keyframeUrls[finding.keyframeRef]"
            class="keyframe"
            :src="keyframeUrls[finding.keyframeRef]"
            alt="问题时刻的关键帧截图"
            loading="lazy"
          />
          <dl>
            <div><dt>实测</dt><dd>{{ formatMeasured(finding) }}</dd></div>
            <div><dt>阈值</dt><dd>{{ finding.thresholdLabel }}</dd></div>
            <div><dt>出处</dt><dd>{{ finding.sourceLabel }}</dd></div>
            <div v-if="finding.confidence !== undefined">
              <dt>置信</dt>
              <dd>
                <span class="conf" :class="{ low: finding.confidence < 0.5 }">
                  {{ finding.confidence.toFixed(2) }}{{ finding.confidence < 0.5 ? ' · 仅供参考' : '' }}
                </span>
              </dd>
            </div>
          </dl>
        </article>
      </BaseCard>

      <BaseCard v-if="referenceFindings.length" class="panel">
        <h2>参考观察 <span class="muted small">证据偏弱，不计入问题数</span></h2>
        <article v-for="(finding, index) in referenceFindings" :key="`ref-${finding.ruleId}-${index}`" class="finding">
          <header>
            <strong>{{ finding.title }}</strong>
            <span>置信 {{ (finding.confidence ?? 0).toFixed(2) }} · {{ formatTime(finding.timeMs) }}</span>
          </header>
          <p>{{ finding.detail }}</p>
          <dl>
            <div><dt>实测</dt><dd>{{ formatMeasured(finding) }}</dd></div>
            <div><dt>阈值</dt><dd>{{ finding.thresholdLabel }}</dd></div>
            <div><dt>出处</dt><dd>{{ finding.sourceLabel }}</dd></div>
          </dl>
        </article>
      </BaseCard>

      <BaseCard v-if="skippedRules.length" class="panel">
        <h2>未评估项</h2>
        <p class="muted small">当前视角或测量可靠性不足，以下规则本次没有执行；基础测量仍然可用。</p>
        <ul class="warn-list">
          <li v-for="item in skippedRules" :key="item.ruleId">{{ skippedRuleLabel(item.ruleId) }}：{{ item.reason }}</li>
        </ul>
      </BaseCard>

      <KinematicsPanel
        v-if="hasKinematicsCard"
        :kinematics="result.kinematics ?? null"
        :angles="angleSamples"
        :metrics="result.metrics"
        :action="action"
        :fps="result.fps"
        :marker-times="markerTimes"
        @seek="seekToFinding"
      />
      <BaseCard v-if="nonKinematicsMetrics.length" class="panel">
        <h2>测量值</h2>
        <p v-if="!supportsFindings" class="muted small">这些数值没有阈值，不判断好坏；拍摄视角、遮挡与器械会直接影响读数。</p>
        <dl class="metrics">
          <div v-for="metric in nonKinematicsMetrics" :key="metric.id">
            <dt>{{ metric.label }}</dt>
            <dd>{{ metric.value }}<small v-if="metric.unit"> {{ metric.unit }}</small></dd>
          </div>
        </dl>
      </BaseCard>
      <p v-else class="curve-note">运动学指标见上方。</p>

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
            >{{ item.label }}</button>
          </div>
        </details>
        <BaseButton v-if="resultTrace" variant="ghost" @click="downloadTrace(resultTrace)">导出关键点记录</BaseButton>
        <BaseButton variant="secondary" @click="resetAll">换一个视频</BaseButton>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef } from 'vue'
import { Play, Video } from 'lucide-vue-next'
import BaseButton from '@/components/common/BaseButton.vue'
import BaseCard from '@/components/common/BaseCard.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import { useVideoAnalysis, VideoAnalysisError } from '@/composables/useVideoAnalysis'
import KinematicsPanel from '@/components/analysis/KinematicsPanel.vue'
import MotionGlmCard from '@/components/analysis/MotionGlmCard.vue'
import RunningSpeedPanel from '@/components/analysis/RunningSpeedPanel.vue'
import RunningArmSwingPanel from '@/components/analysis/RunningArmSwingPanel.vue'
import { templateFor, visibleTemplates } from '@/services/motionTemplates'
import { isKinematicsMetric } from '@/services/motionKinematics'
import type { MotionAngleSample } from '@/types/domain'
import type { MotionTrace } from '@/services/motion-engine/pipeline/trace'
import { newId } from '@/utils/id'
import type {
  AnalysisAction,
  AnalysisView,
  MotionAnalysisFinding,
  MotionAnalysisResult,
  MotionPrecheckResult
} from '@/types/domain'

type Step = 'pick' | 'prechecked' | 'view-pick' | 'analyzing' | 'result' | 'rejected' | 'error'

const templates = visibleTemplates()
const actionChoices = [...templates, templateFor('walk')]

const disclaimer = '规则参考各关注项所列文献，阈值由本项目自行翻译，未经运动医学或体能专业人士审核；结果仅供复盘参考，不构成诊断或训练处方。'

const { phase, progress, statusText, duration, prepare, precheck, analyze, captureKeyframes, cancel, dispose, capturedTrace } = useVideoAnalysis()

const step = ref<Step>('pick')
const showRunningSpeed = ref(false)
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
const saving = ref(false)
const keyframeUrls = ref<Record<string, string>>({})
/** 取消/换文件/改判都会递增；推理返回后据此判断这次运行是否已被作废 */
let analysisRun = 0
const angleSamples = ref<MotionAngleSample[]>([])
const resultTrace = shallowRef<MotionTrace | null>(null)
let previousAnalysis: { action: AnalysisAction; precheck: MotionPrecheckResult } | null = null

const nonKinematicsMetrics = computed(() => (result.value?.metrics ?? []).filter(metric => !isKinematicsMetric(metric)))
/** 正式关注项 / 参考观察分开呈现：0.45–0.7 的弱证据不冒充问题数 */
const officialFindings = computed(() => (result.value?.findings ?? []).filter(finding => finding.level !== 'reference'))
const referenceFindings = computed(() => (result.value?.findings ?? []).filter(finding => finding.level === 'reference'))
const skippedRules = computed(() => result.value?.skippedRules ?? [])
const skippedRuleLabel = (ruleId: string): string => {
  const titles: Record<string, string> = {
    'SQ-SE-01': '下蹲深度', 'SQ-SE-02': '最低点膝角', 'SQ-SE-03': '躯干前倾', 'SQ-FR-01': '膝内扣',
    'DL-SE-02': '锁定躯干', 'DL-SE-03': '锁定伸髋',
    'RUN-SE-01': '跑步躯干前倾', 'RUN-SE-02': '触地膝角', 'RUN-FR-01': '触地膝内扣',
    'SQ-CN-01': '组内幅度一致性', 'SQ-CN-02': '组内节奏一致性', 'DL-CN-01': '组内锁定一致性'
  }
  return titles[ruleId] ?? ruleId
}
const hasKinematicsCard = computed(() => actionTemplate.value.kinematics && (Boolean(result.value?.kinematics)
  || angleSamples.value.length > 0
  || (result.value?.metrics ?? []).some(isKinematicsMetric)))
const markerTimes = computed(() => (result.value?.findings ?? [])
  .map(finding => finding.timeMs)
  .filter((time): time is number => time !== null))

function seekToFinding(timeMs: number) {
  const match = (result.value?.findings ?? []).find(finding => finding.timeMs === timeMs)
  if (match?.keyframeRef && keyframeUrls.value[match.keyframeRef]) {
    window.open(keyframeUrls.value[match.keyframeRef], '_blank', 'noopener')
  }
}

const busy = computed(() => phase.value === 'precheck' || (!errorMessage.value && statusText.value === '正在读取视频……'))
const actionTemplate = computed(() => templateFor(action.value))
const actionLabel = computed(() => actionTemplate.value.label)
const supportsFindings = computed(() => actionTemplate.value.findingsReady)
const needsActionConfirmation = computed(() => !actionConfirmed.value)
const canStartAnalysis = computed(() => !needsActionConfirmation.value && !rechecking.value)
const countLabel = computed(() =>
  actionTemplate.value.kind === 'gait' ? '步态周期' : actionTemplate.value.kind === 'hold' ? '保持区间' : '完整重复'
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
const viewLabel = (view: AnalysisView | null) => view === 'side' ? '侧面' : view === 'front' ? '正面' : view === 'oblique' ? '斜侧' : '未知'
/** 换动作重跑时，只保留与具体动作无关的原因（可见度、手动视角等） */
function carryOverReasons(reasons: string[]): string[] {
  const actionMarkers = ['未识别到完整重复', '深蹲与硬拉', '步态周期不足', '跑步步态特征',
    '静态保持区间不足', '动作特征不明确', '已按深蹲预检']
  return reasons.filter(reason => !actionMarkers.some(marker => reason.includes(marker)))
}
const kindLabel = (kind: string) => kind === 'gait' ? '步态' : kind === 'hold' ? '静态保持' : '计次'
const viewsLabel = (views: AnalysisView[]) => views.map(view => viewLabel(view)).join(' / ')
const resultSummary = computed(() => {
  if (!result.value) return '已完成分析'
  if (result.value.repCount !== null) return `识别到 ${result.value.repCount} 次完整重复`
  if (result.value.gaitCycles !== null) return `识别到 ${result.value.gaitCycles} 个步态周期`
  if (result.value.holdSeconds !== null && result.value.holdSeconds !== undefined) {
    return `分析区间 ${Math.round(result.value.holdSeconds * 10) / 10} 秒`
  }
  return '已完成分析'
})
/** 分析区间：V2 先粗扫找活跃段，结论要如实说明覆盖了哪几秒 */
const analyzedRangeLabel = computed(() => {
  const range = result.value?.analyzedRange ?? precheckResult.value?.analyzedRange ?? null
  if (!range) return ''
  const seconds = (ms: number) => (Math.max(0, ms) / 1000).toFixed(1)
  return `${seconds(range.startMs)}–${seconds(range.endMs)} 秒`
})
const analyzedRangeNote = computed(() => {
  const range = result.value?.analyzedRange ?? precheckResult.value?.analyzedRange ?? null
  if (!range) return ''
  return range.source === 'whole-clip' ? '（未找到稳定活跃段，按全片统计）' : '（只统计活跃运动段）'
})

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
  if (!rerun && current && current.verdict !== 'rejected'
    && actionTemplate.value.kind === 'gait' && nextTemplate.kind === 'gait') {
    action.value = next
    actionConfirmed.value = true
    const reasons = current.reasons.filter(reason => !reason.includes('请确认视频中是跑步还是步行'))
    precheckResult.value = {
      ...current, action: next, actionConfident: true, reasons,
      verdict: current.view ? (reasons.length ? 'degraded' : 'ok') : 'view-unclear'
    }
    return
  }
  const run = ++analysisRun
  if (rerun && current && result.value) previousAnalysis = { action: action.value, precheck: current }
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
    step.value = verdict === 'rejected'
      ? 'rejected'
      : verdict === 'view-unclear'
        ? 'view-pick'
        : 'prechecked'
  } catch (error) {
    if (isCancelled(error)) return
    errorMessage.value = messageOf(error)
    step.value = 'error'
  } finally {
    rechecking.value = false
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
  angleSamples.value = []
  resultTrace.value = null
}

function revokeKeyframeUrls() {
  for (const url of Object.values(keyframeUrls.value)) URL.revokeObjectURL(url)
  keyframeUrls.value = {}
}

function resetAll() {
  if (phase.value !== 'idle') cancel()
  revokeKeyframeUrls()
  dispose()
  resetState()
}

async function runFile(file: File) {
  dispose()
  resetState()
  selectedFile.value = file
  fileName.value = file.name
  errorMessage.value = ''
  try {
    await prepare(file)
    precheckResult.value = await precheck()
    action.value = precheckResult.value.action ?? 'squat'
    actionConfirmed.value = precheckResult.value.actionConfident
    const verdict = precheckResult.value.verdict
    step.value = verdict === 'rejected'
      ? 'rejected'
      : verdict === 'view-unclear'
        ? 'view-pick'
        : 'prechecked'
  } catch (error) {
    if (isCancelled(error)) return
    errorMessage.value = messageOf(error)
    const fileError = error instanceof VideoAnalysisError
      && ['invalid-type', 'too-large', 'too-long', 'too-short'].includes(error.code)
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

async function captureResult(analysisResult: MotionAnalysisResult, run: number) {
  const targets = analysisResult.findings.filter(finding => finding.timeMs !== null).slice(0, 8)
  const blobs = await captureKeyframes(targets.map(finding => finding.timeMs as number))
  if (run !== analysisRun) return
  revokeKeyframeUrls()
  const urls: Record<string, string> = {}
  const findings = analysisResult.findings.map(finding => {
    const blob = blobs[targets.indexOf(finding)]
    if (!blob) return finding
    const keyframeRef = newId()
    urls[keyframeRef] = URL.createObjectURL(blob)
    return { ...finding, keyframeRef }
  })
  keyframeUrls.value = urls
  result.value = { ...analysisResult, findings }
}

function reconcilePrecheck(analysisResult: MotionAnalysisResult) {
  if (!precheckResult.value) return
  const template = templateFor(action.value)
  let reasons = precheckResult.value.reasons
  if (template.kind === 'gait' && analysisResult.gaitCycles !== null) {
    reasons = reasons.filter(reason => !reason.includes('步态周期不足'))
    if (analysisResult.gaitCycles < 5) {
      reasons.push(`步态周期不足（识别到 ${analysisResult.gaitCycles} 个，至少 5 个），结果置信度低`)
    }
  } else if (template.kind === 'reps' && analysisResult.repCount !== null) {
    reasons = reasons.filter(reason => !reason.includes('未识别到完整重复'))
    if (analysisResult.repCount === 0) {
      reasons.push('未识别到完整重复动作：请完整拍摄至少 1 次动作后重试')
    }
  } else if (template.kind === 'hold' && analysisResult.holdSeconds !== null && analysisResult.holdSeconds !== undefined) {
    reasons = reasons.filter(reason => !reason.includes('静态保持区间不足'))
    if (analysisResult.holdSeconds < 3) {
      reasons.push('静态保持区间不足 3 秒：请拍摄完整的支撑过程后重试')
    }
  }
  precheckResult.value = {
    ...precheckResult.value,
    action: action.value,
    actionConfident: true,
    gaitCycles: analysisResult.gaitCycles ?? precheckResult.value.gaitCycles,
    repCount: analysisResult.repCount ?? precheckResult.value.repCount,
    holdSeconds: analysisResult.holdSeconds ?? precheckResult.value.holdSeconds,
    reasons,
    verdict: reasons.length ? 'degraded' : 'ok'
  }
}

async function startAnalysis() {
  const view = precheckResult.value?.view
  if (!view || needsActionConfirmation.value) return
  const run = ++analysisRun
  rechecking.value = false
  step.value = 'analyzing'
  errorMessage.value = ''
  try {
    const analysisResult = await analyze(action.value, view)
    if (run !== analysisRun) return
    saving.value = true
    await captureResult(analysisResult, run)
    if (run !== analysisRun) return
    reconcilePrecheck(analysisResult)
    angleSamples.value = analysisResult.angles ?? []
    resultTrace.value = capturedTrace()
    previousAnalysis = null
    step.value = 'result'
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
  actionConfirmed.value = true
  previousAnalysis = null
  step.value = 'result'
  return true
}

function handleAnalysisError(error: unknown) {
  if (!isCancelled(error)) errorMessage.value = messageOf(error)
  if (restorePreviousAnalysis()) return
  step.value = isCancelled(error) ? 'prechecked' : 'error'
}

function stopAnalysis() {
  analysisRun++
  rechecking.value = false
  saving.value = false
  cancel()
  if (!restorePreviousAnalysis()) step.value = precheckResult.value ? 'prechecked' : 'pick'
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

function formatMeasured(finding: MotionAnalysisFinding): string {
  if (finding.measured === null) return '—'
  return `${finding.measured}${finding.unit ? ` ${finding.unit}` : ''}`
}

onUnmounted(() => {
  analysisRun++
  revokeKeyframeUrls()
})
</script>

<style scoped>
.analysis-page { display: grid; gap: 12px; max-width: var(--page-max-width); margin-inline: auto; }
.video-picker {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
  gap: 18px;
  align-items: center;
}
.video-preview {
  display: grid;
  place-items: center;
  aspect-ratio: 4/3;
  border-radius: var(--radius-lg);
  background: var(--pole-movement-soft);
  color: var(--pole-movement-strong);
}
.pick-actions { display: grid; gap: 10px; min-inline-size: 0; }
.video-options { display: flex; flex-wrap: wrap; gap: 8px; }
.note { margin: 0; color: var(--color-text-secondary); font-size: .85rem; }
.video-name { overflow-wrap: anywhere; }
.pick-actions .error-line { margin: 0; }
.an-progress { display: grid; gap: 6px; color: var(--color-text-secondary); font-size: .85rem; }

.switch-group { display: inline-flex; flex-wrap: wrap; gap: 5px; margin-left: 8px; vertical-align: middle; }
.switch-chip {
  padding: 3px 10px;
  min-height: var(--target-size);
  border: 1px solid var(--color-border);
  border-radius: 999px;
  background: var(--color-card);
  color: var(--color-text-secondary);
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color var(--motion-fast), background var(--motion-fast);
}
.switch-chip:hover { border-color: var(--pole-movement-line); }
.switch-chip.on { border-color: var(--pole-movement-line); background: var(--pole-movement-soft); color: var(--pole-movement-strong); }
.switch-chip:disabled { opacity: .45; cursor: not-allowed; }
.chip-note { margin-left: 4px; font-size: 8px; color: var(--color-text-muted); }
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
.supported-list strong { font-size: .875rem; }
.supported-list small { color: var(--color-text-secondary); font-size: .75rem; }
.manual-warning { margin: 8px 0 0; padding: 8px 10px; border-radius: var(--radius-sm); background: var(--color-caution-soft); color: var(--color-caution); font-size: 11.5px; line-height: 1.7; }
.rerun-picker { display: inline-block; }
.rerun-picker summary { list-style: none; display: inline-flex; align-items: center; }
.rerun-picker summary::-webkit-details-marker { display: none; }
.rerun-picker .switch-group { display: flex; flex-wrap: wrap; margin: 8px 0 0; }
.bar { height: 6px; border-radius: 999px; background: var(--color-neutral-soft); overflow: hidden; box-shadow: inset 0 0 0 1px var(--color-border); }
.bar.big { height: 10px; margin: 14px 0; }
.bar i { display: block; height: 100%; background: var(--color-ink); transition: width var(--motion-fast); }
.error-line { margin: 10px 0 0; color: var(--color-danger); font-size: 11px; line-height: 1.6; }
.error-list { margin: 0 0 12px; padding-left: 18px; color: var(--color-danger); font-size: 12.5px; line-height: 1.8; }
.an-guide { margin-top: 12px; border-top: 1px solid var(--color-divider); font-size: .85rem; color: var(--color-text-secondary); }
.an-guide summary { min-block-size: 44px; padding-block: 12px; cursor: pointer; font-weight: 600; }
.an-guide ul { padding-inline-start: 18px; list-style: disc; line-height: 1.8; }

.panel h2 { margin: 0 0 12px; font-size: 1.15rem; }
.muted { margin: 0; color: var(--color-text-muted); font-size: 13px; line-height: 1.7; }
.guide { margin-top: 14px; font-size: 12px; color: var(--color-text-secondary); }
.guide summary { cursor: pointer; font-weight: 600; }
.guide ul { margin: 8px 0 0; padding-left: 18px; line-height: 1.8; color: var(--color-text-muted); }
.summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 12px; margin: 0 0 12px; }
.summary div { padding: 10px 12px; border-radius: var(--radius-md); background: var(--color-neutral-soft); }
.summary dt { font-size: 11px; color: var(--color-text-muted); }
.summary dd { margin: 3px 0 0; font-size: 15px; font-weight: 700; }
.warn-panel { border-color: var(--color-caution); background: var(--color-caution-soft); }
.warn-list { margin: 8px 0 0; padding-left: 18px; color: var(--color-caution); font-size: 12.5px; line-height: 1.8; }
.actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 14px; }
.result-summary p { margin: 4px 0 0; }
.rep-measurements { display: grid; gap: 8px; }
.rep-measurements li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 12px; }
.rep-measurements li p { flex-basis: 100%; margin: 0; }
.finding { padding: 14px 0; border-top: 1px solid var(--color-divider); }
.finding:first-of-type { border-top: none; padding-top: 0; }
.finding header { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
.finding header strong { font-size: 14px; }
.finding header span { font-family: var(--font-num); font-size: 11px; color: var(--color-text-muted); }
.finding p { margin: 5px 0 8px; font-size: 13px; color: var(--color-text-secondary); line-height: 1.7; }
.finding dl { display: grid; gap: 4px; margin: 0; }
.finding dl div { display: grid; grid-template-columns: 48px 1fr; gap: 8px; font-size: 12px; }
.finding dt { color: var(--color-text-muted); }
.finding dd { margin: 0; color: var(--color-text-secondary); }
.metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 0; }
.metrics div { padding: 12px 14px; border-radius: var(--radius-md); background: var(--color-neutral-soft); }
.metrics dt { font-size: 11.5px; color: var(--color-text-muted); }
.metrics dd { margin: 4px 0 0; font-family: var(--font-num); font-size: 18px; font-weight: 700; }
.metrics small { font-size: 11px; font-weight: 500; color: var(--color-text-muted); }
.disclaimer { margin: 2px 2px 0; font-size: 11.5px; line-height: 1.7; color: var(--color-text-muted); }
.keyframe { display: block; width: min(100%, 360px); margin: 8px 0 10px; border-radius: var(--radius-md); border: 1px solid var(--color-border); }
.conf { font-family: var(--font-num); font-variant-numeric: tabular-nums; font-weight: 600; color: var(--pole-movement-strong); }
.conf.low { color: var(--color-text-muted); font-weight: 500; }
.curve-note { font-size: 9.5px; color: var(--color-text-muted); margin-left: auto; }

@media (max-width: 590px) { .video-picker { grid-template-columns: 1fr; } }
</style>
