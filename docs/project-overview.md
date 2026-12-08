# TwoPoles 全项目解析

本文档描述仓库当前结构、运行架构、主要功能、数据流、工程边界和维护入口。领域术语以仓库根目录的 [CONTEXT.md](../CONTEXT.md) 为准。

## 1. 项目定位

TwoPoles 是运动与饮食协同的本机优先应用。

- 首页以运动和饮食两个平行视图呈现，不把统计和记录混为因果结论。
- 用户可以记录训练、记录餐食、生成计划、查看报告、分析动作视频。
- 默认数据存于浏览器；登录后可通过 Node API 同步到 SQLite。
- 姿态识别和动作分析优先在设备端执行，视频画面不默认上传。
- 模型代理只负责调用兼容 OpenAI 的大模型接口，密钥留在服务端或本机，不进入前端包。

系统不是完整的医疗或运动处方系统。动作分析只输出关注项、测量值和问题清单，不给标准判定或健康结论。

## 2. 仓库组成

### 2.1 前端与安卓壳

`apps/web` 是 Vue 3 单页应用，同时包含 PWA 和 Capacitor Android 工程。

主要目录：

- `src/views`：路由级页面。
- `src/components`：布局、公共控件、双极工作台、饮食、档案、报告和养生组件。
- `src/composables`：姿态相机、计数状态机、语音、动作分析、补剂提醒、唤醒锁等组合式逻辑。
- `src/services`：规则引擎、规则目录、存储、同步、API adapter、动作分析和食物识别。
- `src/stores/app.ts`：档案、模式、训练、餐食、计划、隐私、报告和同步状态。
- `src/router/index.ts`：页面路由和标题。
- `src/styles`：颜色令牌、全局原子类和动效。
- `public/mediapipe`：运行时姿态和食物模型资源，不随源码提交。
- `android`：Capacitor 原生工程与本地通知补丁。

### 2.2 Node API

`apps/api` 是可选的账号、同步、报告和导出服务。

- `index.mjs`：监听端口并启动服务器。
- `http/app.mjs`：请求体、序列化、认证、限流、路由和错误处理。
- `http/routes`：按资源拆分 auth、profile、sessions、meals、plans、analyses、reports、export 等接口。
- `db/schema.mjs`：SQLite 表结构。
- `db/migrations.mjs`：幂等迁移。
- `db/tx.mjs`：事务辅助。
- `auth.mjs`：密码、refresh token、access token 和设备账号。
- `report.mjs`：周报和日期口径。
- `export-worker.mjs`：JSON/CSV 异步导出。
- `llm.js`：ESA 上运行的同源 LLM 代理入口。

API 数据库默认位于 `apps/api/data/twopoles.sqlite`，测试使用内存 SQLite。

### 2.3 文档

文档分为以下几类：

- `docs/web.md`、`docs/api.md`、`docs/deploy.md`：工程实现、接口与部署。
- `docs/assistant.md`：两仪助手的对话/主动提醒原理、模型接入与边界。
- `docs/pipelines.md`、`docs/motion-analysis-v2.md`：动作分析与食物识别管线。
- `docs/project-overview.md`：全项目结构与数据流总览。
- `CONTEXT.md`：领域术语和全系统口径。

## 3. 页面与用户流程

路由以 `apps/web/src/router/index.ts` 为最终入口。

| 路径 | 职责 |
|---|---|
| `/` | 双极工作台：首页同时展示运动和饮食今日状态 |
| `/movement` | 手机端运动视图；桌面端仍复用双极工作台 |
| `/nutrition` | 手机端饮食视图；桌面端仍复用双极工作台 |
| `/onboarding` | 首次建档和档案编辑 |
| `/plan` | 周计划、训练项、调整建议和计划版本 |
| `/execution` | 摄像头演示或实时跟练、计数、反馈和落库 |
| `/meals` | 餐次记录、拍照识别、常吃和单位换算 |
| `/library` | 动作目录和教学视频外链 |
| `/analysis` | 上传视频并发起动作分析 |
| `/analysis/:id` | 分析详情、问题清单、关键帧和运动学曲线 |
| `/supplements` | 补剂提醒和通知设置 |
| `/report` | 周/月/近四周/长期报告入口 |
| `/settings` | 模式、隐私、同步、数据导出和清除 |

旧 `/dashboard` 路径重定向到 `/`，避免历史书签失效。

## 4. 双极工作台

首页分为运动极和饮食极。

- 运动极展示今日计划、跟练入口、本周负荷、最近训练和训练记录。
- 饮食极展示今日餐次、类别覆盖、记录入口和最近餐食。
- 底部“合”区域只做同步事实对照，不推断因果。
- 桌面端两极并排；窄屏中两张卡片可切换前后。
- 两极身份色分别是运动陶土和饮食松石。

双极联动规则位于 `src/services/bridgeRules.ts`，它只判断训练和饮食记录是否同时出现、缺失或有日期覆盖差异。

## 5. 前端状态与持久化

Pinia `store/app.ts` 管理用户档案、训练记录、餐食、计划、隐私、界面偏好和同步状态。

