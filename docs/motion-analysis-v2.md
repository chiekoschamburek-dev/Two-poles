# 动作分析引擎 v2

本页说明 `apps/web/src/services/motion-engine/` 的口径、版本与真值边界。代码以纯函数为主，不碰 DOM；离线分析与实时跟练共用同一套时序特征。

## 定位

**本机 2D 单目测量，逐帧看动作，不评分。** 输出三类结果：测量值、关注项（有文献阈值且通过准入门槛）、参考观察（证据不足时只提示）。不生成“正确/错误”判词，也不把测量值包装成结论。

## 管线

```
视频 → 抽帧（MediaPipe Pose）
     → 姿态质量（可用帧占比、关键点可见度）
     → 全片粗扫 + 活跃区间
     → 区间精扫（15fps 力量动作 / 30fps 步态）
     → 视角估计（肩髋投影、躯干朝向、左右对称、时序稳定性；输出 side/front/oblique + 置信）
     → 动作识别（大类分流 → 软打分 → 未知拒识；跑步/走路/坐站/深蹲/硬拉/弯举/平板）
     → 分段与计数（自适应状态机：浅蹲/半程/遮挡、目标切换只认位置持续迁移）
     → 逐次测量 + 规则准入（ruleRequirementFailure / applyRecurrenceGate）
     → 六层证据打包（evidence）→ 结果页 / 本机记录 / 服务端 evidence 列
```

步态周期只在踝点可用且有连续运动证据的区间估计。触地膝角取事件对应的腿，触地时间按可观测的连续踝低位区间估计，任一边界不可观测时留空。跑走由用户确认；平板需要可见的上肢支撑。正式分析的视角证据与所选视角冲突时，暂停相关关注项。

## 模块

| 目录 | 职责 |
|---|---|
| `core/` | 类型与版本常量（engine / feature / config / rules / model） |
| `pose/quality.ts` | 姿态质量：可用帧、关键点可见度、问题清单 |
| `pose/track.ts`、`pose/support.ts` | 姿态飞点过滤与支撑检测 |
| `features/series.ts`、`features/elbow.ts` | 共享时序特征层（角度、速度、幅度、相位）与肘部特征 |
| `recognition/features.ts` | 动作特征（膝屈深度、髋铰链占比、踝膝位移、左右交替等） |
| `recognition/family.ts` | 大类分流（力量 / 步态 / 核心保持 / 上臂） |
| `recognition/actions.ts` | 软打分与候选分差，不使用硬二值规则 |
| `view/estimate.ts` | 多证据视角估计 + 斜侧准入 |
| `segmentation/reps.ts`、`segmentation/squatPhases.ts` | 自适应分段与计数、深蹲阶段测量 |
| `temporal/` | 活跃区间、峰值、相关性、步态事件、跑姿摆臂与步幅代理 |
| `evidence/` | 六层证据 JSON（compact 后 ≤6KB/条）、测量回放/对比/解读 |
| `pipeline/` | 预检结论（ok / degraded / rejected）、采样计划、帧率上限与 trace 解析 |

`motionAnalysis.ts` 是编排层（读帧 → 调引擎 → 组结果 → 规则）；新增逻辑应优先放进 `motion-engine/`。

## 视频测量与复盘

- 上传后依次读取视频、粗扫、识别动作和视角、精扫并生成结果。动作和视角可信时自动开始，存疑时按页面提示确认。支持当前浏览器可解码的 MP4、MOV 和 WebM，并可恢复缺少元数据时长的 WebM 的时长。
- 过滤孤立的姿态飞点；侧面持续遮挡时优先锁定可见侧，遮挡期间无法可靠测量的关节留空。重复动作按实际阶段呈现时间，可对照同阶段画面并跳转到原片。
- 跑姿结果包含步频、触地节律与可观测的摆臂指标；速度基于画面相对位移与步幅代理，缺少距离校准时不换算为公里时速。跑步与步行存疑时先显示可测步态数据，动作相关关注项待确认后生成。
- 用户可在本机回放当前视频，并可手动导出含姿态关键点的 JSON 供排查；历史记录保存摘要与证据，逐帧序列仅在设置中开启「保存动作数据」后留在本机。
- 结果页只展示完整重复次数 / 步态周期 / 保持时长、关键画面回看和 AI 动作分析，不直接展示角度、曲线与测量表；精确测量值与规则关注项作为 AI 分析的输入保留在记录里。
- AI 动作分析默认开启（设置页「动作分析 AI」可关）：把测量数据与最多 4 张关键帧截图发给当前模型，提示词要求参考 NSCA、Bosch & Klomp、Hewett 等权威运动科学资料；结果经 `validateMotionAiResult` 校验后写入记录并可随账号同步，截图只在内存中使用、不落盘。旧记录没有 AI 分析时可在详情页手动生成。

## 六层证据

`pose → action → view → event → metric → finding`，每层记录测到了什么、为什么这么判、哪些没评。用途：

- 结果页解释为什么某个关注项未给出（证据不足 vs 未越界）；
- 本机历史记录与服务端 `motion_analyses.evidence` 列可复查；
- 趋势按 `ruleVersion` + `engineVersion` 断线，口径变化不混算。

