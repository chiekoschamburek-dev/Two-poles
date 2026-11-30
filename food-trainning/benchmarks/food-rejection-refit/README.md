# 食材拒识难负样本实验

## 数据与隔离

从 Nutrition5k 的拍摄目录抽取同机位对照，例如词表内的西兰花和米饭，以及词表外的菠菜、红薯和燕麦粥。Open Images 提供扩展的食材与环境照片，非食物候选使用人工标注的 `Food=0` 并做画面复核。Nutrition5k 标注来自数据发布者，Open Images 使用官方验证标签。Codex 检查画面与标注的一致性，补记少量明显可见食材。含饮品的非食物候选、混入已收录食材的纯词表外候选和标签不确定照片记录在清单且排除评分。 [Nutrition5k](https://github.com/google-research-datasets/Nutrition5k) · [Open Images](https://storage.googleapis.com/openimages/web/download_v7.html#image-level-labels)

| 划分 | 已收录 | 纯词表外 | 非食物 | 可评分 |
| --- | ---: | ---: | ---: | ---: |
| 训练 | 49 | 23 | 13 | 85 |
| 校准 | 35 | 10 | 9 | 54 |
| 锁定测试 | 35 | 13 | 12 | 60 |

Nutrition5k 按 UTC 采集日期分组，避开靠近上一轮纳入清单的拍摄时间，锁定测试也避开上轮测试日期。Open Images 按图像编号分组。脚本检查图像哈希、批次和标注的词表外食材在训练、校准、测试之间的重叠，并检查本轮与上轮测试的批次交集。纯词表外图片和含词表内外食材的混合图片按同一类别规则划分。混合图只要有词表内食材，就计作应接受。图像 SHA-256、原始标签和复核决定保存在清单。

## 训练与比较

固定现有自训 DINOv2、特征标准化、中心裁剪、103 类食材头及 0.70 的食材输出阈值。图片走演示页面的 Chromium JPEG 预处理。B 用样本加权的二元交叉熵重拟合现有 104 类头的最后一个输出，使用 L2 约束贴近原权重。未知头的隐藏层和前 103 个输出保持冻结。C 在同一份隐藏特征上拟合食物判断和词表覆盖判断，以二者分数乘积表示已知食材证据。

- A 默认使用原 checkpoint 的拒识阈值。
- A 校准保留未知分数，只在校准集选拒识阈值。
- B 用重拟合后的未知分数。
- C 用两项判断的乘积。

三个重新校准的方案使用同一阈值选择规则。验收目标为已知误拒率 ≤20%、词表外食物和非食物各检出 ≥70%。达不到时同时报告诊断阈值、分类别检出和与阈值无关的 AUROC。B 导出兼容 `dinov2_hybrid` 的候选 checkpoint。C 用于对照评测。

## 锁定测试

| 方案 | 已收录食物误拒 | 词表外食物检出 | 非食物检出 | 端到端食材 F1 |
| --- | ---: | ---: | ---: | ---: |
| A 原版默认 | 5/35 | 9/13 | 5/12 | 0.449 |
| A 只校准 | 0/35 | 0/13 | 0/12 | 0.438 |
| B 重拟合未知输出 | 9/35 | 11/13 | 11/12 | 0.484 |
| C 拆成两项判断 | 30/35 | 13/13 | 12/12 | 0.200 |

B 提升了未知分数的排序表现。已收录食物与词表外食物区分的 AUROC 从 0.732 升至 0.881，与非食物区分的 AUROC 从 0.600 升至 0.855。B 在校准集没有可同时满足目标的阈值，锁定测试的已收录误拒为 25.7%，高于本轮 20% 目标。C 的已收录误拒达 85.7%。B 权重保留用于离线实验。

锁定测试的 13 张词表外照片来自 3 类，其中石榴 10 张。另外只有 1 张在词表内外同时有标注的混合图。Open Images 的食材标签可能偏稀疏，端到端 F1 用于对照实验。手机拍摄的中式混合菜和更多词表外类别仍需覆盖。

## 上一轮数据复查

保持 B 在本轮校准得到的阈值，加载候选 checkpoint 对上一轮固定测试照片复查。该批次用于检查兼容性和表现变化。已收录误拒从 2/21 升到 5/21，词表外检出从 5/13 升到 11/13，非食物检出从 1/6 升到 2/6，端到端 F1 从 0.451 升到 0.517。 [复查结果](prior-regression.json)

## 复现

按 [公开实拍验收](../public-food-acceptance/README.md#复现) 的命令下载本目录清单中的原图，并生成浏览器 JPEG。将该命令的清单换成 `food-trainning/benchmarks/food-rejection-refit/manifest.csv`。在 `food-trainning` 目录中运行以下命令。

```powershell
./.venv/Scripts/python.exe -m tools.train_food_rejection `
  --manifest benchmarks/food-rejection-refit/manifest.csv `
  --images "$photos" `
  --browser-inputs "$inputs" `
  --checkpoint runs/ing_dinov2_hybrid/best.pt `
  --prior-manifest benchmarks/public-food-acceptance/manifest.csv `
  --candidate "$artifactRoot/candidate/best.pt" `
  --output benchmarks/food-rejection-refit/metrics.json `
  --device cuda:0 --batch-size 12
```

可用 `--device cpu` 在 CPU 上运行。 [图像清单](manifest.csv) · [原始实验结果](metrics.json)
