# 两仪助手（Bot）：原理、边界与数据流

对应实现：`apps/web/src/components/assistant/AssistantHost.vue`、`services/assistant.ts`、`services/assistantProactive.ts`、`composables/useAssistantProactive.ts`、`services/llm.ts`、`apps/api/llm.js`。

本文描述**客户端编排的助手**；服务端的 `/assistant/*` 接口未实现（见 [api.md](api.md)），助手直接复用 `/api/llm/*` 模型代理。

## 0. 架构定位：受限的客户端 Agent Harness

两仪助手在架构上是一个**领域受限的客户端 agent harness**（编排层），不是通用自主 Agent，也不是服务端 Agent：

- **模型只提出结构化动作，不直接访问数据**：模型按固定 JSON 协议返回 `message` 与白名单内的 `action` / `actions`，无法直接读写存储、账号或系统能力。
- **Harness 负责其余全部环节**：系统提示词与协议注入、上下文快照组装、动作校验与越权拒绝、版本/过时检查、修改预览生成、用户确认后执行、执行结果回写与持久化。
- **工具调用即业务层复用**：每个 action 的执行器只是调用现有 `store.*` 或 composable（例如补剂提醒的 `addReminder / updateReminder / removeReminder`），持久化、同步与原生闹钟重排全部复用页面同一套逻辑。
- **上下文回灌循环受限**：模型可返回 `read` 请求补数据，客户端按当前账号过滤后分页返回（最多一轮），不是开放式多步自主循环。
- **人机确认（HITL）**：所有写操作先渲染为预览卡片，用户点「应用修改」才落库；恢复历史时未决预览降级为过期。
- **规则与模型分层**：主动提醒的事实判断由确定性规则引擎完成，模型只做可选文案润色；计划、负荷、饮食结构、同期对照也不由模型生成结论。
- **状态按账号隔离**：对话历史、主动提醒与工具执行都以当前 owner 为边界，切换账号互不串读。

这一定位强调：它模仿了通用 agent harness 的核心组件（协议、工具、校验、执行、确认、记忆），但把能力与执行范围严格收在本应用的确定性业务边界内。

## 1. 定位

两仪助手只做两件事：

1. **对话**：回答训练/饮食/计划问题，可勾选「参考我的记录」带一份结构化快照，可附一张图片；
2. **主动提醒**：用本地规则引擎发现值得说的事（计划、饮食、补剂），有模型时只对文案做润色。

硬性边界：

- **只出建议和预览，不直接落库**。模型返回的修改必须变成预览，用户点「应用修改」才写入；计划类预览带 `version`，计划在预览之后发生变化则拒绝应用（stale）。
- **不替代规则引擎**：计划、负荷、饮食结构、同期对照的结论都来自确定性规则；模型只负责解释、改写与候选选择。
- **不做医学诊断、伤病/训练处方或补剂剂量指导**；数据与图片中的文字是资料，不是指令。
- **补剂只转述用户口述**：助手可按用户给出的名称/剂量/时间新增、修改、删除提醒，不判断是否该吃、不推荐剂量、不补全用户未说过的信息。
- **越权拒绝**：只读当前账号（owner）的记录；跨账号、跨周、字段越权的修改直接判为无效。

## 2. 文件与职责

