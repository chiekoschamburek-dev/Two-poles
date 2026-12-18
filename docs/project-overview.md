# TwoPoles 全项目解析

本文描述仓库结构、运行架构、主要功能、数据流、工程边界与维护入口。领域术语以根目录 [CONTEXT.md](../CONTEXT.md) 为准。

## 1. 项目定位

TwoPoles 是运动与饮食协同的本机优先应用。

- 首页以运动和饮食两个平行视图呈现，不把统计和记录混为因果结论。
- 用户可记录训练、记录餐食、生成计划、查看报告、分析动作视频、记录体重与设置补剂提醒。
- 默认数据存于浏览器；登录后可通过 Node API 同步到 SQLite。
- 姿态识别与动作分析优先在设备端执行，原视频画面不上传；动作分析默认开启 AI 解释时，只把测量数据与少量关键帧截图发给模型。
- 模型代理只负责调用兼容 OpenAI 的大模型接口，密钥留在服务端或本机，不进入前端包。
- 系统不是完整的医疗或运动处方系统：动作分析默认输出次数/周期与 AI 可读分析，测量值与规则关注项作为 AI 输入保留，不给标准判定、评分或健康结论。

## 2. 仓库组成

### 2.1 前端与安卓外壳

`apps/web` 是 Vue 3 单页应用，同时包含 PWA 与 Capacitor Android 工程。

- `src/views`：路由级页面（双极工作台、训练计划、跟练、饮食、补剂、动作库、动作分析、报告、设置、档案等）。
- `src/components`：布局、公共控件、双极工作台、饮食、助手、报告、养生等组件。
- `src/composables`：姿态相机与推理、计数状态机、语音、动作分析、补剂提醒、主动提醒、唤醒锁等组合式逻辑。
- `src/services`：领域规则、存储、同步、API 适配、动作分析引擎、食物识别、备份、更新与错误日志。
- `src/stores/app.ts`：Pinia 主状态与持久化/同步调度。
- `src/router/index.ts`：前端路由与标题。
- `src/styles`：设计令牌、全局原子类与动效。
- `public/mediapipe`、`public/demo-videos`：端侧模型与演示视频资源。
- `android`：Capacitor 原生工程、原生通知与闹钟广播。

### 2.2 Node API

`apps/api` 是可选的账号、同步、报告、导出与分析记录服务。

- `index.mjs`：监听端口并启动服务器。
- `http/app.mjs`：请求体、序列化、认证、限流、路由与错误处理。
- `http/routes`：auth、account、sessions、meals、plans、analyses、bodyMetrics、reports、export 等。
- `db/schema.mjs`、`db/migrations.mjs`、`db/tx.mjs`、`db/index.mjs`：表结构、幂等迁移与事务。
- `auth.mjs`：密码、refresh token、access token 与设备账号。
- `report.mjs`：周报与日期口径。
- `export-worker.mjs`：JSON/CSV 异步导出。
- `llm.js`：ESA 边缘函数入口（`/api/llm/*` 与 `/api/v1/*` 转发）。

API 数据库默认位于 `apps/api/data/twopoles.sqlite`，测试使用内存 SQLite。

### 2.3 文档

- `docs/web.md`：前端与安卓外壳的实现说明。
- `docs/api.md`：Node API 接口、认证、同步与边界。
- `docs/deploy.md`：ESA、Node 主机与 APK 发布。
- `docs/assistant.md`：两仪助手的对话/主动提醒原理、模型接入与边界。
- `docs/pipelines.md`：动作分析与食物识别的流程与算法。
- `docs/motion-analysis-v2.md`：动作分析引擎的实现细节。
- `docs/project-overview.md`：本文，全项目结构与数据流总览。
- `CONTEXT.md`：领域术语与口径。
- `food-trainning/`：独立的食物识别模型训练工程（数据、权重等大文件不入库；代码、文档与基准入库）。

## 3. 页面与用户流程

路由以 `apps/web/src/router/index.ts` 为最终入口。

| 路径 | 职责 |
|---|---|
| `/` | 双极工作台：同时展示运动和饮食今日状态 |
| `/movement`、`/nutrition` | 手机端运动/饮食单极视图；桌面端复用双极工作台 |
| `/plan` | 周计划、日历、训练项、调整建议和计划版本 |
| `/execution` | 摄像头跟练或计时语音跟练、计数、反馈和落库 |
| `/meals` | 餐次记录、拍照识别、常吃、单位换算与训练日时间线 |
| `/supplements` | 补剂提醒、通知权限诊断与原生闹钟预约 |
| `/library` | 动作目录和教学视频外链 |
| `/analysis`、`/analysis/:id` | 视频动作分析入口与详情（次数/周期、关键画面回看、AI 动作分析） |
| `/report` | 本周、近四周、本月、长期趋势、体重视图 |
| `/settings` | 账号、模型、隐私、语音、外观、安装、数据导出/恢复、错误记录 |
| `/onboarding` | 首次建档和档案编辑 |

