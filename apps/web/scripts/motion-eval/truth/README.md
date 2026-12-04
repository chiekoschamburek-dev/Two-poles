# 真值标注目录

放 `<clip>.json`，文件名 = `run-eval.mjs` / `replay.ts` 里素材的 basename（如 `peso-muerto.json`、`mmfit-squat.json`）。
没有对应文件时，报告会如实标 `untested` / `未标注`，不会编造准确率。

## 夹具覆盖（2026-11-28）

冻结夹具已入仓库（`../fixtures/*.series.json` + `manifest.json`），CI 能真跑 `--gate`。
当前 **9 条夹具全部通过**；原 7 条里 **6 条已找回原始视频**（Wikimedia Commons），
`test_squat` 原件未找到、用 `mmfit-squat` 替代，另有 `deadlift-gym`/`deadlift-home` 两条补充素材：

| clip | 素材来源 | 状态 |
|---|---|---|
| brisk-walk | `apps/web/public/demo-videos/brisk-walk.mp4` | ✅ 原始素材，已冻结 |
| easy-run | `apps/web/public/demo-videos/easy-run.mp4` | ✅ 原始素材，已冻结 |
| sit-to-stand | `apps/web/public/demo-videos/sit-to-stand.mp4` | ✅ 原始素材，已冻结 |
| deadlift-demo | Commons `Deadlift - exercise demonstration video.webm`（CC BY 3.0） | ✅ 原件找回，已冻结 |
| peso-muerto | Commons `PesoMuerto.webm`（CC BY-SA 3.0） | ✅ 原件找回，已冻结 |
| peso-muerto-sumo | Commons `Peso Muerto sumo.webm`（CC BY-SA 3.0） | ✅ 原件找回，已冻结 |
| mmfit-squat | MM-Fit `w00_rgb.mp4` 第 1 组深蹲（CC BY 4.0） | ✅ 替代 `test_squat` |
| deadlift-gym | Pexels 20549943（斜侧 3/4，6 次） | ✅ 补充素材 |
| deadlift-home | Mixkit 49436（侧后 3/4，2 次） | ✅ 补充素材 |

所有片段只入库**逐帧姿态序列**，原视频不进仓库。`test_squat` 原真值归档在 `legacy/`。

### 原素材找回（Wikimedia Commons）

2026-11-28 在 Commons 上按文件名与时长/画幅比对，找回三条原片（真值未改，仅 `peso-muerto`
的 aspect 由误记的 1.5 校正为实际 1.7771、并补了出处字段）：

| clip | Commons 文件 | 规格 | 许可 |
|---|---|---|---|
| `deadlift-demo` | `Deadlift - exercise demonstration video.webm` | 1280×720，7.4s | CC BY 3.0 |
| `peso-muerto` | `PesoMuerto.webm` | 853×480，30.4s（3D 人偶+黑屏段） | CC BY-SA 3.0 |
| `peso-muerto-sumo` | `Peso Muerto sumo.webm` | 1024×576，22.1s（正面→侧面切换） | CC BY-SA 3.0 |

只把原件下载到本地重采，不入库视频文件；原真值的计数/视角/遮挡标注经重采复核不变。

### 数据集替代样本：mmfit-squat

原 `test_squat` 的手机竖屏素材未找到（Commons 上无对应文件），改用 **MM-Fit**
（Strömbäck et al., IMWUT 2020，**CC BY 4.0**，DOI `10.5281/zenodo.7672767`）`w00_rgb.mp4` 的第 1 组深蹲：

- 源帧 4040–4500（30fps），截取 134.4–150.2s → 15fps、1280×720，人物正面全身、徒手深蹲 10 次；
- 只入库**逐帧姿态序列**（fixtures），原视频不进仓库；真值见 `mmfit-squat.json`；
- 复核方式：抽取每个区间的最低点帧逐一目检，与数据集标注的 10 次一致。