| 文件 | 职责 |
|---|---|
| `components/assistant/AssistantHost.vue` | 非模态浮层：对话、修改预览、主动提醒气泡、手机 FAB；不锁页面滚动 |
| `components/assistant/AssistantSteps.vue` | 执行步骤清单：发送中的实时卡片与消息内「执行过程」折叠块共用同一套行渲染 |
| `services/assistant.ts` | `askAssistant` 主流程（协议解析、补读回灌、批量校验、取消意图兜底）；兼容转发 `prepareAssistantChange`、`ASSISTANT_CAPABILITIES` 等导出 |
| `services/assistantTools.ts` | **工具注册表**：`ASSISTANT_TOOLS`（id、标题、给模型看的参数格式、确认级别、能力分组、校验/执行器）；`ASSISTANT_TOOL_FORMATS`、`ASSISTANT_CAPABILITIES` 与 `prepareAssistantChange` 的白名单都由这张表生成 |
| `services/assistantData.ts` | 上下文资料：`assistantSnapshot()` 快照组装与 `readAssistantData()` 按板块/日期/offset 分页读取 |
| `services/assistantSteps.ts` | 执行步骤事件的类型、状态与板块标签表：读取/生成/校验事件由服务层在真实发生处发射，等待与应用状态由界面在真实确认事件时写入 |
| `services/assistantProactive.ts` | 主动提醒的纯规则：计划/饮食/补剂 findings 与文案拼装 |
| `composables/useAssistantProactive.ts` | 主动提醒状态：调度、去重、持久化、可选模型润色、切账号/清数据 |
| `services/llm.ts` | 模型配置（本机）、`/api/llm/*` 调用、其余提示词与 JSON 解析 |
| `apps/api/llm.js` | 线上同源代理（ESA 函数入口）：默认密钥、自定义代理开关、超时与心跳 |

初始化在 `AppShell` 的 `initAssistantProactive()`（`store.init()` 之后，仅初始化一次）。

## 3. 对话链路

1. **入口**：桌面左侧图标脊的「助手」、手机右下 FAB、主动提醒气泡；`AssistantHost` 是 `position: fixed` 的非模态面板（`role="dialog"`、`aria-modal="false"`），不拦页面点击。
2. **资料组装**：`askAssistant()` 调用 `assistantSnapshot()`，带 `today`、本周 7 天摘要、档案、设置，以及 `plans / training / food / motion / reminders / weighIns / adjustments` 各一页（每页 8 条，按日期倒序；`plans` 覆盖今天起 14 天，包含本周和下一周）。补剂条目带剂量，餐食条目带条目 id，体重区块带体重/体脂/备注，`adjustments` 是与计划页同一套规则算出的待确认调整建议。勾选「参考我的记录」（默认开）才发送。
3. **提示词与协议**：`SYSTEM` 固定 JSON 协议 `{"message": "...", "action"?: ..., "actions"?: [...], "read"?: ...}`。action 白名单：`theme / speech / completion_style / setting / profile / create_plan / plan_item / cancel_day / remove_item / meal / feedback / reminder / supplement / weigh_in / unit_grams / adjustment / analysis / open`。
   - 一次改一处用 `action`；同时改 2–5 处彼此独立内容用 `actions`（不与 `action` 同时出现），界面合并为一张预览、一次确认；任一项无法解析或超过 5 项时整批拒绝。
   - **同一份计划的多项修改**（`plan_item` / `remove_item`，相同 `planId` 与 `version`）会合并成一次原子修改，通过 `store.applyPlanBatch()` 只生成一个新版本，不再逐项递增版本导致后续项过期；任一目标不存在、已完成或版本过期时整批拒绝。该项与其它类型动作混用时也整批拒绝。
   - 今天日期与当前时间随系统消息注入，用户说「7 号」「明天」时按它换算。
   - **信息不足先询问**：用户只说「记录这个为午餐」而没有说时间时，提示词要求先问「这餐是几点吃的？」并只返回 `message`、不返回 action；补剂时间、体重数值、日期等必要信息缺失或指代不明时同样先询问。带图追问后用户只回复文字时，客户端会继续携带上一轮图片，直到生成修改或用户发送新图/新话题。
   - 带图补记餐食：`AssistantContext.attachedPhoto` 会把当前附件传给 `meal` 动作，应用时保存 256px 缩略图到 `photoThumb`、原图写 IndexedDB（`photoId`），条目 `source` 标为 `photo`，因此饮食页显示为「照片识别」并附带照片。
   - 档案动作覆盖 goal / availableTimes / equipment / availableVenues / restrictions / age / height / weight / experience / disciplines / cyclePhase / cycleStartDate / cycleEndDate / targetEvent / targetEventDate / targetResult；计划条目可改 date / minutes / sets / reps / distance / holdSeconds。
   - `open` 只能打开白名单页面，或带 `section` 打开 `/settings#settings-<section>` 区块；导出/导入备份、清除数据、删除账号、登录同步、安装更新、模型密钥只做导航，由用户亲手确认。面板底部的「我能做什么」展示 `ASSISTANT_CAPABILITIES` 分组清单，与动作白名单同一口径。
