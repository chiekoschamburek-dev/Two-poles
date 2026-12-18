<template>
  <div class="page-wrap">
    <PageHeader
      pole="neutral"
      seal="设"
      label="设置"
      title="设置与数据"
      subtitle="档案、训练与饮食记录默认保存在本机；登录后可同步到账号。"
      class="animate-slide-in-up"
    >
      <template #actions>
        <StatusBadge :variant="store.hasProfile ? 'success' : 'neutral'">{{
          store.hasProfile ? '已建档' : '未建档'
        }}</StatusBadge>
      </template>
    </PageHeader>

    <nav class="settings-index" aria-label="设置章节">
      <a href="#settings-profile">档案</a>
      <a href="#settings-account">账号</a>
      <a href="#settings-model">模型</a>
      <a href="#settings-persona">性格</a>
      <a href="#settings-privacy">隐私</a>
      <a href="#settings-appearance">外观</a>
      <a href="#settings-data">数据</a>
    </nav>

    <BaseCard id="settings-profile" tone="ink" class="section profile-card animate-slide-in-up">
      <div class="row-line profile-row">
        <span class="profile-monogram" aria-hidden="true">{{
          store.userProfile?.nickname?.trim()?.charAt(0) || '我'
        }}</span>
        <div>
          <strong>档案</strong>
          <small>{{ profileLine }}</small>
          <em v-if="goalLine" class="goal-line">{{ goalLine }}</em>
        </div>
        <RouterLink class="link" to="/onboarding"
          >{{ store.hasProfile ? '修改档案' : '去建档' }} <ArrowRight :size="14"
        /></RouterLink>
      </div>
    </BaseCard>

    <!-- 账号与同步：未配置后端时保持纯本机；登录后才启用 outbox 补传 -->
    <BaseCard id="settings-account" class="section animate-slide-in-up">
      <div class="llm-head">
        <div>
          <h2>账号与同步</h2>
          <p class="sub">不登录也能完整使用，数据保存在本机；登录后自动同步到账号。</p>
        </div>
        <StatusBadge :variant="syncBadgeVariant">{{ syncBadge }}</StatusBadge>
      </div>

      <template v-if="!syncState.apiEnabled">
        <p class="fine">当前为纯本机模式，记录只保存在本机。</p>
      </template>

      <template v-else-if="!syncState.user">
        <SegmentedControl
          v-model="authMode"
          label="登录或注册"
          :options="[
            { value: 'login', label: '登录' },
            { value: 'register', label: '注册' }
          ]"
        />
        <div class="fields">
          <label class="field">
            <span class="field-label">邮箱或手机号</span>
            <input v-model.trim="authIdentifier" type="text" autocomplete="username" placeholder="you@example.com" />
          </label>
          <label class="field">
            <span class="field-label">密码（至少 8 位）</span>
            <input
              v-model="authPassword"
              type="password"
              autocomplete="current-password"
              placeholder="至少 8 位"
              @keydown.enter.prevent="submitAuth"
            />
          </label>
        </div>
        <p v-if="localRecordCount" class="fine">
          这台设备还有 {{ localRecordCount }} 条未同步记录；登录后会把它们补传到该账号。确认这些数据属于这个账号再登录。
        </p>
        <div class="actions">
          <BaseButton size="sm" :disabled="authBusy" @click="submitAuth">
            {{ authBusy ? '正在连接…' : authMode === 'login' ? '登录并同步' : '注册并同步' }}
          </BaseButton>
          <BaseButton size="sm" variant="secondary" :disabled="authBusy" @click="startDeviceAccount"
            >先用设备账号</BaseButton
          >
        </div>
        <p v-if="authError" class="error" role="alert">{{ authError }}</p>
        <p class="fine">设备账号无需邮箱密码，之后可升级为正式账号。</p>
      </template>

      <template v-else>
        <div class="sync-account">
          <div>
            <span>当前账号</span><strong>{{ syncState.user.type === 'anonymous' ? '设备账号' : '正式账号' }}</strong>
          </div>
          <div>
            <span>用户 ID</span><code>{{ syncState.user.id.slice(0, 8) }}…</code>
          </div>
          <div>
            <span>待上传</span><strong>{{ syncState.pending }} 条</strong>
          </div>
          <div>
            <span>上次同步</span
            ><strong>{{
              syncState.lastSyncAt ? new Date(syncState.lastSyncAt).toLocaleString('zh-CN') : '尚未同步'
            }}</strong>
          </div>
        </div>
        <div class="actions">
          <BaseButton size="sm" :disabled="syncing" @click="syncNowUI">{{
            syncing ? '同步中…' : '立即同步'
          }}</BaseButton>
          <BaseButton size="sm" variant="secondary" :disabled="syncing" @click="logoutAccount">退出登录</BaseButton>
        </div>
        <p v-if="syncState.error" class="error" role="alert">{{ syncState.error }}</p>
        <div v-if="syncState.user.type === 'anonymous'" class="bind-account">
          <strong>绑定正式账号</strong>
          <p class="fine">绑定后升级为正式账号，现有记录保留，可在其他设备登录。</p>
          <div class="fields">
            <label class="field">
              <span class="field-label">邮箱或手机号</span>
              <input v-model.trim="authIdentifier" type="text" autocomplete="username" placeholder="you@example.com" />
            </label>
            <label class="field">
              <span class="field-label">设置密码（至少 8 位）</span>
              <input v-model="authPassword" type="password" autocomplete="new-password" placeholder="至少 8 位" />
            </label>
          </div>
          <div class="actions">
            <BaseButton size="sm" :disabled="bindBusy" @click="bindAccountUI">{{
              bindBusy ? '绑定中…' : '绑定并保留现有数据'
            }}</BaseButton>
          </div>
          <p v-if="bindError" class="error" role="alert">{{ bindError }}</p>
        </div>
        <div v-if="syncState.conflicts.length" class="sync-conflicts">
          <strong>需要处理的同步冲突</strong>
          <ul>
            <li v-for="item in syncState.conflicts" :key="item.id">
              <div>
                <span>{{ conflictLabel(item.kind) }} · {{ item.message }}</span>
                <template v-if="item.kind === 'plan' && item.latestPlan">
                  <details>
                    <summary>比较本机与服务端 v{{ item.latestPlan.version }}</summary>
                    <p>本机版本保留在当前计划中，采用服务端版本后仍可在历史中核对。</p>
                    <table class="conflict-table">
                      <thead>
                        <tr>
                          <th>版本</th>
                          <th>安排</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td>本机</td>
                          <td>{{ localConflictPlan(item) }}</td>
                        </tr>
                        <tr>
                          <td>服务端 v{{ item.latestPlan.version }}</td>
                          <td>{{ describePlan(item.latestPlan) }}</td>
                        </tr>
                      </tbody>
                    </table>
                  </details>
                  <div class="actions">
                    <BaseButton size="sm" @click="mergePlanConflict(item)">合并本机完成状态</BaseButton>
                    <BaseButton size="sm" variant="secondary" @click="adoptPlan(item)">采用服务端版本</BaseButton>
                    <RouterLink class="link" to="/plan">查看本机计划</RouterLink>
                  </div>
                </template>
              </div>
              <div v-if="!item.latestPlan" class="conflict-actions">
                <button type="button" class="text-btn" @click="retryConflict(item)">重试</button>
                <button v-if="item.kind !== 'profile'" type="button" class="text-btn" @click="resaveConflict(item)">
                  另存为新记录
                </button>
              </div>
            </li>
          </ul>
        </div>
        <div v-if="store.foreignRecordCount || store.foreignPlanCount" class="foreign-data" role="status">
          <p v-if="store.foreignRecordCount">
            本机还有 {{ store.foreignRecordCount }} 条属于其它账号的训练/餐食/分析记录：默认不上传、不删除。
            确认要归到当前账号时可以并入，并入后它们会作为当前账号的新记录重新上传。
          </p>
          <p v-if="store.foreignPlanCount">
            另有 {{ store.foreignPlanCount }} 份其它账号的周计划：计划按账号隔离，只在本机保留，不参与并入。
          </p>
          <div v-if="store.foreignRecordCount" class="actions">
            <BaseButton size="sm" :disabled="mergingForeign" @click="mergeForeignRecords">
              {{ mergeForeignArmed ? '再按一次确认并入' : '并入当前账号' }}
            </BaseButton>
          </div>
        </div>
      </template>
    </BaseCard>

    <!-- 大模型接入：配置只存本机，密钥不随导出带走 -->
    <BaseCard id="settings-model" class="section animate-slide-in-up">
      <div class="llm-head">
        <div>
          <h2>模型接入</h2>
          <p class="sub">留空用内置模型，填了就用自己的接口；计划生成与照片识别共用这份配置。</p>
        </div>
        <StatusBadge :variant="llmReady ? 'success' : 'neutral'">{{ llmBadge }}</StatusBadge>
      </div>

      <p class="llm-default" :class="{ dim: !store.llmDefault.available }">
        <template v-if="store.llmDefault.available">
          服务端默认模型：<b>{{ store.llmDefault.model }}</b>
        </template>
        <template v-else> 服务端没有配置默认模型{{ hasCustom ? '' : '，需要自己填一个才能生成计划' }}。 </template>
      </p>
      <p v-if="store.llmDefault.route === 'spa-fallback'" class="llm-default route-warn" role="alert">
        模型服务暂时不可用，请稍后重试或检查接口配置。
      </p>

      <!-- 用哪个模型是偏好，不是清空：切到内置后，下面填的配置原样保留 -->
      <div class="llm-pick">
        <SegmentedControl
          :model-value="llmChoice"
          label="使用哪个模型"
          :options="[
            { value: 'custom', label: '使用我填的接口' },
            { value: 'default', label: '使用内置模型', disabled: !store.llmDefault.available }
          ]"
          @update:model-value="value => setPreference(value as 'custom' | 'default')"
        />
        <span v-if="llmChoice === 'custom' && hasCustom" class="pick-note"
          >当前用你填的接口：{{ llmForm.model }}（修改后记得点保存配置）</span
        >
        <span v-else-if="llmChoice === 'custom'" class="pick-note warn"
          >已选「使用我填的接口」，但 base_url / 模型名还没填全，目前会回退到内置模型</span
        >
        <span v-else-if="store.llmDefault.available" class="pick-note"
          >当前用内置模型：{{ store.llmDefault.model }}；下面填的配置仍然保留</span
        >
        <span v-else class="pick-note warn">内置模型不可用，请填写自己的接口并保存</span>
      </div>

      <div class="fields">
        <label class="field">
          <span class="field-label">base_url</span>
          <input v-model="llmForm.baseUrl" type="text" placeholder="https://api.deepseek.com/v1" autocomplete="off" />
        </label>
        <label class="field">
          <span class="field-label">模型名</span>
          <input v-model="llmForm.model" type="text" placeholder="deepseek-chat" autocomplete="off" />
        </label>
      </div>
      <label class="field">
        <span class="field-label">API Key（只存本机，导出时不会带走）</span>
        <input v-model="llmForm.apiKey" type="password" placeholder="sk-..." autocomplete="off" />
      </label>

      <div class="llm-actions">
        <BaseButton size="sm" @click="saveLlm">保存配置</BaseButton>
        <BaseButton variant="secondary" size="sm" :disabled="testingLlm" @click="runTest">
          {{ testingLlm ? '测试中…' : '测试连接' }}
        </BaseButton>
        <span class="llm-msg" :class="{ bad: llmMsgBad }">{{ llmMsg }}</span>
      </div>
    </BaseCard>

    <!-- 助手性格：只影响「两仪助手」答复的语气与措辞，不改变 JSON 输出、动作白名单与确认流程 -->
    <BaseCard id="settings-persona" class="section animate-slide-in-up">
      <div class="llm-head">
        <div>
          <h2>助手性格</h2>
          <p class="sub">给「两仪助手」换一种说话风格：选模板或自定义提示词，只影响语气，不改变它能做的事。</p>
        </div>
        <StatusBadge :variant="store.assistantPersona ? 'success' : 'neutral'">{{ personaBadge }}</StatusBadge>
      </div>

      <div class="persona-templates" role="group" aria-label="助手性格模板">
        <button
          v-for="t in personaTemplates"
          :key="t.id"
          type="button"
          class="persona-template"
          :class="{ active: personaDraft.trim() === t.prompt }"
          :aria-pressed="personaDraft.trim() === t.prompt"
          @click="pickPersonaTemplate(t)"
        >
          <strong>{{ t.name }}</strong>
          <small>{{ t.tagline }}</small>
        </button>
      </div>

      <label class="field persona-field">
        <span class="field-label">自定义说话风格（最多 {{ ASSISTANT_PERSONA_MAX }} 字；留空 = 默认风格）</span>
        <textarea
          v-model="personaDraft"
          rows="4"
          :maxlength="ASSISTANT_PERSONA_MAX"
          placeholder="例如：像一起运动的好朋友，语气轻松，偶尔开个小玩笑，但建议要具体。"
        ></textarea>
        <span class="persona-count">{{ personaDraft.trim().length }} / {{ ASSISTANT_PERSONA_MAX }}</span>
      </label>

      <div class="actions persona-actions">
        <BaseButton size="sm" :disabled="!personaDirty" @click="savePersona">保存性格</BaseButton>
        <BaseButton variant="secondary" size="sm" :disabled="!personaDirty && !personaDraft" @click="resetPersona"
          >恢复默认</BaseButton
        >
      </div>
      <p class="fine">选模板后点「保存性格」生效，下一轮对话起按新风格回复。</p>
    </BaseCard>

    <BaseCard id="settings-privacy" class="section animate-slide-in-up">
      <h2>隐私</h2>
      <p class="sub">摄像头画面只在本机处理，不上传、不保存；下面的偏好只记在本机。</p>

      <label class="toggle">
        <input
          type="checkbox"
          role="switch"
          :checked="store.privacy.cameraEnabled"
          @change="setPrivacy('cameraEnabled', ($event.target as HTMLInputElement).checked)"
        />
        <span class="tg"><i></i></span>
        <span class="tlabel"
          ><strong>允许使用摄像头跟练</strong><small>关闭后，跟练页只保留"演示回放"来源。</small></span
        >
      </label>

      <label class="toggle">
        <input
          type="checkbox"
          role="switch"
          :checked="store.privacy.showEnergyEstimate"
          @change="setPrivacy('showEnergyEstimate', ($event.target as HTMLInputElement).checked)"
        />
        <span class="tg"><i></i></span>
        <span class="tlabel"
          ><strong>显示热量粗估</strong><small>默认关闭。开启后按区间显示粗估热量，仅供参考。</small></span
        >
      </label>

      <label class="toggle">
        <input
          type="checkbox"
          role="switch"
          :checked="store.privacy.saveFoodPhotoLocally"
          @change="setPrivacy('saveFoodPhotoLocally', ($event.target as HTMLInputElement).checked)"
        />
        <span class="tg"><i></i></span>
        <span class="tlabel"
          ><strong>保存饮食照片（仅本机）</strong
          ><small>开启后保存缩略图与原图（仅本机），不进导出；关闭后新记录不保存照片。</small></span
        >
      </label>

      <label class="toggle">
        <input
          type="checkbox"
          role="switch"
          :checked="store.privacy.saveMotionSeriesLocally"
          @change="setPrivacy('saveMotionSeriesLocally', ($event.target as HTMLInputElement).checked)"
        />
        <span class="tg"><i></i></span>
        <span class="tlabel"
          ><strong>保存动作数据（仅本机）</strong
          ><small>开启后在本机保存关节角度等测量数据，最多保留 30 条或 90 天；画面与视频始终不保存。</small></span
        >
      </label>

      <div class="fields">
        <div class="field">
          <span class="field-label">导出格式</span>
          <div class="chips">
            <button
              v-for="f in formats"
              :key="f.id"
              class="chip"
              :class="{ active: store.privacy.exportFormat === f.id }"
              :aria-pressed="store.privacy.exportFormat === f.id"
              @click="setPrivacy('exportFormat', f.id)"
            >
              {{ f.label }}
            </button>
          </div>
        </div>
      </div>
    </BaseCard>

    <!-- 饮食反馈：规则检测保底，配置了模型才润色；默认开，时间可改 -->
    <!-- 动作分析 AI 开关：默认开启；开启后会把测量数据与关键帧截图发给当前模型 -->
    <BaseCard id="settings-motion-ai" class="section animate-slide-in-up">
      <div class="llm-head">
        <div>
          <h2>动作分析 AI</h2>
          <p class="sub">
            默认开启。分析动作视频后，会把测量数据（次数、角度、节奏等）和几张关键帧截图发给当前模型，生成看得懂的动作分析。
          </p>
        </div>
        <StatusBadge :variant="motionAiEnabled ? 'success' : 'neutral'">{{
          motionAiEnabled ? '已开启' : '已关闭'
        }}</StatusBadge>
      </div>
      <label class="toggle">
        <input
          type="checkbox"
          role="switch"
          :checked="motionAiEnabled"
          @change="setMotionAiEnabled(($event.target as HTMLInputElement).checked)"
        />
        <span class="tg"><i></i></span>
        <span class="tlabel"
          ><strong>AI 动作分析</strong
          ><small>关闭后只显示次数与步态周期，不上传测量数据或截图；原视频始终只在本机处理。</small></span
        >
      </label>
    </BaseCard>

    <BaseCard id="settings-diet" class="section animate-slide-in-up">
      <h2>饮食建议</h2>
      <p class="sub">按当天饮食结构给出提示，仅作参考，不做营养诊断。</p>

      <label class="toggle">
        <input
          type="checkbox"
          role="switch"
          :checked="dietSettings.enabled"
          @change="setDietFeedback('enabled', ($event.target as HTMLInputElement).checked)"
        />
        <span class="tg"><i></i></span>
        <span class="tlabel"
          ><strong>开启饮食建议</strong
          ><small>记录或修改餐食后即时提示，每天最多弹一次；{{ dietSettings.summaryTime }} 汇总当天。</small></span
        >
      </label>

      <div class="fields">
        <div class="field">
          <span class="field-label">晚间总结时间</span>
          <input
            type="time"
            :value="dietSettings.summaryTime"
            :disabled="!dietSettings.enabled"
            aria-label="设置每日饮食总结时间"
            @change="setDietFeedback('summaryTime', ($event.target as HTMLInputElement).value)"
          />
        </div>
      </div>
      <p class="fine">当天正餐不足 {{ DIET_THRESHOLDS.summaryMinMeals }} 餐时不生成全天总结。</p>
    </BaseCard>

    <!-- 语音播报（F19）：本机 speechSynthesis，零上传；默认关闭避免与读屏双声道 -->
    <BaseCard id="settings-speech" class="section animate-slide-in-up">
      <h2>语音播报</h2>
      <p class="sub">用设备自带的中文音色播报组数、次数与休息计时，只在本机合成；默认关闭，避免与读屏提示同时发声。</p>

      <label class="toggle">
        <input
          type="checkbox"
          role="switch"
          :checked="store.speech.enabled"
          @change="setSpeechEnabled(($event.target as HTMLInputElement).checked)"
        />
        <span class="tg"><i></i></span>
        <span class="tlabel"
          ><strong>开启语音节奏播报</strong><small>只播组数、次数与休息计时，不做动作纠错。</small></span
        >
      </label>

      <div class="fields speech-fields">
        <div class="field">
          <span class="field-label">音色</span>
          <select
            :value="store.speech.voiceURI || firstVoiceURI"
            :disabled="!store.speech.enabled || !chineseVoices.length"
            aria-label="选择播报音色"
            @change="onVoiceChange"
          >
            <option v-if="!chineseVoices.length" value="">暂无可用中文音色</option>
            <option v-for="v in chineseVoices" :key="v.voiceURI" :value="v.voiceURI">
              {{ v.name }}（{{ v.lang }}）
            </option>
          </select>
        </div>
        <div class="field">
          <span class="field-label">试听</span>
          <BaseButton
            size="sm"
            variant="secondary"
            :disabled="!store.speech.enabled || !chineseVoices.length"
            @click="previewVoice"
            >播一句试试</BaseButton
          >
        </div>
      </div>

      <p v-if="speechDegrade" class="fine">{{ speechDegrade }}</p>
    </BaseCard>

    <BaseCard id="settings-appearance" class="section animate-slide-in-up">
      <h2>外观</h2>
      <p class="sub">默认跟随系统，也可固定为浅色或深色。</p>
      <div class="chips" role="group" aria-label="主题">
        <button
          v-for="t in themes"
          :key="t.id"
          class="chip"
          :class="{ active: store.themePref === t.id }"
          :aria-pressed="store.themePref === t.id"
          @click="store.setTheme(t.id)"
        >
          {{ t.label }}
        </button>
      </div>
      <p v-if="store.themePref === 'system'" class="fine">
        系统当前是{{ systemDark ? '深色' : '浅色' }}，页面已跟着切换。
      </p>
    </BaseCard>

    <BaseCard id="settings-completion" class="section animate-slide-in-up">
      <h2>计划页完成样式</h2>
      <p class="sub">标记完成后，整行持续高亮或加删除线。</p>
      <div class="chips" role="group" aria-label="计划页完成样式">
        <button
          v-for="s in completionStyles"
          :key="s.id"
          class="chip"
          :class="{ active: store.planCompletionStyle === s.id }"
          :aria-pressed="store.planCompletionStyle === s.id"
          @click="store.setPlanCompletionStyle(s.id)"
        >
          {{ s.label }}
        </button>
      </div>
    </BaseCard>

    <!-- 帮助：引导流只在首次进入时自动出现，这里给一个随时可用的重看入口 -->
    <BaseCard id="settings-help" class="section animate-slide-in-up">
      <h2>帮助</h2>
      <p class="sub">重看新手指引不会清掉现有档案，中途可点「返回应用」退出。</p>
      <div class="actions">
        <BaseButton variant="secondary" :icon="Compass" @click="replayOnboarding">重新查看新手指引</BaseButton>
      </div>
    </BaseCard>

    <!-- 安装 App：把本站装到手机；安卓下载 APK 直链，iOS 走添加到主屏幕 -->
    <BaseCard id="settings-install" class="section animate-slide-in-up">
      <h2>安装 App</h2>
      <p class="sub">装到手机后后台提醒与摄像头跟练更稳；安卓下载安装包，iPhone / iPad 添加到主屏幕。</p>
      <div class="actions">
        <BaseButton :icon="Smartphone" @click="installOpen = true">安装到手机</BaseButton>
      </div>
    </BaseCard>

    <BaseCard id="settings-data" class="section animate-slide-in-up">
      <h2>我的数据</h2>
      <div class="stats">
        <div class="stat">
          <span>训练记录</span><b>{{ store.sessions.length }}</b>
        </div>
        <div class="stat">
          <span>餐食记录</span><b>{{ store.meals.length }}</b>
        </div>
        <div class="stat">
          <span>缺 RPE 的训练</span><b>{{ rpeMissing }}</b>
        </div>
        <div class="stat">
          <span>本机占用</span><b>{{ sizeKb }} KB</b>
        </div>
      </div>
      <p class="sub">导出文件会下载到本机；JSON 含照片缩略图，CSV 不含图片。</p>
      <div class="actions">
        <BaseButton :icon="Download" @click="exportData(store.privacy.exportFormat)"
          >导出 {{ store.privacy.exportFormat === 'json' ? 'JSON' : 'CSV' }}</BaseButton
        >
        <BaseButton v-if="syncState.user" variant="secondary" :disabled="remoteExporting" @click="exportRemoteData">{{
          remoteExporting ? '服务端生成中…' : '服务端导出 CSV'
        }}</BaseButton>
      </div>
      <p v-if="exportError" class="error" role="alert">{{ exportError }}</p>
      <p v-if="remoteError" class="error" role="alert">{{ remoteError }}</p>

      <div class="import-block">
        <h3>从备份恢复</h3>
        <p class="sub">选择之前导出的 JSON，确认后导入；默认合并，除非勾选“整体替换”。</p>
        <input
          ref="importInput"
          class="import-file"
          type="file"
          accept="application/json,.json"
          @change="onImportFile"
        />
        <div class="actions">
          <BaseButton variant="secondary" :disabled="importing" @click="pickImportFile">选择备份文件</BaseButton>
        </div>
        <template v-if="importPreview && importSummary">
          <div class="import-summary">
            <span>档案 {{ importSummary.profile ? '有' : '无' }}</span>
            <span>训练 {{ importSummary.sessions }}</span>
            <span>餐食 {{ importSummary.meals }}</span>
            <span>计划 {{ importSummary.plans }}</span>
            <span>历史计划 {{ importSummary.planHistory }}</span>
            <span>动作分析 {{ importSummary.analyses }}</span>
            <span>体重 {{ importSummary.weighIns }}</span>
            <span v-if="importPreview.exportedAt">导出时间 {{ importPreview.exportedAt.slice(0, 10) }}</span>
          </div>
          <p v-if="importPreview.dropped" class="warn" role="status">
            有 {{ importPreview.dropped }} 条记录结构不完整，导入时会跳过。
          </p>
          <label class="import-mode">
            <input v-model="importReplace" type="checkbox" />
            <span>整体替换（会清掉本机现有记录，只在换机或恢复旧版本时使用）</span>
          </label>
          <div class="actions">
            <BaseButton :disabled="importing" @click="confirmImport">
              {{ importing ? '正在导入…' : importReplace ? '确认整体替换' : '合并到本机' }}
            </BaseButton>
            <BaseButton variant="secondary" :disabled="importing" @click="cancelImport">取消</BaseButton>
          </div>
        </template>
        <p v-if="importError" class="error" role="alert">{{ importError }}</p>
      </div>

      <div class="error-log">
        <h3>错误记录</h3>
        <p class="sub">页面出错时留下的本机日志，最多 20 条，不上传。</p>
        <ul v-if="errors.length" class="error-list">
          <li v-for="entry in errors" :key="`${entry.at}-${entry.kind}`">
            <span class="error-time">{{ entry.at.slice(5, 16).replace('T', ' ') }}</span>
            <span class="error-kind">{{ entry.kind }}</span>
            <span class="error-msg">{{ entry.message }}</span>
          </li>
        </ul>
        <p v-else class="sub">还没有记录。</p>
        <div class="actions">
          <BaseButton variant="secondary" :disabled="!errors.length" @click="exportErrors">导出错误记录</BaseButton>
          <BaseButton variant="secondary" :disabled="!errors.length" @click="clearErrorLog">清空</BaseButton>
        </div>
      </div>
    </BaseCard>

    <BaseCard id="settings-danger" class="section danger animate-slide-in-up">
      <h2>清除全部数据</h2>
      <p class="sub">删除档案、训练与饮食记录并清空本机存储，不可撤销。登录状态下会同时清除服务端数据。</p>
      <template v-if="!confirming">
        <BaseButton variant="danger" :icon="Trash2" :disabled="!hasData && !syncState.user" @click="confirming = true"
          >清除全部数据</BaseButton
        >
        <p v-if="!hasData && !syncState.user" class="fine">现在没有任何可清除的记录。</p>
      </template>
      <div v-else class="confirm">
        <p>
          <strong>确认删除 {{ store.sessions.length }} 条训练与 {{ store.meals.length }} 条餐食记录？</strong
          >{{ syncState.user ? '服务端账号里的同一份数据也会被删除。' : '导出后再清会更稳妥。' }}
        </p>
        <div class="actions">
          <BaseButton variant="ghost" @click="confirming = false">取消</BaseButton>
          <BaseButton variant="danger" :icon="Trash2" @click="wipe">确认清除</BaseButton>
        </div>
      </div>
      <p v-if="wipeError" class="error" role="alert">{{ wipeError }}</p>

      <div v-if="syncState.user" class="account-danger">
        <h3>删除账号</h3>
        <p class="sub">永久删除账号、服务端与本机数据，无法恢复。</p>
        <template v-if="!deleteConfirming">
          <BaseButton variant="danger" :icon="Trash2" @click="deleteConfirming = true">删除账号</BaseButton>
        </template>
        <div v-else class="confirm">
          <p><strong>确认永久删除这个账号？</strong>服务端数据与本机数据都会删除，不能撤销。</p>
          <div class="actions">
            <BaseButton variant="ghost" @click="deleteConfirming = false">取消</BaseButton>
            <BaseButton variant="danger" :icon="Trash2" :disabled="deletingAccount" @click="deleteAccount">{{
              deletingAccount ? '删除中…' : '确认删除账号'
            }}</BaseButton>
          </div>
        </div>
        <p v-if="accountError" class="error" role="alert">{{ accountError }}</p>
      </div>
    </BaseCard>

    <footer v-if="SITE_INFO.icp.number" class="site-beian" aria-label="站点备案信息">
      <a :href="SITE_INFO.icp.href" target="_blank" rel="noopener noreferrer">{{ SITE_INFO.icp.number }}</a>
    </footer>

    <InstallAppDialog :open="installOpen" @close="installOpen = false" />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, nextTick, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowRight, Compass, Download, Smartphone, Trash2 } from 'lucide-vue-next'
