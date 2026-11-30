# gold100：真实食堂照片人工金标准

2026-11-28 建立。用途：固定一套**人工修正过的**真实食堂照片标注，作为食物识别模型在真实场景下的验收基准，避免继续用 VLM 标签当金标准。

## 内容

| 文件 | 说明 |
|---|---|
| `gold100_reviewed.csv` | 100 张的复核结果：VLM 预标 + 人工修正（`human_ingredients` / `human_extra` / `reviewed`） |
| `gold_vocabulary.csv` | 模型支持的 103 个标准中文食材名 + 类别 |
| `gold100_metrics.json` | 以人工标注为金标准的指标快照 |

图片本身在 `data/cafeteria_web/gold100/images/`（`data/` 被 `.gitignore` 忽略，不入库）；本目录只保存可复现的标注和指标。

## 抽样

- 87 张有餐食 + 13 张 VLM 判无餐食；按 5 个来源关键词分层：高校食堂-饭菜 26、大学食堂-菜品 24、学生食堂-打饭 21、午餐餐盘 16、套餐 13。
- 覆盖标注数量 0–8+ 样；100 行全部 `reviewed=Y`。
- 93 张有可用食材标注（3 张无餐食、4 张有餐食但无法辨认具体食材，不进入 P/R）。

## 当前 baseline（人工金标准）

| 指标 | 数值 |
|---|---:|
| 最佳阈值 | 0.10 |
| 精确率 | 18.7% |
| 召回率 | 21.3% |
| F1 | **0.199** |
| 完全命中 | 0% |
| Top-3 图命中 | 32.3% |
| 置信 >0.9 精确率 | 39.7% |

同一批 93 张用 VLM 标签算 F1 是 0.213，人工金标准 0.199——VLM 噪声只抬高约 0.014，低分是模型本身在真实中餐上弱。

> **评测口径**：0.199 / 0.10 是在**同一批 93 张图**上扫描阈值得到的最佳值（in-sample），不能当成独立验收成绩。独立验收要留出图片选阈值，或直接固定阈值（例如 FoodSeg103 的 0.78）在留出集上报指标。`score_on_annotations.py` 已支持 `--holdout-fraction` / `--split-seed` / `--fixed-threshold`；`gold100_metrics.json` 里的 `best` 也应这样解读。

## 怎么用

把 `gold100_reviewed.csv` 作为标注文件，图片目录指到 `data/cafeteria_web/images/`（按 `original_file` 匹配），运行：

```powershell
cd "D:\桌面\project\two-poles\Two-poles\food-trainning"
.\.venv\Scripts\python.exe tools\score_on_annotations.py --labels data\cafeteria_web\gold100\gold100_reviewed.csv --run runs\ing_unknown
```

注意：`score_on_annotations.py` 读的是 `has_food` / `ingredients` 列；人工复核 CSV 用的是 `human_*` 列，跑之前需要先把人工列映射成 `has_food` / `ingredients`（或直接用 `data/cafeteria_web/gold100/gold100_metrics.json` 里的口径复算）。

## 规则

- 只标能看见、能指认的独立食材；不从菜名推断；油/盐/糖/酱油默认不标。
- `human_ingredients` 只用 `gold_vocabulary.csv` 里的标准名；词表外的放 `human_extra`。
- 任何模型改动都在这个基准上比，不再新造 VLM 评测集。