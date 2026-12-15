import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type {
  AdjustmentResolutionEntry,
  AdjustmentResolutions,
  FoodCategory,
  Meal,
  MealItem,
  MealType,
  MotionAnalysis,
  Plan,
  PlanChange,
  PlanCompletionStyle,
  UserProfile,
  Toast,
  TrainingSession,
  SessionFeedback,
  WeighIn,
  SupplementReminder,
  PrivacySettings,
  SpeechSettings,
  PlanItem,
  ThemePreference,
  ModelEnergyEstimate
} from '@/types/domain'
import { newId } from '@/utils/id'
import { analyzeMeal, deriveCompleteness } from '@/services/mealRules'
import { estimateEnergy, unitKey } from '@/services/foodComposition'
import type { EnergyEstimate } from '@/services/foodComposition'
import { clearMealPhotos, deleteMealPhoto } from '@/services/mealPhotos'
import { clearAnalysisKeyframes, deleteAnalysisKeyframes } from '@/services/analysisKeyframes'
import { clearMotionSeries, deleteMotionSeries } from '@/services/motionSeries'
import { buildDayPlan, PLAN_RULES_VERSION, PLAN_VERSION } from '@/services/planRules'
import { findExercise, gateReason } from '@/services/exercises'
import { buildPlanFeedbackMessages, validatePlanFeedback } from '@/services/planFeedback'
import { normalizeProfile } from '@/services/profileRules'
import {
  NO_LLM_DEFAULT,
  buildPlanMessages,
  buildPlanQuestionMessages,
  callPlanProxy,
  canUseLlm,
  desiredWeeklySessions,
  extractJson,
  fetchLlmStatus,
  loadLlmConfig,
  readPlanImage,
  saveLlmConfig,
  validatePlanDraft,
  validatePlanQuestions
} from '@/services/llm'
import type { LlmConfig, LlmDefaultStatus, PlanDraft, PlanDraftState, PlanSourceInput } from '@/services/llm'
import { weekDates, weekStart } from '@/services/weekRules'
import { WELLNESS_DISMISS_KEY } from '@/services/wellnessCards'
import { normalizeAssistantPersona } from '@/services/assistantPersona'
import { toISODate } from '@/utils/time'
import {
  clearStoredState,
  loadStoredState,
  normalizeAdjustmentResolutions,
  saveStoredState,
  clearSyncMeta,
  writeSyncOwner,
  writeResetBackup
} from '@/services/storage'
import {
  addConflict,
  bootstrapSync,
  canUploadRecord,
  clearAllConflicts,
  clearConflict,
  configureSync,
  enqueueSync,
  refreshPending,
  syncState
} from '@/services/sync'
import type { RemoteAdjustmentResolution } from '@/services/api/adjustments'
import { listOutbox, removeOp } from '@/services/outbox'
import type { UploadBatch } from '@/services/sync'
import type { RemoteSyncSnapshot } from '@/services/api/sync'

export interface NewMealInput {
  date: string
  mealType: MealType
  time: string
  items: {
    foodName: string
    category: FoodCategory
    portionSize?: number
    portionUnit?: string
    source?: 'manual' | 'photo'
    photoConfidence?: number
    uncertain?: boolean
    userConfirmed?: boolean
    modelEnergy?: ModelEnergyEstimate
  }[]
  /** 仅本机保存的压缩缩略图；不传则只保存识别结果 */
  photoThumb?: string
  /** 本机原图在 IndexedDB 里的 key */
  photoId?: string
}

