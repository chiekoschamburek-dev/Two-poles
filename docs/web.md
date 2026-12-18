# 两仪·TwoPoles 前端与安卓外壳

Vue 3 + TypeScript 单页应用，同时提供 PWA 与 Capacitor Android 外壳。页面数据默认保存在本机浏览器，登录后可通过同源 API 同步；模型请求统一走同源 `/api/llm/*` 代理。

## 技术栈

- Vue 3（组合式 API）、TypeScript、Pinia、Vue Router、Vite
- 端侧能力：MediaPipe Pose Landmarker（动作分析/跟练）、EfficientDet-Lite0（本机食物识别）、IndexedDB、Service Worker
- 安卓：Capacitor 8、系统本地通知、原生闹钟广播
- 样式：CSS 变量设计令牌、scoped 样式、零图表库（SVG/CSS 图表）

## 页面与路由

路由定义在 `src/router/index.ts`，未知地址落到 404；旧 `/dashboard` 重定向到 `/`。

| 路径 | 页面 | 职责 |
|---|---|---|
| `/` | 双极工作台 | 同时展示运动与饮食今日状态、同期对照与协同弹层 |
| `/movement`、`/nutrition` | 单极视图 | 手机端单极页；桌面端仍渲染双极同屏 |
| `/plan` | 训练计划 | 周计划、日历、调整建议、计划版本与模型生成入口 |
| `/execution` | 跟练 | 摄像头跟练或计时语音跟练、计数、RPE 反馈与落库 |
| `/meals` | 饮食记录 | 餐次记录、拍照/选图识别、食物搜索、单位换算、训练日时间线 |
| `/supplements` | 补剂提醒 | 补剂增删改、通知权限与诊断、原生闹钟预约 |
| `/library` | 动作库 | 启用动作搜索/筛选、教学视频外链与平台搜索出口 |
| `/analysis`、`/analysis/:id` | 动作分析 | 视频预检、视角/动作确认、次数/周期与 AI 动作分析（默认开启）、复盘详情 |
| `/report` | 记录报告 | 本周、近四周、本月、长期趋势、体重视图 |
| `/settings` | 设置 | 账号同步、模型接入、隐私、饮食建议、语音、外观、安装 App、数据与错误记录 |
| `/onboarding` | 个人档案 | 首次建档与后续档案编辑 |
| `WelcomeView` | 首次设置 | 未完成引导时的全屏欢迎/建档流程，不是独立路由 |

## 核心模块

### 双极工作台

- 桌面 ≥1024px 左右两栏并排独立滚动；窄屏两张卡片叠放，点击摘要条交换前后。
- 运动极：今日计划、跟练入口、本周时长/负荷、每日负荷、近 28 天强度、最近训练。
- 饮食极：今日餐次、类别覆盖、今日摄入热量区间、最近餐食与照片。
- 底部「合」区：双极环、今日数字、最多两条同期对照提示、协同弹层。
- 同期对照仅并排事实（`services/bridgeRules.ts`），不推断因果。

### 训练计划与跟练

- `services/planRules.ts` 按可用时长、器材、场地与限制门槛筛选动作库，生成周计划预览；`adjustmentRules.ts` 生成时间冲突、反馈与动作分析引起的待确认调整。
- 计划版本不可变：修改或接受调整生成新版本，旧版本进入历史；服务端写入使用 `If-Match`。
- 模型排课先返回最多 3 个会改变排课的问题，用户回答后再生成草稿；草稿可在确认前修改动作、日期、时长、组数、次数等。
- 跟练支持「摄像头跟练」与「计时与语音」两种方式：`usePoseCamera`/`poseEngine` 负责推理，`useRepCounter` 关节角状态机负责计数（迟滞、最短阶段、平滑、遮挡冻结、停滞重置）；`useSpeech` 播报、`useWakeLock` 保持常亮。
- 计数记录同时保留模型识别次数与用户实际/修正次数；RPE 缺失存 `null` 而非 0，完成状态与原因分别记录。