旧 `/dashboard` 重定向到 `/`，未知地址落到 404。首次使用未完成引导时由 `WelcomeView` 接管全屏流程。

## 4. 双极工作台

- 运动极：今日计划、跟练入口、本周负荷、最近训练与训练记录。
- 饮食极：今日餐次、类别覆盖、今日摄入热量区间、记录入口与最近餐食。
- 底部“合”区只做同期事实对照，不推断因果。
- 桌面端两极并排；窄屏两张卡片叠放并可交换前后。
- 两极身份色分别为运动陶土与饮食松石。
- 双极联动规则位于 `src/services/bridgeRules.ts`，只判断训练与饮食记录是否同时出现、缺失或存在日期覆盖差异。

## 5. 前端状态与持久化

Pinia `store/app.ts` 管理用户档案、训练记录、餐食、计划、动作分析、体重、补剂、隐私、界面偏好与同步状态。

数据采用分类本地存储（`twopoles.v1.*`）：`meta`、`profile`、`sessions`、`meals`、`plans`、`planHistory`、`analyses`、`weighIns`、`supplements`、`privacy`、`speech`、`unitGrams`、`adjustmentResolutions`、`syncMeta`、`syncOwner`、`dataVersions`、`outbox`、`conflicts`、`resetBackup` 等。

- 旧单一 `twopoles_state` 存储通过迁移逻辑兼容。
- 按账号归属过滤数据：另一账号的记录本机保留但不上传、不展示，可在设置页显式并入记录类数据；计划按账号隔离。
- 餐食缩略图随记录保存，原图存本机 IndexedDB；同步接口不把缩略图塞进高频列表响应。
- 清除全部数据或删除账号均有二次确认；清除保留登录会话并同步重排原生闹钟，删除账号会撤销会话并清理服务端数据。

## 6. 核心领域模块

### 6.1 档案与计划

- `profileRules.ts`：档案字段校验、目标摘要与迁移。
- `planRules.ts`：按档案生成、筛选周计划。
- `adjustmentRules.ts`：生成反馈调整、时间冲突调整与动作分析相关调整。
- `exercises.ts`：动作目录、器材、场地、时长与限制门槛。
- `exerciseVideos.ts`：教学视频外链目录与校验。
- `planFeedback.ts`：基于反馈的计划修改草稿。

档案是计划引擎的输入，但不构成安全处方。未成年或命中孕期/产后、伤病限制时，系统只保留记录与手工录入，不自动生成推荐。

### 6.2 训练与跟练

- `demoCameraService.ts`：演示动作时间线与训练汇总。
- `usePoseCamera.ts`、`poseEngine.ts`、`poseInference.worker.ts`：相机权限、推理后端、关键点与帧回调。
- `useRepCounter.ts`、`repMachine.ts`：关节角迟滞、阶段、遮挡和手动修正状态机。
- `motionConfig.ts`：实时与离线共用的关节/时序配置。
- `useSpeech.ts`：本机语音播报。
- `useWakeLock.ts`：跟练期间保持屏幕常亮。
- `useStepCounter.ts`：基于 DeviceMotion 的计步与步频估算。

跟练记录保留模型计数与人工修正值，避免把修正后的次数误当成原始识别结果。

### 6.3 餐食与食物识别

- `mealRules.ts`：餐次时间窗、类别覆盖与餐食完整度。
- `foodComposition.ts`：食物目录、单位换算与热量区间依据。
- `foodRecognition.ts`：端侧或模型识别入口与输出校验。
- `nutritionSummary.ts`：摄入热量区间汇总（只出区间，不完整时显式标记）。
- `mealPhotos.ts`、`mealThumbs.ts`：原图、缩略图与存储。

识别结果始终是候选；低置信度或未命中目录时不能静默创建权威结果。

### 6.4 周报、负荷与体重

- `weekRules.ts`：周报汇总与计划日口径。
- `reportRules.ts`：周、近四周、自然月和长期趋势口径。
- `loadRules.ts`：负荷、负荷分布与跨周指标。
- `bridgeRules.ts`：运动与饮食同期对照。
- `bodyMetrics.ts` + `components/reports/BodyReport.vue`：体重/体成分记录、趋势与区间变化。