export const useAppStore = defineStore('app', () => {
  // === State ===
  const allProfile = ref<UserProfile | null>(null)
  const allSessions = ref<TrainingSession[]>([])
  const allMeals = ref<Meal[]>([])
  const allAnalyses = ref<MotionAnalysis[]>([])
  const allWeighIns = ref<WeighIn[]>([])
  const allSupplements = ref<SupplementReminder[]>([])
  const privacy = ref<PrivacySettings>({
    cameraEnabled: true,
    exportFormat: 'json',
    showEnergyEstimate: false,
    saveFoodPhotoLocally: true,
    saveMotionSeriesLocally: false
  })
  /** F19 语音节奏播报：默认关闭，避免与读屏的 aria-live 双声道同时发声（plan.md §4.4） */
  const speech = ref<SpeechSettings>({ enabled: false, voiceURI: '' })
  const toasts = ref<Toast[]>([])
  const initialized = ref(false)
  /** 首次使用引导完成标记；存在现有 meta key 里，不用字段是否为空来判断 */
  const onboardingCompleted = ref(false)
  /** 被用户收起的解释/洞察类卡片 id。调研结论：这类卡片必须可隐藏，不能常驻占位 */
  const collapsedCards = ref<string[]>([])
  const themePref = ref<ThemePreference>('system')
  /** 计划页标记完成后的整行显示方式；只影响展示，不写进计划数据 */
  const planCompletionStyle = ref<PlanCompletionStyle>('highlight')
  /** 助手说话风格提示词；空串 = 默认风格，只存本机，不进同步与导出 */
  const assistantPersona = ref('')
  const darkMedia = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null
  /** 每周一份当前计划（含版本）；被替换掉的旧版本进 planHistory，永不静默覆盖 */
  const allPlans = ref<Plan[]>([])
  const allPlanHistory = ref<Plan[]>([])
  /** 本机自定的"1 单位 = 几克"，key 见 unitKey()；没填的单位退回演示假设 */
  const unitGrams = ref<Record<string, number>>({})
  /** 已接受/已暂不调整的计划建议；避免同一条证据反复弹卡 */
  const adjustmentResolutions = ref<AdjustmentResolutions>({})
  /** 存储写满只提示一次，避免每次操作都弹同一个错误 */
  let quotaWarned = false

  // === Computed ===
  /**
   * 当前账号可见的档案：换账号后，上一个账号的档案留在本机（登出后还能看到），
   * 但不参与当前账号的展示、计划生成与补传。
   */
  const userProfile = computed({
    get: () => (allProfile.value && belongsToOtherAccount({ userId: allProfile.value.id }) ? null : allProfile.value),
    // 显式赋值（测试夹具、恢复备份）写回原始档案；日常更新走 updateProfile
    set: (value: UserProfile | null) => {
      allProfile.value = value
    }
  })
  const hasProfile = computed(() => !!userProfile.value)
  /** 未完成首次引导时，AppShell 只渲染引导流，不渲染导航与主界面 */
  const hasCompletedOnboarding = computed(() => onboardingCompleted.value)

  // === Actions ===

  /** 把偏好解析成实际主题并落到 &lt;html data-theme&gt;；index.html 里有一份同逻辑的首帧前版本 */
  function applyTheme() {
    const dark = themePref.value === 'dark' || (themePref.value === 'system' && !!darkMedia?.matches)
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }

  function setTheme(pref: ThemePreference) {
    themePref.value = pref
    applyTheme()
    persistState()
  }

  function setPlanCompletionStyle(style: PlanCompletionStyle) {
    planCompletionStyle.value = style
    persistState()
  }

  /** 自定义助手性格：清洗后落盘；下一轮助手对话立即按新风格生效 */
  function setAssistantPersona(text: string) {
    assistantPersona.value = normalizeAssistantPersona(text)
    persistState()
  }

  /**
   * Initialize app from localStorage
   */
  function init() {
    applyTheme()
    // 模型配置单独存一个 key，和 state 分开；读不出来也不影响其余功能
    llmConfig.value = loadLlmConfig()
    void refreshLlmStatus()
    darkMedia?.addEventListener?.('change', applyTheme)
    const data = loadStoredState()
    // 旧档案没有 PB / 极限数组：在这里补齐，页面就不用到处写 `?? []`
    allProfile.value = normalizeProfile(data.profile ?? null)
    allSessions.value = Array.isArray(data.sessions) ? data.sessions : []
    allMeals.value = Array.isArray(data.meals) ? data.meals : []
    allAnalyses.value = Array.isArray(data.analyses) ? data.analyses : []
    allWeighIns.value = Array.isArray(data.weighIns) ? data.weighIns : []
    allSupplements.value = Array.isArray(data.supplements)
      ? data.supplements.filter(
          item =>
            item &&
            typeof item.name === 'string' &&
            item.name.trim() !== '' &&
            Array.isArray(item.times) &&
            item.times.length > 0
        )
      : []
    if (data.privacy) privacy.value = { ...privacy.value, ...data.privacy }
    if (data.speech && typeof data.speech.enabled === 'boolean') {
      speech.value = {
        enabled: data.speech.enabled,
        voiceURI: typeof data.speech.voiceURI === 'string' ? data.speech.voiceURI : ''
      }
    }
    if (Array.isArray(data.collapsed)) collapsedCards.value = data.collapsed
    if (data.theme === 'light' || data.theme === 'dark' || data.theme === 'system') themePref.value = data.theme
    planCompletionStyle.value = data.planCompletionStyle === 'strike' ? 'strike' : 'highlight'
    assistantPersona.value = normalizeAssistantPersona(data.assistantPersona)
    applyTheme()
    if (Array.isArray(data.plans)) allPlans.value = data.plans
    if (Array.isArray(data.planHistory)) allPlanHistory.value = data.planHistory
    if (data.unitGrams && typeof data.unitGrams === 'object') {
      const clean: Record<string, number> = {}
      // 上限只防手滑（1 碗 = 5 kg），不是营养判断
      for (const [k, v] of Object.entries(data.unitGrams)) if (typeof v === 'number' && v > 0 && v <= 5000) clean[k] = v
      unitGrams.value = clean
    }
    if (data.adjustmentResolutions && typeof data.adjustmentResolutions === 'object') {
      // 旧版本只有裸字符串，新版本是 { status, updatedAt }；统一格式在 storage 里做完
      adjustmentResolutions.value = normalizeAdjustmentResolutions(data.adjustmentResolutions)
    }
    // 老版本没有完成标记：已有档案/记录的用户视为已完成，避免升级后被强制走引导；
    // 真正的新用户（本机没有任何数据）从引导流开始。
    const storedOnboarding = data.onboardingCompleted
    const hasExistingData =
      !!allProfile.value ||
      allSessions.value.length > 0 ||
      allMeals.value.length > 0 ||
      allAnalyses.value.length > 0 ||
      allPlans.value.length > 0 ||
      allPlanHistory.value.length > 0
    onboardingCompleted.value = typeof storedOnboarding === 'boolean' ? storedOnboarding : hasExistingData
    initialized.value = true
    // 迁移结果显式落盘：之后判断只看标记，不再依赖"有没有档案/记录"。
    if (typeof storedOnboarding !== 'boolean') persistState()
    configureSyncHandlers()
    void bootstrapSync()
  }

  /**
   * Save state to localStorage
   */
  function persistState() {
    const state = {
      profile: allProfile.value,
      sessions: allSessions.value,
      meals: allMeals.value,
      analyses: allAnalyses.value,
      weighIns: allWeighIns.value,
      supplements: allSupplements.value,
      privacy: privacy.value,
      speech: speech.value,
      collapsed: collapsedCards.value,
      theme: themePref.value,
      planCompletionStyle: planCompletionStyle.value,
      assistantPersona: assistantPersona.value,
      onboardingCompleted: onboardingCompleted.value,
      plans: allPlans.value,
      planHistory: allPlanHistory.value,
      unitGrams: unitGrams.value,
      adjustmentResolutions: adjustmentResolutions.value
    }
    const failed = saveStoredState(state)
    if (failed.length) {
      console.error('Failed to persist state to localStorage:', failed)
      // 缩略图会让状态变大；写满时报出来，而不是静默以为已保存
      if (!quotaWarned) {
        quotaWarned = true
        showToast({
          type: 'error',
          title: '本机存储写入失败',
          message: '可能是饮食照片缩略图占满了浏览器存储。可在设置里关闭缩略图保存，或先导出并清理旧记录。',
          duration: 7000
        })
      }
    } else {
      quotaWarned = false
    }
  }

  // ——— 同步层：本机优先，登录后在后台拉取/补传 ———
  /** 新记录的归属：登录后一定是当前账号，避免换号时被本地档案的旧 id 带跑 */
  function currentUserId(): string {
    return syncState.user?.id || allProfile.value?.id || 'demo-user'
  }

  /**
   * 已经属于另一个账号的记录：只留在本机，补传与回写都要跳过。
   * 与 adoptingLocalData 无关——首次接管只接纳没有归属的旧记录，不能顺手接管另一个账号。
   */
  function belongsToOtherAccount(item: { userId?: string }): boolean {
    if (!syncState.user) return false
    const owner = item.userId
    return !!owner && owner !== 'demo-user' && owner !== syncState.user.id
  }

  // ——— 对外可见的数据：换账号后只展示当前账号与未归属的记录，另一个账号的留在本机但不上屏 ———
  const sessions = computed(() => allSessions.value.filter(item => !belongsToOtherAccount(item)))
  const meals = computed(() => allMeals.value.filter(item => !belongsToOtherAccount(item)))
  const analyses = computed(() => allAnalyses.value.filter(item => !belongsToOtherAccount(item)))
  /** 体重按日期倒序；同一天只有一条（录入时覆盖），趋势与列表都读这一份。 */
  const weighIns = computed(() =>
    allWeighIns.value
      .filter(item => !belongsToOtherAccount(item))
      .slice()
      .sort((a, b) => b.date.localeCompare(a.date))
  )
  /** 补剂提醒：按账号过滤，换号后不展示上一个账号的提醒 */
  const supplements = computed(() => allSupplements.value.filter(item => !belongsToOtherAccount(item)))
  const plans = computed(() => allPlans.value.filter(item => !belongsToOtherAccount(item)))
  const planHistory = computed(() => allPlanHistory.value.filter(item => !belongsToOtherAccount(item)))

  /** 本机所有账号的餐食照片 id：清理孤儿原图时不能只看当前账号，否则会误删另一个账号的图。 */
  const mealPhotoIds = computed(() => allMeals.value.map(item => item.photoId).filter((id): id is string => !!id))

  /** 换账号后本机仍留着的另一个账号的记录：不上传，但要让用户看得见、可显式并入 */
  const foreignRecordCount = computed(() => {
    if (!syncState.user) return 0
    return (
      allSessions.value.filter(item => belongsToOtherAccount(item)).length +
      allMeals.value.filter(item => belongsToOtherAccount(item)).length +
      allAnalyses.value.filter(item => belongsToOtherAccount(item)).length +
      allWeighIns.value.filter(item => belongsToOtherAccount(item)).length +
      allSupplements.value.filter(item => belongsToOtherAccount(item)).length
    )
  })

  /** 另一个账号的周计划：计划按账号隔离，不参与“并入”，只在本机保留 */
  const foreignPlanCount = computed(() => {
    if (!syncState.user) return 0
    return (
      allPlans.value.filter(item => belongsToOtherAccount(item)).length +
      allPlanHistory.value.filter(item => belongsToOtherAccount(item)).length
    )
  })

  let foreignWarned = false
  function warnForeignRecords() {
    if (foreignWarned || !foreignRecordCount.value) return
    foreignWarned = true
    showToast({
      type: 'warning',
      title: '本机还有其它账号的数据',
      message: `${foreignRecordCount.value} 条训练/餐食/分析记录属于另一个账号，不会被上传到当前账号。可在设置页选择并入当前账号，或先导出再清除本机数据。`,
      duration: 9000
    })
  }

  function getUploadBatch(firstSync: boolean): UploadBatch {
    const since = syncState.lastSyncAt
    // 用“可见档案”：换账号后上一个账号的档案不参与补传（否则会把 A 的档案写进 B）
    const localProfileAt = userProfile.value?.updatedAt ?? ''
    const localPrivacyAt = privacy.value.updatedAt ?? ''
    const profileNeedsUpload =
      !!userProfile.value &&
      (firstSync
        ? syncState.lastRemoteProfileAt
          ? localProfileAt !== syncState.lastRemoteProfileAt
          : true
        : localProfileAt > since)
    const privacyNeedsUpload = firstSync
      ? syncState.lastRemotePrivacyAt
        ? localPrivacyAt !== syncState.lastRemotePrivacyAt
        : true
      : localPrivacyAt > since
    // 首次登录只补传本机记录；刚从服务端拉下来的记录已标记 synced，不重复上传。
    // 换账号时 canUploadRecord 会挡住未归属记录与上一个账号的记录：共用设备不能把 A 的数据写进 B。
    const needs = (item: { _sync?: string; userId?: string }) =>
      canUploadRecord(item.userId) && (item._sync === 'pending' || (firstSync && !item._sync))
    return {
      profile: profileNeedsUpload ? { ...userProfile.value! } : null,
      privacy: privacyNeedsUpload ? { ...privacy.value } : null,
      sessions: allSessions.value.filter(needs).map(item => ({ ...item })),
      meals: allMeals.value.filter(needs).map(item => ({ ...item, items: item.items.map(row => ({ ...row })) })),
      plans: [...allPlanHistory.value, ...allPlans.value]
        .filter(needs)
        .map(item => ({ ...item, items: item.items.map(row => ({ ...row })) })),
      analyses: allAnalyses.value.filter(needs).map(item => ({
        ...item,
        findings: item.findings.map(finding => ({ ...finding })),
        metrics: item.metrics.map(metric => ({ ...metric }))
      })),
      weighIns: allWeighIns.value.filter(needs).map(item => ({ ...item })),
      // 建议处理记录：首次同步全量补传，之后只传本次同步窗口里更新过的。
      // 服务端按 updatedAt 做 LWW，重复上传同一条是幂等的，不会被误判成新改动。
      adjustmentResolutions: Object.entries(adjustmentResolutions.value)
        .filter(([, entry]) => firstSync || entry.updatedAt > since)
        .slice(0, 200)
        .map(([key, entry]) => ({ key, status: entry.status, updatedAt: entry.updatedAt }))
    }
  }

  function markProfileSynced(remote: UserProfile, uploadedAt?: string) {
    if (!allProfile.value) return
    const previousId = allProfile.value.id
    allProfile.value =
      allProfile.value.updatedAt === uploadedAt
        ? normalizeProfile(remote)
        : {
            ...allProfile.value,
            id: remote.id,
            updatedAt: allProfile.value.updatedAt
          }
    if (previousId && previousId !== remote.id && syncState.adoptingLocalData) {
      // 只有在「首次登录接管本机数据」时才改写归属；换账号时保持原样，
      // 否则 A 的记录会被贴上 B 的标签一起上传。
      for (const item of allSessions.value)
        if (!item.userId || item.userId === 'demo-user' || item.userId === previousId) item.userId = remote.id
      for (const item of allMeals.value)
        if (!item.userId || item.userId === 'demo-user' || item.userId === previousId) item.userId = remote.id
      for (const item of allAnalyses.value)
        if (!item.userId || item.userId === 'demo-user' || item.userId === previousId) item.userId = remote.id
      for (const item of allWeighIns.value)
        if (!item.userId || item.userId === 'demo-user' || item.userId === previousId) item.userId = remote.id
      for (const item of allSupplements.value)
        if (!item.userId || item.userId === 'demo-user' || item.userId === previousId) item.userId = remote.id
      for (const item of [...allPlans.value, ...allPlanHistory.value])
        if (!item.userId || item.userId === 'demo-user' || item.userId === previousId) item.userId = remote.id
    }
    persistState()
  }

  function markPrivacySynced(remote: PrivacySettings, uploadedAt?: string) {
    if (privacy.value.updatedAt === uploadedAt) privacy.value = { ...privacy.value, ...remote }
    persistState()
  }

  function markSessionSynced(clientId: string, remote: TrainingSession, pending: boolean) {
    const local = allSessions.value.find(
      item => (item.clientId ?? item.id) === clientId || item.id === clientId || item.serverId === remote.id
    )
    if (!local) return
    local.serverId = remote.serverId ?? remote.id
    if (!pending) local.updatedAt = remote.updatedAt ?? local.updatedAt
    local._sync = pending ? 'pending' : 'synced'
    persistState()
  }

  function markMealSynced(clientId: string, remote: Meal, pending: boolean) {
    const local = allMeals.value.find(
      item => (item.clientId ?? item.id) === clientId || item.id === clientId || item.serverId === remote.id
    )
    if (!local) return
    local.serverId = remote.serverId ?? remote.id
    if (!pending) local.updatedAt = remote.updatedAt ?? local.updatedAt
    local._sync = pending ? 'pending' : 'synced'
    persistState()
  }

  function markWeighInSynced(clientId: string, remote: WeighIn, pending: boolean) {
    const local = allWeighIns.value.find(
      item => (item.clientId ?? item.id) === clientId || item.id === clientId || item.serverId === remote.id
    )
    if (!local) return
    local.serverId = remote.serverId ?? remote.id
    // 服务端按 date upsert：同一天两条在本机也合并成一条，避免出现重复行
    const duplicate = allWeighIns.value.find(item => item !== local && item.date === local.date)
    if (duplicate) allWeighIns.value = allWeighIns.value.filter(item => item !== duplicate)
    if (!pending) local.updatedAt = remote.updatedAt ?? local.updatedAt
    local._sync = pending ? 'pending' : 'synced'
    persistState()
  }

  function markPlanSynced(clientId: string, remote: Plan, pending: boolean) {
    const local = [...allPlans.value, ...allPlanHistory.value].find(
      item => (item.clientId ?? item.id) === clientId || item.id === clientId || item.serverId === remote.id
    )
    if (!local) return
    local.serverId = remote.serverId ?? remote.id
    if (remote.version >= local.version) {
      local.version = remote.version
      local.updatedAt = remote.updatedAt ?? local.updatedAt
    }
    local._sync = pending ? 'pending' : 'synced'
    persistState()
  }

  function markAnalysisSynced(clientId: string, remote: MotionAnalysis, pending: boolean) {
    const local = allAnalyses.value.find(
      item => (item.clientId ?? item.id) === clientId || item.id === clientId || item.serverId === remote.id
    )
    if (!local) return
    local.serverId = remote.serverId ?? remote.id
    if (!pending) local.updatedAt = remote.updatedAt ?? local.updatedAt
    local._sync = pending ? 'pending' : 'synced'
    persistState()
  }

  function markConflict(
    kind: 'session' | 'meal' | 'analysis' | 'plan' | 'adjustment' | 'profile' | 'weighIn',
    clientId: string,
    _message: string
  ) {
    if (kind === 'adjustment') {
      // 建议处理记录没有「冲突」可合并：保留本机选择，下次同步会按时间戳重试覆盖
      persistState()
      return
    }
    if (kind === 'session') {
      const local = allSessions.value.find(item => (item.clientId ?? item.id) === clientId || item.id === clientId)
      if (local) local._sync = 'conflict'
    } else if (kind === 'meal') {
      const local = allMeals.value.find(item => (item.clientId ?? item.id) === clientId || item.id === clientId)
      if (local) local._sync = 'conflict'
    } else if (kind === 'analysis') {
      const local = allAnalyses.value.find(item => (item.clientId ?? item.id) === clientId || item.id === clientId)
      if (local) local._sync = 'conflict'
    } else if (kind === 'weighIn') {
      const local = allWeighIns.value.find(item => (item.clientId ?? item.id) === clientId || item.id === clientId)
      if (local) local._sync = 'conflict'
    } else if (kind === 'plan') {
      const local = [...allPlans.value, ...allPlanHistory.value].find(
        item => (item.clientId ?? item.id) === clientId || item.id === clientId
      )
      if (local) local._sync = 'conflict'
    } else if (userProfile.value) {
      userProfile.value.updatedAt = new Date().toISOString()
    }
    persistState()
  }

  function deletedKeys(records: { id: string; clientId?: string }[]): Set<string> {
    const keys = new Set<string>()
    for (const record of records) {
      if (record.id) keys.add(record.id)
      if (record.clientId) keys.add(record.clientId)
    }
    return keys
  }

  function applyRemoteSnapshot(snapshot: RemoteSyncSnapshot) {
    const queuedDeletes = listOutbox().filter(op => op.kind.endsWith('.delete'))
    const deleting = (kind: string, remote: { id: string; clientId?: string }) =>
      queuedDeletes.some(
        op => op.kind === `${kind}.delete` && (op.clientId === remote.clientId || op.clientId === remote.id)
      )
    const keepDeleted = (
      kind: 'session' | 'meal' | 'analysis' | 'weighIn',
      item: TrainingSession | Meal | MotionAnalysis | WeighIn,
      keys: Set<string>
    ) => {
      if (![item.id, item.serverId ?? '', item.clientId ?? ''].some(key => keys.has(key))) return true
      if (item._sync !== 'pending' && item._sync !== 'conflict') return false
      const id = item.clientId ?? item.id
      for (const op of listOutbox()) if (op.kind.startsWith(`${kind}.`) && op.clientId === id) removeOp(op.id)
      addConflict(kind, id, '服务端已删除此记录；本机修改已保留，请导出核对后处理')
      return true
    }
    if (snapshot.profile) {
      const remoteTime = snapshot.profile.updatedAt ?? ''
      const localTime = allProfile.value?.updatedAt ?? ''
      // 换账号时以服务端档案为准：本机更“新”的档案属于上一个账号，不能留下
      if (!syncState.adoptingLocalData || !allProfile.value || remoteTime > localTime) {
        allProfile.value = normalizeProfile(snapshot.profile)
      }
    }
    if (snapshot.privacy) {
      const remoteTime = snapshot.privacy.updatedAt ?? ''
      const localTime = privacy.value.updatedAt ?? ''
      // 隐私设置同理：换账号直接采用服务端（或默认）值，避免 A 的设置留在 B 的账号里
      if (!syncState.adoptingLocalData || !privacy.value.updatedAt || remoteTime > localTime) {
        privacy.value = { ...privacy.value, ...snapshot.privacy }
      }
    }

    const deletedSessions = deletedKeys(snapshot.deleted?.sessions ?? [])
    if (deletedSessions.size) {
      allSessions.value = allSessions.value.filter(item => keepDeleted('session', item, deletedSessions))
    }
    for (const remote of snapshot.sessions ?? []) {
      if (deleting('session', remote)) continue
      const local = allSessions.value.find(
        item =>
          (item.clientId ?? item.id) === (remote.clientId ?? remote.id) ||
          item.serverId === remote.id ||
          item.id === remote.id
      )
      if (local && (local._sync === 'pending' || local._sync === 'conflict')) {
        local.serverId = remote.serverId ?? remote.id
        continue
      }
      if (local) {
        Object.assign(local, remote, {
          id: local.id,
          clientId: local.clientId ?? remote.clientId,
          serverId: remote.serverId ?? remote.id,
          _sync: 'synced'
        })
      } else {
        allSessions.value.push({ ...remote, _sync: 'synced' })
      }
    }

    const deletedMeals = deletedKeys(snapshot.deleted?.meals ?? [])
    if (deletedMeals.size) {
      allMeals.value = allMeals.value.filter(item => keepDeleted('meal', item, deletedMeals))
    }
    for (const remote of snapshot.meals ?? []) {
      if (deleting('meal', remote)) continue
      const local = allMeals.value.find(
        item =>
          (item.clientId ?? item.id) === (remote.clientId ?? remote.id) ||
          item.serverId === remote.id ||
          item.id === remote.id
      )
      if (local && (local._sync === 'pending' || local._sync === 'conflict')) {
        local.serverId = remote.serverId ?? remote.id
        continue
      }
      if (local) {
        Object.assign(local, remote, {
          id: local.id,
          clientId: local.clientId ?? remote.clientId,
          serverId: remote.serverId ?? remote.id,
          _sync: 'synced'
        })
      } else {
        allMeals.value.push({ ...remote, _sync: 'synced' })
      }
    }

    const deletedAnalyses = deletedKeys(snapshot.deleted?.analyses ?? [])
    if (deletedAnalyses.size) {
      allAnalyses.value = allAnalyses.value.filter(item => keepDeleted('analysis', item, deletedAnalyses))
    }
    for (const remote of snapshot.analyses ?? []) {
      if (deleting('analysis', remote)) continue
      const local = allAnalyses.value.find(
        item =>
          (item.clientId ?? item.id) === (remote.clientId ?? remote.id) ||
          item.serverId === remote.id ||
          item.id === remote.id
      )
      if (local && (local._sync === 'pending' || local._sync === 'conflict')) {
        local.serverId = remote.serverId ?? remote.id
        continue
      }
      if (local) {
        Object.assign(local, remote, {
          id: local.id,
          clientId: local.clientId ?? remote.clientId,
          serverId: remote.serverId ?? remote.id,
          _sync: 'synced'
        })
      } else {
        allAnalyses.value.push({ ...remote, _sync: 'synced' })
      }
    }

    // 体重：服务端一天一条，本机也按 date 合并，避免同一天出现两行
    const deletedWeighIns = deletedKeys(snapshot.deleted?.weighIns ?? [])
    if (deletedWeighIns.size) {
      allWeighIns.value = allWeighIns.value.filter(item => keepDeleted('weighIn', item, deletedWeighIns))
    }
    for (const remote of snapshot.weighIns ?? []) {
      if (deleting('weighIn', remote)) continue
      const local = allWeighIns.value.find(
        item =>
          (item.clientId ?? item.id) === (remote.clientId ?? remote.id) ||
          item.serverId === remote.id ||
          item.id === remote.id ||
          item.date === remote.date
      )
      if (local && (local._sync === 'pending' || local._sync === 'conflict')) {
        local.serverId = remote.serverId ?? remote.id
        continue
      }
      if (local) {
        Object.assign(local, remote, {
          id: local.id,
          clientId: local.clientId ?? remote.clientId,
          serverId: remote.serverId ?? remote.id,
          _sync: 'synced'
        })
      } else {
        allWeighIns.value.push({ ...remote, _sync: 'synced' })
      }
    }
    // 同一天可能同时存在本机的旧行与远端的行：本机待上传的优先，否则优先已有 serverId 的
    const rank = (item: WeighIn) => (item._sync === 'pending' || item._sync === 'conflict' ? 2 : item.serverId ? 1 : 0)
    const byDate = new Map<string, WeighIn>()
    for (const item of allWeighIns.value) {
      const current = byDate.get(item.date)
      if (!current || rank(item) > rank(current)) byDate.set(item.date, item)
    }
    if (byDate.size !== allWeighIns.value.length) {
      allWeighIns.value = allWeighIns.value.filter(item => byDate.get(item.date) === item)
    }

    // 「已处理调整建议」按 updatedAt 取较新的一条：
    // 两台设备都可能对同一条建议点过，不能让后拉到的记录盖掉本机刚做的选择。
    if (Array.isArray(snapshot.adjustmentResolutions) && snapshot.adjustmentResolutions.length) {
      const merged: AdjustmentResolutions = { ...adjustmentResolutions.value }
      for (const remote of snapshot.adjustmentResolutions) {
        if (!remote?.key) continue
        const local = merged[remote.key]
        const remoteAt = typeof remote.updatedAt === 'string' ? remote.updatedAt : ''
        if (!local || remoteAt > local.updatedAt) {
          merged[remote.key] = { status: remote.status, updatedAt: remoteAt }
        }
      }
      adjustmentResolutions.value = merged
    }

    const remotePlans = snapshot.plans ?? []
    const grouped = new Map<string, Plan[]>()
    for (const plan of remotePlans) {
      const key = plan.weekStartDate
      const list = grouped.get(key) ?? []
      list.push(plan)
      grouped.set(key, list)
    }
    const latest = [...grouped.values()]
      .map(list => list.sort((a, b) => a.version - b.version)[list.length - 1])
      .filter(Boolean)
    const latestIds = new Set(latest.map(plan => plan.id))
    for (const remote of latest) {
      // 只和当前账号的本地计划合并：不能把 B 的远端版本套到同一周 A 的本地计划上
      const local = allPlans.value.find(
        item =>
          !belongsToOtherAccount(item) &&
          ((item.clientId && item.clientId === remote.clientId) ||
            (item.serverId && item.serverId === remote.serverId) ||
            item.weekStartDate === remote.weekStartDate)
      )
      if (local && (local._sync === 'pending' || local._sync === 'conflict')) {
        local.serverId = local.serverId ?? remote.serverId ?? remote.id
        continue
      }
      if (local) {
        Object.assign(local, remote, {
          id: local.id,
          clientId: local.clientId ?? remote.clientId,
          serverId: remote.serverId ?? remote.id,
          _sync: 'synced'
        })
      } else {
        allPlans.value.push({ ...remote, _sync: 'synced' })
      }
    }
    const knownPlans = new Set(
      [...allPlans.value, ...allPlanHistory.value].flatMap(plan =>
        [plan.id, plan.serverId, plan.clientId].filter((value): value is string => !!value)
      )
    )
    for (const remote of remotePlans) {
      if (latestIds.has(remote.id)) continue
      const keys = [remote.id, remote.serverId, remote.clientId].filter((value): value is string => !!value)
      if (keys.some(key => knownPlans.has(key))) continue
      allPlanHistory.value.push({ ...remote, _sync: 'synced' })
      keys.forEach(key => knownPlans.add(key))
    }
    persistState()
    warnForeignRecords()
  }

  function configureSyncHandlers() {
    configureSync({
      getUploadBatch,
      applyRemote: applyRemoteSnapshot,
      markProfileSynced,
      markPrivacySynced,
      markSessionSynced,
      markMealSynced,
      markPlanSynced,
      markAnalysisSynced,
      markWeighInSynced,
      markAdjustmentResolved,
      markConflict,
      resetLocalData: resetLocalDataForCurrentAccount,
      retryRecord: retryConflictRecord
    })
  }

  function adoptRemotePlan(clientId: string, remote: Plan) {
    const index = allPlans.value.findIndex(plan => (plan.clientId ?? plan.id) === clientId)
    if (index < 0) return
    const local = allPlans.value[index]
    allPlanHistory.value.push({ ...local, items: local.items.map(item => ({ ...item })), _sync: 'conflict' })
    allPlans.value[index] = { ...remote, id: local.id, serverId: remote.id, _sync: 'synced' }
    for (const op of listOutbox()) if (op.clientId === clientId && op.kind.startsWith('plan.')) removeOp(op.id)
    persistState()
    refreshPending()
  }

  /**
   * 用户显式确认后，把本机属于其它账号的训练/餐食/分析记录并入当前账号：
   * 改写归属、清掉上一个账号的 serverId（否则会 PATCH 到别人的记录上），作为新记录重新上传。
   * 周计划不参与并入：计划按账号隔离，避免同一周两个版本互相覆盖。
   */
  function adoptForeignRecords(): number {
    const me = syncState.user?.id
    if (!me) return 0
    let moved = 0
    const adopt = (item: { userId?: string; serverId?: string; _sync?: string }) => {
      if (!belongsToOtherAccount(item)) return
      item.userId = me
      delete item.serverId
      item._sync = 'pending'
      moved += 1
    }
    for (const item of allSessions.value) adopt(item)
    for (const item of allMeals.value) adopt(item)
    for (const item of allAnalyses.value) adopt(item)
    for (const item of allWeighIns.value) adopt(item)
    for (const item of allSupplements.value) adopt(item)
    if (moved) {
      persistState()
      refreshPending()
      // 显式并入后，本机数据归当前账号所有；之后重启按“同一账号”处理。
      writeSyncOwner(me)
    }
    return moved
  }

  /**
   * 服务端数据纪元变大：账号数据已在另一台设备被清除。
   * 只清当前账号（以及没有归属的旧记录），其它账号留在本机的数据不动。
   *
   * 已同步的副本跟着服务端一起清掉；本机还没上传成功的记录不能静默删除，
   * 先写一份紧急备份，再转成冲突留在列表里，由用户决定导出还是另存重传。
   */
  function resetLocalDataForCurrentAccount() {
    const me = syncState.user?.id
    if (!me) return
    const isForeign = (item: { userId?: string }) => !!item.userId && item.userId !== 'demo-user' && item.userId !== me
    const isLocalOnly = (item: { _sync?: string }) => item._sync !== 'synced'
    const keptSessions = allSessions.value.filter(item => !isForeign(item) && isLocalOnly(item))
    const keptMeals = allMeals.value.filter(item => !isForeign(item) && isLocalOnly(item))
    const keptAnalyses = allAnalyses.value.filter(item => !isForeign(item) && isLocalOnly(item))
    const keptPlans = [...allPlans.value, ...allPlanHistory.value].filter(item => !isForeign(item) && isLocalOnly(item))
    const keptWeighIns = allWeighIns.value.filter(item => !isForeign(item) && isLocalOnly(item))
    const preserved =
      keptSessions.length + keptMeals.length + keptAnalyses.length + keptPlans.length + keptWeighIns.length
    if (preserved) {
      writeResetBackup({
        at: new Date().toISOString(),
        userId: me,
        sessions: keptSessions,
        meals: keptMeals,
        analyses: keptAnalyses
      })
      const keyOf = (item: { clientId?: string; id: string }) => item.clientId ?? item.id
      const message = '账号数据已在其它设备清除，这条未上传记录已保留为冲突'
      for (const item of keptSessions) addConflict('session', keyOf(item), message)
      for (const item of keptMeals) addConflict('meal', keyOf(item), message)
      for (const item of keptAnalyses) addConflict('analysis', keyOf(item), message)
      for (const item of keptPlans) addConflict('plan', keyOf(item), message)
      for (const item of keptWeighIns) addConflict('weighIn', keyOf(item), message)
    }
    const removedMeals = allMeals.value.filter(item => !isForeign(item) && !isLocalOnly(item))
    const removedAnalyses = allAnalyses.value.filter(item => !isForeign(item) && !isLocalOnly(item))
    for (const meal of removedMeals) {
      if (!meal.photoId) continue
      void deleteMealPhoto(meal.photoId).catch(error => {
        // 删除失败不再静默：启动时的孤儿扫描会兜底，但日志要留下线索。
        console.warn('[meal-photo] 删除原图失败，等待下次启动清理', error)
      })
    }
    for (const analysis of removedAnalyses) {
      const refs = analysis.findings.map(finding => finding.keyframeRef).filter((ref): ref is string => !!ref)
      void deleteAnalysisKeyframes(refs).catch(() => {
        /* 清理失败不影响主数据重置 */
      })
      void deleteMotionSeries([analysis.id]).catch(() => {
        /* 清理失败不影响主数据重置 */
      })
    }
    const keep = (item: { userId?: string; _sync?: string }) => isForeign(item) || isLocalOnly(item)
    allSessions.value = allSessions.value.filter(keep)
    allMeals.value = allMeals.value.filter(keep)
    allAnalyses.value = allAnalyses.value.filter(keep)
    allPlans.value = allPlans.value.filter(keep)
    allPlanHistory.value = allPlanHistory.value.filter(keep)
    allWeighIns.value = allWeighIns.value.filter(keep)
    allSupplements.value = allSupplements.value.filter(keep)
    if (allProfile.value && !isForeign({ userId: allProfile.value.id })) allProfile.value = null
    privacy.value = {
      cameraEnabled: true,
      exportFormat: 'json',
      showEnergyEstimate: false,
      saveFoodPhotoLocally: true,
      saveMotionSeriesLocally: false
    }
    adjustmentResolutions.value = {}
    planFeedbackText.value = ''
    planDraftState.value = {
      status: 'idle',
      loadingStage: null,
      questions: [],
      answers: {},
      draft: null,
      error: '',
      warnings: []
    }
    lastDraftRequest = undefined
    persistState()
    showToast({
      type: preserved ? 'warning' : 'info',
      title: preserved ? '本机副本已重置，未上传记录已保留' : '本机副本已重置',
      message: preserved
        ? `账号数据已在其它设备清除。${preserved} 条未上传记录已转为冲突，可在设置页导出或另存重传。`
        : '账号数据已在其它设备清除，已重新拉取服务端数据。',
      duration: 7000
    })
  }

  /**
   * 冲突记录重新排队。409 冲突在 addConflict 时已经把 outbox 项删掉，
   * 只清冲突列表会让记录永远停在 _sync='conflict'，重试按钮必须先把它标回 pending。
   */
  function retryConflictRecord(kind: 'session' | 'meal' | 'analysis' | 'weighIn', clientId: string): boolean {
    const matches = (item: { clientId?: string; id: string }) => (item.clientId ?? item.id) === clientId
    if (kind === 'session') {
      const item = allSessions.value.find(matches)
      if (!item) return false
      queueSessionSync(item)
    } else if (kind === 'meal') {
      const item = allMeals.value.find(matches)
      if (!item) return false
      queueMealSync(item)
    } else if (kind === 'weighIn') {
      const item = allWeighIns.value.find(matches)
      if (!item) return false
      queueWeighInSync(item)
    } else {
      const item = allAnalyses.value.find(matches)
      if (!item) return false
      queueAnalysisSync(item)
    }
    persistState()
    refreshPending()
    return true
  }

  /**
   * 冲突记录换个 clientId 重新创建：用于“服务端已删除/拒绝”的冲突。
   * 服务端不允许用已删除的 clientId 复活，换号重发是唯一能把本机内容送上去的路径。
   */
  function resaveConflictRecord(kind: 'session' | 'meal' | 'analysis' | 'weighIn', clientId: string): boolean {
    const matches = (item: { clientId?: string; id: string }) => (item.clientId ?? item.id) === clientId
    if (kind === 'session') {
      const target = allSessions.value.find(matches)
      if (!target) return false
      target.clientId = newId()
      delete target.serverId
      target._sync = 'pending'
      queueSessionSync(target)
    } else if (kind === 'meal') {
      const target = allMeals.value.find(matches)
      if (!target) return false
      target.clientId = newId()
      delete target.serverId
      target._sync = 'pending'
      queueMealCreate(target)
    } else if (kind === 'weighIn') {
      const target = allWeighIns.value.find(matches)
      if (!target) return false
      target.clientId = newId()
      delete target.serverId
      target._sync = 'pending'
      queueWeighInSync(target)
    } else {
      const target = allAnalyses.value.find(matches)
      if (!target) return false
      target.clientId = newId()
      delete target.serverId
      target._sync = 'pending'
      queueAnalysisSync(target, 'analysis.create')
    }
    clearConflict(`${kind}:${clientId}`)
    persistState()
    return true
  }

  /**
   * 计划冲突：把本机“已完成”的项合并到服务端最新版本上，再生成下一版。
   * 直接采用服务端版本会丢掉本机刚练完的完成状态；直接重发本地版本又会覆盖另一台设备的改动。
   */
  function mergeConflictPlan(clientId: string): boolean {
    const conflict = syncState.conflicts.find(item => item.id === `plan:${clientId}`)
    const local = allPlans.value.find(item => (item.clientId ?? item.id) === clientId)
    const remote = conflict?.latestPlan
    if (!local || !remote) return false
    const localDone = new Set(local.items.filter(item => item.completed).map(item => item.id))
    const merged: Plan = {
      ...remote,
      id: local.id,
      clientId: `${local.id}:merge-${newId().slice(0, 8)}`,
      version: remote.version + 1,
      reason: `${remote.reason}（合并本机完成状态）`,
      items: remote.items.map(item => ({
        ...item,
        planId: local.id,
        completed: item.completed || localDone.has(item.id)
      })),
      updatedAt: new Date().toISOString(),
      _sync: 'pending'
    }
    allPlanHistory.value.push({ ...local, items: local.items.map(item => ({ ...item })) })
    allPlans.value = allPlans.value.map(item => (item.id === local.id ? merged : item))
    for (const op of listOutbox()) {
      if (op.kind.startsWith('plan.') && (op.clientId === clientId || op.clientId === local.clientId)) removeOp(op.id)
    }
    clearConflict(`plan:${clientId}`)
    enqueueSync('plan.create', merged.clientId!, { ...merged, items: merged.items.map(item => ({ ...item })) })
    persistState()
    return true
  }

  function queueProfileSync() {
    if (userProfile.value) enqueueSync('profile.update', userProfile.value.id, { ...userProfile.value })
  }

  function queuePrivacySync() {
    enqueueSync('privacy.update', 'privacy', { ...privacy.value })
  }

  function queueSessionSync(session: TrainingSession) {
    session.clientId = session.clientId ?? session.id
    session.updatedAt = new Date().toISOString()
    session._sync = 'pending'
    enqueueSync('session.create', session.clientId, { ...session })
  }

  function queueAnalysisSync(
    analysis: MotionAnalysis,
    kind: 'analysis.create' | 'analysis.update' = 'analysis.create'
  ) {
    analysis.clientId = analysis.clientId ?? analysis.id
    analysis.updatedAt = new Date().toISOString()
    analysis._sync = 'pending'
    enqueueSync(kind, analysis.clientId, {
      ...analysis,
      findings: analysis.findings.map(finding => ({ ...finding })),
      metrics: analysis.metrics.map(metric => ({ ...metric })),
      ...(analysis.aiAnalysis
        ? {
            aiAnalysis: {
              ...analysis.aiAnalysis,
              observations: analysis.aiAnalysis.observations.map(item => ({ ...item })),
              suggestions: [...analysis.aiAnalysis.suggestions]
            }
          }
        : {})
    })
  }

  function queueMealSync(meal: Meal) {
    meal.clientId = meal.clientId ?? meal.id
    meal.updatedAt = new Date().toISOString()
    meal._sync = 'pending'
    enqueueSync('meal.update', meal.clientId, { ...meal, items: meal.items.map(item => ({ ...item })) })
  }

  function queueMealCreate(meal: Meal) {
    meal.clientId = meal.clientId ?? meal.id
    meal.updatedAt = new Date().toISOString()
    meal._sync = 'pending'
    enqueueSync('meal.create', meal.clientId, { ...meal, items: meal.items.map(item => ({ ...item })) })
  }

  function queueMealDelete(meal: Meal) {
    if (!syncState.apiEnabled || !syncState.user) return true
    if (belongsToOtherAccount(meal)) return true
    return enqueueSync('meal.delete', meal.clientId ?? meal.id, {
      ...meal,
      items: meal.items.map(item => ({ ...item }))
    })
  }

  /** 体重：服务端按 date upsert，所以新建与改值都走同一条 create */
  function queueWeighInSync(entry: WeighIn) {
    if (!syncState.apiEnabled || !syncState.user) return true
    if (belongsToOtherAccount(entry)) return true
    entry.clientId = entry.clientId ?? entry.id
    entry.updatedAt = new Date().toISOString()
    entry._sync = 'pending'
    return enqueueSync('weighIn.create', entry.clientId, { ...entry })
  }

  function queueWeighInDelete(entry: WeighIn) {
    if (!syncState.apiEnabled || !syncState.user) return true
    if (belongsToOtherAccount(entry)) return true
    return enqueueSync('weighIn.delete', entry.clientId ?? entry.id, { ...entry })
  }

  function queuePlanSync(plan: Plan) {
    plan.clientId = plan.clientId ?? plan.id
    plan.updatedAt = new Date().toISOString()
    plan._sync = 'pending'
    enqueueSync('plan.create', plan.clientId, { ...plan, items: plan.items.map(item => ({ ...item })) })
  }

  /** 本周（周一为起点）的计划；没有就按档案生成 v1 并落盘。只认当前账号（或未归属）的本地计划 */
  function ensureWeekPlan(reference: Date, queue = true): Plan {
    const start = weekStart(reference)
    const iso = toISODate(start)
    const found = plans.value.find(p => p.weekStartDate === iso)
    if (found) return found
    const items: PlanItem[] = []
    for (let i = 0; i < 7; i++) {
      const d = new Date(start)
      d.setDate(start.getDate() + i)
      items.push(...buildDayPlan(d, userProfile.value, PLAN_VERSION).items)
    }
    const id = newId()
    const end = new Date(start)
    end.setDate(start.getDate() + 6)
    const plan: Plan = {
      id,
      userId: currentUserId(),
      version: 1,
      createdAt: new Date().toISOString(),
      reason: userProfile.value
        ? '按你的器材、可用时间与「需要避开的」条件排的一周'
        : '还没建档，先用一份不筛选的一周模板',
      // 规则版本只留在数据层：界面不展示 plan-rules-v4 这类代号
      ruleVersion: PLAN_RULES_VERSION,
      weekStartDate: iso,
      weekEndDate: toISODate(end),
      items: items.map(i => ({ ...i, planId: id }))
    }
    allPlans.value.push(plan)
    persistState()
    if (queue) queuePlanSync(plan)
    return plan
  }

  function weekPlan(reference: Date): Plan | null {
    const iso = toISODate(weekStart(reference))
    return plans.value.find(p => p.weekStartDate === iso) ?? null
  }

  /** 某天计划生成时被挡掉的条件与年龄门槛，界面要如实列出 */
  function dayPlanNotice(reference: Date) {
    const p = weekPlan(reference)
    const stored = p ? p.items.filter(i => i.date === toISODate(reference)) : []
    const generated = buildDayPlan(reference, userProfile.value)
    return {
      items: stored.length ? stored : generated.items,
      conflicts: generated.conflicts,
      auto: generated.auto,
      gateNote: generated.gateNote,
      stale:
        !!p &&
        p.source !== 'llm' &&
        p.source !== 'image' &&
        // 新计划把版本放在 ruleVersion；旧计划只能从 reason 里的代号判断。
        // 服务器不回传 ruleVersion，跨设备同步回来的新计划 reason 已经干净，按「不陈旧」处理，避免误报。
        (p.ruleVersion
          ? p.ruleVersion !== PLAN_RULES_VERSION
          : /plan-rules-v\d+/i.test(p.reason) && !p.reason.includes(PLAN_RULES_VERSION))
    }
  }

  /** 档案条件变了之后，明确重新生成本周计划（旧版本进历史，不静默替换） */
  function regenerateWeekPlan(reference: Date): Plan | null {
    const old = weekPlan(reference)
    if (old) {
      allPlanHistory.value.push({ ...old, items: old.items.map(i => ({ ...i })) })
      allPlans.value = allPlans.value.filter(p => p.id !== old.id)
    }
    const fresh = ensureWeekPlan(reference, false)
    if (old) fresh.version = old.version + 1
    queuePlanSync(fresh)
    persistState()
    showToast({
      type: 'success',
      title: '本周计划已按新条件重生成',
      message: old ? '上一次的计划已存为历史，可回看' : '已生成第一份计划',
      duration: 3000
    })
    return fresh
  }

  // ——— 大模型生成计划（草稿 → 用户确认 → 才入库） ———
  /** 配置单独存一个 key，不进导出 */
  const llmConfig = ref<LlmConfig>({ baseUrl: '', apiKey: '', model: '' })
  /** 服务端默认模型（保底）：只有状态，没有密钥 */
  const llmDefault = ref<LlmDefaultStatus>({ ...NO_LLM_DEFAULT })
  let llmStatusRequest: Promise<void> | null = null
  const planFeedbackText = ref('')
  const planDraftState = ref<PlanDraftState>({
    status: 'idle',
    loadingStage: null,
    questions: [],
    answers: {},
    draft: null,
    error: '',
    warnings: []
  })
  /** 关闭弹窗/重新提问后，旧请求的晚到结果不再把弹窗重新打开 */
  let planRequestId = 0
  // 只为当前草稿保留生成资料，供重试或重新生成使用。
  let lastDraftRequest: { reference: Date; source?: PlanSourceInput; feedback?: string } | undefined

  /** 切换用哪个模型；只改偏好，已填的 base_url / key / 模型名原样保留 */
  function setLlmPreference(preference: 'custom' | 'default') {
    llmConfig.value = saveLlmConfig({ ...llmConfig.value, preference })
  }

  /** 自己的配置优先，没有就用服务端默认 */
  const planLlmReady = computed(() => canUseLlm(llmConfig.value, llmDefault.value))

  function refreshLlmStatus() {
    if (!llmStatusRequest) {
      llmStatusRequest = fetchLlmStatus()
        .then(status => {
          llmDefault.value = status
        })
        .finally(() => {
          llmStatusRequest = null
        })
    }
    return llmStatusRequest
  }

  function setLlmConfig(cfg: LlmConfig) {
    llmConfig.value = saveLlmConfig(cfg)
  }

  function resetPlanDraft() {
    planRequestId++
    lastDraftRequest = undefined
    planDraftState.value = {
      status: 'idle',
      loadingStage: null,
      questions: [],
      answers: {},
      draft: null,
      error: '',
      warnings: []
    }
  }

  function planWeekDates(reference: Date): string[] {
    return weekDates(weekStart(reference)).map(toISODate)
  }

  function planModelError(requireProfile = true): string {
    if (requireProfile) {
      const profile = userProfile.value
      if (!profile) return '请先填写并保存个人档案。'
      const restriction = gateReason(profile)
      if (restriction) return restriction
    }
    if (!planLlmReady.value)
      return '既没有配置自己的模型，服务端也没有配默认模型。可以到设置页填写，或继续使用内置规则计划。'
    return ''
  }

  /** 第一阶段：先让模型看档案，问 1–3 个会改变排课的问题 */
  async function generatePlanQuestions(reference: Date = new Date()) {
    const requestId = ++planRequestId
    lastDraftRequest = undefined
    const guard = planModelError()
    if (guard) {
      planDraftState.value = {
        status: 'error',
        loadingStage: 'questions',
        questions: [],
        answers: {},
        draft: null,
        error: guard,
        warnings: []
      }
      return
    }
    planDraftState.value = {
      status: 'loading',
      loadingStage: 'questions',
      questions: [],
      answers: {},
      draft: null,
      error: '',
      warnings: []
    }
    const dates = planWeekDates(reference)
    const messages = buildPlanQuestionMessages(userProfile.value!, dates)
    const res = await callPlanProxy(llmConfig.value, messages)
    if (requestId !== planRequestId) return
    if (res.error) {
      planDraftState.value = {
        status: 'error',
        loadingStage: 'questions',
        questions: [],
        answers: {},
        draft: null,
        error: res.error,
        warnings: []
      }
      return
    }
    const check = validatePlanQuestions(extractJson(res.text))
    if (check.error) {
      planDraftState.value = {
        status: 'error',
        loadingStage: 'questions',
        questions: [],
        answers: {},
        draft: null,
        error: check.error,
        warnings: check.warnings
      }
      return
    }
    planDraftState.value = {
      status: 'questions',
      loadingStage: null,
      questions: check.questions,
      answers: {},
      draft: null,
      error: '',
      warnings: check.warnings
    }
  }

  /** 用户回答或提供资料后生成可编辑草稿。 */
  async function generatePlanDraft(
    reference: Date = new Date(),
    answers: Record<string, string> = planDraftState.value.answers,
    source?: PlanSourceInput
  ) {
    const requestId = ++planRequestId
    lastDraftRequest = { reference, source }
    const weekDates = planWeekDates(reference)
    const dayDate = source?.scope === 'day' ? toISODate(reference) : undefined
    const dates = dayDate ? [dayDate] : weekDates
    const context = {
      questions: source ? [] : planDraftState.value.questions,
      answers: source ? {} : answers,
      weekDates,
      fromMaterials: !!source
    }
    const guard =
      source && !source.text.trim() && !source.imageDataUrl ? '请填写训练安排或添加一张图片。' : planModelError(!source)
    if (guard) {
      planDraftState.value = {
        status: 'error',
        loadingStage: 'plan',
        ...context,
        draft: null,
        error: guard,
        warnings: []
      }
      return
    }
    planDraftState.value = {
      status: 'loading',
      loadingStage: source?.imageDataUrl ? 'image' : 'plan',
      ...context,
      draft: null,
      error: '',
      warnings: []
    }
    const config = llmConfig.value
    if (source?.imageDataUrl) {
      const reading = await readPlanImage(config, source.imageDataUrl, dates, toISODate(reference), source.text)
      if (requestId !== planRequestId) return
      planDraftState.value = {
        ...context,
        status: reading.draft ? 'ready' : 'error',
        loadingStage: reading.draft ? null : 'image',
        draft: reading.draft ? { ...reading.draft, dayDate } : null,
        imageTranscript: reading.transcript,
        error: reading.error,
        warnings: reading.warnings
      }
      return
    }
    const messages = buildPlanMessages(userProfile.value, dates, context, source)
    const res = await callPlanProxy(config, messages)
    if (requestId !== planRequestId) return
    if (res.error) {
      planDraftState.value = {
        status: 'error',
        loadingStage: 'plan',
        ...context,
        draft: null,
        error: res.error,
        warnings: []
      }
      return
    }
    const raw = extractJson(res.text) as { days?: unknown; reason?: unknown } | null
    const check = validatePlanDraft(raw, dates, res.model || config.model)
    if (!check.draft) {
      const sourceError =
        source && Array.isArray(raw?.days) && !raw.days.length && typeof raw.reason === 'string'
          ? raw.reason.trim().slice(0, 200)
          : ''
      planDraftState.value = {
        status: 'error',
        loadingStage: 'plan',
        ...context,
        draft: null,
        error: sourceError || check.error,
        warnings: check.warnings
      }
      return
    }
    const warnings = [...check.warnings]
    const requested = desiredWeeklySessions(context.questions, context.answers)
    if (requested !== null) {
      if (check.draft.days.length < requested) {
        warnings.push(
          `你希望每周 ${requested} 次，这份草稿目前只有 ${check.draft.days.length} 个训练日。可以点「修改计划」补足，或重新生成。`
        )
      } else if (check.draft.days.length > requested) {
        warnings.push(
          `你希望每周 ${requested} 次，这份草稿安排了 ${check.draft.days.length} 个训练日；可以点「修改计划」删减。`
        )
      }
    }
    planDraftState.value = {
      status: 'ready',
      loadingStage: null,
      ...context,
      draft: { ...check.draft, dayDate },
      error: '',
      warnings
    }
  }

  const staleFeedbackError = '现有计划已经更新。请重新生成调整建议，再确认新版计划。'

  async function generatePlanFeedback(reference: Date, feedback: string) {
    const requestId = ++planRequestId
    const text = feedback.trim().slice(0, 1000)
    lastDraftRequest = { reference, feedback: text }
    const dates = planWeekDates(reference)
    const context = { questions: [], answers: {}, weekDates: dates, draft: null, warnings: [] }
    const fail = (error: string) => {
      planDraftState.value = { ...context, status: 'error', loadingStage: 'feedback', error }
    }
    const plan = weekPlan(reference)
    const profile = userProfile.value
    const guard = !text ? '请先填写训练反馈。' : planModelError(false)
    if (guard) return fail(guard)
    if (!plan) return fail('请先为所选周创建计划，再提交反馈。')
    const restriction = gateReason(profile)
    if (restriction) return fail(restriction)

    const { id, version } = plan
    planDraftState.value = { ...context, status: 'loading', loadingStage: 'feedback', error: '' }
    const result = await callPlanProxy(llmConfig.value, buildPlanFeedbackMessages(plan, dates, text, profile))
    if (requestId !== planRequestId) return
    if (result.error) return fail(result.error)
    const latest = weekPlan(reference)
    if (!latest || latest.id !== id || latest.version !== version) return fail(staleFeedbackError)
    const adjustment = validatePlanFeedback(extractJson(result.text), latest, dates)
    if (!adjustment) return fail('模型返回了无效的调整，可能涉及受保护项目或范围外的日期。请重试。')
    planDraftState.value = { ...context, status: 'ready', loadingStage: null, adjustment, error: '' }
  }

  function retryPlanDraft() {
    const request = lastDraftRequest
    if (request?.feedback !== undefined) return generatePlanFeedback(request.reference, request.feedback)
    return generatePlanDraft(request?.reference, planDraftState.value.answers, request?.source)
  }

  function acceptPlanFeedback(): Plan | null {
    const { adjustment, status, weekDates } = planDraftState.value
    if (status !== 'ready' || !adjustment?.changes.length || !weekDates?.[0]) return null
    const plan = weekPlan(new Date(`${weekDates[0]}T00:00:00`))
    const changesById = new Map(
      adjustment.changes.flatMap(change => (change.before ? [[change.before.id, change] as const] : []))
    )
    const adjustable = new Set(plan?.items.filter(item => !item.completed).map(item => item.id))
    if (
      !plan ||
      plan.id !== adjustment.planId ||
      plan.version !== adjustment.baseVersion ||
      [...changesById.keys()].some(id => !adjustable.has(id))
    ) {
      planDraftState.value = {
        ...planDraftState.value,
        status: 'error',
        loadingStage: 'feedback',
        adjustment: undefined,
        error: staleFeedbackError
      }
      return null
    }
    const items = plan.items.flatMap(item => {
      const change = changesById.get(item.id)
      if (!change) return [item]
      if (!change.after) return []
      const updated = { ...item, ...change.after }
      if (updated.exerciseName !== item.exerciseName) {
        updated.exerciseId = findExercise(updated.exerciseName)?.id
        updated.alternatives = []
      }
      return [updated]
    })
    for (const { before, after } of adjustment.changes) {
      if (!before && after) {
        items.push({
          ...after,
          id: newId(),
          planId: plan.id,
          exerciseId: findExercise(after.exerciseName)?.id,
          completed: false
        })
      }
    }
    const updated = bumpVersion(plan, items, `根据你的反馈调整：${adjustment.reason}`)
    if (planFeedbackText.value.trim() === lastDraftRequest?.feedback) planFeedbackText.value = ''
    resetPlanDraft()
    showToast({ type: 'success', title: '已启用调整后的计划', message: '上一次的计划已保留在历史中', duration: 3500 })
    return updated
  }

  /** 用户确认：单日追加项目，整周启用新安排。 */
  function acceptPlanDraft(draft: PlanDraft, reference: Date = new Date()): Plan | null {
    const dates = planWeekDates(reference)
    const allowed = draft.dayDate ? dates.filter(date => date === draft.dayDate) : dates
    if (draft.days.some(day => !allowed.includes(day.date))) return null
    const old = weekPlan(reference)
    const id = newId()
    const items: PlanItem[] = []
    for (const day of draft.days) {
      for (const it of day.items) {
        items.push({
          id: newId(),
          planId: id,
          date: day.date,
          exerciseName: it.exerciseName,
          type: it.type,
          plannedDuration: it.plannedDuration,
          plannedHoldSeconds: it.plannedHoldSeconds,
          plannedDistance: it.plannedDistance,
          plannedSets: it.plannedSets,
          plannedReps: it.plannedReps,
          note: it.note,
          completed: false
        })
      }
    }
    if (!items.length) return null
    const carried = draft.dayDate && old ? old.items.map(item => ({ ...item, planId: id })) : []
    if (old) {
      allPlanHistory.value.push({ ...old, items: old.items.map(i => ({ ...i })) })
      allPlans.value = allPlans.value.filter(p => p.id !== old.id)
    }
    const plan: Plan = {
      id,
      userId: currentUserId(),
      version: (old?.version ?? 0) + 1,
      createdAt: new Date().toISOString(),
      reason: draft.reason || '按你确认的草稿整理的一周',
      ruleVersion: PLAN_RULES_VERSION,
      weekStartDate: dates[0],
      weekEndDate: dates[6],
      items: [...carried, ...items],
      source: draft.source === 'image' || (draft.dayDate && old?.source === 'image') ? 'image' : 'llm'
    }
    allPlans.value.push(plan)
    persistState()
    queuePlanSync(plan)
    resetPlanDraft()
    showToast({
      type: 'success',
      title: '计划已录入',
      message: draft.dayDate
        ? `${draft.dayDate} · 已追加 ${items.length} 项`
        : `${plan.weekStartDate} 至 ${plan.weekEndDate} · ${draft.days.length} 个训练日`,
      duration: 3500
    })
    return plan
  }

  /** 一次修改 = 一个新版本：旧版本进 planHistory，永不就地覆盖 */
  function bumpVersion(
    plan: Plan,
    items: PlanItem[],
    reason: string,
    queue = true,
    options: { preserveReason?: boolean } = {}
  ): Plan {
    allPlanHistory.value.push({ ...plan, items: plan.items.map(i => ({ ...i })) })
    plan.items = items
    plan.version += 1
    plan.clientId = `${plan.id}:v${plan.version}`
    // 完成标记不是处方变更：保留原计划说明，避免顶部解释被"标记完成"覆盖。
    if (!options.preserveReason) plan.reason = reason
    plan.ruleVersion = PLAN_RULES_VERSION
    plan.createdAt = new Date().toISOString()
    plan.updatedAt = plan.createdAt
    plan._sync = 'pending'
    persistState()
    if (queue) queuePlanSync(plan)
    return plan
  }

  /** 接受调整建议：锁定项与已完成项保持不变 */
  function acceptAdjustment(planId: string, changes: PlanChange[], reason: string): Plan | null {
    const plan = allPlans.value.find(p => p.id === planId)
    if (!plan) return null
    const baseVersion = plan.version
    const changedIds = new Set(changes.filter(c => c.type === 'changed').map(c => c.itemId))
    const items = plan.items.map(item => {
      if (!changedIds.has(item.id)) return item
      if (item.completed) return item
      const ch = changes.find(c => c.itemId === item.id)!
      return { ...item, ...(ch.newValue ?? {}) }
    })
    const moved = changedIds.size
    const updated = bumpVersion(plan, items, `${reason}（改动 ${moved} 项，已完成项保持不变）`, false)
    if (plan.serverId) {
      enqueueSync('plan.adjustment', plan.clientId ?? plan.id, {
        plan: { ...updated, items: updated.items.map(item => ({ ...item })) },
        baseVersion,
        changes,
        reason
      })
    } else {
      queuePlanSync(updated)
    }
    return updated
  }

  function rejectAdjustment(planId: string) {
    const plan = allPlans.value.find(p => p.id === planId)
    if (!plan) return
    showToast({ type: 'info', title: '已保持原计划', message: '计划本身没有需要改动的地方', duration: 2500 })
  }

  /** 记录一条建议已处理：accepted = 已接受并生成新版本；dismissed = 暂不调整 */
  function resolveAdjustment(key: string, status: 'accepted' | 'dismissed') {
    if (!key) return
    const entry: AdjustmentResolutionEntry = { status, updatedAt: new Date().toISOString() }
    adjustmentResolutions.value = { ...adjustmentResolutions.value, [key]: entry }
    persistState()
    // 登录状态下立即入队：这样另一台设备拉一次同步就能看到「已处理」，不会重复弹同一条建议
    if (syncState.apiEnabled && syncState.user && !syncState.adoptingLocalData) {
      enqueueSync('adjustment.resolve', key, { key, status, updatedAt: entry.updatedAt })
    }
  }

  /** 服务端按 updatedAt 判胜后回写：只有当它确实更新时才覆盖本机选择 */
  function markAdjustmentResolved(remote: RemoteAdjustmentResolution) {
    if (!remote?.key) return
    const local = adjustmentResolutions.value[remote.key]
    const remoteAt = typeof remote.updatedAt === 'string' ? remote.updatedAt : ''
    if (local && remoteAt <= local.updatedAt) return
    adjustmentResolutions.value = {
      ...adjustmentResolutions.value,
      [remote.key]: { status: remote.status, updatedAt: remoteAt }
    }
    persistState()
  }

  function isAdjustmentResolved(key: string): boolean {
    return !!adjustmentResolutions.value[key]
  }

  function markItemCompleted(planId: string, itemId: string, completed: boolean) {
    const plan = allPlans.value.find(p => p.id === planId)
    if (!plan) return
    const items = plan.items.map(i => (i.id === itemId ? { ...i, completed } : i))
    const name = items.find(i => i.id === itemId)?.exerciseName ?? itemId
    bumpVersion(plan, items, `标记「${name}」为${completed ? '已完成' : '未完成'}`, true, { preserveReason: true })
  }

  /**
   * 批量修改同一份计划：按基准版本一次性应用多项改字段/删除/新增，只生成一个新版本。
   * 任一目标已变化、不存在或已完成的普通修改则整体失败，不产生部分写入。
   * 助手一次移动/调整多个计划项走这里，避免逐项确认导致版本递增后后续项过期。
   */
  function applyPlanBatch(
    planId: string,
    baseVersion: number,
    edits: {
      changes?: readonly PlanChange[]
      removals?: readonly string[]
      additions?: readonly { date: string; exerciseName: string; minutes: number; note?: string }[]
    },
    reason: string
  ): Plan | null {
    const plan = allPlans.value.find(p => p.id === planId)
    if (!plan || plan.version !== baseVersion) return null
    const patches = new Map<string, Partial<PlanItem>>()
    for (const change of edits.changes ?? []) {
      if (!change || change.type !== 'changed') return null
      if (!change.newValue || !Object.keys(change.newValue).length) return null
      const item = plan.items.find(row => row.id === change.itemId)
      if (!item || patches.has(item.id)) return null
      const patchKeys = Object.keys(change.newValue)
      // 已完成项只能切换完成状态，其他字段不允许改
      if (item.completed && patchKeys.some(key => key !== 'completed')) return null
      patches.set(item.id, change.newValue)
    }
    const removalIds = new Set(edits.removals ?? [])
    for (const id of removalIds) {
      const item = plan.items.find(row => row.id === id)
      if (!item || item.completed || patches.has(id)) return null
    }
    const additions = edits.additions ?? []
    const stamp = Date.now().toString(36)
    const nextItems: PlanItem[] = plan.items
      .filter(item => !removalIds.has(item.id))
      .map(item => {
        const patch = patches.get(item.id)
        return patch ? { ...item, ...patch } : item
      })
    additions.forEach((add, index) => {
      nextItems.push({
        id: `${add.date}-${add.exerciseName}-m${stamp}${index ? `-${index}` : ''}`,
        planId,
        date: add.date,
        exerciseName: add.exerciseName,
        type: '其他',
        plannedDuration: add.minutes,
        note: add.note ?? '手工录入，不参与自动推荐',
        completed: false
      })
    })
    if (!patches.size && !removalIds.size && !additions.length) return null
    return bumpVersion(plan, nextItems, reason)
  }

  /**
   * 取消未完成的计划项：已完成项保留，作为当天实际发生的记录。
   * 生成新版本并走 plan.create 全量同步，服务端也能看到条目被删除。
   */
  function removePlanItems(planId: string, itemIds: readonly string[], reason: string): PlanItem[] | null {
    const plan = allPlans.value.find(p => p.id === planId)
    if (!plan) return null
    const ids = new Set(itemIds)
    const removed = plan.items.filter(item => ids.has(item.id) && !item.completed)
    if (!removed.length) return null
    const kept = plan.items.filter(item => !(ids.has(item.id) && !item.completed))
    bumpVersion(plan, kept, reason)
    return removed
  }

  /** 手工录入：不满足自动推荐条件（如未满 18 岁）时的安排入口 */
  function addManualItem(
    planId: string,
    input: { date: string; exerciseName: string; minutes: number; note?: string }
  ) {
    const plan = allPlans.value.find(p => p.id === planId)
    if (!plan) return null
    const item: PlanItem = {
      id: `${input.date}-${input.exerciseName}-m${Date.now().toString(36)}`,
      planId,
      date: input.date,
      exerciseName: input.exerciseName,
      type: '其他',
      plannedDuration: input.minutes,
      note: input.note ?? '手工录入，不参与自动推荐',
      completed: false
    }
    bumpVersion(plan, [...plan.items, item], `手工录入「${input.exerciseName}」`)
    return item
  }

  /**
   * 首次使用引导完成：只有档案已经写入后才允许标记完成。
   * 标记写进现有 meta key，与档案数据分开；重置引导不会删除档案。
   */
  function completeOnboarding(): boolean {
    if (!hasProfile.value) return false
    onboardingCompleted.value = true
    persistState()
    return true
  }

  /** 调试用：清除完成标记，下一次渲染立即回到引导流（档案保留） */
  function resetOnboarding() {
    onboardingCompleted.value = false
    persistState()
  }

  /**
   * Update user profile
   */
  function updateProfile(profile: Partial<UserProfile>) {
    const updatedAt = new Date().toISOString()
    // 以“当前账号可见的档案”为基线：换账号后编辑的是 B 自己的档案，
    // 不能把 A 的档案对象（被隐藏但仍在本机）改一改再传上去
    const current = userProfile.value
    if (current) {
      allProfile.value = { ...current, ...profile, updatedAt }
    } else {
      allProfile.value = {
        id: currentUserId(),
        age: 25,
        goal: '',
        experience: '',
        availableTimes: [],
        equipment: [],
        restrictions: [],
        ...profile,
        updatedAt
      } as UserProfile
    }
    persistState()
    queueProfileSync()
  }

  /**
   * Show toast notification
   */
  function showToast(toast: Omit<Toast, 'id' | 'dismissible'>) {
    const id = newId()
    const newToast: Toast = {
      id,
      dismissible: true,
      duration: 5000,
      ...toast
    }

    toasts.value.push(newToast)

    if (newToast.duration && newToast.duration > 0) {
      setTimeout(() => {
        dismissToast(id)
      }, newToast.duration)
    }
  }

  /**
   * Dismiss toast
   */
  function dismissToast(id: string) {
    const index = toasts.value.findIndex(t => t.id === id)
    if (index !== -1) {
      toasts.value.splice(index, 1)
    }
  }

  /**
   * Record a finished training session
   */
  function addSession(input: Omit<TrainingSession, 'id' | 'userId' | 'createdAt'>): TrainingSession {
    const session: TrainingSession = {
      ...input,
      id: newId(),
      userId: currentUserId(),
      createdAt: new Date().toISOString()
    }
    allSessions.value.push(session)
    queueSessionSync(session)
    persistState()
    showToast({
      type: 'success',
      title: '训练已记录',
      message: `${session.exerciseName} · ${session.actualReps === undefined ? `${session.actualDuration} 分钟` : `${session.actualReps} 次`} · ${session.completionStatus === 'completed' ? '全部完成' : '部分完成'}`,
      duration: 4000
    })
    return session
  }

  /**
   * Attach the post-session feedback (RPE, discomfort, reason, notes)
   */
  function applyFeedback(sessionId: string, feedback: SessionFeedback) {
    const session = allSessions.value.find(s => s.id === sessionId)
    if (!session) return
    session.rpe = feedback.rpe
    session.discomfort = feedback.discomfort
    session.completionReason = feedback.reason
    session.notes = feedback.notes
    if (feedback.duration !== undefined) session.actualDuration = feedback.duration
    if (feedback.distance !== undefined) session.actualDistance = feedback.distance
    session.clientId = session.clientId ?? session.id
    session.updatedAt = new Date().toISOString()
    session._sync = 'pending'
    persistState()
    enqueueSync('session.feedback', session.clientId, {
      session: { ...session },
      feedback: { ...feedback, sessionId: session.id }
    })
    showToast({
      type: 'success',
      title: '训练反馈已保存',
      message:
        feedback.rpe === null
          ? 'RPE 记为"未记录"，不参与负荷计算'
          : `RPE ${feedback.rpe} · 本次负荷约 ${Math.round((session.actualDuration ?? 0) * feedback.rpe)}`,
      duration: 3000
    })
  }

  /**
   * 由现有条目重建 completeness / analysis；新增、编辑、删条目共用同一套规则。
   * @param excludeMealId 要把当前这餐从"当天已有类别"里排除，否则缺项会被它自己的旧类别掩盖
   */
  function buildMealAnalysis(items: MealItem[], date: string, mealId: string, excludeMealId?: string) {
    const completeness = deriveCompleteness(items)
    const dayCategories = [
      ...new Set(
        allMeals.value.filter(m => m.date === date && m.id !== excludeMealId).flatMap(m => m.items.map(i => i.category))
      )
    ]
    const estimates = privacy.value.showEnergyEstimate
      ? items
          .map(i =>
            estimateEnergy({
              foodName: i.foodName,
              portionSize: i.portionSize,
              portionUnit: i.portionUnit,
              unitGrams: unitGrams.value
            })
          )
          .filter((e): e is EnergyEstimate => e !== null)
      : []
    const base = completeness === 'unknown' ? null : analyzeMeal(items, dayCategories, estimates.length > 0)
    const analysis = base
      ? {
          ...base,
          hasNutritionEstimate: estimates.length > 0,
          estimateRefs: estimates.length ? estimates : undefined,
          id: newId(),
          mealId,
          createdAt: new Date().toISOString()
        }
      : undefined
    return { completeness, analysis }
  }

  /**
   * 把新草稿变成可落库的条目，再交给 buildMealAnalysis 生成结构与完整度
   * @param excludeMealId 编辑时要把当前这餐从"当天已有类别"里排除，否则缺项会被它自己的旧类别掩盖
   */
  function buildMealParts(input: NewMealInput, mealId: string, excludeMealId?: string) {
    const items: MealItem[] = input.items.map(i => ({
      ...i,
      id: newId(),
      mealId,
      foodId: `${i.category}-${i.foodName}`,
      confirmed: true
    }))
    const { completeness, analysis } = buildMealAnalysis(items, input.date, mealId, excludeMealId)
    return { items, completeness, analysis }
  }

  /**
   * Record a meal with its items, then run the structure rules on it
   */
  function addMeal(input: NewMealInput): Meal {
    const mealId = newId()
    const { items, completeness, analysis } = buildMealParts(input, mealId)
    const meal: Meal = {
      id: mealId,
      userId: currentUserId(),
      date: input.date,
      mealType: input.mealType,
      time: input.time,
      completeness,
      items,
      analyzed: !!analysis,
      analysis,
      createdAt: new Date().toISOString(),
      photoThumb: input.photoThumb,
      photoId: input.photoId
    }
    allMeals.value.push(meal)
    queueMealCreate(meal)
    persistState()
    showToast({
      type: 'success',
      title: '餐次已记录',
      message: completeness === 'partial' ? '份量没填全，记为"部分记录"' : '结构与类别已按规则标注',
      duration: 3000
    })
    return meal
  }

  /**
   * 编辑已有餐次：保留 id、日期、餐次、创建时间与照片，只重建条目与分析。
   * 同一 id 原地替换，列表按 key 复用，避免整条记录（含照片）被销毁重建。
   */
  function updateMeal(mealId: string, input: { time: string; items: NewMealInput['items'] }): Meal | null {
    const index = allMeals.value.findIndex(m => m.id === mealId)
    if (index === -1) return null
    const current = allMeals.value[index]
    const { items, completeness, analysis } = buildMealParts(
      {
        date: current.date,
        mealType: current.mealType,
        time: input.time,
        items: input.items
      },
      current.id,
      current.id
    )
    const updated: Meal = {
      ...current,
      time: input.time,
      completeness,
      items,
      analyzed: !!analysis,
      analysis
    }
    allMeals.value[index] = updated
    queueMealSync(updated)
    persistState()
    showToast({
      type: 'success',
      title: '餐次已更新',
      message: completeness === 'partial' ? '份量没填全，仍记为"部分记录"' : '结构与类别已重新标注',
      duration: 3000
    })
    return updated
  }

  /** 逐项确认：只清掉待核对标记，不改动类别、份量与热量 */
  function confirmMealItem(mealId: string, itemId: string): boolean {
    const meal = allMeals.value.find(m => m.id === mealId)
    const item = meal?.items.find(i => i.id === itemId)
    if (!meal || !item) return false
    if (item.userConfirmed && item.uncertain === false) return false
    item.userConfirmed = true
    item.uncertain = false
    const unknown = meal.analysis?.unknownItems
    if (unknown?.length) {
      const index = unknown.indexOf(item.foodName)
      if (index !== -1) meal.analysis!.unknownItems = unknown.filter((_, i) => i !== index)
    }
    queueMealSync(meal)
    persistState()
    return true
  }

  /** 删除识别错误的条目；至少保留一项，删完会重算完整度与结构 */
  function removeMealItem(mealId: string, itemId: string): boolean {
    const meal = allMeals.value.find(m => m.id === mealId)
    if (!meal || meal.items.length <= 1) return false
    const remaining = meal.items.filter(i => i.id !== itemId)
    if (remaining.length === meal.items.length) return false
    const { completeness, analysis } = buildMealAnalysis(remaining, meal.date, meal.id, meal.id)
    meal.items = remaining
    meal.completeness = completeness
    meal.analysis = analysis
    meal.analyzed = !!analysis
    queueMealSync(meal)
    persistState()
    return true
  }

  /** 全部确认这一餐；返回新确认的条目数 */
  function confirmMeal(mealId: string): number {
    const meal = allMeals.value.find(m => m.id === mealId)
    if (!meal) return 0
    let changed = 0
    for (const item of meal.items) {
      if (!item.userConfirmed || item.uncertain) {
        item.userConfirmed = true
        item.uncertain = false
        changed++
      }
    }
    if (!changed) return 0
    if (meal.analysis?.unknownItems?.length) meal.analysis.unknownItems = []
    queueMealSync(meal)
    persistState()
    return changed
  }

  function removeMeal(mealId: string) {
    const meal = allMeals.value.find(m => m.id === mealId)
    if (meal && !queueMealDelete(meal)) {
      showToast({ type: 'warning', title: '删除未完成', message: syncState.error, duration: 5000 })
      return
    }
    if (meal?.photoId)
      void deleteMealPhoto(meal.photoId).catch(error => {
        // 记录已经删了，原图删不掉时留给启动扫描；至少留下日志，不再完全无声。
        console.warn('[meal-photo] 删除原图失败，等待下次启动清理', error)
      })
    allMeals.value = allMeals.value.filter(m => m.id !== mealId)
    persistState()
    showToast({ type: 'info', title: '已删除该餐记录', message: '删除后这一天会重新显示为"未记录"', duration: 2500 })
  }

  /** 自动判断的餐次只影响标签与时间线，不改动条目与结构分析 */
  function updateMealType(mealId: string, mealType: MealType) {
    const meal = allMeals.value.find(m => m.id === mealId)
    if (!meal || meal.mealType === mealType) return false
    meal.mealType = mealType
    queueMealSync(meal)
    persistState()
    return true
  }

  /** 隐私与导出偏好；当前版本不会据此自动删除数据 */
  function updatePrivacy(patch: Partial<PrivacySettings>) {
    privacy.value = { ...privacy.value, ...patch, updatedAt: new Date().toISOString() }
    persistState()
    queuePrivacySync()
  }

  /** 语音播报开关与音色（F19）：选择存进偏好并落盘，刷新后保持 */
  function updateSpeech(patch: Partial<SpeechSettings>) {
    speech.value = { ...speech.value, ...patch }
    persistState()
  }

  /** 记下"这个食物的这个单位等于几克"，只影响本机的后续估算 */
  function rememberUnitGrams(foodName: string, unit: string, grams: number) {
    if (!foodName || !unit || !Number.isFinite(grams) || grams <= 0) return false
    unitGrams.value = { ...unitGrams.value, [unitKey(foodName, unit)]: Math.round(grams) }
    persistState()
    return true
  }

  /** 撤销本机口径，该单位退回演示假设 */
  function forgetUnitGrams(foodName: string, unit: string) {
    const key = unitKey(foodName, unit)
    if (!(key in unitGrams.value)) return false
    const next = { ...unitGrams.value }
    delete next[key]
    unitGrams.value = next
    persistState()
    return true
  }

  /** 收起/展开一张解释类卡片 */
  function toggleCard(id: string) {
    const i = collapsedCards.value.indexOf(id)
    if (i >= 0) collapsedCards.value.splice(i, 1)
    else collapsedCards.value.push(id)
    persistState()
  }

  function isCardCollapsed(id: string) {
    return collapsedCards.value.includes(id)
  }

  /**
   * 体重/体成分：同一天再次录入视为修正，覆盖旧值而不是叠加。
   * 档案里的 weight 只是镜像，历史一律以这里的记录为准。
   */
  /**
   * 导入备份：整份替换内存里的数据，再统一落盘。
   * 外部来源的记录没有归属，补上当前账号并按待上传处理；已标记 synced 的保持原样。
   */
  function applyBackup(next: {
    profile: UserProfile | null
    sessions: TrainingSession[]
    meals: Meal[]
    plans: Plan[]
    planHistory: Plan[]
    analyses: MotionAnalysis[]
    weighIns: WeighIn[]
    supplements?: SupplementReminder[]
    unitGrams: Record<string, number>
  }) {
    const me = currentUserId()
    const adopt = <T extends { userId?: string; _sync?: string }>(item: T): T => {
      if (!item.userId || item.userId === 'demo-user') {
        item.userId = me
        if (item._sync !== 'synced') item._sync = 'pending'
      }
      return item
    }
    allProfile.value = next.profile ? normalizeProfile({ ...next.profile, id: next.profile.id || me }) : null
    allSessions.value = next.sessions.map(item => adopt({ ...item }))
    allMeals.value = next.meals.map(item => adopt({ ...item, items: item.items.map(row => ({ ...row })) }))
    allPlans.value = next.plans.map(item => adopt({ ...item, items: item.items.map(row => ({ ...row })) }))
    allPlanHistory.value = next.planHistory.map(item => adopt({ ...item, items: item.items.map(row => ({ ...row })) }))
    allAnalyses.value = next.analyses.map(item => adopt({ ...item }))
    allWeighIns.value = next.weighIns.map(item => adopt({ ...item }))
    // 备份里可能没有补剂（旧文件）：有就整体替换，没有就保留本机
    if (next.supplements) allSupplements.value = next.supplements.map(item => adopt({ ...item }))
    unitGrams.value = { ...next.unitGrams }
    // 恢复出档案或记录说明这不是一个全新用户：别再被首次引导门挡住。
    if (
      next.profile ||
      next.sessions.length ||
      next.meals.length ||
      next.plans.length ||
      next.planHistory.length ||
      next.analyses.length ||
      next.weighIns.length ||
      (next.supplements?.length ?? 0) > 0
    ) {
      onboardingCompleted.value = true
    }
    persistState()
    refreshPending()
  }

  /**
   * 补剂提醒的唯一写入口：提醒调度器与设置页都走这里，
   * 保证数据只有一份（存 twopoles.v1.supplements，随备份一起导出）。
   */
  function writeSupplements(next: SupplementReminder[]) {
    const me = currentUserId()
    allSupplements.value = next.map(item => ({ ...item, userId: item.userId ?? me }))
    persistState()
  }

  function addWeighIn(input: {
    date: string
    weightKg: number
    bodyFatPct?: number | null
    note?: string
  }): WeighIn | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return null
    const weightKg = Math.round(input.weightKg * 10) / 10
    if (!Number.isFinite(weightKg) || weightKg < 20 || weightKg > 400) {
      showToast({ type: 'error', title: '体重超出范围', message: '请填 20–400 kg 之间的数值', duration: 4000 })
      return null
    }
    const bodyFatPct =
      input.bodyFatPct == null || !Number.isFinite(input.bodyFatPct)
        ? undefined
        : Math.round(input.bodyFatPct * 10) / 10
    if (bodyFatPct !== undefined && (bodyFatPct < 3 || bodyFatPct > 70)) {
      showToast({ type: 'error', title: '体脂率超出范围', message: '请填 3–70% 之间的数值，或留空', duration: 4000 })
      return null
    }
    const now = new Date().toISOString()
    const note = input.note?.trim() || undefined
    const existing = allWeighIns.value.find(item => !belongsToOtherAccount(item) && item.date === input.date)
    if (existing) {
      existing.weightKg = weightKg
      existing.bodyFatPct = bodyFatPct
      existing.note = note
      existing.updatedAt = now
      queueWeighInSync(existing)
      persistState()
      refreshPending()
      return existing
    }
    const entry: WeighIn = {
      id: newId(),
      userId: currentUserId(),
      date: input.date,
      weightKg,
      bodyFatPct,
      note,
      createdAt: now,
      clientId: newId()
    }
    allWeighIns.value.push(entry)
    queueWeighInSync(entry)
    persistState()
    refreshPending()
    return entry
  }

  function removeWeighIn(id: string) {
    const index = allWeighIns.value.findIndex(item => item.id === id)
    if (index < 0) return
    const [removed] = allWeighIns.value.splice(index, 1)
    if (removed) queueWeighInDelete(removed)
    persistState()
    refreshPending()
  }

  function addAnalysis(record: MotionAnalysis) {
    record.clientId = record.clientId ?? record.id
    record._sync = 'pending'
    queueAnalysisSync(record)
    allAnalyses.value = [record, ...allAnalyses.value.filter(item => item.id !== record.id)]
    persistState()
  }

  function removeAnalysis(id: string) {
    const target = allAnalyses.value.find(item => item.id === id)
    allAnalyses.value = allAnalyses.value.filter(item => item.id !== id)
    persistState()
    if (target) {
      enqueueSync('analysis.delete', target.clientId ?? target.id, { ...target })
      const refs = target.findings.map(finding => finding.keyframeRef).filter((ref): ref is string => !!ref)
      void deleteAnalysisKeyframes(refs).catch(() => {
        /* 清理失败不影响主数据删除 */
      })
      void deleteMotionSeries([target.id]).catch(() => {
        /* 清理失败不影响主数据删除 */
      })
    }
  }

  function linkAnalysisToSession(id: string, sessionId: string | undefined) {
    const analysis = allAnalyses.value.find(item => item.id === id)
    if (!analysis) return false
    if (sessionId) analysis.sessionId = sessionId
    else delete analysis.sessionId
    queueAnalysisSync(analysis, 'analysis.update')
    persistState()
    return true
  }

  /** AI 动作分析完成后写回记录并排队同步；分析文字属于记录内容，跨设备可见 */
  function setAnalysisAiAnalysis(id: string, aiAnalysis: MotionAnalysis['aiAnalysis']) {
    const analysis = allAnalyses.value.find(item => item.id === id)
    if (!analysis) return false
    if (aiAnalysis) analysis.aiAnalysis = aiAnalysis
    else delete analysis.aiAnalysis
    queueAnalysisSync(analysis, 'analysis.update')
    persistState()
    return true
  }

  /**
   * Clear all data
   */
  function clearAllData() {
    allProfile.value = null
    allSessions.value = []
    allMeals.value = []
    allAnalyses.value = []
    allWeighIns.value = []
    allSupplements.value = []
    allPlans.value = []
    allPlanHistory.value = []
    privacy.value = {
      cameraEnabled: true,
      exportFormat: 'json',
      showEnergyEstimate: false,
      saveFoodPhotoLocally: true,
      saveMotionSeriesLocally: false
    }
    speech.value = { enabled: false, voiceURI: '' }
    collapsedCards.value = []
    themePref.value = 'system'
    planCompletionStyle.value = 'highlight'
    assistantPersona.value = ''
    onboardingCompleted.value = false
    unitGrams.value = {}
    adjustmentResolutions.value = {}
    planFeedbackText.value = ''
    applyTheme()
    clearStoredState()
    clearSyncMeta()
    clearAllConflicts()
    syncState.lastSyncAt = ''
    refreshPending()
    // 每日 Tips 的「今日不再出现」也是本机偏好；清除数据后应回到进站即弹
    if (typeof localStorage !== 'undefined') localStorage.removeItem(WELLNESS_DISMISS_KEY)
    void clearMealPhotos().catch(() => {
      /* 照片库清理失败时至少保留了主数据清除结果 */
    })
    void clearAnalysisKeyframes().catch(() => {
      /* 关键帧库清理失败时至少保留了主数据清除结果 */
    })
    void clearMotionSeries().catch(() => {
      /* 动作数据库清理失败时至少保留了主数据清除结果 */
    })
    showToast({
      type: 'success',
      title: '数据已清除',
      message: '档案、训练、餐食、分析记录、照片、计划版本与本机换算口径都已从本机删除',
      duration: 3000
    })
  }

  return {
    // State
    userProfile,
    sessions,
    meals,
    mealPhotoIds,
    analyses,
    weighIns,
    supplements,
    privacy,
    speech,
    toasts,
    initialized,
    collapsedCards,
    themePref,
    planCompletionStyle,
    assistantPersona,
    plans,
    planHistory,
    unitGrams,
    adjustmentResolutions,
    llmConfig,
    llmDefault,
    planFeedbackText,
    planDraftState,
    planLlmReady,

    // Computed
    hasProfile,
    hasCompletedOnboarding,
    foreignRecordCount,
    foreignPlanCount,

    // Actions
    init,
    persistState,
    updateProfile,
    completeOnboarding,
    resetOnboarding,
    showToast,
    dismissToast,
    addSession,
    applyFeedback,
    addMeal,
    updateMeal,
    confirmMealItem,
    confirmMeal,
    removeMealItem,
    removeMeal,
    updateMealType,
    updatePrivacy,
    updateSpeech,
    rememberUnitGrams,
    forgetUnitGrams,
    toggleCard,
    isCardCollapsed,
    addAnalysis,
    addWeighIn,
    removeWeighIn,
    writeSupplements,
    applyBackup,
    removeAnalysis,
    linkAnalysisToSession,
    setAnalysisAiAnalysis,
    queueAnalysisSync,
    setTheme,
    setPlanCompletionStyle,
    setAssistantPersona,
    applyTheme,
    ensureWeekPlan,
    weekPlan,
    dayPlanNotice,
    regenerateWeekPlan,
    setLlmConfig,
    setLlmPreference,
    refreshLlmStatus,
    generatePlanQuestions,
    generatePlanDraft,
    generatePlanFeedback,
    retryPlanDraft,
    acceptPlanDraft,
    acceptPlanFeedback,
    resetPlanDraft,
    acceptAdjustment,
    adoptRemotePlan,
    adoptForeignRecords,
    resetLocalData: resetLocalDataForCurrentAccount,
    resaveConflictRecord,
    mergeConflictPlan,
    rejectAdjustment,
    resolveAdjustment,
    isAdjustmentResolved,
    markItemCompleted,
    addManualItem,
    removePlanItems,
    applyPlanBatch,
    clearAllData
  }
})