import BaseCard from '@/components/common/BaseCard.vue'
import BaseButton from '@/components/common/BaseButton.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import SegmentedControl from '@/components/common/SegmentedControl.vue'
import StatusBadge from '@/components/common/StatusBadge.vue'
import InstallAppDialog from '@/components/common/InstallAppDialog.vue'
import { SITE_INFO } from '@/config/site'
import { useAppStore } from '@/stores/app'
import { useSpeech } from '@/composables/useSpeech'
import { useDietFeedback, type DietFeedbackSettings } from '@/composables/useDietFeedback'
import { useMotionAiSettings } from '@/composables/useMotionAiAnalysis'
import { DIET_THRESHOLDS } from '@/services/dietFeedbackRules'
import type { Plan, PlanCompletionStyle, PrivacySettings, ThemePreference } from '@/types/domain'
import { mergeBackup, parseBackup, type BackupParseResult } from '@/services/backup'
import { clearErrors, listErrors, type ErrorEntry } from '@/services/errorLog'
import { displayName } from '@/utils/time'
import { disciplinesOf, goalSummary } from '@/services/profileRules'
import { canUseLlm, isLlmReady, llmPreference, testLlmConfig, usingDefault } from '@/services/llm'
import type { LlmConfig } from '@/services/llm'
import {
  ASSISTANT_PERSONA_MAX,
  ASSISTANT_PERSONA_TEMPLATES,
  type AssistantPersonaTemplate
} from '@/services/assistantPersona'
import {
  bindAccount,
  clearConflict,
  deleteRemoteAccount,
  deviceLogin,
  exportRemote,
  login as remoteLogin,
  logout as remoteLogout,
  register as remoteRegister,
  retryConflict,
  syncNow,
  syncState,
  wipeRemote
} from '@/services/sync'
import type { SyncConflict } from '@/services/sync'