该样本暴露出旧校验的硬编码 700ms 最短动作时长会丢掉 600–670ms 的真实徒手深蹲，
现已改用 `OFFLINE_TIMING.minRepMs = 500ms`（`motionConfig.ts`，与离线配置统一）。

数据集截取流程（可复现，不需要下载整个 GB 级原片）：

1. `ffmpeg -ss <起点> -t <时长> -i <Zenodo content URL> -vf fps=15 -c:v libx264 -pix_fmt yuv420p ...`
   （ffmpeg 走 HTTP Range，只取目标段；加 `-reconnect 1 -reconnect_at_eof 1` 防尾块提前 EOF）；
2. 用评测页注入的 `__eval.loadUrl(url)` + `captureSeriesRange(start, end, 15)` 采集序列
   （需要带 CORS 的 Range 代理，否则跨域视频不能进 canvas/MediaPipe）；
3. `snapshot(t)` 导出原始帧逐底复核，写新真值（新的 clip 名），再 `eval:fixtures` 冻结。

原视频只作本地取帧用，不进仓库；入库的是逐帧姿态序列。

### 补充素材：deadlift-gym / deadlift-home

原件找回后这两条**不是替代品**，作为额外硬拉样本保留（覆盖更多机位与次数）：

| clip | 来源 | 内容 | 许可 |
|---|---|---|---|
| `deadlift-gym` | Pexels `20549943`（a man is lifting a barbell in a gym，竖屏 1080×1920，16s） | 斜侧 3/4、杠铃硬拉 6 次 | Pexels License（免费使用/可修改） |
| `deadlift-home` | Mixkit `49436`（woman practicing a deadlift in a home gym，720p，9s） | 侧后方 3/4、杠铃硬拉 2 次 | Mixkit License（免费、无水印） |

两条都按逐底帧复核后重新标注；真值里的 `view` 记为 **oblique**——`deadlift-gym` 是左前方 3/4、
`deadlift-home` 是侧后方 3/4，视角估计器给出的也是 oblique，与画面一致。

**视角估计的已知局限**：纯侧面机位做硬拉时，弯腰帧会把「肩/髋分离比」拉高，`estimateView`
可能判成 oblique（本批在 Mixkit 49436 上实测分离比 0.406、yaw≈60°）。选数据集/库存素材时，
先用 `eval:replay` 的 E 列确认 action/view/count 三项都与画面一致，再冻结。
另外正面机位做硬拉时 2D 髋角被压缩（Mixkit 47890 实测髋角只在 141–174°），引擎无法分割计数。

补齐方式（需要原始素材）：

1. 把素材放到上表路径（或用公开数据集截取一段，像 mmfit-squat 一样新写真值）；
2. `EVAL=1 npm run build` + `npm run preview`，然后 `npm run eval:motion -- --target preview --recapture`；
3. `npm run eval:fixtures` 重新生成 manifest，跑 `npm run eval:replay -- --gate` 确认全绿后提交。

**重采必须用 `--target preview`（worker/GPU）**。dev 模式强制主线程 CPU，同一视频采到的
landmarks 会让 easy-run 被判成 deadlift（2026-11-27 实测），不要用 dev 的产物冻结夹具。
未覆盖的真值会在 `--gate` 输出里显式列出，不会静默忽略。

## 状态约定

- `annotationStatus`: `provisional`（关键帧初标，待用户抽查）| `reviewed`（用户确认后冻结）| `pending`（未标）。
- `annotator` / `reviewedBy`: 谁标的、谁复核的。`reviewedBy` 为 `null` 时不得当作最终真值对外引用。
- 库存素材只能逐片报告，**不要跨片聚合成一个“准确率”**。干净统计集需要固定机位自录。

## Schema（schemaVersion 2）

