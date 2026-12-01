# 混合餐盘拒识校准

从 Nutrition5k 选取同时含有至少一种词表内食材和一种词表外食材的俯拍图。根据原始餐盘元数据的 12 克门槛筛除少量配料，并检查餐盘在画面中可见。食材标签记录在固定清单中，标签完整度受元数据和筛选规则限制。按 UTC 拍摄日期分组并排除前两轮使用过的 Nutrition5k 日期，得到 21 张校准图和 20 张锁定测试图。复用上一轮难负样本的其他已知食物、纯表外食物和非食物作为对照，沿用其各自的校准和测试划分。 [Nutrition5k](https://github.com/google-research-datasets/Nutrition5k)

固定演示版主干、食材分类头、中心裁剪和 0.70 食材输出阈值。以浏览器生成的 JPEG 为输入，对照原权重阈值、重新选择整图阈值，以及允许最高食材分达到单独阈值时放行的配置。校准时对已知食物整体和混合图分别施加 20% 误拒上限，在通过该约束的配置中优先兼顾两类负样本检出。纯表外食物和非食物的验收目标均为至少 70% 检出。参数仅由校准组选择。

## 锁定测试

| 配置 | 已知图误拒 | 新混合图误拒 | 表外食物检出 | 非食物检出 | 端到端食材 F1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 演示原阈值 | 9/55 | 4/20 | 9/13 | 5/12 | 0.392 |
| 校准整图阈值 | 3/55 | 2/20 | 4/13 | 2/12 | 0.393 |
| 校准整图阈值＋高食材分放行 | 6/55 | 4/20 | 4/13 | 10/12 | 0.395 |

重新选择整图阈值让更多混合图得以放行，同时降低了两类负样本的检出。高食材分放行方案提升了这批非食物的检出，表外食物仍有较多漏检。两种候选均未通过校准与测试的共同验收，演示服务继续使用原 checkpoint。样本主要来自固定俯拍设备，负样本来自已有对照集。这些结果用于诊断当前分数与阈值的取舍。

## 复现

下载本目录 [混合餐盘清单](manifest.csv) 和 [已有对照清单](../food-rejection-refit/manifest.csv) 中的照片。按 [浏览器预处理方法](../public-food-acceptance/README.md#复现) 生成对应的 JPEG。以下命令从 `food-trainning` 目录运行。

```powershell
./.venv/Scripts/python.exe -m tools.calibrate_mixed_food `
  --mixed-manifest benchmarks/mixed-food-rejection/manifest.csv `
  --mixed-images ../artifacts/mixed-food/photos `
  --mixed-browser-inputs ../artifacts/mixed-food/browser-inputs `
  --control-manifest benchmarks/food-rejection-refit/manifest.csv `
  --control-images ../artifacts/hard-negative-food/photos `
  --control-browser-inputs ../artifacts/hard-negative-food/browser-inputs `
  --checkpoint runs/ing_dinov2_hybrid/best.pt `
  --output benchmarks/mixed-food-rejection/metrics.json `
  --device cuda:0
```

[详细数据、校准参数与校验哈希](metrics.json)