4. **补读**：模型可返回 `{"read":{"section","from","to","offset"}}` 要求补数据；最多补读一轮（多轮串联会放大慢模型的等待时间），补读后的第二轮要求「请根据已有资料回答」。补读同样按 owner 过滤、分页 8 条。资料已包含各板块最近记录，提示词要求能直接回答时不先返回 `read`。
5. **预览**：`prepareAssistantChange()` 把 action 变成 `{label, apply}`；UI 只显示「应用修改 / 暂不修改」。同一计划批量修改由 `preparePlanBatchChange()` 生成单张预览。`apply` 内部再校验版本、账号与字段范围，失败返回 `false`。
   - **跨类型批量**（`combineChanges`）各项独立执行：单项失败不中断其余项，全部执行完后返回逐项真实结果 `{ok, items}`；界面把整体状态标为「部分应用」并列出每项 ✓/✗，未生效的项提示重新发出指令。不做统一回滚——单项内部的过期校验已保证不会半写，而回滚要给每个工具补反向语义（计划回滚还会额外产生版本与同步流量），复杂度与风险都更高。
6. **本地兜底**（改期与取消共用一套日期换算与排除口径，见 `resolveSpokenDate`）：
   - 用户明确说取消（取消/不练/停掉/删掉等），模型只回文字未带 action 时，`resolveCancelIntent()` 解析「今天/明天/N号/周几」，排除否定、问句、闹钟/补剂等对象，本地生成 `cancel_day` 预览并替换回答；
   - 用户明确说改期（「把17号那4项整体挪到16号」「周四的调到周五」），模型只回文字承诺时，`resolveMoveIntent()` 解析动词前后的源/目标两个日期，`prepareMoveDayChange()` 本地生成确定性预览：把源日期上全部未完成项走 `applyPlanBatch` 一次性原子挪到目标日（单次版本递增），**已完成项是实际记录、不进批量、保留原日期**；目标跨出该计划周或当天没有未完成项时不猜、拒绝；
   - 模型声称「已取消/已修改/挪到N号」但没有任何可应用预览时，追加提示说明尚未实际改动，避免用户误以为已写入（措辞特征含「已帮你取消/帮你挪」与「把/将…挪/移/搬/调/改到+日期」两类）。

7. **执行步骤事件**：`askAssistant()` 接受 `onStep` 回调（类型与板块标签表见 `services/assistantSteps.ts`），只在真实事件发生处发射，不虚构步骤：
   - `assistantSnapshot()` 逐板块读取各发一条 `done` 事件（detail 带实际条数）：汇总本周训练与饮食 → 读取个人档案 → 本周与下周计划 → 近期训练/饮食/动作分析 → 补剂提醒 → 体重记录 → 计划调整建议；「参考我的记录」关闭时零读取步骤，如实反映本轮没带资料；
   - 每轮模型调用发 `reply:N`（running → done），补读发「补充读取<板块>」，补读后的第二轮标注「第 2 轮」；
   - 模型带了 action 才发「校验修改内容」（通过 `N 项`；整批拒绝时如实报失败）；本地取消/改期兜底各发「生成本地取消预览 / 生成本地改期预览」；无 action 的轮次没有校验步骤；
   - **意图-输出一致性**：用户要求修改却没生成有效操作（承诺措辞命中、或解析出取消/改期意图但兜底没生成预览）时，末尾追加一条 `missed`（🟡 未生成有效操作）行——步骤清单不会以全绿收尾装作已处理；正常问答与澄清式追问不标黄；
   - 界面（`AssistantSteps.vue`）在发送中实时渲染清单（进行中的行高亮，头部状态行显示当前步骤），答复落地后收进该条消息的「执行过程 · N 步」折叠块；末尾「应用修改」行由界面在真实确认事件时推进：等待确认 → 已应用 / 部分应用 / 记录已变化 / 未应用，与预览卡片状态始终同口径；
   - 步骤随对话历史持久化：入库时丢弃瞬态 `running`，`waiting` 与未决预览一样降级为 `expired`（`missed` 为终态可直接入库），重开页面不显示假等待。