type BadgeVariant = 'success' | 'warning' | 'danger' | 'info' | 'neutral'

const store = useAppStore()
const router = useRouter()
const route = useRoute()
const confirming = ref(false)
const exportError = ref('')
const importInput = ref<HTMLInputElement | null>(null)
const importPreview = ref<BackupParseResult | null>(null)
const importReplace = ref(false)
const importing = ref(false)
const importError = ref('')
const errors = ref<ErrorEntry[]>(listErrors())
function refreshErrors() {
  errors.value = listErrors()
}
// 进入设置页时重新读一次：日志可能是在别的页面产生的
// 助手/外部链接可以带 #settings-data 这类锚点直达某个区块
function scrollToHashSection() {
  const hash = route.hash.replace(/^#/, '')
  if (!hash) return
  void nextTick(() => document.getElementById(hash)?.scrollIntoView({ block: 'start' }))
}
watch(() => route.hash, scrollToHashSection)
onMounted(() => {
  refreshErrors()
  scrollToHashSection()
  // 从引导页带 ?restore=1 进来时，直接把导入区块滚到眼前
  if (route.query.restore === '1') {
    void nextTick(() => document.querySelector('.import-block')?.scrollIntoView({ block: 'center' }))
  }
})
function exportErrors() {
  const stamp = new Date().toISOString().slice(0, 10)
  download(
    `twopoles-errors-${stamp}.json`,
    'application/json;charset=utf-8',
    JSON.stringify({ exportedAt: new Date().toISOString(), ua: navigator.userAgent, errors: errors.value }, null, 2)
  )
}
function clearErrorLog() {
  clearErrors()
  refreshErrors()
  store.showToast({ type: 'success', title: '错误记录已清空', duration: 2000 })
}
const importSummary = computed(() => importPreview.value?.summary ?? null)
const authMode = ref<'login' | 'register'>('login')
const authIdentifier = ref('')
const authPassword = ref('')
const authBusy = ref(false)
const authError = ref('')
const remoteExporting = ref(false)
const remoteError = ref('')
const wipeError = ref('')
const deletingAccount = ref(false)
const deleteConfirming = ref(false)
const accountError = ref('')
const bindBusy = ref(false)
const bindError = ref('')
const installOpen = ref(false)

const localRecordCount = computed(() => store.sessions.length + store.meals.length + store.plans.length)
const syncing = computed(() => syncState.status === 'syncing')
const syncBadge = computed(() => {
  if (!syncState.apiEnabled) return '仅本机'
  if (!syncState.user) return '未登录'
  if (syncState.status === 'syncing') return '同步中'
  if (syncState.status === 'offline') return '离线待补传'
  if (syncState.status === 'unauthorized') return '需重新登录'
  if (syncState.status === 'error') return '同步出错'
  if (syncState.pending) return `待上传 ${syncState.pending} 条`
  if (syncState.conflicts.length) return '需要处理冲突'
  return '已同步'
})

function describePlan(plan: Plan): string {
  return plan.items
    .map(
      item =>
        `${item.date} ${item.exerciseName} ${item.plannedSets ?? '—'}组 × ${item.plannedReps ?? '—'}次 / ${item.plannedDuration ?? '—'}分钟`
    )
    .join('；')
}
function localConflictPlan(conflict: SyncConflict): string {
  const local = store.plans.find(plan => (plan.clientId ?? plan.id) === conflict.clientId)
  return local ? `v${local.version}：${describePlan(local)}` : '见计划历史'
}
function adoptPlan(conflict: SyncConflict) {
  if (!conflict.latestPlan) return
  store.adoptRemotePlan(conflict.clientId, conflict.latestPlan)
  clearConflict(conflict.id)
}

async function mergePlanConflict(conflict: SyncConflict) {
  if (!store.mergeConflictPlan(conflict.clientId)) return
  await syncNow()
  store.showToast({
    type: 'success',
    title: '已合并本机完成状态',
    message: syncState.error || '已按服务端最新版本生成下一版计划，历史里能对回本机版本',
    duration: 5000
  })
}

async function resaveConflict(conflict: SyncConflict) {
  if (conflict.kind === 'plan' || conflict.kind === 'profile' || conflict.kind === 'adjustment') return
  if (!store.resaveConflictRecord(conflict.kind, conflict.clientId)) return
  await syncNow()
  store.showToast({
    type: 'success',
    title: '已另存为新记录',
    message: syncState.error || '会作为当前账号的新记录上传，原冲突已清除',
    duration: 4000
  })
}
const syncBadgeVariant = computed<BadgeVariant>(() => {
  if (!syncState.apiEnabled || !syncState.user) return 'neutral'
  if (syncState.status === 'unauthorized' || syncState.status === 'error') return 'danger'
  if (syncState.status === 'offline' || syncState.pending || syncState.conflicts.length) return 'warning'
  if (syncState.status === 'syncing') return 'info'
  return 'success'
})

const formats: { id: PrivacySettings['exportFormat']; label: string }[] = [
  { id: 'json', label: 'JSON（完整结构）' },
  { id: 'csv', label: 'CSV（表格软件可开）' }
]
const themes: { id: ThemePreference; label: string }[] = [
  { id: 'system', label: '跟随系统' },
  { id: 'light', label: '浅色' },
  { id: 'dark', label: '深色' }
]
const completionStyles: { id: PlanCompletionStyle; label: string }[] = [
  { id: 'highlight', label: '整行高亮' },
  { id: 'strike', label: '整行划掉' }
]
// ——— 模型接入 ———
const llmForm = ref<LlmConfig>({ ...store.llmConfig })
const hasCustom = computed(() => isLlmReady(llmForm.value))
const llmReady = computed(() => canUseLlm(llmForm.value, store.llmDefault))
/** 界面选中态跟用户点的偏好走；自定义没填全时实际会回退内置，用 llmFallback 另外说明 */
const llmChoice = computed(() => llmPreference(llmForm.value))
const llmFallback = computed(() => usingDefault(llmForm.value) && llmChoice.value === 'custom')
const llmBadge = computed(() => {
  if (llmChoice.value === 'custom' && hasCustom.value) return '自己的接口'
  if (!store.llmDefault.available) return '未配置'
  return llmFallback.value ? '回退内置' : '内置模型'
})
const testingLlm = ref(false)
const llmMsg = ref('')
const llmMsgBad = ref(false)

function saveLlm() {
  // 填完点保存 = 想用自己这份，所以顺手切到自定义偏好（而不是留着"内置"却存了一份不用的配置）
  const ready = isLlmReady(llmForm.value)
  store.setLlmConfig({ ...llmForm.value, preference: ready ? 'custom' : llmForm.value.preference })
  llmForm.value = { ...store.llmConfig }
  llmMsgBad.value = false
  llmMsg.value = ready ? '已保存，并切到这份配置' : '已保存（还没填全，仍会用内置模型）'
  store.showToast({
    type: 'success',
    title: '模型配置已保存',
    message: ready ? '建档完成后会用这份配置生成计划' : '接口没填全，生成时仍回退到服务端默认模型',
    duration: 3000
  })
}

/** 只切偏好：切到内置时不清空任何已填内容；顺手保存当前表单，避免切换时丢掉刚输入的内容 */
function setPreference(preference: 'custom' | 'default') {
  store.setLlmConfig({ ...llmForm.value, preference })
  llmForm.value = { ...store.llmConfig }
  const ready = isLlmReady(store.llmConfig)
  llmMsgBad.value = preference === 'custom' && !ready
  llmMsg.value =
    preference === 'default'
      ? '已切到内置模型；你填的配置仍然保留'
      : ready
        ? '已切回你自己的接口'
        : '已选自己的接口，但还没填全（当前仍回退内置）'
}

async function runTest() {
  store.setLlmConfig({ ...llmForm.value })
  llmForm.value = { ...store.llmConfig }
  const preferCustom = isLlmReady(llmForm.value)
  if (!preferCustom && llmChoice.value === 'custom') {
    llmMsgBad.value = true
    llmMsg.value = '先填好 base_url 和模型名，再测试自己的接口'
    return
  }
  testingLlm.value = true
  llmMsgBad.value = false
  llmMsg.value = preferCustom ? '正在测试你自己的接口…' : '正在测试内置模型…'
  try {
    const target = preferCustom
      ? { ...store.llmConfig, preference: 'custom' as const }
      : { ...store.llmConfig, preference: 'default' as const }
    const res = await testLlmConfig(target)
    llmMsg.value = `${preferCustom ? '你自己的接口' : '内置模型'}：${res.message}`
    llmMsgBad.value = !res.ok
  } finally {
    testingLlm.value = false
  }
}

// ——— 助手性格 ———
const personaTemplates = ASSISTANT_PERSONA_TEMPLATES
const personaDraft = ref(store.assistantPersona)
const personaDirty = computed(() => personaDraft.value.trim() !== store.assistantPersona)
const personaBadge = computed(() => {
  if (!store.assistantPersona) return '默认风格'
  return personaTemplates.find(t => t.prompt === store.assistantPersona)?.name ?? '自定义'
})

function pickPersonaTemplate(template: AssistantPersonaTemplate) {
  personaDraft.value = template.prompt
}

function savePersona() {
  store.setAssistantPersona(personaDraft.value)
  personaDraft.value = store.assistantPersona
  store.showToast({
    type: 'success',
    title: store.assistantPersona ? '助手性格已保存' : '已恢复默认风格',
    message: '下一轮助手对话起按新说话风格回复；操作与确认流程不变',
    duration: 2600
  })
}

function resetPersona() {
  personaDraft.value = ''
  savePersona()
}

const systemDark = ref(typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)').matches : false)

const profileLine = computed(() => {
  const p = store.userProfile
  if (!p) return '还没有档案，可以先建档再看推荐说明。'
  const bits = [displayName(p.nickname), p.goal, p.experience].filter(Boolean)
  // 身体数据只并列展示，不做任何评价
  const body = [p.height ? `${p.height} cm` : '', p.weight ? `${p.weight} kg` : ''].filter(Boolean).join(' / ')
  if (body) bits.push(body)
  return bits.join(' · ')
})
/** 填了比赛或周期目标时多一行目标摘要，说法由 profileRules 统一 */
const goalLine = computed(() => {
  const p = store.userProfile
  if (!p) return ''
  if (!p.targetEvent?.trim() && !disciplinesOf(p).length && !p.cyclePhase?.trim()) return ''
  return goalSummary(p)
})
const rpeMissing = computed(() => store.sessions.filter(s => s.rpe === null).length)
const hasData = computed(() => store.sessions.length + store.meals.length + store.plans.length > 0 || store.hasProfile)
const payload = computed(() => ({
  exportedAt: new Date().toISOString(),
  profile: store.userProfile,
  privacy: store.privacy,
  sessions: store.sessions,
  // 原图在本机 IndexedDB，不随 JSON 导出；photoId 在导出文件里也就没有意义
  meals: store.meals.map(m => ({ ...m, photoId: undefined })),
  plans: store.plans,
  planHistory: store.planHistory,
  // 关键帧只在本机 IndexedDB，导出只带结构化结果
  analyses: store.analyses,
  weighIns: store.weighIns,
  supplements: store.supplements,
  unitGrams: store.unitGrams
}))
const sizeKb = computed(() => Math.max(1, Math.round(new Blob([JSON.stringify(payload.value)]).size / 1024)))

function setPrivacy<K extends keyof PrivacySettings>(key: K, value: PrivacySettings[K]) {
  store.updatePrivacy({ [key]: value } as Partial<PrivacySettings>)
  store.showToast({ type: 'success', title: '设置已保存', duration: 1600 })
}

/**
 * 重看新手指引：只清完成标记，不动档案与其它数据。
 * 档案已存在时引导页顶部会给「返回应用」，中途退出也不会留在引导里。
 */
function replayOnboarding() {
  if (!store.hasProfile) {
    store.showToast({
      type: 'info',
      title: '先保存档案',
      message: '档案保存后才能随时重看新手指引；现在进去是一趟全新的首次设置。',
      duration: 4000
    })
  }
  store.resetOnboarding()
  void router.push('/')
}

// ——— 饮食反馈 ———
const { settings: dietSettings, updateSettings: updateDietFeedbackSettings } = useDietFeedback()

function setDietFeedback<K extends 'enabled' | 'summaryTime'>(key: K, value: DietFeedbackSettings[K]) {
  updateDietFeedbackSettings({ [key]: value })
  store.showToast({ type: 'success', title: '设置已保存', duration: 1600 })
}

// ——— 动作分析 AI ———
const { settings: motionAiSettings, setEnabled: setMotionAiEnabled } = useMotionAiSettings()
const motionAiEnabled = computed(() => motionAiSettings.value.enabled)

// ——— 语音播报（F19）———
const { chineseVoices, degradeReason: speechDegrade, preview: speakPreview } = useSpeech()
// 空选择 = 用第一个中文音色（useSpeech.findVoice 的回落语义），下拉框把实际生效的显示出来
const firstVoiceURI = computed(() => chineseVoices.value[0]?.voiceURI ?? '')

function setSpeechEnabled(on: boolean) {
  store.updateSpeech({ enabled: on })
  // 开启的同时给一句试听：用户手势刚发生，浏览器允许发声，立刻能确认效果
  if (on) speakPreview('第 2 组开始')
}

function onVoiceChange(e: Event) {
  store.updateSpeech({ voiceURI: (e.target as HTMLSelectElement).value })
  speakPreview('第 2 组开始')
}

function previewVoice() {
  speakPreview('第 2 组开始，共 10 次')
}

function csvCell(value: unknown): string {
  return `"${String(value ?? '').replace(/"/g, '""')}"`
}

function toCsv(): string {
  const head = [
    '类别',
    '日期',
    '时间',
    '名称',
    '类型或类别',
    '时长分钟',
    '距离米',
    '次数',
    '组数',
    '单位',
    'RPE',
    '负荷',
    '不适',
    '状态',
    '备注'
  ]
  const rows = [
    ...store.sessions.map(s => [
      '训练',
      s.date,
      s.createdAt.slice(11, 16),
      s.exerciseName,
      s.type,
      s.actualDuration ?? '',
      s.actualDistance ?? '',
      s.actualReps ?? '',
      s.actualSets ?? '',
      '',
      s.rpe ?? '未记录',
      s.rpe === null || !s.actualDuration ? '未计入' : Math.round(s.actualDuration * s.rpe),
      s.discomfort ? '是' : '否',
      s.completionStatus,
      s.notes ?? ''
    ]),
    ...store.meals.flatMap(m =>
      m.items.map(i => [
        // 餐食的量写在"次数/数量"列、单位写在"单位"列，其余数值列留空
        '餐食',
        m.date,
        m.time,
        i.foodName,
        i.category,
        '',
        '',
        i.portionSize ?? '',
        '',
        i.portionUnit ?? '',
        '',
        '',
        '',
        m.completeness,
        i.source === 'photo' ? '照片识别候选，已由用户确认' : ''
      ])
    ),
    ...store.plans.flatMap(p =>
      p.items.map(i => [
        '计划',
        i.date,
        '',
        i.exerciseName,
        i.type,
        i.plannedDuration ?? '',
        i.plannedDistance ?? '',
        i.plannedReps ?? '',
        i.plannedSets ?? '',
        '',
        '',
        '',
        '',
        i.completed ? '已完成' : '待完成',
        p.reason
      ])
    ),
    ...store.analyses.map(a => [
      '分析',
      a.date,
      '',
      a.exerciseName,
      a.action,
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      a.status === 'low-confidence' ? '低置信度' : '完成',
      `视角 ${a.view === 'side' ? '侧面' : a.view === 'oblique' ? '斜侧' : '正面'}｜${a.findings.length} 项关注`
    ])
  ]
  return '\ufeff' + [head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n')
}

function download(filename: string, mime: string, text: string) {
  downloadBlob(filename, new Blob([text], { type: mime }))
}

function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : '请求失败'
}

async function submitAuth() {
  if (authBusy.value) return
  authError.value = ''
  if (!authIdentifier.value || !authPassword.value) {
    authError.value = '请填写邮箱/手机号和密码'
    return
  }
  authBusy.value = true
  try {
    let existing = false
    if (authMode.value === 'login') await remoteLogin(authIdentifier.value, authPassword.value)
    else existing = (await remoteRegister(authIdentifier.value, authPassword.value)).existing
    authPassword.value = ''
    store.showToast({
      type: 'success',
      title: existing ? '这个账号已经存在' : authMode.value === 'login' ? '已登录' : '账号已创建',
      message: existing
        ? `密码正确，已直接登录并拉取服务端数据；${syncState.pending} 条本机变更待补传`
        : `已拉取服务端数据；${syncState.pending} 条本机变更待补传`,
      duration: 3000
    })
  } catch (error) {
    authError.value = errorMessage(error)
  } finally {
    authBusy.value = false
  }
}

async function startDeviceAccount() {
  if (authBusy.value) return
  authError.value = ''
  authBusy.value = true
  try {
    await deviceLogin()
    store.showToast({
      type: 'success',
      title: '设备账号已启用',
      message: '数据会归属这台设备，并可同步到服务端',
      duration: 3000
    })
  } catch (error) {
    authError.value = errorMessage(error)
  } finally {
    authBusy.value = false
  }
}

async function syncNowUI() {
  if (syncing.value) return
  await syncNow()
  if (syncState.error) {
    store.showToast({ type: 'warning', title: '同步未完成', message: syncState.error, duration: 4000 })
  } else {
    store.showToast({
      type: 'success',
      title: '已同步',
      message: syncState.pending ? `仍有 ${syncState.pending} 条待补传` : '本机与服务端已对齐',
      duration: 2500
    })
  }
}

const mergeForeignArmed = ref(false)
const mergingForeign = ref(false)

/** 两段式确认：把本机其它账号的记录显式归到当前账号，再走一次同步 */
async function mergeForeignRecords() {
  if (mergingForeign.value || !store.foreignRecordCount) return
  if (!mergeForeignArmed.value) {
    mergeForeignArmed.value = true
    return
  }
  mergeForeignArmed.value = false
  mergingForeign.value = true
  try {
    const moved = store.adoptForeignRecords()
    if (!moved) return
    await syncNow()
    store.showToast({
      type: 'success',
      title: `已并入 ${moved} 条记录`,
      message: syncState.error ? `并入完成，但同步未走完：${syncState.error}` : '它们会作为当前账号的新记录上传',
      duration: 5000
    })
  } catch (error) {
    store.showToast({ type: 'error', title: '并入失败', message: errorMessage(error), duration: 5000 })
  } finally {
    mergingForeign.value = false
  }
}

async function bindAccountUI() {
  if (bindBusy.value) return
  bindError.value = ''
  if (!authIdentifier.value || !authPassword.value) {
    bindError.value = '请填写邮箱/手机号和密码'
    return
  }
  bindBusy.value = true
  try {
    await bindAccount(authIdentifier.value, authPassword.value)
    authPassword.value = ''
    store.showToast({
      type: 'success',
      title: '已绑定正式账号',
      message: '设备账号与现有记录已升级，不会搬家',
      duration: 3000
    })
  } catch (error) {
    bindError.value = errorMessage(error)
  } finally {
    bindBusy.value = false
  }
}

async function logoutAccount() {
  await remoteLogout()
  store.showToast({ type: 'info', title: '已退出账号', message: '本机数据保留，仍可离线使用', duration: 2500 })
}

function conflictLabel(kind: string): string {
  if (kind === 'session') return '训练记录'
  if (kind === 'meal') return '餐食记录'
  if (kind === 'plan') return '计划版本'
  if (kind === 'analysis') return '分析记录'
  if (kind === 'weighIn') return '体重记录'
  if (kind === 'adjustment') return '调整建议'
  return '档案'
}

async function exportRemoteData() {
  if (remoteExporting.value || !syncState.user) return
  remoteError.value = ''
  remoteExporting.value = true
  try {
    const { blob, filename } = await exportRemote('csv')
    downloadBlob(filename, blob)
    store.showToast({
      type: 'success',
      title: '服务端导出已下载',
      message: '文件由服务端作业生成，表格软件可直接打开',
      duration: 2500
    })
  } catch (error) {
    remoteError.value = `服务端导出失败：${errorMessage(error)}`
  } finally {
    remoteExporting.value = false
  }
}

async function deleteAccount() {
  if (!syncState.user || deletingAccount.value) return
  accountError.value = ''
  deletingAccount.value = true
  try {
    await deleteRemoteAccount()
    store.clearAllData()
    deleteConfirming.value = false
    store.showToast({ type: 'success', title: '账号已删除', message: '服务端与本机数据都已清除', duration: 3000 })
  } catch (error) {
    accountError.value = errorMessage(error)
  } finally {
    deletingAccount.value = false
  }
}

function exportData(format: PrivacySettings['exportFormat']) {
  exportError.value = ''
  const stamp = new Date().toISOString().slice(0, 10)
  try {
    if (format === 'json') {
      download(`twopoles-${stamp}.json`, 'application/json;charset=utf-8', JSON.stringify(payload.value, null, 2))
    } else {
      download(`twopoles-${stamp}.csv`, 'text/csv;charset=utf-8', toCsv())
    }
    store.showToast({ type: 'success', title: '已开始下载', message: '文件由本机浏览器直接生成', duration: 2500 })
  } catch (err) {
    exportError.value = `导出失败：${(err as Error)?.message || '浏览器阻止了下载'}`
  }
}

function pickImportFile() {
  importError.value = ''
  importInput.value?.click()
}

async function onImportFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  // 允许再次选择同一个文件：不清空的话第二次不会触发 change
  input.value = ''
  if (!file) return
  importError.value = ''
  try {
    const text = await file.text()
    const parsed = parseBackup(text)
    if (!parsed.ok) {
      importPreview.value = null
      importError.value = parsed.error ?? '无法读取这个备份文件'
      return
    }
    importReplace.value = false
    importPreview.value = parsed
  } catch (err) {
    importPreview.value = null
    importError.value = `读取失败：${(err as Error)?.message || '浏览器无法读取这个文件'}`
  }
}