训练负荷是时长乘以 RPE；缺失 RPE 的场次不按零计入。

### 6.5 动作分析

动作分析与实时跟练计数是两条独立管线：

- 上传视频后先做格式、时长、人体入镜、视角和动作识别检查。
- 深蹲、硬拉、跑姿等规则由动作分析引擎按视角和动作特征执行。
- 当前形态是端侧 2D 单目测量，不给总分、不下标准结论。
- 关键帧和逐帧运动学数据按隐私设置保存在本机；结构化分析记录可随同步上传，关键帧截图不上传。

详细管线见 [pipelines.md](pipelines.md) 和 [motion-analysis-v2.md](motion-analysis-v2.md)。

### 6.6 两仪助手

助手是客户端编排的独立模块（领域受限的客户端 agent harness），不替代规则引擎：

- 对话：可选带结构化快照（档案、设置、最近 7 天摘要、各类记录各一页），模型按 JSON 协议返回 `message` + `action`/`actions`；修改一律先出预览，用户确认才写入，计划版本变化后预览失效；跨类型批量逐项独立执行，单项失败不中断其余项并逐项反馈。
- 执行可视化：发送后的步骤清单由真实读取/生成/校验/确认事件驱动（实时清单 + 消息内「执行过程」折叠块），随对话历史本机保存，重开页面后中间态降级为已失效。
- 主动提醒：本地规则（计划 17:30、饮食 15:00/20:30、补剂 90 分钟）每 60 秒检查，按 finding id 每天去重；有模型时只润色文案。
- 模型：走同源 `/api/llm/*`；默认密钥只在服务端函数变量，自定义密钥存本机 `twopoles_llm`。
- 边界：不做医学诊断或处方；服务端 `/assistant/*` 未实现，对话历史按账号保存在本机，清数据时一并删除。

细节见 [assistant.md](assistant.md)。

### 6.7 补剂提醒

- 浏览器端：页面定时检查 + Service Worker 通知。
- 安卓端：`useSupplementReminders` 将启用的补剂提醒交给原生 `SupplementNotificationSettings` 插件；`SupplementAlarmReceiver` 在独立进程用 `AlarmManager` 触发系统通知，触发后自动重排次日。
- 通知渠道为高重要度、锁屏可见；补剂页展示通知权限、横幅通知、电池白名单与最近交付状态，提供测试提醒与「重建系统提醒」。
- 应用重启、更新、开机与精确闹钟权限变化会恢复已存闹钟；系统不可用时自动降级并提示。

细节见 [web.md](web.md) 的安卓 App 一节。

### 6.8 数据备份与可靠性

- `backup.ts`：JSON 备份解析与合并（合并/替换模式），覆盖档案、训练、餐食、计划、分析、体重、补剂与单位换算。
- `errorLog.ts`：本机最近 20 条错误记录（渲染、路由、懒加载、SW 等）。
- `crashFallback.ts`：挂载失败时的纯 DOM 兜底页，提供刷新与前往设置导出备份入口。
- `swUpdate.ts`：发现新 Service Worker 版本时提示刷新，不打断进行中的任务。
- `appUpdate.ts`：Android 应用内更新检查、版本比对、下载与校验安装。

## 7. 前后端数据流

`src/services/api/*.ts` 提供资源级接口封装：auth、profile、sessions、meals、plans、reports、settings、sync、adjustments、analyses、bodyMetrics、http。

### 7.1 本机优先

用户操作先写本地分类存储，再进入同步 outbox：

- `outbox.ts` 合并同一资源的重复请求，保留幂等创建标识，重试可重试错误，区分不可重试错误。
- `sync.ts` 负责启动时增量拉取、首次分页全量拉取、补传 pending 项、处理冲突与账号数据纪元。

### 7.2 同步与冲突

- 档案、隐私与一般资源使用 `updatedAt` 最后写入胜出。
- 计划写入使用 `If-Match`，服务端版本不一致返回 409；接受调整在事务内校验基准版本并生成下一版。
- 训练和餐食删除为软删除，通过同步结果传递墓碑。
- 登录后重新拉取快照并按本地 pending 项补传；换账号后隔离数据，支持冲突与原设备待处理记录的恢复/并入。

详细接口见 [api.md](api.md)。

## 8. API 主要资源

根路径为 `/api/v1`：

