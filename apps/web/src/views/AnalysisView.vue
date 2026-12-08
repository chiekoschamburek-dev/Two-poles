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
      subtitle="从相册选视频，在本机查看动作测量、对比和原片回放。"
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
              <strong>{{ item.label }}</strong>
              <small
                >{{ kindLabel(item.kind) }} · {{ viewsLabel(item.views) }} ·
                {{ item.findingsReady ? '关注项' : '只测量' }}</small
              >
            </li>
          </ul>

          <details class="an-guide">
            <summary>拍摄要求</summary>
            <ul>
              <li>手机固定，与髋同高，从正侧方或正前方拍全身（头顶到脚底）。</li>
              <li>深蹲、硬拉拍 3–5 次完整动作；跑姿至少 5 个步态周期，优先跑步机侧拍。</li>
              <li>距离 3–5 米，光线均匀，避免逆光和大面积遮挡。</li>
              <li>
                视频在本机处理，可按需导出关键点记录。{{
                  store.privacy.saveMotionSeriesLocally
                    ? '已开启「保存动作数据」，关节角度等测量数据会保存在本机。'
                    : ''
                }}
              </li>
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
                  <small>{{ record.date.slice(5) }} · {{ record.findings.length }} 项关注</small>
                </span>
                <StatusBadge v-if="record.status === 'low-confidence'" variant="warning">低置信度</StatusBadge>
                <ChevronRight :size="13" class="an-h-chev" />
              </RouterLink>
            </li>
          </ul>
          <p v-else class="an-empty">还没有分析记录。</p>
        </BaseCard>

        <MotionTrendCard v-for="trend in motionTrends" :key="trend.action" :trend="trend" class="trend-card" />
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
                  {{ item.label }}<small v-if="!item.findingsReady" class="chip-note">只测量</small>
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
        <p v-if="!supportsFindings" class="muted">该动作目前只提供测量值，未配置文献阈值，不出关注项。</p>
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
      <BaseCard tone="ink" class="panel result-summary">
        <h2>{{ actionConfirmed ? actionLabel : `疑似${actionLabel}` }}</h2>
        <p v-if="resultViewLabel !== '未知'" class="muted">拍摄角度 {{ resultViewLabel }}</p>
        <p>{{ resultSummary }}</p>
        <p v-if="result.elbowMeasurementSide" class="muted">
          弯举按画面中更清楚的{{ result.elbowMeasurementSide === 'left' ? '左臂' : '右臂' }}统计。
        </p>
        <p v-if="analyzedRangeLabel" class="muted">分析区间 {{ analyzedRangeLabel }}{{ analyzedRangeNote }}</p>
        <p v-if="action === 'squat' && result.partialRepetitions?.length" class="muted">
          另有 {{ result.partialRepetitions.length }} 段未完成或中断的动作。
        </p>
        <p v-if="!supportsFindings && actionTemplate.note" class="muted">{{ actionTemplate.note }}</p>
        <dl v-if="cadence || result.runningPace?.status === 'measured'" class="summary running-summary">
          <div v-if="cadence">
            <dt>步频</dt>
            <dd>
              {{ cadence.value }} <small>{{ cadence.unit }}</small>
            </dd>
          </div>
          <div v-if="result.runningPace?.status === 'measured'">
            <dt>前后速度变化</dt>
            <dd>{{ paceLabel }}</dd>
            <p class="muted">{{ paceRange(result.runningPace.early) }}和{{ paceRange(result.runningPace.late) }}相比</p>
          </div>
        </dl>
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
        <details v-if="result.reps?.length" class="an-guide">
          <summary>逐次测量与回放</summary>
          <ol class="rep-measurements">
            <li v-for="rep in result.reps" :key="rep.index">
              <strong>第 {{ rep.index }} 次</strong>
              <span v-if="rep.phases?.side || rep.measurementSide" class="muted">
                测量侧 {{ (rep.phases?.side ?? rep.measurementSide) === 'left' ? '左侧' : '右侧' }}
              </span>
              <span v-if="rep.quality" class="muted"
                >{{ primaryAngleLabel }}可测画面占 {{ Math.round(rep.quality.primaryCoverage * 100) }}%</span
              >
              <span v-if="rep.bottomPrimaryAngle != null" class="muted"
                >{{ rep.phases ? '最低点膝角' : '最小' + primaryAngleLabel }} {{ rep.bottomPrimaryAngle }}°</span
              >
              <span v-if="rep.endPrimaryAngle != null" class="muted"
                >回位{{ primaryAngleLabel }} {{ rep.endPrimaryAngle }}°</span
              >
              <span v-if="rep.phases && rep.eccentricMs != null" class="muted"
                >下蹲 {{ (rep.eccentricMs / 1000).toFixed(2) }} 秒</span
              >
              <div
                v-if="selectedFile && rep.primaryJoint"
                class="rep-phase-actions"
                role="group"
                :aria-label="'第 ' + rep.index + ' 次动作阶段'"
              >
                <BaseButton
                  v-for="point in repetitionPoints(rep)"
                  :key="point.label"
                  variant="ghost"
                  size="sm"
                  :disabled="point.timeMs === null"
                  @click="reviewRepetition(rep, point)"
                >
                  {{ point.label }} {{ point.timeMs === null ? '未定位' : formatTime(point.timeMs) }}
                </BaseButton>
              </div>
              <p v-if="rep.quality && (rep.quality.withheld.length || !rep.quality.timingObservable)" class="muted">
                {{ rep.quality.hasSampleGap ? '采样有缺口，' : '' }}部分阶段或测量无法确认。
              </p>
            </li>
          </ol>
        </details>
        <details v-if="fragmentReview.length" class="an-guide">
          <summary>片段测量回放</summary>
          <p v-if="result.repCount === 0" class="muted">
            这段视频没有测到完整重复，仍可查看{{ primaryAngleLabel }}的变化。
          </p>
          <p v-else class="muted">逐次动作里关节看不清，这里可以回放视频中关节清楚的画面。</p>
          <div class="rep-phase-actions" role="group" aria-label="片段测量画面">
            <BaseButton
              v-for="point in fragmentReview"
              :key="point.timeMs"
              variant="ghost"
              size="sm"
              @click="openReview(point)"
            >
              {{ point.label }} {{ formatTime(point.timeMs) }}
            </BaseButton>
          </div>
        </details>
        <details v-if="actionTemplate.kind === 'hold'" class="an-guide">
          <summary>支撑过程回放</summary>
          <div v-if="holdReview.length" class="rep-phase-actions" role="group" aria-label="支撑阶段">
            <BaseButton
              v-for="point in holdReview"
              :key="point.label"
              variant="ghost"
              size="sm"
              @click="openReview(point)"
            >
              {{ point.label }} {{ formatTime(point.timeMs) }}
            </BaseButton>
          </div>
          <p v-else class="muted">这段视频里没有找到可测的连续支撑画面。</p>
        </details>
        <details v-if="actionTemplate.kind === 'gait'" class="an-guide">
          <summary>落地过程回放</summary>
          <p v-if="result.gaitReplay?.singleSide" class="muted">
            侧拍自动固定测量{{
              result.gaitReplay.singleSide.side === 'left' ? '左' : '右'
            }}侧。看不清的关节和双侧差值留空。
          </p>
          <p v-if="cadence && result.gaitReplay?.method === 'periodicity'" class="muted">
            步频结合双腿交替摆动的节奏估算。
          </p>
          <p v-else-if="cadence && result.gaitReplay?.method === 'strikes'" class="muted">
            步频根据可见的落地次数和对应片段时长估算。
          </p>
          <div
            v-if="gaitReview.length"
            class="rep-phase-actions gait-replay-points"
            role="group"
            aria-label="估计落地画面"
          >
            <BaseButton
              v-for="point in gaitReview"
              :key="point.label + point.timeMs"
              variant="ghost"
              size="sm"
              @click="openReview(point)"
            >
              {{ point.label }} {{ formatTime(point.timeMs) }}
            </BaseButton>
          </div>
          <p v-else class="muted">这段视频里没有定位到可以回放的落地时刻。</p>
        </details>
      </BaseCard>

      <MotionInterpretationPanel
        :observations="motionObservations"
        :can-replay="!!selectedFile"
        @review="reviewComparison"
      />

      <MotionComparisonPanel
        v-if="selectedFile && comparison"
        :model="comparison"
        :fps="result.fps"
        :capture="captureKeyframes"
        @review="reviewComparison"
      />

      <RunningPacePanel
        v-if="result.runningPace"
        :pace="result.runningPace"
        :range="result.analyzedRange"
        :can-replay="!!selectedFile"
        @seek="reviewMotionTime"
      />

      <BaseCard v-if="reviewSource && reviewTarget" id="motion-review" class="panel" tabindex="-1">
        <MotionReviewPlayer
          :source="reviewSource"
          :duration-seconds="duration"
          :target="reviewTarget"
          :sequence="reviewSequence"
        />
      </BaseCard>

      <BaseCard v-if="measurementMetrics.length" class="panel">
        <h2>动作测量</h2>
        <MotionMetricCards :metrics="measurementMetrics" :action="action" />
      </BaseCard>

      <KinematicsPanel
        v-if="hasKinematicsCard"
        :kinematics="result.kinematics ?? null"
        :angles="angleSamples"
        :metrics="result.metrics"
        :action="action"
        :fps="result.fps"
        :marker-times="markerTimes"
        :can-replay="!!selectedFile"
        @seek="reviewMotionTime"
      />

      <p v-if="hasKinematicsCard" class="curve-note">
        {{ seriesSaved ? '角度与运动学数据已保存在本机，可在设置关闭。' : '角度与运动学曲线仅在本次会话中查看。' }}
      </p>

      <BaseCard v-if="precheckResult.verdict === 'degraded'" class="panel warn-panel">
        <strong>部分测量受限</strong>
        <ul class="warn-list">
          <li v-for="reason in precheckResult.reasons" :key="reason">{{ reason }}</li>
        </ul>
      </BaseCard>

      <BaseCard v-if="supportsFindings && actionConfirmed" class="panel">
        <h2>{{ action === 'running' ? '跑姿观察' : '动作观察' }}</h2>
        <p v-if="!officialFindings.length" class="muted">在这段视频可判断的部分，暂无需要特别留意的动作。</p>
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
          <details class="guide">
            <summary>测量依据</summary>
            <dl>
              <div>
                <dt>实测</dt>
                <dd>{{ formatMeasured(finding) }}</dd>
              </div>
              <div>
                <dt>阈值</dt>
                <dd>{{ finding.thresholdLabel }}</dd>
              </div>
              <div>
                <dt>出处</dt>
                <dd>{{ finding.sourceLabel }}</dd>
              </div>
              <div v-if="finding.confidence !== undefined">
                <dt>置信</dt>
                <dd>
                  <span class="conf" :class="{ low: finding.confidence < 0.5 }">
                    {{ finding.confidence.toFixed(2) }}{{ finding.confidence < 0.5 ? ' · 仅供参考' : '' }}
                  </span>
                </dd>
              </div>
            </dl>
          </details>
        </article>
      </BaseCard>

      <BaseCard v-if="actionConfirmed && referenceFindings.length" class="panel">
        <h2>参考观察 <span class="muted small">证据偏弱，不计入问题数</span></h2>
        <article v-for="(finding, index) in referenceFindings" :key="`ref-${finding.ruleId}-${index}`" class="finding">
          <header>
            <strong>{{ finding.title }}</strong>
            <span>{{ formatTime(finding.timeMs) }}</span>
          </header>
          <p>{{ finding.detail }}</p>
          <details class="guide">
            <summary>测量依据</summary>
            <dl>
              <div>
                <dt>实测</dt>
                <dd>{{ formatMeasured(finding) }}</dd>
              </div>
              <div>
                <dt>阈值</dt>
                <dd>{{ finding.thresholdLabel }}</dd>
              </div>
              <div>
                <dt>出处</dt>
                <dd>{{ finding.sourceLabel }}</dd>
              </div>
            </dl>
          </details>
        </article>
      </BaseCard>

      <RunningArmSwingPanel
        v-if="action === 'running' && resultTrace?.analysis"
        :sequence="resultTrace.analysis.sequence"
        :single-side="result.gaitReplay?.singleSide"
        :capture="captureKeyframes"
      />

      <BaseCard v-if="report && actionConfirmed" class="panel">
        <div class="explain-head">
          <h2>AI 动作解读</h2>
          <button
            type="button"
            class="switch-chip"
            :class="{ on: explanationEnabled }"
            :aria-pressed="explanationEnabled"
            @click="toggleExplanation"
          >
            {{ explanationEnabled ? '已开启' : '开启 AI 解读' }}
          </button>
        </div>
        <p class="explain-note">
          {{
            explanationEnabled
              ? '规则结论已判定完毕，模型只把测量结果换一种说法；开启后仅上传测量数值，不上传视频或画面。'
              : '默认关闭。开启后会把测量数值（不含视频与画面）发到所配置的模型，用于把结论改写得更易读。'
          }}
        </p>
        <p v-if="!report.lines.length" class="muted">
          {{
            supportsFindings
              ? '本次没有命中关注项，没有需要解读的结论。下面是客观测量值。'
              : '该动作只提供测量值，没有关注项可解读。下面是客观测量值。'
          }}
        </p>
        <p v-if="explaining" class="muted">正在生成解读……规则文案已可用。</p>
        <article v-for="line in report.lines" :key="line.id" class="explain-line">
          <strong>{{ line.title }}</strong>
          <p>{{ line.text }}</p>
          <span class="engine-tag">{{ line.engine === 'llm' ? '模型改写' : '规则原文' }}</span>
        </article>
        <p class="disclaimer">{{ report.disclaimer }}</p>
      </BaseCard>

      <BaseCard v-if="skippedRules.length" class="panel">
        <details class="guide">
          <summary>这段视频里没能判断的项目</summary>
          <ul class="warn-list">
            <li v-for="item in skippedRules" :key="item.ruleId">
              {{ skippedRuleLabel(item.ruleId) }}：{{ item.reason }}
            </li>
          </ul>
        </details>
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
import { computed, nextTick, onUnmounted, ref, shallowRef } from 'vue'
import { ChevronRight, Play, Video } from 'lucide-vue-next'
import BaseButton from '@/components/common/BaseButton.vue'
import BaseCard from '@/components/common/BaseCard.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import { useVideoAnalysis, VideoAnalysisError } from '@/composables/useVideoAnalysis'
import type { MotionScanStage } from '@/composables/useMotionAnalysisProcess'
import KinematicsPanel from '@/components/analysis/KinematicsPanel.vue'
import MotionMetricCards from '@/components/analysis/MotionMetricCards.vue'
import MotionAnalysisProcess from '@/components/analysis/MotionAnalysisProcess.vue'
import MotionReviewPlayer from '@/components/analysis/MotionReviewPlayer.vue'
import StatusBadge from '@/components/common/StatusBadge.vue'
import MotionTrendCard from '@/components/reports/MotionTrendCard.vue'
import { useAppStore } from '@/stores/app'
import { useMotionExplanation } from '@/composables/useMotionExplanation'
import { saveAnalysisKeyframe, deleteAnalysisKeyframes } from '@/services/analysisKeyframes'
import { buildSeriesRecord, saveMotionSeries, deleteMotionSeries } from '@/services/motionSeries'
import { buildAllTrends } from '@/services/motionTrends'
import { eventsFromFrames } from '@/services/motionEvents'
import { compactEvidence } from '@/services/motion-engine/evidence/evidence'
import { MOTION_ENGINE_VERSION } from '@/services/motion-engine/core/versions'
import { MOTION_RULES_VERSION } from '@/services/motionRules'
import { toISODate } from '@/utils/time'
import RunningArmSwingPanel from '@/components/analysis/RunningArmSwingPanel.vue'
import RunningPacePanel from '@/components/analysis/RunningPacePanel.vue'
import MotionComparisonPanel from '@/components/analysis/MotionComparisonPanel.vue'
import MotionInterpretationPanel from '@/components/analysis/MotionInterpretationPanel.vue'
import { repRuleForTemplate, templateFor, visibleTemplates } from '@/services/motionTemplates'
import { isKinematicsMetric } from '@/services/motionKinematics'
import type { MotionAngleSample, RepAnalysisRecord } from '@/types/domain'
import {
  measurementAt,
  repetitionRange,
  REPLAY_POINT_LABELS,
  type MotionReviewTarget,
  type ReplayMeasurement
} from '@/services/motion-engine/evidence/measurementReplay'
import { SQUAT_REVIEW_PHASES } from '@/services/motion-engine/evidence/squatComparison'
import { motionComparison } from '@/services/motion-engine/evidence/motionComparison'
import { interpretMotion } from '@/services/motion-engine/evidence/motionInterpretation'
import type { MotionSequence, MotionTrace } from '@/services/motion-engine/pipeline/trace'
import { newId } from '@/utils/id'
import type {
  AnalysisAction,
  AnalysisView,
  MotionAnalysis,
  MotionAnalysisFinding,
  MotionAnalysisResult,
  MotionPrecheckResult
} from '@/types/domain'

