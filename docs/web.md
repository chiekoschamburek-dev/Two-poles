# 两仪·TwoPoles - 前端UI

现代化的个性化运动与饮食协同助手前端界面

## ⚠️ 当前实现状态（请先读这一节）

本项目是**演示前端原型**，不是可用产品。实际状态如下：

| 范围 | 状态 |
|------|------|
| 页面视图 | **双极工作台 + 12 个下钻页都有实际界面**（`/` 今日两仪、`/movement`、`/nutrition`、`/plan`、`/execution`、`/meals`、`/supplements`、`/library`、`/analysis`、`/analysis/:id`、`/report`、`/settings`、`/onboarding`；旧 `/dashboard` 重定向到 `/`，未知地址落到 404）。首屏左运动、右饮食，底部同期对照；手机端叠卡切换。计数已与识别联动、计划版本与调整确认在本机先行落地；账号与同步可选，未配置后端时保持纯本机，模型请求经同源代理转发 |
| 数据 | 档案、主题与显示偏好、训练记录（含 RPE 反馈）、餐食记录、**计划版本与历史**、**本机"1 单位=几克"换算口径**、隐私偏好按类别存在 `twopoles.v1.*`；登录后可同步到 `apps/api` 的 SQLite。开启照片保存时，餐食记录带一张 256px JPEG 缩略图，原图另存本机 IndexedDB。可从设置页导出 JSON/CSV（JSON 含缩略图、不含原图，CSV 不含图片）或一键清除 |
| 训练反馈 | ✅ 跟练结束可填 RPE（**0–10**，或留空=未记录）、不适、部分完成原因与备注，写回该条 session 并持久化 |
| 建档 | ✅ 四步表单写入 `store.updateProfile()`，含场地多选；12–17 岁与勾选孕期/伤病限制者只保留记录与手工录入，不生成自动推荐 |
| `npm run dev` / `npm run build` / `npm run typecheck` / `npm run selfcheck` | ✅ 全部通过（selfcheck 为 **1010 项**纯逻辑断言，覆盖条件过滤、负荷缺失口径、类别推断、餐次时间窗、识别结果校验、计划先问再生成与次数解析、计数状态机、计划版本与切换确认、常吃归并、目录搜索、单位↔克数换算与落盘，**第 12 节双极同期对照**，**第 22 节同步 outbox 合并**，**第 51 节运动学 SG 求导/固定侧别/指标**，**第 52 节补剂通知文案**，**第 53 节已处理调整建议的跨设备 key**，以及**第 55 节动作库视频清单**）。构建要起 esbuild 子进程，受限沙箱下会 `spawn EPERM`，只在本机正常环境跑 | |
| 动作分析 · 运动学 | ✅ 端侧分析在关注项/测量值之外新增膝/髋/躯干的角速度（°/s）与角加速度（°/s²）、髋部归一化竖直速度/加速度（躯干长/秒），以及组内起身峰值角速度对比。Savitzky–Golay 局部二次拟合求导，缺失/遮挡帧断线不补 0；力量动作的峰值只统计识别到的完整重复区间。聚合指标进分析记录并同步；逐帧曲线只在开启「保存动作数据」时存本机 IndexedDB。线速度不是 m/s，不声称对地速度 |
| 摄像头 | **真联动 + 未实测**：实时摄像头分支由 MediaPipe 关键点角度驱动 `useRepCounter` 状态机计数（迟滞区间、最短阶段时长、3 帧平滑、遮挡冻结、停滞重置、抖动不计入），支持机位校准与手工修正，模型计数与修正值分别保留。**未在任何真机上验证过计数准确率**，90% 误差指标待隔离测试集实测；权限被拒、无设备或非安全上下文时自动退回"演示回放"，界面明确标注计数来源。取帧用 `requestVideoFrameCallback` 的真实帧时间戳，推理默认在经典 worker 内跑 **GPU delegate**（构建后实测生效），两者任一不可用则自动回落主线程 / CPU，状态文案如实显示实际后端 |
| 记录入口（调研 P1-6） | ✅ 从「记录饮食」选择拍照或上传图片。AI 识别使用设置页或服务端配置的图片模型，发送前需确认。服务不可用时，可重新检查、选择本机识别或手动补录。识别后按拍摄时间判定餐次，确认候选后保存。已保存记录支持查看、编辑、删除、食物搜索和单位换算。 |
| 内容库 | 动作库 `services/exercises.ts` 29 条（含 1 条停用）带器材/场地/时长/强度/限制门槛与来源标注；食物目录 `services/foodComposition.ts` 56 条 + 22 种混合菜，全部 `verified: false` |
| 动作库页 | ✅ 页面在 `/library`，**入口挂在跟练开始页下方的空白处**（不占导航位）：显示 28 个动作的覆盖率、今天待练动作各自第一条教学视频，以及「打开动作库」。清单在 `services/exerciseVideos.ts`，key 必须是动作 id，BV 号/YouTube id 格式、重复挂载、停用动作挂视频都由 `videoCatalogProblems()` 与 selfcheck 兜住；没挑过视频的动作给平台搜索出口并标「未筛选」。**不站内播放**（引用策略与商店审核），**不给姿势结论**，清单里没填 `reviewedAt` 的条目界面标「未核对」 |
| 摄像头资产 | 需先执行 `cd apps/web && npm run camera:assets`（拉取 5.5 MB 模型 + 27 MB wasm，已被 .gitignore 排除）；且页面必须走 **https 或 localhost**（`vite --host` 的局域网 http 地址无法调用摄像头） |
| 主题与显示 | ✅ 浅色 / 深色 / 跟随系统；计划完成态可选高亮或删除线。偏好存本机 `twopoles.v1.meta`，不进同步 |
| 后端 | `apps/api` 提供可选账号与同步（Node 24 + 内置 SQLite，`/api/v1`，见 [api.md](api.md)）；未配置 `VITE_API_BASE_URL` 时仍是纯本机。模型继续走同源 `/api/llm/*`：本地 Vite 中间件，线上阿里云 ESA 单入口 `apps/api/llm.js`；默认模型密钥只在函数变量里，浏览器只拿到 `{available, model}`，自定义密钥只存本机。部署见 [deploy.md](deploy.md) |

下方"核心功能"章节描述的是**设计目标**，剩余未实现项已逐项标注。**后续怎么做（拍照识别热量的取舍、后端与前端如何对接、里程碑顺序）见 [project-overview.md](project-overview.md) 与 [pipelines.md](pipelines.md)。**

## 🎨 设计特性