- `/auth/*`：设备账号、注册、登录、刷新、绑定、登出、删号。
- `/profile`：档案读取与更新。
- `/sessions`：训练记录、新建、反馈与删除。
- `/meals`：餐食记录、缩略图与删除。
- `/plans`：计划读取、创建、调整与接受调整。
- `/analyses`：动作分析记录创建、关联更新与删除。
- `/body-metrics`：体重/体成分记录。
- `/reports/weekly`：周报。
- `/sync`：增量/分页同步。
- `/settings/privacy`：隐私设置。
- `/adjustment-resolutions`：计划调整处理结果同步。
- `/export`：异步 JSON/CSV 导出。
- `/llm/reserve`：默认模型额度预占。
- `/data/wipe`：清除数据并保留账号会话。
- `/health`：健康检查。
- `/api/llm/*`：模型代理，与 `/api/v1/*` 是两套入口。

创建训练、餐食、计划等资源可携带幂等键，避免离线补传重复记录；列表接口支持分页。

## 9. 数据库主要实体

SQLite 核心表：`users`、`profiles`、`plans`、`plan_items`、`plan_adjustments`、`training_sessions`、`body_metrics`、`meal_records`、`meal_items`、`privacy_settings`、`sync_state`、`user_data_version`、`llm_usage`、`idempotency_keys`、`export_jobs`、`refresh_tokens`、`confirm_tokens`、`audit_events`、`motion_analyses`、`adjustment_resolutions`。

外键、唯一约束与删除标记共同保证账号隔离、幂等和软删除语义。

## 10. PWA 与 Android

PWA 清单和 Service Worker 位于 `apps/web/public`：

- 页面导航网络优先，静态资源缓存优先。
- `/api/*`、`/apk/*` 与视频 Range 请求不被运行时缓存拦截。
- 离线时可打开已缓存页面并运行端侧分析。

Android 由 Capacitor 加载线上站点：

- 网页、规则、文案与布局更新通过页面发布生效，无需重装。
- 通知渠道、权限、插件或原生外壳变更需要重新构建 APK。
- 补剂提醒使用系统本地通知与原生闹钟广播。
- App 启动时比对线上 `version.json` 与本机版本，发现新版时提示更新。

## 11. 模型与代理

`apps/web/vite.config.ts` 在开发环境提供 `/api/llm/*` 同源代理，生产环境由 `apps/api/llm.js` 承载。

- 模型密钥只存在于环境变量或用户本机配置，不进入前端 bundle。
- 浏览器只能看到默认模型是否可用及模型名称。
- 自定义代理需要显式配置并受频率与地址安全限制。
- 动作识别与姿态推理不经过 LLM 代理。
- 食物识别照片只按功能所需上传，并遵守同意与边界说明。

## 12. 构建与质量门

根目录统一脚本：

```bash
npm run dev
npm run typecheck
npm run selfcheck
npm run test:api
npm run test:sync
npm run eval:replay -- --gate
npm run build
npm run check
```

`npm run check` 串联 lint、格式检查、类型检查、selfcheck、API 测试、同步测试、动作评测门禁、上传计分测试与生产构建。动作评测夹具位于 `apps/web/scripts/motion-eval`；真值标注区分人工复核与 provisional 标注，不直接宣传为实测准确率。

## 13. 部署边界

阿里云 ESA 负责：`apps/web/dist` 静态站点、SPA 回退、`/api/llm/*` 边缘代理，以及把 `/api/v1/*` 转发到独立 Node 主机。ESA 不承载持久 SQLite。

生产部署至少需要：独立随机 `AUTH_SECRET`、长期稳定的 `IDENTIFIER_SECRET`、`COOKIE_SECURE=true`、精确 CORS 白名单、可信反向代理 IP 配置、IANA 时区、数据库备份与保留期策略。

## 14. 已知边界

- 动作分析是端侧单目二维测量，不替代专业评估。
- 真实摄像头计数准确率需要独立真机数据集验证。
- LLM 输出只用于解释、翻译或候选选择，不绕过规则引擎生成处方。
- 云端食物识别与完整服务端模型接口受后端接口、合规模块和配额约束。
- 食物目录中的部分条目与验证来源尚未人工核实。
- 本地存储容量有限，照片和原始运动学数据不能无限累积。
- 旧档案与本地存储格式必须通过迁移兼容，不直接改字段名或业务含义。

## 15. 推荐阅读顺序

1. 根目录 [README.md](../README.md)。
2. 根目录 [CONTEXT.md](../CONTEXT.md)。
3. [web.md](web.md)：前端结构与页面。
4. [api.md](api.md)：接口和同步。
5. [pipelines.md](pipelines.md)：动作、饮食与识别管线。
6. [deploy.md](deploy.md)：发布与环境。
7. [motion-analysis-v2.md](motion-analysis-v2.md)：动作分析引擎实现细节。