数据采用分类本地存储：

- `twopoles.v1.profile`
- `twopoles.v1.sessions`
- `twopoles.v1.meals`
- `twopoles.v1.plans`
- `twopoles.v1.privacy`
- 以及相应的同步、提示和偏好状态

原有单一 `twopoles_state` 存储会通过迁移逻辑兼容。餐食缩略图可以存在数据库记录中，原图则保存在 IndexedDB；同步接口不会把缩略图塞进高频列表响应。

## 6. 核心领域模块

### 6.1 档案与计划

- `profileRules.ts`：档案字段校验、目标摘要和数据迁移。
- `planRules.ts`：根据档案生成和筛选训练计划。
- `adjustmentRules.ts`：生成反馈调整与时间冲突调整。
- `exercises.ts`：动作目录、器材、场地、时长和限制门槛。
- `exerciseVideos.ts`：动作教学视频外链目录。

档案是计划引擎的输入，但并不构成安全处方。未成年或命中孕期/产后、伤病限制时，系统只能保留记录和手工录入，不自动生成推荐。

### 6.2 训练与跟练

- `demoCameraService.ts`：演示动作时间线和训练汇总。
- `usePoseCamera.ts`：相机权限、推理后端、关键点和帧回调。
- `useRepCounter.ts`：关节角迟滞、阶段、遮挡和手动修正状态机。
- `useRepCounter.ts`、`repMachine.ts`：计数状态和会话计数语义。
- `useSpeech.ts`：本机语音播报。
- `useWakeLock.ts`：跟练期间保持屏幕常亮。

跟练记录保留模型计数和人工修正值，避免把修正后的次数误当成原始识别结果。

### 6.3 餐食与食物识别

- `mealRules.ts`：餐次时间窗、类别覆盖和餐食完整度。
- `foodComposition.ts`：食物目录、单位和热量区间依据。
- `foodRecognition.ts`：端侧或模型识别入口。
- `mealPhotos.ts` 和 `mealThumbs.ts`：原图、缩略图和存储。

识别结果始终是候选。低置信度或未命中目录时，不能静默创建权威结果。

### 6.4 周报与负荷

- `weekRules.ts`：周报汇总。
- `reportRules.ts`：周、近四周、自然月和长期趋势口径。
- `loadRules.ts`：负荷、负荷分布和跨周指标。
- `bridgeRules.ts`：运动与饮食同期对照。

训练负荷是时长乘以 RPE；缺失 RPE 的场次不按零计入。

### 6.5 动作分析

动作分析与实时跟练计数是两条独立管线：

- 上传视频后先做格式、时长、人体入镜、视角和动作识别检查。
- 深蹲、硬拉、跑姿等规则由动作分析引擎按视角和动作特征执行。
- 当前形态是端侧 2D 单目测量，不给总分、不下标准结论。
- 关键帧和逐帧运动学数据按隐私设置保存在本机。
- 结构化分析记录可随同步上传；关键帧截图不上传。

详细管线见 [pipelines.md](pipelines.md) 和 [motion-analysis-v2.md](motion-analysis-v2.md)。

### 6.6 两仪助手

助手是客户端编排的独立模块，不替代规则引擎：

- 对话：可选带一份结构化快照（档案、设置、最近 7 天摘要、各类记录各一页），模型按 JSON 协议
  回 `message` + 至多一个 `action`；修改一律先出预览，用户点「应用修改」才写入，计划版本变了就
  拒绝应用。
- 主动提醒：本地规则（计划 17:30、饮食 15:00/20:30、补剂 90 分钟）每 60 秒检查一次，按 finding
  id 每天去重；有模型时只润色文案，失败保留规则原文。
- 模型：走同源 `/api/llm/*`；默认密钥只在服务端函数变量，自定义密钥存本机 `twopoles_llm`。
- 边界：不做医学诊断或处方；服务端 `/assistant/*` 未实现，对话历史不落盘。

细节见 [assistant.md](assistant.md)。

## 7. 前后端数据流

前端不是直接在组件里散写 `fetch`。

`src/services/api/*.ts` 提供资源级接口封装：

- `auth.ts`
- `profile.ts`
- `sessions.ts`
- `meals.ts`
- `plans.ts`
- `reports.ts`
- `settings.ts`
- `sync.ts`
- `adjustments.ts`
- `analyses.ts`
- `http.ts`

### 7.1 本机优先

用户操作先写本地分类存储，再进入同步 outbox。

`outbox.ts` 负责：

- 合并同一个资源的重复请求。
- 保留幂等创建标识。
- 重试失败请求。
- 区分可重试错误和不可重试错误。

`sync.ts` 负责启动时拉取增量、提交 pending 项和处理冲突。

### 7.2 同步与冲突

- 档案、隐私和一般资源使用 `updatedAt` 的最后写入胜出策略。
- 计划写入使用 `If-Match`，服务端版本不一致时返回 409。
- 接受调整在事务内校验基准版本并生成下一版计划。
- 训练和餐食删除为软删除，并通过同步结果传递。
- 账号登录后，前端重新拉取快照并按本地 pending 项补传。