function cancelImport() {
  importPreview.value = null
  importReplace.value = false
  importError.value = ''
}

function confirmImport() {
  const preview = importPreview.value
  if (!preview?.payload) return
  importing.value = true
  importError.value = ''
  try {
    const merged = mergeBackup(
      {
        profile: store.userProfile,
        sessions: store.sessions,
        meals: store.meals,
        plans: store.plans,
        planHistory: store.planHistory,
        analyses: store.analyses,
        weighIns: store.weighIns,
        supplements: store.supplements,
        unitGrams: store.unitGrams
      },
      preview.payload,
      importReplace.value ? 'replace' : 'merge'
    )
    store.applyBackup(merged.incoming)
    const parts = [
      `${merged.incoming.sessions.length} 条训练`,
      `${merged.incoming.meals.length} 条餐食`,
      `${merged.incoming.weighIns.length} 条体重`
    ]
    store.showToast({
      type: 'success',
      title: importReplace.value ? '已用备份替换本机数据' : '已合并备份',
      message: importReplace.value
        ? `当前共 ${parts.join('、')}`
        : `当前共 ${parts.join('、')}${merged.skipped ? `，跳过 ${merged.skipped} 条本机已有的记录` : ''}`,
      duration: 6000
    })
    cancelImport()
  } catch (err) {
    importError.value = `导入失败：${(err as Error)?.message || '写入本机存储时出错'}`
  } finally {
    importing.value = false
  }
}

