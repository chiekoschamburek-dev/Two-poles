# 动作分析引擎 v2

本页说明 `apps/web/src/services/motion-engine/` 的口径、版本与真值边界。代码以纯函数为主，不碰 DOM；离线分析（视频）与实时跟练共用同一套时序特征。

## 一句话定位

**本机 2D 单目测量，逐帧看动作，不评分。** 输出三类东西：测量值、关注项（有文献阈值且通过准入门槛）、参考观察（证据不足时只提示）。不生成"正确/错误"判词，也不把测量值包装成结论。

## 管线

```
视频 → 抽帧（MediaPipe Pose）
     → 姿态质量（可用帧占比、关键点可见度）
     → 全片粗扫 + 活跃区间（替代旧的"只看前 10 秒"）
     → 区间精扫（15fps 力量动作 / 30fps 步态）
     → 视角估计（多证据：肩髋投影、躯干朝向、左右对称、时序稳定性；输出 side/front/oblique + 置信）
     → 动作识别（大类分流 → 软打分 → 未知拒识；跑步/走路/坐站/深蹲/硬拉/弯举/平板）
     → 分段与计数（自适应状态机：浅蹲/半程/遮挡、目标切换只认位置持续迁移）
     → 逐次测量 + 规则准入（ruleRequirementFailure / applyRecurrenceGate）
     → 六层证据打包（evidence）→ 结果页 / 本机记录 / 服务端 evidence 列
```

V2.1 只在踝点可用且有连续运动证据的区间估计步态周期。触地膝角取事件对应的腿，触地时间按可观测的连续踝低位区间估计，任一边界不可观测时留空。跑走由用户确认，平板需要可见的上肢支撑。正式分析的视角证据与所选视角冲突时，暂停相关关注项。

## 模块

| 目录 | 职责 |
|---|---|
| `core/` | 类型与版本常量（engine / feature / config / rules / model） |
| `pose/quality.ts` | 姿态质量：可用帧、关键点可见度、问题清单 |
| `features/series.ts` | 共享时序特征层（角度、速度、幅度、相位） |
| `recognition/features.ts` | 动作特征（膝屈深度、髋铰链占比、踝膝位移、左右交替…） |
| `recognition/family.ts` | 大类分流（力量 / 步态 / 核心保持 / 上臂） |
| `recognition/actions.ts` | 软打分与候选分差，**不再用"膝角 ≤100 就是深蹲"这类硬二值** |
| `view/estimate.ts` | 多证据视角估计 + 斜侧准入 |
| `segmentation/reps.ts` | 自适应分段与计数（半程/遮挡/目标切换） |
| `temporal/` | 活跃区间、峰值、相关性、步态事件 |
| `evidence/evidence.ts` | 六层证据 JSON（compact 后 ≤6KB/条） |
| `pipeline/precheck.ts` | 预检结论（ok / degraded / rejected 的原因） |

`motionAnalysis.ts` 仍是编排层（读帧 → 调引擎 → 组结果 → 规则），但**新增逻辑应优先放进 `motion-engine/`**，不要再让它变胖。

## 视频测量与复盘

- 上传后依次读取视频、粗扫、识别动作和视角、精扫并生成结果。动作和视角可信时自动开始，存疑时按页面提示确认。支持当前浏览器可解码的 MP4、MOV 和 WebM，并可从缺少元数据时长的 WebM 恢复视频时长。
- 过滤孤立的姿态飞点。侧面持续遮挡时优先锁定可见侧，遮挡期间无法可靠测量的关节留空。深蹲等重复动作按实际阶段呈现时间，可对照同阶段画面并跳转到原片。
- 跑姿结果包含步频、触地节律和可观测的摆臂指标。速度基于画面中的相对位移与步幅代理，缺少距离校准时不换算为公里时速。跑步与步行存疑时，先显示可测的步态数据，动作相关关注项待确认后生成。
- 用户可在本机回放当前视频，需要排查时可手动导出含姿态关键点的 JSON。历史记录继续保存摘要与证据，逐帧序列仅在设置中开启「保存动作数据」后留在本机。

