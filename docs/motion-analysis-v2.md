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

## 深蹲逐次测量（v2.3）

离线深蹲先沿用状态机确定完整次数，再从每次计数区间及附近采样帧定位起始、最低点和回位。选侧依据同一次内髋、膝、踝均可测的帧数和可见度。逐次角度和角速度固定使用该次选中的一侧。

阶段搜索使用平滑后的膝角，在髋相对踝的高度变化清晰时也用髋高辅助确认站姿。起始是离开站姿带的第一帧，回位是重新进入站姿带并获得连续帧支持的第一帧。最低点需要近底区前后的连续证据，有遮挡时对应阶段和角度可留空。缺口跨越动作阶段时，节奏和逐次峰值留空。结果页点阶段可跳到本地原片对应画面。

`npm run eval:replay -- --gate --phases` 同时报告计数回归、半程匹配和可比关键帧的时间偏差。阶段对照以同一次动作的新旧输出配对，单独给出有效样本数。MM-Fit 现有初标的起始时刻与视频里开始明显下蹲的时刻存在口径差异，复核时应采用统一的阶段定义。现有半程标注与自动结果的差异保留在报告中。

## 六层证据

`pose → action → view → event → metric → finding`，每层记录"测到了什么、为什么这么判、哪些没评"。用途：

- 结果页解释为什么某个关注项没给出（证据不足 vs 未越界）；
- 本机历史记录与服务端 `motion_analyses.evidence` 列可复查；
- 趋势按 `ruleVersion` + `engineVersion` 断线，口径变了不混算。

## 真值与评测

- `apps/web/scripts/motion-eval/truth/*.json`：人工标注的真实素材，`annotationStatus: provisional`、`reviewedBy: null`（**agent 标注，未人工复核**）。原 7 条里有 4 条素材已不可恢复；其中 `test_squat` 由 MM-Fit（CC BY 4.0）深蹲片段替代并重新标注，其余 3 条归档在 `truth/legacy/`。
- `apps/web/scripts/motion-eval/fixtures/`：冻结的逐帧序列 + `manifest.json`（sha256）；`--gate` 先校验再评测，防止改真值让测试变绿。
- 命令：`npm run eval:replay -- --gate`。当前 **9 条夹具全部通过**：原 7 条中 6 条已从 Wikimedia Commons 找回原件（brisk-walk / easy-run / sit-to-stand / deadlift-demo / peso-muerto / peso-muerto-sumo），`test_squat` 用 MM-Fit 深蹲替代，另有 deadlift-gym / deadlift-home 两条补充硬拉样本。
- 离线计数的最短一次动作时长取 `OFFLINE_TIMING.minRepMs = 500ms`：快速徒手深蹲的真实动作段只有 600–670ms，旧硬编码 700ms 会把它们全部丢弃。
- **采样口径**：粗扫、精扫、正式分析每趟都重建 tracker 并使用新的时间基（否则时间戳会被压成 1ms/帧）；采样网格从 `step` 起，与评测夹具的采集口径同相位；计次类分析区间在活跃窗口前后各留 2s，避免切掉第一次的起始站姿。端到端 `eval:motion --gate` 与 replay 对 9 条素材结果一致。
- **容差**：步态周期允许 ±1–2（2D 姿态下人工标注不确定度，写在 truth 的 `gaitCyclesTolerance` 与 notes）；**重复次数仍要求精确**。

## 浏览器上传回归

运行 `npm run eval:upload -- --gate`。命令构建正式版、启动本地预览和独立的 Chrome，直接向 `/analysis` 上传动作库原片。脚本等待自动结果，并从页面导出的关键点记录读取逐次区间。找不到 Chrome 时可通过 `CHROME_PATH` 指定其路径。

- **媒体**检查浏览器能否读取画面并准备逐帧定位。每次都上传相同的缺时长 VP8 WebM 和损坏文件。有效样本是 `upload-fixtures/vp8-no-duration.webm`，包含 28 帧移动矩形，由 VP8 帧重封装为不带时长元数据的 WebM。报告另记当前 Chrome 在首次读取元数据时是否已有有限时长，上传判定取自页面结果。
- **识别与计数**检查自动识别的动作名、结果是否完成及完整重复次数。标注中的完整重复与自动结果按最低点和时间区间逐一配对，次数碰巧一致时也能发现漏计和误计。
- **半程误计**检查未匹配的完整重复是否落进已标注的半程。未生成正式结果时，这项不能计算，门禁视为未通过。
- **人物与手臂**对椅子起坐样例检查计数画面的髋中心是否在左侧三分之一，对弯举样例核对实际测量臂。

逐片报告写入 `.scratch/motion-upload-eval.json`，包含标注级别和各阶段结果，用于本批样例回归。可用 `--clip <项目根目录相对路径或绝对路径>` 追加原视频。诊断没有标注的视频时，可省略 `--gate`。

## 已知限制

- 2D 单目角度受机位与透视影响，绝对角度误差通常 ±10–20°；因此规则带不确定带，证据不足时降级为"参考观察"。
- 斜侧（oblique）机位只做准入与对称性参考，不给深度类结论。
- 真值为 provisional：`eval:replay` 全绿只代表"引擎与标注一致"，**不等于**人体工效学准确率，对外不要这样表述。
- 尚无学习模型；`modelVersion` 为 `rule-baseline-0` 占位。

## 改动规则

1. 改阈值/权重前先跑 `npm run eval:replay -- --gate`，再跑 `npm run selfcheck`；
2. 新增动作模板要在 `motionTemplates.ts` 登记 `views / requiredPoints / findingsReady`，没有可核验文献阈值时 `findingsReady: false`（只出测量值，见 ADR-0003）；
3. 规则版本或引擎版本变化时升 `MOTION_RULES_VERSION` / `MOTION_ENGINE_VERSION`，趋势会自动断线。