type Step = 'pick' | 'prechecked' | 'view-pick' | 'analyzing' | 'result' | 'rejected' | 'error'

const templates = visibleTemplates()
const actionChoices = [...templates, templateFor('walk')]

const disclaimer =
  '规则参考各关注项所列文献，阈值由本项目自行翻译，未经运动医学或体能专业人士审核；结果仅供复盘参考，不构成诊断或训练处方。'

const {
  phase,
  progress,
  statusText,
  duration,
  prepare,
  precheck,
  analyze,
  captureKeyframes,
  cancel,
  dispose,
  capturedFrames,
  capturedTrace,
  process
} = useVideoAnalysis()
const { stages: processStages, samples: processSamples, segments: processSegments, report: processReport } = process

const store = useAppStore()
const explanation = useMotionExplanation()
const { report, explaining } = explanation
const explanationEnabled = computed(() => explanation.settings.value.enabled)
const motionTrends = computed(() => buildAllTrends(store.analyses, store.sessions))
const savedRecordId = ref<string | null>(null)
const seriesSaved = ref(false)

function toggleExplanation() {
  explanation.setEnabled(!explanationEnabled.value)
  if (explanationEnabled.value) void explanation.explain()
}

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
type ReviewPoint = { label: string; timeMs: number | null }
const reviewSource = ref('')
const reviewTarget = ref<MotionReviewTarget | null>(null)
const reviewSequence = shallowRef<MotionSequence>()
const saving = ref(false)
const keyframeUrls = ref<Record<string, string>>({})
/** 取消/换文件/改判都会递增；推理返回后据此判断这次运行是否已被作废 */
let analysisRun = 0
const angleSamples = ref<MotionAngleSample[]>([])
const resultTrace = shallowRef<MotionTrace | null>(null)
const showSquatDepth = computed(() => {
  const view = result.value?.viewEstimate
  return resultTrace.value?.analysis?.view === 'side' && view?.category === 'side' && view.reliability >= 0.6
})
const comparison = computed(() => {
  const analysis = resultTrace.value?.analysis
  return result.value && analysis
    ? motionComparison(analysis.action, analysis.sequence, result.value, showSquatDepth.value)
    : null
})
const motionObservations = computed(() => {
  const analysis = resultTrace.value?.analysis
  return result.value && analysis
    ? interpretMotion({
        action: analysis.action,
        view: analysis.view,
        result: result.value,
        comparison: comparison.value,
        actionConfirmed: actionConfirmed.value
      })
    : []
})
let previousAnalysis: {
  action: AnalysisAction
  confirmed: boolean
  precheck: MotionPrecheckResult
  process: ReturnType<typeof process.snapshot>
} | null = null