### 饮食与食物识别

- 拍照/选图后可在云端视觉模型与端侧 EfficientDet-Lite0 间选择；云端识别必须用户同意，图片压到 1024px JPEG 后经 `/api/llm/chat` 发送。
- 餐次由客户端按时间窗推断；识别结果一律是候选，经 `validateRecognitionObject` 校验后由用户确认落库。
- 份量与单位只在可判断时给出；可选的「热量粗估」依赖内置参考表与份量，混合菜与未收录项不估算。
- `services/nutritionSummary.ts` 汇总一组餐食的摄入区间：未填份量、未收录或单位不可换算的条目不计入并标记 `incomplete`，只输出区间不输出单点值。
- 照片：缩略图存记录、原图存 IndexedDB；导出不含原图；清除数据会清理孤儿照片。

### 补剂提醒

- `composables/useSupplementReminders.ts` 按平台分流：浏览器端用页面定时器 + Service Worker 通知；原生端把启用的提醒整表交给原生闹钟。
- 安卓端 `SupplementAlarmReceiver` 运行在独立进程，用 `AlarmManager` 的 `AlarmClock`（精确，系统允许时）或 `setAndAllowWhileIdle`（降级）触发通知；每次触发后自动顺延到次日。
- 通知渠道 `supplement-reminders-v2` 为高重要度、锁屏可见（`IMPORTANCE_HIGH`、`VISIBILITY_PUBLIC`），通知带提醒类别与跳转意图；Android 只在渠道首次创建时接受 importance，因此升级渠道需要使用新 ID。
- 补剂页展示逐环诊断（通知权限、横幅通知、电池白名单、最近一次系统交付）并提供「测试后台提醒」、通知设置、电池白名单与重建系统提醒入口。

### 报告与体重

- 报告时间窗：自然周、滚动四周（4×7 天）、自然月、最近 6 个自然月趋势；当前周期只统计到今天。
- 训练负荷 = 时长 × RPE；缺失 RPE 不按 0 计入并明确标注；计划记录覆盖率分母只用真实排了训练的计划日。
- 体重/体成分（`services/bodyMetrics.ts` + `components/reports/BodyReport.vue`）按日期记录，同一天可覆盖，展示趋势与 30 天变化；接入同步。
- 动作分析趋势按引擎/规则版本断线，口径变化不混算。

### 动作分析与动作库

- 动作分析为端侧 2D 单目测量：视频预检（格式/时长/大小、人体可见度、视角、动作候选、步态周期）→ 粗扫找活跃区间 → 精扫 → 视角与动作识别 → 分段测量 → 规则准入 → 六层证据。详细算法见 [pipelines.md](pipelines.md) 与 [motion-analysis-v2.md](motion-analysis-v2.md)。
- 结果页只突出完整重复次数 / 步态周期 / 保持时长、关键画面回看与 AI 动作分析；角度等精确测量值不直接展示，而是连同规则关注项与最多 4 张关键帧截图发给模型，由默认开启的 AI 动作分析生成可读结论（设置页可关闭；提示词要求参考 NSCA、Bosch & Klomp、Hewett 等权威运动科学资料，不做诊断或评分）。不给总分、不下标准判定；逐帧运动学数据按隐私设置仅留本机，结构化结果与 AI 分析文本可同步，截图不落盘。
- 动作库列出启用动作，提供搜索/筛选与第三方教学视频外链（只跳转、不站内播放），无人工筛选视频时给平台搜索出口。

### 两仪助手

- 客户端编排的对话与主动提醒模块（领域受限的客户端 agent harness），详见 [assistant.md](assistant.md)。
- 模型只按固定 JSON 协议输出白名单动作；上下文组装、校验、预览、用户确认后执行与持久化都由本地 harness 完成。
- 修改一律先出预览、用户确认后写入；跨类型批量逐项独立执行、单项失败不中断其余项并逐项反馈。模型走同源 `/api/llm/*`，默认密钥只在服务端，自定义密钥只存本机。
- 发送后的执行过程按真实读取/生成/校验/确认事件逐步展示（实时清单 + 消息内「执行过程」折叠块），状态随对话历史本机保存。