- **纸面 + 双极身份色**（UI 3.0 + 第十九轮）：底 `#f2f1ec` 中性纸面 + 白卡 + 1px 发丝线，圆角收到 6–16px；交互强调色仍是松石 `#0f766e`，两极身份色改为运动陶土 `#a34d28` 与饮食松石 `#0f766e`。左栏底色/顶线/数据条用陶土，右栏用松石，文本用各自 `*-strong`；状态一律**形状 + 文字双编码**（实心＝完整 / 半填＝部分 / 空心＝未记录），不靠颜色单独传达
- **数字是第一主角**：数字单独一套 `--font-num`（Bahnschrift → DIN 骨架），44–64px 等宽字；小标签统一 `.micro`（10px + `.17em` 大写）。指标从"四张等宽卡"改成一条 `StatStrip` 指标条，数字竖着能比
- **克制的表面**：全站只有两种表面——纸面（`BaseCard` 的 `default` / `flush`）与仪表面（`TwoPoleDial` 的 `tone="ink"`，只给首页的双极环；`BaseCard` 已不再提供 ink 变体）。`body` 一层颗粒纹理（opacity .018，深色 .05）；悬停只交换边框色，不做位移、不做图标旋转
- **克制的动效**（按调研 P0-3 收敛）：无常驻循环动画、无入场错位延时；动效只在一次性入场与操作之后出现。仅两处循环且都在"操作进行中"才存在——演示回放边框扫光、休息阶段徽标呼吸。`prefers-reduced-motion` 全量降级（实测：概览等 6 页常驻无限动画 0，跟练页 1）
- **双极布局**: ≥1024px 左右两栏并排、各自滚动；<1024px 两张卡片上下叠放，下面那张只露出 88px 摘要条，点击交换位置。两栏之间由 `services/bridgeRules.ts` 给出"今日 + 本周"的同期对照，只并排事实、不推断因果。断点已在 1440 / 1024 / 768 / 390 四个宽度截图核对，但仍未在真实设备上逐一验证
- **主题与显示**: ✅ 浅色 / 深色 / 跟随系统；计划完成态可选高亮或删除线。模式分类已下线，旧的切换历史 key 由存储迁移清理，不再有大众/运动员两套取数分支
- **无障碍**: ⚠️ 布局与关键控件带 ARIA（抽屉 `aria-expanded`、演示播报 `aria-live`；双极视图切换用 `role=tablist` + 方向键，手机端后卡 `inert` / `aria-hidden`，交换后焦点移到新前卡并 `aria-live` 播报）。AI 排课、补剂、安装弹窗补了 Esc、Tab 焦点陷阱、背景 `inert` 与关闭后焦点归还，但"完整键盘导航"仍未整体核对
- **跟练计数**: 实时摄像头分支由端侧关键点状态机驱动计数（含机位校准、遮挡冻结与手工修正）；另有预设时间线的"演示回放"供无设备时讲解，界面标注当前计数来源

## 🚀 快速开始

### 安装依赖

```bash
cd apps/web
npm install
```

### 开发模式

```bash
npm run dev
```

访问 http://localhost:5173

### 构建生产版本

```bash
npm run build
```

### 类型检查

```bash
npm run typecheck
```

### 部署到阿里云 ESA（函数和 Pages）

模型默认密钥、`/api/llm/*` 的单入口边缘函数 `apps/api/llm.js` 与函数变量配置，见 [deploy.md](deploy.md)。

### PWA（安装到手机主屏）

- `public/manifest.json` + `public/sw.js`：手机浏览器打开站点后「添加到主屏幕/安装」，独立窗口运行；`sw.js` 做运行时缓存（页面导航网络优先、静态资源缓存优先），离线可打开看过的页面并跑端侧动作分析。`/api/*` 与视频拖动的 Range 请求不拦截。
- `main.ts` 在生产环境注册 SW；dev 不注册（缓存会污染 Vite 的无哈希模块）。
- 图标由 `public/favicon.svg` 栅格化生成（含 maskable 与 apple-touch-icon），换品牌资源后跑 `npm run icons:generate`，产物入库、部署不依赖该脚本。
- 独立模式下 iOS 状态栏/Home 指示条由 `--safe-top` / `--safe-bottom`（tokens.css）在 TopBar / MobileNav / AppShell 让位。

### 安卓 App（Capacitor）

- `capacitor.config.ts`：WebView 直接加载线上站点（`server.url`），网页更新 App 零发版；原生能力目前是补剂提醒的**系统本地通知**（App 被杀也由系统闹钟弹出，代码分流见 `useSupplementReminders.ts` 的 `isNative` 分支，浏览器路径不变）。
- 安卓 1.0.4 起，补剂提醒使用 **`supplement-reminders-v2`** 通道（`IMPORTANCE_HIGH`），并把旧版同名通道删掉：Android 只在通道首次创建时接受 importance，旧通道一旦被降级过，复用同一 ID 传多少次 HIGH 都不会有横幅，只能换新 ID 重建。
- 横幅补丁按**通道前缀** `supplement-reminders` 判定，不能写死完整 ID：通道从 `-v1` 换到 `-v2` 时若补丁仍比较等于号，重复提醒会退回 `setOnlyAlertOnce(true)`，表现就是「一次性测试能弹、每日提醒从不弹」——1.0.3 踩过这个坑，1.0.4 修正为 `startsWith`。
- `isExactMandatory` 已移除，没有「闹钟和提醒」权限时退化为粗略提醒，而不是整单被系统拒绝。
- 补剂页有逐环自检：通知权限 / 横幅通知（通道重要性）/ 后台不受限（电池优化白名单）。任一项不通过都不会出现横幅，界面直接点名是哪一环，并给出「通知设置」「允许后台运行」入口。
- 测试提醒改为 12 秒后送达，页面上倒计时，避免用户在 App 内空等；必须按 Home 键回桌面或锁屏才能看到横幅。
- 出新 APK 的固定顺序（本机已配好 JDK 21 + SDK，见 `D:\android-tools` 与 `~/.gradle/init.gradle` 镜像）：
  ```bash
  npm run build && npm run cap:prepare   # 构建并生成精简 dist-lite（剔除 App 用不到的端侧模型/演示视频）
  npx cap sync android                   # 把 dist-lite 与插件同步进 android 工程
  cd android && JAVA_HOME='D:\android-tools\jdk-21.0.13+9' ANDROID_HOME='D:\android-tools\sdk' ./gradlew.bat assembleDebug --no-daemon
  # 核验签名后，将 app/build/outputs/apk/debug/app-debug.apk 复制到 ../public/apk/twopoles-debug.apk
  ```