const nonKinematicsMetrics = computed(() => (result.value?.metrics ?? []).filter(metric => !isKinematicsMetric(metric)))
const cadence = computed(() =>
  nonKinematicsMetrics.value.find(metric => metric.id === 'metric-cadence' && typeof metric.value === 'number')
)
const measurementMetrics = computed(() =>
  nonKinematicsMetrics.value.filter(
    metric =>
      metric.id !== 'metric-rep-count' &&
      (metric.id !== 'metric-cadence' || !cadence.value) &&
      (metric.id !== 'metric-analyzed-range' || !result.value?.analyzedRange)
  )
)
const paceLabel = computed(() => {
  const pace = result.value?.runningPace
  if (pace?.status !== 'measured') return '此片段无法估计'
  const change = Math.round(pace.changePercent / 5) * 5
  return Math.abs(change) < 10 ? '前后速度接近' : `后段约${change > 0 ? '快' : '慢'} ${Math.abs(change)}%`
})
const paceRange = (range: { startMs: number; endMs: number }) =>
  `${(range.startMs / 1000).toFixed(1)}–${(range.endMs / 1000).toFixed(1)} 秒`
/** 正式关注项 / 参考观察分开呈现：0.45–0.7 的弱证据不冒充问题数 */
const officialFindings = computed(() => (result.value?.findings ?? []).filter(finding => finding.level !== 'reference'))
const referenceFindings = computed(() =>
  (result.value?.findings ?? []).filter(finding => finding.level === 'reference')
)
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
const hasKinematicsCard = computed(
  () =>
    actionTemplate.value.kinematics &&
    (Boolean(result.value?.kinematics) ||
      angleSamples.value.length > 0 ||
      (result.value?.metrics ?? []).some(isKinematicsMetric))
)
const markerTimes = computed(() =>
  (result.value?.findings ?? []).map(finding => finding.timeMs).filter((time): time is number => time !== null)
)