```json
{
  "schemaVersion": 2,
  "clip": "test_squat",
  "annotationStatus": "provisional",
  "annotator": "agent (keyframe review 2026-11-26)",
  "reviewedBy": null,
  "source": "data_demo/test_squat.mp4",
  "fps": 15,
  "durationSec": 9.93,
  "action": "squat",
  "movementFamily": "strength",
  "view": "front",
  "viewNote": "正面拍摄；深度类规则不适用",
  "activeIntervals": [{ "startMs": 0, "endMs": 9900 }],
  "reps": [{ "startMs": 500, "bottomMs": 1300, "endMs": 1800 }],
  "partialRepetitions": [{ "startMs": 8800, "endMs": 15200, "kind": "descent-only", "note": "只坐下未起身" }],
  "gaitCycles": null,
  "gaitSubtype": "run | walk | null",
  "issues": [{ "ruleId": "SQ-SE-01", "present": true, "repIndex": 3 }],
  "angleKeys": [
    { "timeMs": 1400, "joint": "knee", "side": "left", "refAngleDeg": 88.4, "method": "digitized" }
  ],
  "notes": "自由文本，记录反例与拍摄条件"
}
```

字段口径：

- `action`: `squat | deadlift | running | walk | sit-to-stand | curl | plank | ...`
- `movementFamily`: `strength | locomotion | isometric | other`
- `view`: `side | front | oblique`。背向/冠状面拍摄归 `front`（在 `viewNote` 说明）；3/4 机位归 `oblique`。
- `reps`: **只放完整重复**，必须能看出起始位 → 底部 → 回到起始位。
- `partialRepetitions.kind`: `ascent-only | descent-only | occluded-cycle`。半程与遮挡不得混入 `reps`。
- `gaitCycles`: 完整步态周期数；`gaitSubtype` 区分跑/走。
- `issues`: 只标你确认存在的问题；没有标注就留空，报告会标 `untested`。
- `angleKeys`: 人工点击数字化，精度约 ±3–5°；这是与人工读数的一致性，不是 mocap 绝对真值。

## 怎么标

1. `npm run dev`，浏览器打开 `http://127.0.0.1:5173/eval/motion-eval.html`
2. 选择视频 → 用 `±1 帧` 走到目标时刻
3. 角度真值：依次点三个关节点，右下角读出参考角，抄进 `angleKeys`
4. 次数 / 阶段 / 问题有无：目视逐帧判定，约 10 分钟一片
5. 标完先写 `annotationStatus: "provisional"`；用户抽查后再改 `reviewed` 并填 `reviewedBy`

## 各片重点

- `sit-to-stand`: 跟踪画面左侧橙衣学员，可核对 1 次完整起坐，另标首尾两段 `descent-only`。
- `dumbbell-curl`: 用于浏览器上传回归，逐次初标采用画面较清楚的右臂。片尾再次举起后未回位，另标 1 次 `ascent-only`。
- `peso-muerto`: 第二次硬拉中段黑屏约 6 秒，记 `occluded-cycle`，不计完整次数。
- `deadlift-demo`: 首尾各一次半程，中间才是完整 1 次；视角为背向 3/4。
- `peso-muerto-sumo`: 实际是侧拍；相扑站距沿镜头轴展开，本片不可评估站距。
- `easy-run`: 背向跑，步频 121 低于旧 140 门槛，但仍是跑步。
- `brisk-walk`: 步行，不应套深蹲或跑姿结论。
- `mmfit-squat`: 正面徒手深蹲 10 次，膝角最低约 75°；单次动作 600–733ms，
  用于验证「快速连续重复」的计数与 `OFFLINE_TIMING.minRepMs` 口径。
- `deadlift-gym`: 斜侧 3/4 杠铃硬拉 6 次；背景另有人，主体始终居中。
- `deadlift-home`: 侧后方 3/4 杠铃硬拉 2 次；不是纯侧拍，角度类结论降级。

## 口径说明

人工点击精度约 ±3–5°，所以 `angleAgreement` 的含义是**与人工数字化的一致性**，不是绝对真值。
绝对角度误差需要 mocap 或厂家标注，本项目没有，不要写成“角度误差 X°”。