- 下载直链：`/apk/twopoles-debug.apk`。网站构建从 `public/apk/` 复制安装包，由 ESA Pages 静态分发；打 APK 时 `cap:prepare` 会排除该目录。每次更新 APK 时同步修改 `InstallAppDialog.vue` 的 `APK_VERSION`，并随网站一起发布新版签名包。纯网页更新沿用现有 APK。
- **更新边界**：App 的 WebView 加载 `server.url` 指向的线上站点，所以页面、规则、文案、布局这类改动**发版网页即生效，不用重装**。只有原生壳（通知通道、权限、插件、Manifest）变了才必须换包——这是 Android 的硬约束，侧载应用也无法静默自安装。
- **应用内更新**：构建时 `scripts/write-apk-version.mjs` 从 `build.gradle` 与 `public/apk/*.apk` 生成 `public/apk/version.json`（versionCode/versionName/size/sha256）。App 启动时把线上清单与本机 `PackageManager` 版本比对，发现新版就弹一条 Toast，并在「设置 → 安装 App」里显示「当前 / 线上」两个版本与「更新到 x.y.z」。点更新由原生 `installApk` 用 `DownloadManager` 下载到 `getExternalFilesDir(DOWNLOADS)`，完成后经 FileProvider 拉起系统安装器；用户只需点一次系统「安装」，数据与登录态都保留。
- 拿不到 `PackageManager` 版本（旧版 APK 没有 `appVersion` 方法）时，更新提示自动降级为不显示，不会误报「已是最新」。

## 📁 项目结构

本仓库是 `apps/web`（前端 + 安卓壳）+ `apps/api`（Node 服务）的双包结构，部署与脚本入口见根 `README.md`。下面只展开 `apps/web/`。


```
apps/web/
├── public/
│   ├── favicon.svg          # 品牌标记（圆角 Navy 底板版）
│   ├── manifest.json        # PWA 清单（icons 由 favicon.svg 栅格化）
│   ├── sw.js                # PWA Service Worker：通知回跳 + 运行时缓存
│   ├── pwa-*.png            # PWA 图标（npm run icons:generate 生成，入库）
│   ├── apple-touch-icon.png # iOS 主屏图标（同上生成）
│   └── mediapipe/           # wasm + pose_landmarker_lite.task（npm run camera:assets 生成，不入库）
├── scripts/
│   ├── fetch-camera-assets.mjs  # 拉取端侧推理资产
│   └── generate-icons.mjs       # 从 favicon.svg 生成 PWA 图标
├── src/
│   ├── components/
│   │   ├── common/          # BaseButton / BaseCard / StatusBadge / InsightCard / ToastRegion
│   │   │                    # + TwoPoleDial（双极环）/ StatStrip（指标条）/ ShapeState（三态形状）
│   │   │                    # + PageHeader（二级页统一页头）/ SegmentedControl（分段切换条）
│   │   ├── poles/           # PoleShell / PoleTabs / PoleMark / MovementPole / NutritionPole
│   │   │                    # + BridgeBand（底部同期对照）/ BridgeDialog（完整协同弹层）
│   │   ├── meals/           # FoodCaptureDialog（拍照/同意/识别结果/轻量修改）+ MealForm（保存后的可选编辑）
│   │   ├── wellness/        # DailyWellnessCard（每日养生内容）/ WellnessDock（进站弹窗 + 导航小卡 + 贴边浮卡）
│   │   ├── layout/          # AppShell / TopBar（58px 纸面页头，含主题与菜单）/ SidebarNav（86px 图标脊）/ MobileNav
│   │   └── assistant/       # AssistantHost（两仪助手：对话、修改预览、主动提醒气泡、手机 FAB）
│   ├── composables/         # usePoseCamera.ts + poseEngine.ts + poseInference.worker.ts（端侧姿态识别：worker/GPU 推理、骨架、可见度、关节角）· useRepCounter.ts（计数状态机）· useWellnessDock.ts（每日养生弹窗/小卡状态与当天去重）· useAssistantProactive.ts（主动提醒调度、去重、可选润色）
│   ├── views/               # TwoPolesView（首屏双极）+ Onboarding / Plan / Execution / Meals / Report / Settings
│   ├── stores/              # app.ts（mode、profile、sessions、meals、privacy、toast）
│   ├── services/            # bridgeRules（运动×饮食同期对照）、foodRecognition（云端/本机可替换识别）、mealRules（结构规则与餐次时间窗）、foodComposition（目录/估算）、llm（计划模型与代理）、assistant（对话/快照/修改预览）、assistantProactive（主动提醒规则）、planRules、weekRules、loadRules 等
│   ├── types/               # domain.ts
│   ├── utils/               # id.ts（非安全上下文 ID 兜底）、time.ts（日期/问候/日历偏移）
│   ├── styles/              # tokens.css（UI 3.0 令牌）/ globals.css（.micro .num .hairline）/ animations.css / gradients.css（只剩回放扫光）
│   ├── router/              # index.ts（13 条路由 + 旧 /dashboard 重定向 + 404 兜底）
│   ├── App.vue
│   └── main.ts
├── android/               # Capacitor 原生工程（cap sync 依赖与 web 同根）
├── eval/                  # 真值标注工具页（人工点关节取参考角）
├── index.html
├── package.json
├── vite.config.ts
└── tsconfig.json
```

> 品牌标记在仓库根 `assets/brand/`（浅底/深底 SVG）；改版截图在 `testdata/redesign-shots/`（不入库）。`components/journey|training|meals|reports/` 仍不存在——那是早期交付文档设想的规划结构，未落地。

## 🎯 核心功能

以下逐项标注真实状态。✅ 已实现 · ⚠️ 部分实现 · ❌ 未实现（仅设计目标）

### 0. 双极工作台（首屏）
- ✅ 桌面左栏运动、右栏饮食，两栏各有「今日 / 本周 / 记录」三个视图，独立滚动
- ✅ 手机端两张卡片叠放，下面一张露出摘要条；点摘要条或「切换」交换位置，前卡有焦点环与 `aria-live`
- ✅ 运动栏：今日计划、开始跟练、本周完成/时长/负荷、每日负荷柱、近 28 天强度分布、最近训练记录、未建档引导
- ✅ 饮食栏：今日三餐、记录饮食/手动补录、类别覆盖、完整/部分/加餐统计、本周记录分布与类别出现次数、最近餐食与照片
- ✅ 两仪联动：今日训练与餐食缺失、只有一极、两边都记、本周训练日与无训练日类别覆盖差、不适安全提示；一律"同期出现，不代表因果"
- ✅ 底部「合」区：双极环（本周有记录天数占比）、今日数字、最多两条联动提示、「展开协同」完整弹层
- ✅ 跨栏脚注：「去看看」在桌面高亮另一栏、手机交换卡片；两栏身份条的「协同」直接打开弹层
- ✅ 导航分组：左侧图标脊是「运动 → 计划 / 跟练」「饮食 → 记录」两级；「两仪」「周报」在一级；当前分组点亮，计划 / 跟练 / 记录的激条分别用运动陶土、饮食松石；手机抽屉同一套分组
- ✅ 运动深页：计划页 / 跟练页与计划草稿弹窗里的强调色统一用运动陶土（日历今天与选中、重算/模型按钮、阶段负荷条、进度、计数、RPE、校准、骨架与实时骨架线）；语义 success / caution / danger 不变
- ✅ 每日养生：每次整页进入时以弹窗出现；X 只关这一次，「今日不再出现」按本机日期记住；关闭后落到导航脊下方的「养生」小卡片，点开为贴着导航浮在主页上的小卡（无遮罩）；手机端小卡在抽屉底部，点开时先收起抽屉；清除数据会重置该日期标记