function repetitionPoints(rep: RepAnalysisRecord): ReviewPoint[] {
  const phases = rep.phases
  if (phases) {
    const points: ReviewPoint[] = SQUAT_REVIEW_PHASES.map(({ label, key }) => ({ label, timeMs: phases[key] }))
    if (points.some(point => point.timeMs === null)) {
      points.push({ label: '查看本次片段', timeMs: phases.startMs ?? rep.startMs })
    }
    return points
  }
  const peakLabel =
    rep.primaryJoint === 'elbow' ? '手肘弯得最多时' : rep.primaryJoint === 'hip' ? '髋部弯得最多时' : '膝盖弯得最多时'
  return [
    { label: '开始', timeMs: rep.startMs },
    { label: peakLabel, timeMs: rep.bottomPrimaryAngle != null ? rep.bottomMs : null },
    { label: '回位', timeMs: rep.endMs }
  ]
}

function reviewRepetition(rep: RepAnalysisRecord, point: ReviewPoint) {
  if (point.timeMs === null || !rep.primaryJoint) return
  openReview({
    timeMs: point.timeMs,
    label: point.label,
    repIndex: rep.index,
    measurement: {
      kind: 'joint',
      joint: rep.primaryJoint,
      side: rep.phases ? rep.phases.side : rep.measurementSide,
      range: repetitionRange(rep)
    }
  })
}