## 六层证据

`pose → action → view → event → metric → finding`，每层记录"测到了什么、为什么这么判、哪些没评"。用途：

- 结果页解释为什么某个关注项没给出（证据不足 vs 未越界）；
- 本机历史记录与服务端 `motion_analyses.evidence` 列可复查；
- 趋势按 `ruleVersion` + `engineVersion` 断线，口径变了不混算。

## 真值与评测

- `apps/web/scripts/motion-eval/truth/*.json`：人工标注的真实素材，`annotationStatus: provisional`、`reviewedBy: null`（**agent 标注，未人工复核**）。原 7 条里有 4 条素材已不可恢复；其中 `test_squat` 由 MM-Fit（CC BY 4.0）深蹲片段替代并重新标注，其余 3 条归档在 `truth/legacy/`。
- `apps/web/scripts/motion-eval/fixtures/`：冻结的逐帧序列 + `manifest.json`（sha256）；`--gate` 先校验再评测，防止改真值让测试变绿。
- 命令：`npm run eval:replay -- --gate`。当前 **9 条夹具全部通过**：原 7 条中 6 条已从 Wikimedia Commons 找回原件（brisk-walk / easy-run / sit-to-stand / deadlift-demo / peso-muerto / peso-muerto-sumo），`test_squat` 用 MM-Fit 深蹲替代，另有 deadlift-gym / deadlift-home 两条补充硬拉样本。
- `npm run eval:upload -- --gate` 构建 Web 应用并用 Chrome 上传两条带初标的 MP4，以及无时长和损坏的 WebM，用于验证真实上传链路。`npm run eval:trace -- <文件>` 可在本机复跑从分析页导出的关键点记录。
- 离线计数的最短一次动作时长取 `OFFLINE_TIMING.minRepMs = 500ms`：快速徒手深蹲的真实动作段只有 600–670ms，旧硬编码 700ms 会把它们全部丢弃。
- **采样口径**：粗扫、精扫、正式分析每趟都重建 tracker 并使用新的时间基（否则时间戳会被压成 1ms/帧）；采样网格从 `step` 起，与评测夹具的采集口径同相位；计次类分析区间在活跃窗口前后各留 2s，避免切掉第一次的起始站姿。端到端 `eval:motion --gate` 与 replay 对 9 条素材结果一致。
- **容差**：步态周期允许 ±1–2（2D 姿态下人工标注不确定度，写在 truth 的 `gaitCyclesTolerance` 与 notes）；**重复次数仍要求精确**。

## 已知限制

- 2D 单目角度受机位与透视影响，绝对角度误差通常 ±10–20°；因此规则带不确定带，证据不足时降级为"参考观察"。
- 斜侧（oblique）机位只做准入与对称性参考，不给深度类结论。
- 竖直速度/加速度来自髋部在图像中的位移，**没有镜头运动补偿**：镜头平移会被算成髋部速度（合成测试中人体不动、整体下移即可得到约 −0.5 躯干长/秒）。跨视频比较该指标要求固定机位；结果里以 `assumption: fixed-camera` 标注。
- 真值为 provisional：`eval:replay` 全绿只代表"引擎与标注一致"，**不等于**人体工效学准确率，对外不要这样表述。
- 尚无学习模型；`modelVersion` 为 `rule-baseline-0` 占位。

## 改动规则

1. 改阈值/权重前先跑 `npm run eval:replay -- --gate`，再跑 `npm run selfcheck`；
2. 新增动作模板要在 `motionTemplates.ts` 登记 `views / requiredPoints / findingsReady`，没有可核验文献阈值时 `findingsReady: false`（只出测量值，见 ADR-0003）；
3. 规则版本或引擎版本变化时升 `MOTION_RULES_VERSION` / `MOTION_ENGINE_VERSION`，趋势会自动断线。