### 1. 主题与显示偏好
- ✅ 主题三档：浅色 / 深色 / 跟随系统；选“跟随系统”时监听 `prefers-color-scheme`，系统切换会即时生效
- ✅ 计划完成态：高亮或删除线，只影响计划页的已完成项
- ✅ 语音播报开关与音色存本机；Web Speech 不可用时只提示，不影响计数与记录
- ✅ 模式分类已下线：旧的 `twopoles.v1.modeLog` 与计划里的 `mode` 列由迁移清理，不再参与取数或文案分支

### 2. 训练计划
- ✅ 可视化日历：按真实年月生成（星期一为首列，2026-10-01 正确落在"四"列）、今天高亮、上一月/下一月可翻页、休息日与训练日区分
- ✅ 选中日期驱动右侧详情；过去日期显示"已过去"，休息日显示"未安排"而非"没有活动"
- ⚠️ 计划版本管理：可"新建计划"递增版本号并提示草稿，但没有版本对比与回滚
- ✅ 锁定训练项：坐站训练标记 `locked`，替换动作会跳过锁定项
- ✅ 替代动作建议：站姿弯举可替换为弹力带弯举 / 水瓶弯举，附理由
- ✅ "四周周期" tab 有独立的周期阶段视图（负荷条为演示数据）
- ✅ 调整预览与确认：可查看"周六→周日搬移"的预览并接受/保持原计划（单次演示，不写入持久化计划）
- ✅ 页面底部统一入口：计划内容之后是「用模型规划 / 手工录入」，不再把按钮压在页头；展开手工录入时自动滚到表单
- ✅ 界面不展示内部规则版本号：计划 reason 只保留一句人话，`plan-rules-v4`、`diet-rules-v2` 等代号留在数据层；旧计划展示时自动剥离
- ✅ **模型先问再生成**：建档完成或点击计划页底部「用模型规划」后，模型先返回最多 3 个会改变排课的问题（必须包含每周训练次数），用户回答后再把档案 + 回答一起交给模型生成计划。提示词明确要求：回答 N 次就排 N 个训练日（最多 6、至少留 1 天休息）；没有回答时大众模式默认 4–5 天、运动员模式 5–6 天，**不要默认只排三天**。若模型排少/排多，草稿上会显示次数不匹配的警告。
- ✅ **录用前可修改**：草稿默认只读，带「修改计划」按钮；展开后可直接改动作名、类型、时长、组数、次数，增删动作项，或从本周剩余日期里补训练日。确认录入的是修改后的本地草稿，空行/空日不会写入。

### 3. 摄像头跟练
- ✅ **实时摄像头（半真）**: "实时摄像头"chip 走 MediaPipe 端侧推理，把真实骨架、关键点可见度与膝/髋/肘角度叠在画面上；权限被拒或无设备时自动退回"演示回放"
- ✅ **识别与计数已联动**: 实时模式下计数由 `useRepCounter` 的关节角状态机驱动（迟滞区间、最短阶段时长、3 帧平滑、遮挡冻结、停滞重置、抖动不计入），并支持机位校准；界面明确标注当前计数来源
- ✅ **演示模式**: `requestAnimationFrame` 增量回放预设计数事件
- ✅ 两个动作都有入口（页内 chip 与 `?exercise=` 查询参数）：坐站 2×8、弯举 2×10
- ✅ 组数会推进，组间 6 秒休息倒计时，进度条按 组数 + 本组次数 计算
- ✅ **暂停与后台安全**: 累计时间增量而非墙钟，单帧增量钳制在 250ms，恢复或切回标签页不会跳计数
- ✅ 跳过本组、结束并记录、手动修正（计入 `manualCorrections`）均可用
- ✅ 结果经 `summarizeSession()` 写入 `store.sessions` 并持久化；汇总卡显示组数/次数/平均置信度/修正次数/完成状态
- ✅ 计数与 reps 小格经 320ms 补间滚动出现（`prefers-reduced-motion` 下直接落位）
- ✅ 实时置信度指示器（初始值为 0，进入页面会先显示"识别较差"）
- ⚠️ 骨架图是按阶段位移的 SVG 示意（叠加 shimmer 光带），不是真实关键点渲染
- ❌ 手动记录降级表单（"放弃本次记录"直接返回概览，不产生记录）
- ✅ 隐私优先的本地处理说明文案

### 4. 饮食记录
- ✅ **拍照即记录**：饮食页只有一个主入口「记录饮食」，点击后直接拍照或选图；不再进入四个餐次卡，也不再要求先选早餐/午餐/晚餐/加餐。识别结果页默认只做展示，主操作是「保存记录」，想改再展开轻量编辑器。
- ✅ **餐次按拍摄时间自动判断**：`mealRules.MEAL_TIME_WINDOWS` 集中配置阈值（05:00–10:29 早餐 / 10:30–14:59 午餐 / 15:00–21:00 晚餐 / 其余加餐），结果页和已保存记录都提供轻量修改入口，不依赖模型猜餐次。
- ✅ **可替换识别层**：`services/foodRecognition.ts` 统一输入输出。AI 识别通过 `/api/llm/chat` 调用支持 `image_url` 的默认模型或用户配置的接口。选中本机识别时使用 EfficientDet-Lite0（CPU，覆盖 COCO 的 9 种食物）。AI 服务只接收压缩图，原图是否保存在本机由照片开关决定。
- ✅ **发送前同意**：检测到模型可用时，拍照/选图按钮在勾选"照片会发送到识别服务"前不可用；弹窗里同时提供「仅本机识别」和「手动补录」。旧版"照片不上传"文案已从 Dashboard / 表单 / README 移除。
- ✅ **每条记录显示食物照片、点开看原图**：结果页默认开启「在记录里显示这张照片」，保存时生成 256px JPEG 缩略图（正常几 KB，超过 120k 字符则放弃存图），并把原图存进本机 IndexedDB。记录卡片左侧显示可点击的照片和食物明细；点击后在弹层里加载原图（原图缺失时明确回退为缩略图）。原图不进入 JSON/CSV 导出；可在结果页或设置里关闭保存，关闭后新记录只保留识别结果，已有照片不自动删除。旧记录没有保存过原图，只能看到缩略图。
- ✅ **处理中可取消、超时有兜底**：大图先显示「正在读取并压缩照片」再解码；图片读取 20 秒、模型请求 2 分钟超时（代理上游留 2 分 30 秒余量）。读取/识别中都能点「取消识别」，取消或关闭会中止请求，代理也会中止上游；超时/失败进入错误态，可重试、换本机或手动补录。
- ✅ **严格校验、失败不造假**：模型输出必须含食物名称与 0–1 置信度；类别缺失时只允许按本机目录推断或落"其他"，份量/营养无效就留空。非 JSON、空条目、全部字段缺失、网络/代理失败都进入错误态，不生成记录；低置信度与不确定项明确标注，但不强迫逐项确认。
- ✅ **数据结构兼容**：仍写入原有 `Meal` / `MealItem` / `MealAnalysis`；仅追加可选的 `uncertain`、`modelEnergy`、`Meal.photoThumb` 与 `Meal.photoId`（IndexedDB 原图 key）。旧记录照常显示、编辑、删除，周报与首页统计沿用原口径。
- ✅ 结构规则 `diet-rules-v2`：给出本餐出现的类别，并算"记完这餐后当天仍缺的类别"（期望 8 类；油脂类与"其他"不作要求）。
- ✅ 热量粗估**默认关闭**：开启后本地参考表区间带 `basis` 与来源；识别模型提供的热量区间单独标"模型粗估（未与成分表核对）"，两者都不会伪装成精确值。份量没估、食物不在参考表或混合菜 → 不显示，而不是给 0。
- ✅ 没记录的餐次显示"未记录"，概览与周报同一口径。
- ✅ **食物库与搜索 / 常吃 / 单位↔克数**：仍在保存后的编辑表单里可用；`searchFoods()` 过 56 条内置目录，混合菜另有 22 条；`frequentFoods()` 按目录规范名归并本机历史；单位换算先只影响本行，点"记住"才落本机。
- ✅ **运动员模式的训练日用餐时间线**：保留在饮食页，把当天餐次与训练按时间排在一起。
- ⚠️ 本机识别只覆盖 9 类（苹果、香蕉、橙子、西兰花、胡萝卜、披萨、热狗、甜甜圈、蛋糕）；米饭、鸡蛋、豆腐等中餐大多认不出，**调低 0.35 阈值也不会增加这些类别**。模型识别覆盖取决于所选模型，且模型必须支持图片输入。模型判不出份量时显示"份量未估"，不猜克数。

