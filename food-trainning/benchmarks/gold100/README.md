# gold100：真实食堂照片人工复核基准

用途：固定一套人工复核过的真实食堂照片标注，作为食物识别模型在真实场景下的评测基准，不依赖 VLM 标签。

## 内容

| 文件 | 说明 |
|---|---|
| `gold100_reviewed.csv` | 100 张的复核结果：VLM 预标 + 人工修正（`human_ingredients` / `human_extra` / `reviewed`） |
| `gold_vocabulary.csv` | 模型支持的 103 个标准中文食材名 + 类别 |
| `gold100_metrics.json` | 以人工标注为基准的指标快照 |

图片本身位于本机数据目录（`.gitignore` 忽略，不入库）；本目录只保存可复现的标注与指标。

## 抽样

- 87 张有餐食 + 13 张无餐食；按来源关键词分层。
- 100 行全部完成人工复核。
- 93 张有可用食材标注（3 张无餐食、4 张有餐食但无法辨认具体食材，不进入 P/R 计算）。

## 指标口径

| 指标 | 数值 |
|---|---:|
| 最佳阈值 | 0.10 |
| 精确率 | 18.7% |
| 召回率 | 21.3% |
| F1 | 0.199 |
| 完全命中 | 0% |
| Top-3 图命中 | 32.3% |
| 置信 >0.9 精确率 | 39.7% |

说明：

- 该结果基于同批图片扫描阈值，属于 in-sample 参考值，不能当作独立测试成绩；独立评测应留出图片选阈值，或使用固定阈值在留出集上报告。
- `score_on_annotations.py` 支持 `--holdout-fraction` / `--split-seed` / `--fixed-threshold`。

## 使用方式

把 `gold100_reviewed.csv` 作为标注文件，图片目录指到本机数据目录（按 `original_file` 匹配），运行：

```powershell
cd food-trainning
.\.venv\Scripts\python.exe tools\score_on_annotations.py --labels benchmarks\gold100\gold100_reviewed.csv --run runs\ing_unknown
```

注意人工复核 CSV 使用 `human_*` 列，`score_on_annotations.py` 读取 `has_food` / `ingredients` 列；运行前需映射列名或使用已有指标快照复算。

## 标注规则

- 只标能看见、能指认的独立食材；不从菜名推断；油/盐/糖/酱油默认不标。
- `human_ingredients` 只用 `gold_vocabulary.csv` 里的标准名；词表外的放 `human_extra`。
- 模型改动都应在该基准上比较。