async function reviewComparison(target: MotionReviewTarget) {
  openReview(target)
  await nextTick()
  const player = document.getElementById('motion-review')
  player?.focus({ preventScroll: true })
  player?.scrollIntoView({ block: 'nearest' })
}

function reviewMotionTime(timeMs: number, label = '曲线对应画面') {
  openReview({ timeMs, label })
}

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

const busy = computed(
  () =>
    phase.value === 'precheck' || processStages.value.some(stage => stage.id === 'read' && stage.status === 'active')
)
const actionTemplate = computed(() => templateFor(action.value))
const primaryJoint = computed(() => actionTemplate.value.segmentation?.joint)
const primaryAngleLabel = computed(() =>
  primaryJoint.value ? REPLAY_POINT_LABELS[primaryJoint.value] + '角' : '关节角'
)
const fragmentReview = computed<MotionReviewTarget[]>(() => {
  const frames = resultTrace.value?.analysis?.sequence.frames
  const joint = primaryJoint.value
  if (!result.value || !frames?.length || !joint) return []
  if (result.value.reps?.some(rep => (rep.quality?.primaryCoverage ?? 0) > 0)) return []
  const measurement: ReplayMeasurement = {
    kind: 'joint',
    joint,
    side: joint === 'elbow' ? result.value.elbowMeasurementSide : undefined,
    range: { startMs: frames[0].timeMs, endMs: frames[frames.length - 1].timeMs }
  }
  let min: { timeMs: number; angle: number } | undefined
  let max: typeof min
  for (const frame of frames) {
    const angle = measurementAt(frame, measurement)?.angle
    if (angle == null) continue
    if (!min || angle < min.angle) min = { timeMs: frame.timeMs, angle }
    if (!max || angle > max.angle) max = { timeMs: frame.timeMs, angle }
  }
  if (!min || !max) return []
  if (min.angle === max.angle) return [{ timeMs: min.timeMs, label: '查看可测画面', measurement }]
  return [
    { timeMs: min.timeMs, label: primaryAngleLabel.value + '最小', measurement },
    { timeMs: max.timeMs, label: primaryAngleLabel.value + '最大', measurement }
  ].sort((a, b) => a.timeMs - b.timeMs)
})
const holdReview = computed<MotionReviewTarget[]>(() => {
  const range = result.value?.holdRange
  if (!range) return []
  const measurement: ReplayMeasurement = { kind: 'hold', range }
  if (range.startMs === range.endMs) return [{ timeMs: range.startMs, label: '可测支撑画面', measurement }]
  return [
    { timeMs: range.startMs, label: '开始保持', measurement },
    ...(range.sampleTimeMs > range.startMs && range.sampleTimeMs < range.endMs
      ? [{ timeMs: range.sampleTimeMs, label: '保持中', measurement }]
      : []),
    { timeMs: range.endMs, label: '结束保持', measurement }
  ]
})
const gaitReview = computed<MotionReviewTarget[]>(() =>
  (result.value?.gaitReplay?.strikes ?? []).map(strike => ({
    timeMs: strike.timeMs,
    label:
      strike.contactTimeMs === null
        ? (strike.side === 'left' ? '左' : '右') + '脚低点'
        : (strike.side === 'left' ? '左' : '右') + '脚落地估计',
    measurement: { kind: 'strike', strike }
  }))
)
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
    previousAnalysis = {
      action: action.value,
      confirmed: actionConfirmed.value,
      precheck: current,
      process: process.snapshot()
    }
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
  revokeKeyframeUrls()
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
  const confirmedFindings = actionConfirmed.value ? analysisResult.findings : []
  const targetIndexes = confirmedFindings
    .flatMap((finding, index) => (finding.timeMs === null ? [] : [index]))
    .slice(0, 8)
  process.start('capture', targetIndexes.length ? `需要截取 ${targetIndexes.length} 张画面` : undefined)
  const blobs = await captureKeyframes(targetIndexes.map(index => confirmedFindings[index].timeMs as number))
  if (!stillCurrent()) return false

  const kept = await Promise.all(
    targetIndexes.map(async (findingIndex, order) => {
      const blob = blobs[order]
      if (!blob) return null
      const ref = `${id}-f${findingIndex}`
      try {
        await saveAnalysisKeyframe(ref, blob)
        return { findingIndex, ref, blob }
      } catch {
        return null
      }
    })
  )
  function discardKeyframes() {
    void deleteAnalysisKeyframes(kept.flatMap(item => (item ? [item.ref] : []))).catch(() => {})
  }
  if (!stillCurrent()) {
    discardKeyframes()
    return false
  }

  reconcilePrecheck(analysisResult)
  const localSeriesSaved = await persistSeries(id, analysisResult, view)
  if (!stillCurrent()) {
    discardKeyframes()
    if (localSeriesSaved) void deleteMotionSeries([id]).catch(() => {})
    return false
  }

  revokeKeyframeUrls()
  const refs = new Map<number, string>()
  for (const item of kept) {
    if (!item) continue
    refs.set(item.findingIndex, item.ref)
    keyframeUrls.value[item.ref] = URL.createObjectURL(item.blob)
  }
  const findings = confirmedFindings.map((finding, index) => {
    const keyframeRef = refs.get(index)
    return { ...finding, id: `${id}-f${index}`, ...(keyframeRef ? { keyframeRef } : {}) }
  })
  const previousId = savedRecordId.value
  const sessionId = store.analyses.find(record => record.id === previousId)?.sessionId
  const record: MotionAnalysis = {
    id,
    userId,
    date: toISODate(new Date()),
    action: action.value,
    exerciseName: actionLabel.value,
    view,
    status: precheckResult.value?.verdict === 'degraded' ? 'low-confidence' : 'completed',
    lowConfidenceReasons: precheckResult.value?.reasons ?? [],
    findings,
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
  result.value = { ...analysisResult, findings }
  process.finish(
    targetIndexes.length ? `已截取 ${refs.size}/${targetIndexes.length} 张画面` : '本次没有需要截取画面的观察项'
  )
  return true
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
    angleSamples.value = analysisResult.angles ?? []
    resultTrace.value = capturedTrace()
    clearReviewVideo()
    previousAnalysis = null
    step.value = 'result'
    explanation.prepare({
      action: action.value,
      findings: actionConfirmed.value ? analysisResult.findings : [],
      metrics: analysisResult.metrics,
      repCount: analysisResult.repCount,
      gaitCycles: analysisResult.gaitCycles,
      holdSeconds: analysisResult.holdSeconds
    })
    if (actionConfirmed.value && explanationEnabled.value) void explanation.explain()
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
  process.restore(previousAnalysis.process)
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

function formatMeasured(finding: MotionAnalysisFinding): string {
  if (finding.measured === null) return '—'
  return `${finding.measured}${finding.unit ? ` ${finding.unit}` : ''}`
}

onUnmounted(() => {
  analysisRun++
  clearReviewVideo()
  revokeKeyframeUrls()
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
.lab-lower .trend-card {
  grid-column: 1 / -1;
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
.chip-note {
  margin-left: 4px;
  font-size: 9px;
  color: var(--color-text-muted);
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
.warn-panel {
  border-color: var(--color-caution);
  background: var(--color-caution-soft);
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
.rep-measurements {
  display: grid;
  gap: 8px;
}
.rep-measurements li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 12px;
}
.rep-measurements li p {
  flex-basis: 100%;
  margin: 0;
}
.rep-phase-actions {
  flex-basis: 100%;
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.gait-replay-points {
  max-height: 158px;
  overflow-y: auto;
  padding: 2px;
}
.finding {
  padding: 14px 0;
  border-top: 1px solid var(--color-divider);
}
.finding:first-of-type {
  border-top: none;
  padding-top: 0;
}
.finding header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}
.finding header strong {
  font-size: 14px;
}
.finding header span {
  font-family: var(--font-num);
  font-size: 11px;
  color: var(--color-text-muted);
}
.finding p {
  margin: 5px 0 8px;
  font-size: 13px;
  color: var(--color-text-secondary);
  line-height: 1.7;
}
.finding dl {
  display: grid;
  gap: 4px;
  margin: 0;
}
.finding dl div {
  display: grid;
  grid-template-columns: 48px 1fr;
  gap: 8px;
  font-size: 12px;
}
.finding dt {
  color: var(--color-text-muted);
}
.finding dd {
  margin: 0;
  color: var(--color-text-secondary);
}
.disclaimer {
  margin: 2px 2px 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--color-text-muted);
}
.keyframe {
  display: block;
  width: min(100%, 360px);
  margin: 8px 0 10px;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
}
.conf {
  font-family: var(--font-num);
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: var(--pole-movement-strong);
}
.conf.low {
  color: var(--color-text-muted);
  font-weight: 500;
}
.running-summary {
  margin-block: 14px 8px;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
}
.running-summary dd {
  font-size: 18px;
}
.running-summary small {
  font-size: 12px;
  font-weight: 500;
  color: var(--color-text-secondary);
}

@media (max-width: 590px) {
  .video-picker {
    grid-template-columns: 1fr;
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
.explain-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}
.explain-head h2 {
  margin: 0;
  font-size: 16px;
}
.explain-note {
  margin: 0 0 10px;
  font-size: 11px;
  line-height: 1.7;
  color: var(--color-text-muted);
}
.explain-line {
  padding: 10px 0;
  border-top: 1px solid var(--color-divider);
}
.explain-line strong {
  font-size: 13px;
}
.explain-line p {
  margin: 4px 0 6px;
  font-size: 13px;
  line-height: 1.75;
  color: var(--color-text-secondary);
}
.engine-tag {
  display: inline-block;
  padding: 1px 7px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
  font-family: var(--font-num);
  font-size: 9px;
  font-weight: 600;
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
</style>