### 5. 数据完整性
- ✅ `Meal` / `MealItem` / `MealAnalysis` / `WeeklyReport` / `PrivacySettings` / `SessionFeedback` / `TrainingSession` / `PlanItem` / `AlternativeExercise` 都由真实数据流消费；只剩 `CameraSession`、`PoseFrame`、`PlanAdjustment`、`PlanChange` 停留在定义层
- ✅ 跟练结果在未记录 RPE 时存 `null`（不是 0），部分/全部完成用 `completionStatus` 区分；反馈里可写明未完成原因（`completionReason`）与备注
- ✅ 负荷只在 RPE 有记录的日子计算；缺 RPE 的日子在周报里画成斜纹"未记录"
- ✅ 计划页休息日、餐食"未记录"、周报数据质量说明三处都区分"未记录"与"没有发生"

### 6. 建档（Onboarding）
- ✅ 首次使用四步：身体数据 → 运动目标（含专项）→ 习惯条件 → 确认开始；`/onboarding` 是一页式档案编辑，与引导共用同一份选项与校验
- ✅ 写入 `store.updateProfile()`，档案含 id，跟练记录的 `userId` 会指向它；再次进入为编辑模式并回填
- ✅ 重看引导：完成标记 `onboardingCompleted` 与档案分开存，完成后引导不再自动出现；入口在「设置 → 帮助 → 重新查看新手指引」（原来藏在档案页底的"调试用"按钮已移除）。重看只清完成标记、不动档案，引导页顶部有「返回应用」直接退出并恢复标记，不会卡在引导里；首次使用（档案为空）不显示该退出按钮
- ✅ 校验：年龄 12–100、身高 80–260 cm、体重 20–400 kg、周期开始不晚于结束；错误用 `role="alert"` 就地提示
- ✅ 专项可多选：大众项目（力量训练/跑步/骑行/游泳/球类…）与田径项目同一份候选项，没有的可以自己填；`profile.disciplines` 是数组，旧档案的单选 `discipline` 由 `disciplinesOf()` 自动迁入，服务端同步存 `disciplines_json`
- ✅ 可用时长：预设 10/15/20/30/45/60/90/120 分钟，档位不合适就填自定义分钟数（5–300）；预算仍取所选最大值
- ✅ 未建档不拦截：概览顶部一条软引导横幅，其余演示内容照常可见
- ⚠️ 只有可用时长、器材、场地、需要避开真正参与动作过滤（`planRules.buildDayPlan`）；主要目标、运动经验与专项目前只进文案与提示词，不影响排课

### 7. 周报（Report）
- ✅ 按周（周一起算）聚合本机记录：计划场次 / 有记录场次 / 总时长 / 负荷合计 / 餐食记录数，可翻上一周与下一周
- ✅ **计划日只有一份定义**：计划条目里排了训练的日期（`plannedDatesOf()`），服务端 `/reports/weekly` 同样取 `plan_items`。不按档案规则推算，所以联网看服务端结果、离线看本地结果是同一个数；没有计划时覆盖率留空而不是编一个分母
- ✅ **计划记录覆盖率可以复算**：`recordedPlannedSessions / plannedSessions`，两个字段都随报告返回（服务端与本地一致），不会超过 100%；非计划日的训练由「有记录场次」承载，「另有 N 天不在计划日」等口径保留在报告的 `dataQuality` 数据里（展示卡片已于 2026-12-08 移除，selfcheck 继续断言这些口径）
- ✅ 内联 SVG / 纯 CSS 图表，零图表库依赖：每日负荷条形图（已计算＝实心、缺 RPE＝斜纹、**未记录＝只描边而不画 0**）+ 8 类食物出现次数点阵
- ✅ 训练明细表含时长、次数/组数、RPE、负荷与完成状态；无记录时是空白状态而不是 0

### 8. 设置与数据（Settings）
- ✅ 模式切换、档案摘要与入口；隐私偏好（摄像头开关、是否存原始画面、保留天数、导出格式、是否保存饮食照片）写入 `store.privacy` 并落盘
- ✅ 跟练页会尊重"允许使用摄像头"：关掉后"实时摄像头"chip 置灰并说明原因
- ✅ 导出：JSON（完整结构）或 CSV（含 BOM，表格软件可直接打开），由浏览器本地生成下载
- ✅ 清除全部数据：两步确认（不用 `window.confirm`），清空档案/模式/训练/餐食/偏好，完成后按钮回到禁用态
- 隐私偏好只保留已接线的项：摄像头、热量粗估、饮食照片；不再提供没有实现的“保存视频”和“保留天数”空开关。