## 真值与评测

- `apps/web/scripts/motion-eval/truth/*.json`：素材人工标注，`annotationStatus: provisional`、`reviewedBy: null`（未人工复核）。
- `apps/web/scripts/motion-eval/fixtures/`：冻结的逐帧序列 + `manifest.json`（逐文件 sha256）；`--gate` 先校验再评测，防止修改真值让测试变绿。
- 命令：`npm run eval:replay -- --gate`；`npm run eval:upload -- --gate` 验证浏览器上传链路；`npm run eval:trace -- <文件>` 复跑分析页导出的关键点记录。
- 计数类离线分析的最短一次动作时长取 `OFFLINE_TIMING.minRepMs = 500ms`，避免快速徒手深蹲被丢弃。
- 采样口径：粗扫、精扫、正式分析每趟都重建 tracker 并使用新的时间基；采样网格从 `step` 起与评测夹具同相位；计次类分析区间在活跃窗口前后各留 2s，避免切掉第一次的起始站姿。
- 容差：步态周期允许 ±1–2（2D 姿态下人工标注不确定度），重复次数要求精确。

## 实时跟练口径（2026-12）

- **同一套几何口径**：`useMotionSession.ingest` 接收 `aspect`（`PoseSample.aspect`，来自视频原生宽高）；运动帧带 `aspect` 后算角，`motionEvents.jointSample` 与离线 `measureJointAngle`/`sideTriple` 同源（aspect、顶点可见度选侧、三点最小值可见度、肘部投影可测性）。此前实时侧把画幅当正方形算角，是实时评价与离线/摄像头计数结果不一致的来源之一。
- **有效采样率**：`analyzeRep` 用最近帧间隔中位数推出的 `effectiveFps`，不再假设 15FPS；`session.effectiveRate` 暴露给界面/规则。
- **实时机位**：`motion-engine/view/realtime.ts` 在最近 `REALTIME_VIEW.windowMs=4000ms` 滚动窗口上复用 `estimateView` 每 12 帧重判；可靠度 ≥0.6 且动作模板支持时才启用对应规则，否则不出 finding（`viewState.guidance` 给拍摄引导，正面深蹲会提示转侧面）。机位中途变化会按新机位重评已有 rep 摘要。
- **主体切换保护**：`motion-engine/pose/subject.ts` 用髋部帧间大跳变 + 直立躯干尺度连续 3 帧突变识别主体切换；触发时中断当前行程、清空缓冲与 finding，并产出 `subject-change` 事件（`motionEvents.ts`），不把新主体的姿态算进旧动作。
- **语音反馈**：`evaluateFeedback` 对同一 rep 的重复提交幂等保留连续证据链（此前逐帧重复提交会把 `[1,2]` 重置成 `[2]`，导致一致性规则永远凑不够 2 次）；计数让位（`yield-to-count`）期间证据不丢，窗口过后同 rep 可播；同一 rep 已播报过不再重复（`already-spoken`）；`retainFeedbackRules` 在规则不再命中/换组时清掉累积证据。
- **换组隔离**：`ExecutionView.startNextSet()` 调 `session.nextSet()`，清空上一组 rep 摘要、finding、语音证据；`finishSet()` 在清空前用 `buildSetReview` 生成组间复盘（次数、平均节奏、底部角度、关注项），休息页展示。
- **个人动作基线**：`services/motionBaseline.ts` 按 动作+机位+主关节 写/读本机派生数值（localStorage，按账号分 key，`clearStoredState` 一并清除），至少 3 组才形成基线；偏离阈值（底部角 ±8°、节奏 ±25%）才给观察，样本不足不下结论。

## 已知限制

- 2D 单目角度受机位与透视影响，绝对角度误差通常 ±10–20°；规则带不确定带，证据不足时降级为参考观察。
- 斜侧（oblique）机位只做准入与对称性参考，不给深度类结论。
- 竖直速度/加速度来自髋部在图像中的位移，没有镜头运动补偿：镜头平移会被算成髋部速度。跨视频比较该指标要求固定机位，结果中以 `assumption: fixed-camera` 标注。
- 真值为 provisional：评测通过只代表引擎与标注一致，不等于人体工效学准确率。
- 尚无学习模型；`modelVersion` 为 `rule-baseline-0` 占位。
- 实时机位判断窗口在开始阶段无直立帧时保持 unknown（规则不出结论），不硬猜；实时侧规则基于已完成的 rep 评估，比离线整段自适应分段保守。
- 组间复盘与个人基线是实时跟练的观察性描述，不参与处方调整；尚无真机摄像头验收数据。

## 改动规则

1. 改阈值/权重前先跑 `npm run eval:replay -- --gate`，再跑 `npm run selfcheck`。
2. 新增动作模板要在 `motionTemplates.ts` 登记 `views / requiredPoints / findingsReady`，没有可核验文献阈值时 `findingsReady: false`（只出测量值）。
3. 规则版本或引擎版本变化时升 `MOTION_RULES_VERSION` / `MOTION_ENGINE_VERSION`，趋势会自动断线。