### 设置、数据与可靠性

- 设置分区：账号与同步、模型接入、隐私、饮食建议、语音播报、外观、计划页完成样式、帮助、安装 App、我的数据、清除数据与删除账号。
- 模型接入：`localStorage['twopoles_llm']` 保存 base_url/model/API Key 与来源偏好（`custom`/`default`）；切换来源只改偏好，不清空已填配置；未填全自定义配置时回退内置并给出提示。
- 数据导出：JSON（含缩略图、不含原图与密钥）与 CSV；备份导入支持合并或替换，解析与合并为纯函数 `services/backup.ts`。
- 清除全部数据与删除账号均需二次确认；清除保留登录会话，删除账号会撤销会话并清理服务端数据。
- 可靠性：`services/errorLog.ts` 记录最近 20 条渲染/运行错误供设置页查看与导出；`services/crashFallback.ts` 在挂载失败时用纯 DOM 展示兜底页；`services/swUpdate.ts` 发现新 Service Worker 版本时提示刷新，不打断进行中的任务。
- 首次引导完成标记与档案分开存储；重看引导只清完成标记，不动档案数据。

## 状态与持久化

- 全局状态在 `src/stores/app.ts`；按类别写入 `localStorage` 的 `twopoles.v1.*`，旧 `twopoles_state` 首次启动时迁移。
- 主要 key：`meta`（主题、折叠、引导完成、显示偏好）、`profile`、`sessions`、`meals`、`plans`、`planHistory`、`analyses`、`weighIns`、`supplements`、`privacy`、`speech`、`unitGrams`、`adjustmentResolutions`、同步状态与队列相关 key。
- 数据按账号归属过滤：其他账号的记录本机保留但不上传、不展示，可在设置页显式并入记录类数据（计划按账号隔离）。
- 本地优先写入后进入同步 outbox；`services/sync.ts` 负责首次分页全量拉取、增量拉取、补传、冲突标记与账号数据纪元处理。

## 设计系统

- 令牌集中在 `src/styles/tokens.css`：纸面底色/白卡/发丝线、墨色文本，交互强调色松石，运动身份色陶土、饮食身份色松石；深色主题整组覆盖同名令牌。
- 表面只用两种：纸面卡片（`BaseCard`）与仪表盘（`TwoPoleDial` 的 `tone="ink"`）。圆角 6/8/10/12/16，投影只用于弹层与 Toast。
- 排版：正文系统字族；数字与拉丁小标签用 `--font-num`；中文小标签不做大写转换。
- 动效克制：无常驻循环动画；仅回放边框扫光与休息阶段徽标呼吸两处操作中循环；全量支持 `prefers-reduced-motion` 降级。
- 布局：桌面固定 86px 图标脊 + 58px 顶栏；≤1099px 切换为抽屉导航；≤767px 使用上下文底栏；二级页统一 `PageHeader` 与 `--page-max-width` 容器。
- 无障碍：关键控件带 ARIA、弹窗具备 Esc/焦点陷阱/背景 inert/焦点归还、双极切换使用 tab 语义；`BaseButton` 最小高度 44px；`prefers-reduced-motion` 降级已覆盖。

## PWA 与离线

- `public/manifest.json` 与 `public/sw.js`：页面导航网络优先、静态资源缓存优先；`/api/*`、`/apk/*` 与 Range 请求不拦截。
- 首次访问预缓存入口、样式与主要页面 chunk；运行时缓存有条目上限并按时间淘汰。
- `main.ts` 仅在生产构建注册 Service Worker；开发环境不注册避免缓存污染。
- 图标由 `scripts/generate-icons.mjs` 从 `public/favicon.svg` 生成并入库；端侧模型资源由 `npm run camera:assets` 拉取，不入库。
- 摄像头等能力需 `https` 或 `localhost`。