### 9. 动作库（Library）
- ✅ **入口在跟练开始页下方**（`/execution` 未开始时的空白处），不占侧栏与底栏的位置：卡片里给出覆盖率、今天待练动作各自的第一条教学视频、「打开动作库」；页面本身仍在 `/library`，可直接访问
- ✅ 28 个启用动作一屏可查，搜索覆盖动作名、类型、要点、器材；类型 chips 可筛，两者叠加时如实显示"找到 N 个动作"
- ✅ 每个动作给剂量（保持秒数 / 次数 / 分钟三种写法不混）与动作要点；停用动作不进库，也不配视频
- ✅ 教学视频是**外链**：B 站为主，`target="_blank" rel="noopener noreferrer"` 新页面打开，条目上同时写平台、原题、时长与是否核对过
- ✅ 清单在 `services/exerciseVideos.ts`（`video-catalog-v2`），`videoCatalogProblems()` 校验：动作 id 是否存在、BV 号 `BV` + 10 位、YouTube id 11 位、重复挂载、停用动作挂视频、`reviewedAt` 格式
- ✅ 没有人工挑过视频的动作不给空面板：一句"还没有挑好的教学视频" + 平台搜索链接，并标「未筛选」——搜索链接不是推荐
- ✅ 覆盖：28 个启用动作各有 1–2 条（共 **44** 条，本次新增 34 条），全部标了核对日期 `reviewedAt`（2026-11-26）。核对方式是 B 站公开接口取**原标题 / 时长 / 分P / UP 主**逐条比对 + 人工判断题目与动作是否对得上，**没有逐条播放验证内容**；因此界面只标"已核对"，不写"推荐 / 正确示范"，变式与局限写在 `variant` / `note` 里（如"跑姿高抬腿"、"侧平板（直腿）"、"原题措辞夸张"）
- ⚠️ 视频下架、标题被 UP 主改、分P 重排都不会自动同步；链接失效没有自动检测，需要人工复核后替换（`reviewedAt` 就是给这件事留的字段）

### 10. 两仪助手（Bot）
- ✅ 非模态悬浮面板：侧栏「助手」/ 手机 FAB / 主动提醒气泡进入，不锁页面滚动，切路由自动收起
- ✅ 对话可勾选「参考我的记录」带结构化快照（档案、设置、最近 7 天摘要、各类记录各一页）；模型按 JSON 协议最多回一个 action，先出预览、点「应用修改」才写入；计划版本变化后预览作废
- ✅ 本地兜底：用户明确说取消（今天/明天/N号/周几）而模型漏了 action 时，本地生成 `cancel_day` 预览；模型声称已改但没有 action 时明确提示尚未写入
- ✅ 主动提醒：本机规则（计划 17:30、饮食 15:00/20:30、补剂 90 分钟）每 60 秒检查，按 finding id 每天去重；有模型时只润色文案，失败保留规则原文
- ✅ 食物图片可从助手附件直接交给「记录饮食」弹窗：同意、候选、确认与落库复用同一流程，聊天只做引导与回执
- ✅ 计划图片可从助手附件直接交给 `readPlanImage` + 计划草稿弹窗（按计划页口径压到 1600px），确认后照常入库
- ✅ 视频可从助手直接交接给分析页：选完先出现附件条，点「去分析」才跳转并自动预检；不在聊天里重复实现分析
- ✅ 模型走同源 `/api/llm/*`，默认密钥只在服务端函数变量；自定义密钥存本机 `twopoles_llm`，导出 JSON 不含密钥
- ⚠️ 服务端 `/assistant/*` 未实现；对话历史不落盘；应用关闭时没有主动检查
- 细节见 [assistant.md](assistant.md)

## 🎨 设计系统（UI 3.0「编辑式仪表盘」）

> 这一节此前写的是 Navy / Teal / Blue 三色与"渐变增强"。那套在第十一轮就废弃了，第十八轮又把纸面、圆角、字体整体换掉。以下为当前值，令牌以 `src/styles/tokens.css` 为准。

### 颜色
- 纸面 `--color-bg: #f2f1ec` · 卡 `--color-card: #ffffff` · 墨 `--color-ink: #11161a`
- 交互强调色 `--color-accent: #0f766e`；两极身份色：运动陶土 `#a34d28`、饮食松石 `#0f766e`，配套 soft / line / strong 与深色提亮值（`--pole-*` / `--brand-pole-*`）
- 发丝线三档 `--hair / --hair-soft / --hair-strong`（rgba(17,22,26,.10 / .06 / .18)）
- 深色主题整组覆盖同名令牌：底 `#14171a`、卡 `#1c2126`、强调 `#3ec9b6`（前景翻深字 `#08201d`）

### 表面与排版
- 表面只有两种：纸面（`BaseCard` 的 `default` / `flush`）与仪表面（`TwoPoleDial` 的 `tone="ink"`）；面板内距走 `--card-pad`，父子组件不再抢 `padding`
- 字体：正文系统字族；数字与拉丁小标签走 `--font-num`（Bahnschrift → DIN 骨架）；中文小标签（`.micro` / `.ph-label` / `.ph-kicker`）不加字距、不做大写转换
- 圆角 6 / 8 / 10 / 12 / 16；投影只留给弹层、Toast 这类真的浮起来的东西
- 布局：`--sidebar-width: 86px` 图标脊 + `--topbar-height: 58px` 纸面页头 + ≤767px 浮动胶囊底栏
- 二级页容器：统一 `max-width: var(--page-max-width)`（`min(1440px, 100%)`）——宽屏先把可用宽度用满（和通栏的「今日两仪」同一骨架），只有超宽屏才收口到 1440，避免两侧两条大黑边；单栏表单页（档案 / 设置）的卡片与表单同样铺满容器，长段落各自限宽（约 780–820px），页头与卡片共用同一条左边线，切左侧菜单时标题与主内容不左右跳
- 二级页页头：一律 `components/common/PageHeader.vue` —— 运动/饮食页是「两仪标记 + 左极/右极身份行 + 标题 + 小标 + 主副标 + 说明 + 右侧操作」，中性页（档案 / 设置 / 报告 / 动作库）退成「小方块 + 栏目名 + 标题」，不新造「中性」字样；工作台（`/`）不参与这套容器
- 互斥二选一优先用 `SegmentedControl`（一个轨道里的分段条），不要并排两个实心色按钮跟主按钮抢焦点

### 动效时序
- Fast (150ms): Hover状态、焦点环
- Base (250ms): 页面切换、模态框
- Slow (400ms): 进度与位移过渡
- Slower (600ms): 覆盖层与条形的宽度过渡（入场已无错位延时）

## 🔧 技术栈

- **Vue 3**: 组合式API
- **TypeScript**: 严格类型检查
- **Vite**: 快速构建工具
- **Vue Router**: 路由管理
- **Pinia**: 状态管理
- **Lucide Icons**: 图标库
- **CSS Variables**: 设计令牌系统

## 📱 响应式断点