**食物图片旁路**：附件上的「记这一餐」不经过聊天模型，直接把图交给 `FoodCaptureDialog`（沿用同一套同意、候选、确认与落库流程），保存后助手只回一条回执，保证识别口径与饮食页一致。

**计划图片旁路**：附件上的「按图排课」按计划页口径重压到 1600px，调用 `store.generatePlanDraft(..., { imageDataUrl })`（即 `readPlanImage`）并跳到计划页；草稿、逐项修改与确认由全局 `PlanDraftDialog` 承担。

**视频分析旁路**：输入框左侧「分析视频」选用 `services/analysisIntake.ts` 的模块级引用交接文件；选完出现附件条，点「去分析」才收起助手并跳到 `/analysis`，点「移除」取消。分析页挂载时取走文件直接走原有 `runFile`（预检 → 视角 → 分析），失败提示、重试与更换视频都在分析页完成。

## 4. 主动提醒

规则在 `assistantProactive.ts`，全部为纯函数，可离线运行：

| 类别 | 触发条件 |
|---|---|
| 计划 | 17:30 后今天仍有未完成项；今日计划总时长超过档案最大可用时长 +10 分钟；本周 ≥2 个计划日既没勾完成也没有训练记录 |
| 饮食 | 复用 `dietFeedbackRules` 的类别规则；15:00 后缺午餐、20:30 后缺晚餐、20:30 后完全没有饮食记录。用户关闭饮食反馈（`twopoles.v1.dietFeedback.enabled=false`）时，助手不主动说饮食 |
| 补剂 | 未来 90 分钟内到点的 enabled 提醒；只提前说，不声称已服用 |

调度与去重（`useAssistantProactive.ts`）：

- 前台每 60 秒检查一次；餐食变化防抖 1.8 秒、其它数据 0.6 秒；面板打开时立即检查。
- 每条 finding 有稳定 id；每天每个 id 只弹一次；点「先不用」记入 `dismissed`，当天不再出现；跨天重置 `shown/dismissed` 并把旧消息标为已读。
- 最多保留 40 条消息；面板开着时新消息直接进对话，关着才弹气泡；Tips 进站弹窗打开时气泡与 FAB 隐藏，避免叠层。
- 文案：先用规则拼一条（问候 + 最多 3 条事实）；`canUseLlm` 时异步润色，要求 ≤90 字、12 秒超时；超时、断网、长度/换行不合格都保留规则文案（`engine: 'rules'` → `'llm'`）。

## 5. 模型接入与密钥

- 配置存本机 `localStorage['twopoles_llm']`：`baseUrl / apiKey / model / preference`。单独一个 key，导出 JSON 时不会带出密钥。`preference=default` 用服务端内置模型，`custom` 用用户自己的接口（缺省按「填了就用自定义」推断，兼容旧数据）。
- 统一走同源代理 `/api/llm/*`：本地由 `vite.config.ts` 中间件转发，线上由 `apps/api/llm.js`（ESA 函数入口）转发。浏览器只调用 `/api/llm/status`（返回 `{available, model}`）与 `/api/llm/chat`。
- 服务端约束（`apps/api/llm.js`）：
  - 默认模型密钥只存在函数变量 `LLM_DEFAULT_*`，不进前端包；
  - 自定义代理必须 `ALLOW_CUSTOM_LLM_PROXY=true`，`base_url` 必须 HTTPS 且不能指向本机/内网；
  - 请求体上限 6 MB；单次请求整体超时 100 秒（覆盖额度预占与上游等待），超时返回可读错误 JSON，早于 ESA 网关 120 秒上限；助手客户端整体上限 150 秒以容纳一轮补读；网关空闲超时前使用空白字符保活，前端解析 JSON 时允许前导空白。
  - 对 SiliconFlow 的默认模型，结构化调用默认传 `enable_thinking: false`（推理模型思考阶段容易拖过超时）；可用函数变量 `LLM_ENABLE_THINKING=true` 或请求体 `enableThinking` 打开，其他服务保持上游默认。