详细接口见 [api.md](api.md)。

## 8. API 主要资源

根路径为 `/api/v1`。

- `/auth/*`：设备账号、注册、登录、刷新、登出和删号。
- `/profile`：档案读取与更新。
- `/sessions`：训练记录、新建、反馈和删除。
- `/meals`：餐食记录、缩略图和删除。
- `/plans`：计划读取、创建、调整和接受调整。
- `/reports/weekly`：周度报告。
- `/analyses`：动作分析记录。
- `/sync`：增量同步。
- `/settings/privacy`：隐私设置。
- `/export`：异步 JSON/CSV 导出。
- `/data/wipe`：清除数据并保留账号会话。
- `/health`：健康检查。
- `/api/llm/*`：模型代理，与 `/api/v1/*` 是两套入口。

创建训练、餐食、计划等资源时可携带幂等键，避免离线补传产生重复记录。训练和餐食列表支持分页。

## 9. 数据库主要实体

SQLite 核心表包括：

- `users`
- `profiles`
- `plans`
- `plan_items`
- `plan_adjustments`
- `training_sessions`
- `meal_records`
- `meal_items`
- `privacy_settings`
- `sync_state`
- `idempotency_keys`
- `export_jobs`
- `refresh_tokens`
- `confirm_tokens`
- `audit_events`
- `motion_analyses`
- `adjustment_resolutions`

外键、唯一约束和删除标记共同保证账号隔离、幂等和软删除语义。

## 10. PWA 与 Android

PWA 清单和 Service Worker 位于 `apps/web/public`。

- 页面导航使用网络优先策略。
- 静态资源使用缓存优先策略。
- `/api/*` 和视频 Range 请求不被运行时缓存拦截。
- 离线时仍可打开已缓存页面并运行端侧分析。

Android 由 Capacitor 加载线上站点：

- 网页、规则、文案和布局更新可通过页面发布生效，无需重装。
- 通知通道、权限、插件或原生壳变更需要重新构建 APK。
- 补剂提醒使用 Android 系统本地通知，应用被杀后仍可触发。
- App 启动时比对线上 `version.json` 和本机版本，发现新版后提示更新。

## 11. 模型与代理

`apps/web/vite.config.ts` 在开发环境提供 `/api/llm/*` 同源代理，生产环境由 `apps/api/llm.js` 承载。

代理约束：

- 模型密钥只存在于环境变量或用户本机配置，不进入前端 bundle。
- 浏览器只能看到默认模型是否可用及模型名称。
- 自定义代理需要显式配置并受频率和安全限制。
- 动作识别和姿态推理不经过 LLM代理。
- 食物识别照片只按功能所需上传，并遵守同意和留存策略。

## 12. 构建与质量门

根目录统一脚本：

```bash
npm run dev
npm run typecheck
npm run selfcheck
npm run test:api
npm run eval:replay -- --gate
npm run build
npm run check
```

`npm run check` 按顺序执行：

1. 前端类型检查。
2. 前端领域和存储自检。
3. API 集成测试。
4. 动作评测门禁。
5. 前端生产构建。

动作评测夹具位于 `apps/web/scripts/motion-eval`。真值标注应明确区分人工复核和 provisional 标注，不应被直接宣传为实测准确率。

## 13. 部署边界

阿里云 ESA 当前负责：

- `apps/web/dist` 静态站点。
- SPA 回退。
- `/api/llm/*` 边缘代理。

ESA 不承载持久 SQLite。`/api/v1/*` 应代理到独立运行的 Node 24 主机。

生产部署至少需要：

- 独立随机 `AUTH_SECRET`
- 独立且长期稳定的 `IDENTIFIER_SECRET`
- `COOKIE_SECURE=true`
- 精确 CORS 白名单
- 可信反向代理 IP 配置
- IANA 时区
- 数据库备份和保留期策略

## 14. 已知边界

- 动作分析是端侧单目二维测量，不替代专业评估。
- 真实摄像头计数准确率需要独立真机测试集验证。
- LLM 输出只用于解释、翻译或候选选择，不应绕过规则引擎生成处方。
- 云端食物识别和完整模型接口仍受后端接口、合规模块和配额约束。
- 食物目录中的部分条目和验证来源可能尚未人工核实。
- 本地存储容量有限，照片和原始运动学数据不能无限累积。
- 旧档案和本地存储格式必须通过迁移兼容，不能直接改字段名或业务含义。

## 15. 推荐阅读顺序

1. 根目录 [README.md](../README.md)。
2. 根目录 [CONTEXT.md](../CONTEXT.md)。
3. [web.md](web.md)：前端结构和页面。
4. [api.md](api.md)：接口和同步。
5. [pipelines.md](pipelines.md)：动作、饮食和识别管线。
6. [deploy.md](deploy.md)：发布与环境。
7. [motion-analysis-v2.md](motion-analysis-v2.md)：动作分析引擎 v2 的实现细节。