- **Mobile**: < 768px - 上下文底栏 3–6 项（运动上下文：运动 / 跟练 / 训练计划 / 分析 / 报告 / 我的；饮食上下文：饮食 / 记录 / 补剂 / 报告 / 我的；首页：运动 / 饮食 / 报告 / 我的，选中项带 `aria-current`）+ 汉堡抽屉（完整导航仍在抽屉里；遮罩可关闭，选中导航项自动收起）；首屏是前后叠放的两极卡片，前后交换而不是纵向堆叠
- **Tablet**: 768–1099px - 图标脊收起为 **244px 抽屉**；汉堡按钮与抽屉**同档出现**（这是第十八轮修掉的旧 bug：此前 768–1099 之间没有任何导航入口）
- **Desktop**: ≥ 1100px - 固定 **86px 图标脊**（文字标签 10px，`title` 给全称；「运动」「饮食」分组标题 + 组内二级入口），内容区多列布局

## ♿ 无障碍现状

已落地：

- ✅ 布局组件带 `aria-label` / `aria-live`（TopBar、AppShell、SidebarNav、MobileNav、ToastRegion）
- ✅ 汉堡按钮有 `aria-expanded`，日历 tab 用 `role=tab` + `aria-selected`；弹窗有 Esc、焦点陷阱与背景 `inert`
- ✅ Execution 的提示语位于 `aria-live="polite"` 区域；控件按钮有 `aria-label`，禁用态用 `disabled`
- ✅ 双极工作台的"记录这一餐 / 完整计划 / 去看看"都是 `RouterLink` 或 `button`，可聚焦可回车；视图切换是 `role=tablist` + 方向键；手机端后卡 `inert` + `aria-hidden`，交换后焦点移到新前卡
- ✅ `globals.css` 有 `:focus-visible` 焦点环；`BaseButton` 最小高度 44px
- ✅ `prefers-reduced-motion` 在 `tokens.css` 与 `animations.css` 中均有降级处理

尚未达成（"完整键盘导航/屏幕阅读器支持"仍需实测核对）：

- ⚠️ 触控目标与对比度未按 WCAG AA 逐项检查（`BaseButton` 之外的自绘按钮存在低于 44px 的，如日历 tab、chip）
- ⚠️ 计数与置信度仍主要靠视觉呈现，`aria-live` 只播报提示文案
- ⚠️ 未在读屏软件与真实设备上验证

## 🔄 摄像头识别现状与剩余工作

### 已接入：端侧姿态识别 → 计数联动

`useRepCounter` 以关节角序列驱动计数（迟滞区间、最短阶段时长、3 帧平滑、遮挡冻结、停滞重置、抖动不计入），支持机位校准；`demoCameraService` 的预设时间线只在演示回放分支上用，界面标明计数来源。

推理管线（本轮改造，`npm run build` 后实测）：

- **取帧**：`video.requestVideoFrameCallback()` 一帧一次回调，喂给 `detectForVideo` 的时间戳用**帧自己的媒体时间**（`metadata.mediaTime`），RVFC 不可用时回落 rAF + `video.currentTime` 去重；重复帧直接跳过，不再靠墙钟猜。
- **推理落点**：优先经典 worker（`composables/poseInference.worker.ts`），每帧 `createImageBitmap(video)` transfer 过去、推理完 `bitmap.close()`；worker 起不来或推理抛错时自动回落主线程 / CPU，不退回演示回放。
- **离线分析的降级路径**：送模型前先把帧缩到 960 宽（模型输入只有 256，1080p 原图白烧解码和显存）；单帧预算常规 8 秒、首帧 12 秒（首帧要建 GL 图、编译 shader）。超时不再等于整段失败——关掉 worker、换主线程 CPU 引擎重跑当前帧，只有 CPU 也失败才报错（`services/analysisRuntime.ts` + `composables/useVideoAnalysis.ts`）。
- **后端**：`delegate: 'GPU'` 绑一块专用 `OffscreenCanvas`（`VisionTaskOptions.canvas`），初始化或推理抛错就重建为 CPU（降级时直接按 CPU 创建，不再重试 GPU；新引擎建好后才释放旧的）。实测 worker 内 GPU 生效（console：`GL version: 3.0 (WebGL 2.0 …)` + `Graph successfully started running`）。实际生效的后端与推理落点如实显示在跟练页状态文案里。
- **绘制仍留主线程**：`DrawingUtils` 要的是 DOM canvas 的 2D 上下文与现有 CSS 镜像（画面与叠加层都 `scaleX(-1)`）。**画面不出本机，无上传。**

两条已知边界：

- ⚠️ **`npm run dev` 下走的是主线程回落**：module worker 里 `importScripts` 不可用，而 Vite 不把 `public/` 里的 wasm glue 当模块解析（对 `/mediapipe/wasm/vision_wasm_internal.js?import` 返回 500）。功能不减，但线程收益只有 `npm run build && npm run preview` 才拿得到。
- ⚠️ 本环境无摄像头，RVFC 的取帧分支与真机 FPS、计数准确率**均未实测**（`plan.md` §5.1）。
- ✅ 修掉一个真 bug：可见度原来把 11–27 共 17 个关键点的 `visibility` 求和后除以 6，能到 2.8，使状态机的遮挡门控恒成立；现改为参与算角的 6 点均值，`npm run selfcheck` 第 8 节有断言。

准备资产（一次性，产物不入库）：
```bash
cd apps/web
npm run camera:assets
```

运行前提：`https` 或 `localhost`。用 `vite --host` 得到的局域网 http 地址里 `navigator.mediaDevices` 不存在，会走 "unsupported" 分支并退回演示模式。

### 后端API集成
`src/services/api/` 已有 `http.ts`（超时、token、401 单次 refresh、`ApiError`）与 auth/profile/sessions/meals/plans/reports/settings/adjustments/sync 客户端；`services/sync.ts` 负责首次补传、增量拉取、outbox 与冲突标记，`services/outbox.ts` 按 clientId 合并。未配置后端时这些层完全不参与，数据只进分类 localStorage。

**已处理的计划调整建议也会同步**：`adjustmentResolutions` 从「仅本机」改为跨设备共享，服务端表 `adjustment_resolutions(user_id, resolution_key, status, updated_at)` 按 `updated_at` 做 last-write-wins。为了保证两台设备算出同一个 key，建议 key 里的场次一律用 `session.clientId`（本机新建时等于 id，同步到别的设备后只有 clientId 保持原值），计划项用 `item.id`（服务端以 `client_item_id` 原样回传）。旧版本只存裸字符串 `'accepted' | 'dismissed'`，读取时统一升级成 `{ status, updatedAt }`；这类没有时间戳的历史记录在服务端只在「这条还不存在」时写入，不会覆盖别的设备上更新的选择。

服务端实现与端到端测试见 [`api.md`](api.md)。最关键的一条约束仍然是：**`VITE_API_BASE_URL` 未配置时必须保持纯本机行为**，后端上线不能把离线可用性弄没。

## 📝 开发说明

### 添加新页面
1. 在`src/views/`创建Vue组件
2. 在`src/router/index.ts`添加路由
3. 在侧边导航中添加链接
4. 二级页一律用 `PageHeader`（`pole="movement" / "nutrition" / "neutral"`），容器用 `max-width: var(--page-max-width)`，见下方「表面与排版」

