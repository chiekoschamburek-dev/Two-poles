# 真值标注目录

放 `<clip>.json`，文件名与 `run-eval.mjs` / `replay.ts` 中素材 basename 一致（如 `peso-muerto.json`、`mmfit-squat.json`）。没有对应文件时，报告会如实标 `untested` / `未标注`，不编造准确率。

## 夹具覆盖

冻结夹具已入库（`../fixtures/*.series.json` + `manifest.json`），CI 可执行 `--gate` 评测。

| clip | 素材来源 | 说明 |
|---|---|---|
| brisk-walk | `apps/web/public/demo-videos/brisk-walk.mp4` | 原始素材，已冻结 |
| easy-run | `apps/web/public/demo-videos/easy-run.mp4` | 原始素材，已冻结 |
| sit-to-stand | `apps/web/public/demo-videos/sit-to-stand.mp4` | 原始素材，已冻结 |
| deadlift-demo | Wikimedia Commons `Deadlift - exercise demonstration video.webm`（CC BY 3.0） | 已冻结 |
| peso-muerto | Wikimedia Commons `PesoMuerto.webm`（CC BY-SA 3.0） | 已冻结 |
| peso-muerto-sumo | Wikimedia Commons `Peso Muerto sumo.webm`（CC BY-SA 3.0） | 已冻结 |
| mmfit-squat | MM-Fit `w00_rgb.mp4` 第 1 组深蹲（CC BY 4.0） | 作为 `test_squat` 替代样本 |
| deadlift-gym | Pexels 20549943（斜侧 3/4，6 次） | 补充硬拉样本 |
| deadlift-home | Mixkit 49436（侧后 3/4，2 次） | 补充硬拉样本 |

所有片段只入库逐帧姿态序列，原视频不进仓库；旧 `test_squat` 真值归档在 `legacy/`。

## 素材许可与规格

| clip | 来源 | 规格 | 许可 |
|---|---|---|---|
| `deadlift-demo` | Commons `Deadlift - exercise demonstration video.webm` | 1280×720，7.4s | CC BY 3.0 |
| `peso-muerto` | Commons `PesoMuerto.webm` | 853×480，30.4s | CC BY-SA 3.0 |
| `peso-muerto-sumo` | Commons `Peso Muerto sumo.webm` | 1024×576，22.1s | CC BY-SA 3.0 |
| `mmfit-squat` | MM-Fit（Strömbäck et al., IMWUT 2020，DOI `10.5281/zenodo.7672767`） | 15fps、1280×720、10 次徒手深蹲 | CC BY 4.0 |
| `deadlift-gym` | Pexels `20549943` | 竖屏 1080×1920，16s，斜侧 3/4 | Pexels License |
| `deadlift-home` | Mixkit `49436` | 720p，9s，侧后 3/4 | Mixkit License |

## 真值字段口径

- `annotationStatus`: `provisional`（关键帧初标，待复核）| `reviewed`（复核后冻结）| `pending`（未标）。
- `annotator` / `reviewedBy`: 标注与复核记录；`reviewedBy` 为空时不能当作最终真值对外引用。
- `action`: `squat | deadlift | running | walk | sit-to-stand | curl | plank | ...`
- `movementFamily`: `strength | locomotion | isometric | other`
- `view`: `side | front | oblique`；背向/冠状面拍摄归 `front`，3/4 机位归 `oblique`。
- `reps`: 只放完整重复；`partialRepetitions.kind` 为 `ascent-only | descent-only | occluded-cycle`，半程与遮挡不得混入 `reps`。
- `gaitCycles` / `gaitSubtype`: 完整步态周期数与跑/走类型。
- `issues`: 只标确认存在的问题；未标注时报告标 `untested`。
- `angleKeys`: 人工点击数字化得到的参考角，精度约 ±3–5°；用于评估与人工读数的一致性，不代表 mocap 绝对真值。

## 标注流程

1. 打开评测工具页 `apps/web/eval/motion-eval.html`（构建后访问 `/eval/motion-eval.html`）；
2. 选择视频，用 ±1 帧定位目标时刻；
3. 角度真值：依次点击三个关节点读取参考角，写入 `angleKeys`；
4. 目视逐帧确定次数、阶段与问题；
5. 先写 `annotationStatus: "provisional"`，复核后再改为 `reviewed` 并填写 `reviewedBy`。

## 各片要点

- `sit-to-stand`：跟踪画面左侧橙衣学员，核对 1 次完整起坐，另标首尾两段 `descent-only`。
- `dumbbell-curl`：用于浏览器上传回归，采用右臂逐次初标；片尾未回位的一次标为 `ascent-only`。
- `peso-muerto`：第二次硬拉中段黑屏约 6 秒，记 `occluded-cycle`，不计完整次数。
- `deadlift-demo`：首尾各一次半程，中间为完整 1 次；视角为背向 3/4。
- `peso-muerto-sumo`：侧拍；相扑站距沿镜头轴展开，本片不可评估站距。
- `easy-run`：背向跑，步频偏低但属于跑步。
- `brisk-walk`：步行，不应套用深蹲或跑姿结论。
- `mmfit-squat`：正面徒手深蹲 10 次，膝角最低约 75°；单次动作 600–733ms，用于验证快速连续重复计数与 `OFFLINE_TIMING.minRepMs` 口径。
- `deadlift-gym`：斜侧 3/4 杠铃硬拉 6 次；背景另有人，主体始终居中。
- `deadlift-home`：侧后方 3/4 杠铃硬拉 2 次，角度类结论降级。

## 采集与冻结注意

- 纯侧面机位做硬拉时，弯腰帧可能被 `estimateView` 判成 oblique；正面机位 2D 髋角被压缩，可能难以分割计数。选素材前先用 `eval:replay` 确认 action/view/count 与画面一致。
- 重采夹具必须使用构建后的 preview（worker/GPU）路径；dev 模式强制主线程 CPU，采到的 landmarks 会不同。冻结后运行 `npm run eval:replay -- --gate` 确认全绿再提交。
- 库存素材只能逐片报告，不跨片聚合成一个“准确率”；稳定统计需要固定机位自录数据。
- 人工点击精度约 ±3–5°，`angleAgreement` 的含义是与人工数字化的一致性，不是绝对真值。