async function wipe() {
  wipeError.value = ''
  if (syncState.user) {
    try {
      await wipeRemote()
    } catch (error) {
      wipeError.value = `服务端清除失败：${errorMessage(error)}。本机数据未删除，可重试。`
      return
    }
  }
  store.clearAllData()
  confirming.value = false
  store.showToast({
    type: 'success',
    title: '数据已清除',
    message: syncState.user ? '服务端与本机的档案、训练、餐食与计划都已删除' : '本机的档案、训练、餐食与计划都已删除',
    duration: 3000
  })
}
</script>

<style scoped>
.page-wrap {
  max-width: var(--page-max-width);
  margin: auto;
}
.settings-index {
  position: sticky;
  top: calc(var(--topbar-height) + var(--safe-top) + 8px);
  z-index: var(--z-sticky);
  display: flex;
  gap: 4px;
  width: max-content;
  max-width: 100%;
  margin: 0 0 14px;
  padding: 5px;
  overflow-x: auto;
  scrollbar-width: none;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
  background: var(--surface-glass-strong);
  backdrop-filter: blur(14px) saturate(1.15);
  -webkit-backdrop-filter: blur(14px) saturate(1.15);
  box-shadow: var(--shadow-soft);
}
.settings-index::-webkit-scrollbar {
  display: none;
}
.settings-index a {
  display: inline-flex;
  align-items: center;
  min-height: 32px;
  padding: 0 12px;
  border-radius: var(--radius-pill);
  color: var(--color-text-muted);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.settings-index a:hover {
  color: var(--color-ink);
  background: var(--color-neutral-soft);
}
/* 单栏设置页：卡片直接铺满统一容器，不再在容器里再收一层，避免右侧留一条空白 */
.section {
  padding: 22px;
  margin-bottom: 14px;
  scroll-margin-top: calc(var(--topbar-height) + var(--safe-top) + 78px);
}
.section h2 {
  font-family: var(--font-display);
  font-size: 26px;
  font-weight: 700;
  letter-spacing: var(--tracking-tight);
  margin-bottom: 8px;
}
.profile-monogram {
  width: 46px;
  height: 46px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 50%;
  border: 1px solid var(--ink-panel-line);
  background:
    radial-gradient(120% 120% at 20% 0%, color-mix(in srgb, var(--pole-movement) 32%, transparent), transparent 70%),
    rgba(255, 255, 255, 0.05);
  color: var(--brand-pole-a-dark);
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
}
.profile-row > div {
  flex: 1;
  min-width: 0;
}
.profile-card .link {
  color: var(--brand-pole-b-dark);
}
.profile-card .fine {
  margin-top: 10px;
  color: var(--ink-panel-muted);
}
.sub {
  max-width: 780px;
  font-size: 12px;
  color: var(--color-text-muted);
  line-height: 1.7;
  margin: 0 0 14px;
}
.row-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--color-divider);
}
/* 档案只做一张紧凑的单行卡：标题 + 摘要 + 修改入口，不再套一层同名标题 */
.profile-row {
  gap: 14px;
  padding-top: 0;
  border-top: 0;
}
.row-line strong {
  display: block;
  font-size: 13px;
  color: var(--color-ink);
}
.row-line small {
  display: block;
  font-size: 12px;
  color: var(--color-text-secondary);
  margin-top: 3px;
}
.link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 13px;
  font-weight: 600;
  color: var(--color-accent);
  white-space: nowrap;
}
.toggle {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px solid var(--color-divider);
  cursor: pointer;
}
.toggle input {
  position: absolute;
  opacity: 0;
  width: 1px;
  height: 1px;
}
.tg {
  width: 42px;
  height: 24px;
  border-radius: var(--radius-pill);
  background: var(--color-border);
  flex: none;
  padding: 3px;
  transition: background var(--motion-base) var(--easing-ease-out);
}
.tg i {
  display: block;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--surface-field);
  box-shadow: var(--shadow-sm);
  transition: transform var(--motion-base) var(--easing-spring);
}
.toggle input:checked + .tg {
  background: var(--color-accent);
}
.toggle input:checked + .tg i {
  transform: translateX(18px);
}
.toggle input:focus-visible + .tg {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
.tlabel strong {
  display: block;
  font-size: 13px;
  color: var(--color-ink);
}
.tlabel small {
  display: block;
  font-size: 12px;
  color: var(--color-text-muted);
  margin-top: 3px;
  line-height: 1.6;
}
.fields {
  display: grid;
  grid-template-columns: 1fr 1.3fr;
  gap: 16px;
  margin-top: 16px;
}
.field {
  display: block;
}
.field-label {
  display: block;
  font-size: 12px;
  color: var(--color-text-muted);
  margin-bottom: 7px;
}
.field input {
  width: 100%;
  padding: 11px 13px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  font-size: 14px;
  font-family: inherit;
  color: var(--color-ink);
  background: var(--surface-field);
}
.field select {
  width: 100%;
  padding: 11px 13px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  font-size: 14px;
  font-family: inherit;
  color: var(--color-ink);
  background: var(--surface-field);
}
.field select:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.field textarea {
  width: 100%;
  padding: 11px 13px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  font-size: 14px;
  font-family: inherit;
  line-height: 1.7;
  color: var(--color-ink);
  background: var(--surface-field);
  resize: vertical;
}
.persona-templates {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 8px;
  margin-top: 4px;
}
.persona-template {
  display: grid;
  gap: 3px;
  padding: 10px 12px;
  text-align: left;
  border-radius: var(--radius-lg);
  border: 1px solid var(--color-border);
  background: var(--color-card);
  font-family: inherit;
  color: var(--color-text-secondary);
  transition:
    border-color var(--motion-fast),
    background var(--motion-fast),
    color var(--motion-fast);
}
.persona-template strong {
  font-size: 13px;
  color: var(--color-ink);
}
.persona-template small {
  font-size: 11px;
  line-height: 1.5;
  color: var(--color-text-muted);
}
.persona-template:hover {
  border-color: var(--color-accent-line);
}
.persona-template.active {
  border-color: var(--color-accent-line);
  background: var(--color-accent-soft);
  color: var(--color-accent);
}
.persona-template.active strong,
.persona-template.active small {
  color: var(--color-accent);
}
.persona-field {
  position: relative;
  margin-top: 14px;
}
.persona-field textarea {
  margin-top: 7px;
  padding-bottom: 26px;
}
.persona-count {
  position: absolute;
  right: 12px;
  bottom: 9px;
  font-family: var(--font-num);
  font-size: 11px;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
.persona-actions {
  margin-top: 12px;
}
.speech-fields {
  align-items: end;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.chip {
  padding: 9px 14px;
  border-radius: var(--radius-pill);
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-secondary);
  background: var(--color-neutral-soft);
  transition: all var(--motion-fast);
}
.chip:hover {
  transform: translateY(-1px);
  box-shadow: var(--shadow-sm);
}
.chip.active {
  background: var(--color-accent);
  color: var(--color-on-accent);
}
.stats {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
  margin-bottom: 14px;
}
.stat {
  padding: 14px;
  border-radius: var(--radius-xl);
  background: var(--color-neutral-soft);
}
.stat span {
  display: block;
  font-size: 11px;
  color: var(--color-text-muted);
}
.stat b {
  display: block;
  font-size: 22px;
  color: var(--color-ink);
  margin-top: 4px;
}
.actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.actions :deep(button) {
  width: auto;
  padding: 0 20px;
}
.error {
  font-size: 13px;
  color: var(--color-danger);
  background: var(--color-danger-soft);
  border-radius: var(--radius-md);
  padding: 10px 13px;
  margin: 12px 0 0;
}
.import-block {
  margin-top: var(--space-4);
  padding-top: var(--space-4);
  border-top: 1px solid var(--color-divider);
  display: grid;
  gap: 10px;
}
.import-block h3 {
  margin: 0;
  font-size: 14px;
}
.import-file {
  display: none;
}
.import-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  padding: 10px 13px;
  border-radius: var(--radius-md);
  background: var(--color-neutral-soft);
  font-size: 12px;
  color: var(--color-text-secondary);
}
.import-mode {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 12px;
  color: var(--color-text-secondary);
  line-height: 1.6;
}
.import-mode input {
  margin-top: 2px;
}
.warn {
  margin: 0;
  font-size: 12px;
  color: var(--color-caution);
}
.error-log {
  margin-top: var(--space-4);
  padding-top: var(--space-4);
  border-top: 1px solid var(--color-divider);
  display: grid;
  gap: 10px;
}
.error-log h3 {
  margin: 0;
  font-size: 14px;
}
.error-list {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 220px;
  overflow: auto;
  border-radius: var(--radius-md);
  background: var(--color-neutral-soft);
}
.error-list li {
  display: flex;
  gap: 10px;
  padding: 8px 12px;
  border-top: 1px solid var(--color-divider);
  font-size: 11px;
  line-height: 1.5;
}
.error-list li:first-child {
  border-top: 0;
}
.error-time {
  flex: none;
  font-family: var(--font-num);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}
.error-kind {
  flex: none;
  min-width: 52px;
  color: var(--color-caution);
}
.error-msg {
  color: var(--color-text-secondary);
  overflow-wrap: anywhere;
}
.fine {
  max-width: 820px;
  font-size: 11px;
  color: var(--color-text-muted);
  margin: 8px 0 0;
  line-height: 1.6;
}
.confirm {
  padding: 16px;
  border-radius: var(--radius-xl);
  background: var(--color-danger-soft);
  border: 1px solid var(--color-danger);
}
.confirm p {
  font-size: 13px;
  color: var(--color-danger);
  margin: 0 0 12px;
  line-height: 1.7;
}
.section.danger h2 {
  color: var(--color-danger);
}
.foot {
  font-size: 11px;
  color: var(--color-text-muted);
  text-align: center;
  margin: 16px 0 0;
}
.site-beian {
  font-size: 11px;
  color: var(--color-text-muted);
  text-align: center;
  margin: 6px 0 2px;
  letter-spacing: var(--tracking-normal);
}
.site-beian a {
  color: inherit;
  text-decoration: none;
  border-bottom: 1px solid transparent;
  transition:
    color var(--motion-fast) var(--easing-ease-out),
    border-color var(--motion-fast) var(--easing-ease-out);
}
.site-beian a:hover,
.site-beian a:focus-visible {
  color: var(--color-accent);
  border-bottom-color: var(--color-accent-line);
  outline: none;
}
@media (max-width: 767px) {
  .fields,
  .stats {
    grid-template-columns: 1fr;
  }
  .stats {
    grid-template-columns: 1fr 1fr;
  }
  .actions :deep(button) {
    width: 100%;
  }
}
.llm-pick {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin: 0 0 14px;
}
.pick-note {
  font-size: 12px;
  color: var(--color-text-muted);
}
.pick-note.warn {
  color: var(--color-caution);
}
.llm-default {
  font-size: 12px;
  color: var(--color-text-secondary);
  margin: -4px 0 14px;
  line-height: 1.6;
}
.llm-default b {
  font-family: var(--font-num);
  color: var(--color-accent);
}
.llm-default.dim {
  color: var(--color-text-muted);
}
.llm-default.route-warn {
  color: var(--color-caution);
  background: var(--color-caution-soft);
  padding: 9px 11px;
  border-radius: var(--radius-sm);
  margin-top: -6px;
}
.llm-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}
.llm-head h2 {
  margin: 0;
}
.llm-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 6px;
}
.llm-msg {
  font-size: 12px;
  color: var(--color-text-muted);
  line-height: 1.6;
}
.llm-msg.bad {
  color: var(--color-danger);
}
.fine code {
  font-family: var(--font-mono);
  font-size: 12px;
  background: var(--color-neutral-soft);
  padding: 1px 5px;
  border-radius: var(--radius-sm);
}
.sync-account {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  margin: 12px 0;
}
.sync-account > div {
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--color-neutral-soft);
  display: grid;
  gap: 3px;
}
.sync-account span {
  font-size: 11px;
  color: var(--color-text-muted);
}
.sync-account strong,
.sync-account code {
  font-size: 13px;
  color: var(--color-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sync-conflicts {
  margin-top: 14px;
  padding: 11px 13px;
  border-radius: var(--radius-sm);
  background: var(--color-caution-soft);
  border: 1px solid var(--color-caution);
}
.sync-conflicts > strong {
  display: block;
  font-size: 13px;
  color: var(--color-caution);
  margin-bottom: 6px;
}
.sync-conflicts ul {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 6px;
}
.sync-conflicts li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
  color: var(--color-text-secondary);
  line-height: 1.5;
}
.sync-conflicts li > div {
  min-width: 0;
  overflow-wrap: anywhere;
}
.conflict-actions {
  display: flex;
  flex-direction: column;
  gap: 2px;
  align-items: flex-end;
}
.foreign-data {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--color-neutral-soft);
  color: var(--color-text-secondary);
  font-size: 13px;
  line-height: 1.6;
}
.conflict-table {
  width: 100%;
  border-collapse: collapse;
  margin: 8px 0;
}
.conflict-table th,
.conflict-table td {
  padding: 6px;
  text-align: left;
  vertical-align: top;
  border: 1px solid var(--color-border);
  overflow-wrap: anywhere;
}
.account-danger {
  margin-top: 18px;
  padding-top: 16px;
  border-top: 1px solid var(--color-border);
}
.account-danger h3 {
  font-size: 14px;
  color: var(--color-danger);
  margin: 0 0 6px;
}
@media (max-width: 767px) {
  .sync-account {
    grid-template-columns: 1fr 1fr;
  }
}
</style>