### 添加新组件
1. 选择合适的文件夹（common/journey/training等）
2. 使用`<script setup lang="ts">`语法
3. 导入类型从`@/types/domain`
4. 遵循现有的样式模式

### 状态管理
- 全局应用状态在`stores/app.ts`（`mode`、`profile`、`sessions`、`toasts`）
- ✅ 切换模式与结束跟练都会写入 localStorage（`twopoles.v1.*`（旧 `twopoles_state` 会在首次启动时迁移）），刷新后保持；`clearAllData()` 可清空
- ✅ `switchMode()` 与 `updateProfile()` 都有真实调用方了（侧边栏模式菜单 / 建档页），跟练与反馈会写入 `sessions`
- ✅ ID 生成走 `utils/id.ts` 的 `newId()`，在没有 `crypto.randomUUID` 的非安全上下文（http + 局域网 IP）会退回时间戳+随机数
- 展示用的训练/饮食数字仍是视图内的硬编码常量，只有跟练结果进入 store

### 样式约定
- 优先使用 CSS 变量（如 `var(--color-ink)`、`var(--hair)`、`var(--radius-md)`）
- 组件内使用 scoped 样式
- 复用 `tokens.css` 中的设计令牌；面板内距用 `--card-pad`，不要和 `BaseCard` 抢 `padding`
- 需要深色仪表面板时用 `TwoPoleDial` 的 `tone="ink"`（`BaseCard` 已不再提供 ink 变体），不要自己再写一套网格与渐变
- `gradients.css` 现在只剩跟练回放边框那一条 `.gradient-shimmer`，没有背景类可"顺手加个渐变"
- ⚠️ 同一个元素别既挂全局动画工具类（`.animate-*`）又在 scoped 里写 `animation` 简写：两者都是简写属性，会被整条覆盖。要多段动画就在同一处用逗号并列

## 🧪 测试建议

### 手动测试清单

> 2026-10-16 那轮在浏览器里逐项目测过的标 ✅；未跑过的保持 [ ]。**深色模式已经实现（第十六轮，三态：跟随系统/浅色/深色）**，第十八轮又跟着新令牌重新取值。

- [x] 双极工作台：1440 两栏 / 390 叠卡交换 / 768 平板 / 深色 / 空档案 / 协同弹层（无头截图；横向溢出 0）
- [x] 每日养生：进站弹窗 / X 关闭后导航小卡 / 点开贴边浮卡 / 展开详解 / 今日不再出现 / 刷新后不再弹
- [x] 建档四步流程（校验、回顾、写入 localStorage）
- [x] 模式切换生效并落盘（含运动员模式展示分支）
- [x] 跟练：跳过 / 结束记录 / 手动修正 / RPE 反馈 / 结果落盘
- [x] 整轮 50 秒自然播放完成并入库（暂停冻结已实测）
- [x] 餐食：录入、部分记录判定、类别与缺失类别、删除
- [x] 周报：计划 vs 实际、负荷条与"缺 RPE"斜纹、翻页、数据质量说明
- [x] 设置：隐私开关（含跟练页置灰联动）、CSV 导出、两步确认清除
- [ ] 响应式在 375px / 真实移动设备上（仅测过 723px 与隐藏页；第十八轮补了 1440 / 1024 / 390 三个断点的无头截图，但不是真机）
- [x] 深色主题（第十六轮：7 页 388 个文本节点 0 项 AA 失败；浅色同样 0 项）
- [ ] 键盘导航完整（对比度已由深色审计覆盖，键盘路径未逐项点过）
- [ ] 真实摄像头下的骨架对齐与关节角数值（本环境无设备）

### 浏览器测试

目标覆盖范围（**尚未实测**，目前只在 Chromium 内核的内置浏览器里验证过 dev server 渲染无报错）：
- Chrome/Edge (latest)
- Firefox (latest)
- Safari 14+
- 移动端Safari和Chrome

## 📄 许可

本项目为教学演示项目。

## 👥 贡献

这是一个课程项目的前端UI实现。

---

**注意**: 这是一个本机优先的前端；账号与同步是可选的，未配置后端时不需要任何服务器。首屏是双极工作台（左运动、右饮食，手机端叠卡切换），另有 12 个下钻页都有实际界面；档案、主题与显示偏好、训练与反馈、餐食记录、隐私偏好都存在 localStorage。
视觉为 UI 3.0（纸面 + 单一强调色 + 双极仪表 + 左右两极身份色），静态外观以 `testdata/redesign-shots/` 的真机截图为唯一事实来源。
主要缺口：

1. **真机摄像头未验证**——姿态识别与计数**已经联动**（`useRepCounter` 由关节角驱动），但没有在任何真机上量过计数准确率。
2. **计划调整本机先行**；登录后接受调整会携带 `If-Match` 并在服务端同一事务内校验版本。设置页可比较冲突并主动采用服务端版本；本机分支留在历史中。没有通用回滚入口。
3. **推荐口径未按档案真正计算**：`planRules` 会按器材/场地/时长/禁忌过滤动作库，但"为什么给你这份计划"的那段文字仍是规则拼出来的，不是模型推的。

2026-11-03：账号同步的 B0–B4 主链路及收尾验证已落地。运行方式、MSW 开关、18 项 API / 5 项同步测试和剩余边界见 [api.md](api.md)。`node:sqlite` 后端需 Node 24 与持久磁盘，当前 ESA 入口不会自动运行它；本轮未发布线上服务。B5 独立云端识别接口与 B6 模型接口仍未实现。

### 跟练计数

计划页的「开始跟练」按所选日期的未完成动作顺序进行，也可以从单个计划项进入。开始前可选择「摄像头跟练」或「计时与语音」。

摄像头跟练会在换组和换动作时保持连接，画面只在本机推理。侧面对镜头保持起始姿势，完成一个往返计为一次。可用「校准机位」调整起始角度：点击后最多等 12 秒让你退后至全身入镜（可随时取消），检测到全身关键点并稳定 600ms 后才采帧，超时不会覆盖已有校准。摄像头计次的动作在检测到有效全身关键点前不计时；暂停、遮挡和换组后需重新回到起始姿势。

自动计数支持坐站、站姿/弹力带/水瓶弯举、弹力带划船、高抬腿走、动态弓步转体和台阶上下。其余计次动作可用 ±1。无法开启摄像头时可切换到「计时与语音」。

「计时与语音」全程关闭摄像头，使用计划中的时间倒计时。没有可用时长的动作可在完成后手动确认。语音提示组次、休息和下一个动作，依赖设备提供中文音色。摄像头计数的记录分别保留模型识别次数 `countedReps` 和用户实际或修正次数 `actualReps`。首次开启摄像头前需运行 `npm run camera:assets`，通过 localhost 或 HTTPS 访问。