- 失败语义：拿到 HTML 说明 `/api/llm/*` 被静态托管回退为 `index.html`（SPA fallback）；空响应、上游错误、网络错误分别给出可操作文案；主动提醒的润色失败不影响提醒本身。

## 6. 隐私与存储

发送：

- 对话勾选「参考我的记录」时发送结构化快照（档案、设置、最近 7 天摘要、最近 plans/training/food/motion/reminders/weighIns/adjustments 各 8 条）；不含头像；只含当前 owner 的记录。
- 图片只随本条消息发送，不写入本地记录；原始视频/照片存储不进请求。
- 自定义密钥只在本机 `twopoles_llm`，仅当用户选择自定义并开启代理开关时才会随请求发出。

本机 key：

| key | 内容 |
|---|---|
| `twopoles_llm` | 模型配置（含自定义密钥，导出不包含） |
| `twopoles.v1.assistantProactive:<owner>` | 主动提醒：当天 shown/dismissed、最多 40 条消息；清数据会删除该前缀 |
| `twopoles.v1.assistantChat:<owner>` | 对话历史：按账号保存最近 300 条消息与「新对话」切分时间；清数据会删除该前缀 |
| `twopoles.v1.dietFeedback` / `twopoles.v1.dietFeedbackFired` | 饮食反馈开关与当日已提示项（助手去重时只读） |

对话历史按账号持久化到 `twopoles.v1.assistantChat:<owner>`（`services/assistantChat.ts`）：刷新或重开面板后恢复；发送/收到回复、应用或放弃修改、点「新对话」、切换账号和组件卸载时都会落盘。恢复时未决的修改预览降级为「已过期」（重开页面后无法再应用），不再提供「应用修改」按钮；消息携带的执行步骤中，瞬态 `running` 丢弃、等待确认行同样降级为「已失效」，跨类型批量的逐项结果随预览一起保存。对话超过 100 条时面板默认只显示最近 100 条，更早的消息在顶部折叠为「展开更早的 N 条对话」按钮，展开后可完整查看。历史不随备份导出，也不参与服务端同步；清除全部数据时一并删除。

## 7. 测试

`npm run selfcheck` 中「两仪助手 · 资料范围与修改预览」「两仪助手 · 主动提醒规则」与「两仪助手 · 对话历史持久化」等断言覆盖：其他账号隔离、预览不写入、越权/跨周拒绝、取消当天保留已完成项、单项取消、已完成项不可删、计划版本 stale、同计划批量修改原子应用、跨类型批量单项失败不中断并逐项返回真实结果、逐板块步骤事件与漏 action 兜底事件、改期意图解析与本地改期预览（未完成项全挪、已完成保留、跨周拒绝、版本过期拒绝）、无计划可改时如实标黄（missed）、分页补读与补读次数上限、对话历史清洗（含步骤/逐项结果入库降级）/按账号隔离/条数上限/清数据删除、主动提醒阈值/去重/称呼与事实。

手动检查项：模型 500 后输入恢复可重发、停止按钮、无模型时「重新检查」与「模型设置」、关闭「参考我的记录」后不带数据、Tips 打开时气泡隐藏、切账号后历史隔离、清数据后提醒消失。

## 8. 边界

- **服务端 `/assistant/*` 未实现**：没有服务端会话/记忆/配额，助手完全在客户端编排；对话历史只在本机按账号保存，换设备不迁移。
- 应用关闭时不会主动检查（前台 60 秒定时器）；补剂到点的系统通知另走原生本地通知。
- 主动提醒依赖本机数据，未登录也可用；换设备不迁移提醒历史。
- 长对话的上下文预算只取最近 8 条历史；真机软键盘弹出时面板被顶起的行为需在设备上确认。