## 安卓 App（Capacitor）

- `capacitor.config.ts`：`appId=com.twopoles.app`，WebView 直接加载线上站点（`server.url`），因此页面/规则/文案更新发网页即生效；只有原生壳（插件、权限、Manifest、通知渠道）变化才需要重发 APK。
- `webDir` 使用 `dist-lite`：由 `npm run cap:prepare` 从 `dist` 剔除 App 运行时用不到的端侧模型、演示视频与 APK 目录，控制包体。
- 原生能力：
  - `MainActivity` 创建高重要度通知渠道并注册 `SupplementNotificationSettings` 插件。
  - `SupplementNotificationSettings` 提供闹钟预约/取消/状态、通知设置跳转、电池优化豁免、版本读取与应用内 APK 下载安装。
  - `SupplementAlarmReceiver` 独立进程接收闹钟与开机/更新/精确闹钟权限变化广播，直接发出系统通知。
- 权限与机制：
  - `POST_NOTIFICATIONS`（运行时通知权限）、`RECEIVE_BOOT_COMPLETED`（重启恢复）、`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`（引导电池白名单）。
  - `SCHEDULE_EXACT_ALARM` 与 `USE_EXACT_ALARM`：精确闹钟用于每日提醒不漂移；不可用时自动降级为非精确闹钟并在界面提示可能延后。
  - 补剂页逐环诊断对应「权限 → 渠道横幅 → 电池白名单」；国产 ROM 还需用户自行开启自启动/后台运行等相关开关，属于系统层设置。
- 应用内更新：
  - 构建时 `scripts/write-apk-version.mjs` 从 `build.gradle` 与 `public/apk/*.apk` 生成 `dist/apk/version.json`（versionCode/versionName/size/sha256/url）。
  - App 启动时比较线上清单与本机 `PackageManager` 版本，有新版本给出提示并在「设置 → 安装 App」展示当前/线上版本；下载由原生 `DownloadManager` 完成，校验大小与 SHA-256 后经 FileProvider 拉起系统安装器，最后由用户确认安装。
- 更新版本时同步修改 `android/app/build.gradle` 的 `versionCode/versionName` 与 `InstallAppDialog.vue` 的 `APK_VERSION`。

### 构建 APK

需要 JDK 21、Android SDK（platform-tools、目标 platform/build-tools）与可用的 Gradle（wrapper 指定版本不可用时可使用本机兼容版本）。顺序不能颠倒：

```bash
cd apps/web
npm run build && npm run cap:prepare   # 构建前端并生成 dist-lite
npx cap sync android                   # 把 dist-lite 与 Capacitor 插件同步进 android 工程
cd android && ./gradlew assembleDebug --no-daemon
# 产物：app/build/outputs/apk/debug/app-debug.apk
# 复制为 public/apk/twopoles-debug.apk 后，重新 npm run build 生成版本清单
```

`local.properties` 的 `sdk.dir` 需使用合法路径转义；`cap sync` 只增不删，剔除资源后若旧文件残留需手动清理 `android/app/src/main/assets/public`。

## 开发约定

- 页面组件在 `src/views/`，路由集中在 `src/router/index.ts`；二级页统一使用 `PageHeader`。
- 新增组件放对应目录，使用 `<script setup lang="ts">`，类型来自 `@/types/domain`，样式 scoped 并优先用令牌。
- ID 生成使用 `utils/id.ts` 的 `newId()` 以兼容非安全上下文。
- 非安全上下文中无法使用 `crypto.randomUUID` 与摄像头；开发时需通过 localhost/HTTPS 访问。
- 校验入口：`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run selfcheck`、根目录 `npm run test:api`、`npm run test:sync`、`npm run eval:replay -- --gate`、`npm run build`；根目录 `npm run check` 串联全部门禁。
