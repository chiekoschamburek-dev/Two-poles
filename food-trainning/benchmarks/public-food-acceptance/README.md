# 公开实拍食材拒识验收

## 图片与标注

Nutrition5k 提供实际拍摄的餐盘俯视图和逐盘食材记录。本次在已发布俯拍图中按 UTC 采集日期划分校准与测试，限制同类和同日取样，避开同一类别内间隔小于 120 秒的连续扫描。食材按演示版词表映射，混合图仅抽取能可靠映射主体食材的盘子。抽取的词表外食物如菠菜、燕麦粥、抱子甘蓝仍属于真正的食物。 [Nutrition5k 数据和许可](https://github.com/google-research-datasets/Nutrition5k) · [原论文](https://openaccess.thecvf.com/content/CVPR2021/html/Thames_Nutrition5k_Towards_Automatic_Nutritional_Understanding_of_Generic_Food_CVPR_2021_paper.html)

84 张 Nutrition5k 原图逐张检查了官方标签与可见内容的一致性。11 张因对照冲突或映射含混排除，保留原标注及排除理由供复核。人工标注来自数据发布者，二次图像复核由 Codex 完成。补充的 10 张 Open Images 非食物照片由官方人工确认 `Food=0`，再复核画面，剔除了有饮品或餐食嫌疑的候选。实际评分包括 43 张校准图和 40 张锁定测试图。 [Open Images 人工标签口径](https://storage.googleapis.com/openimages/web/download_v7.html#image-level-labels)

## 决策方法

在 Chromium 中调用演示页实际使用的 `prepareModelImage`，得到上传前的 JPEG。固定自训 DINOv2 双头、中心裁剪和最多 8 个候选。校准集选择拒识阈值，再按校准集端到端 F1 选择食材阈值。测试集只评估固定的原阈值与校准候选。

本轮试验目标为已知误拒率不超过 20%，以及出现的每一种未知类型的检出率至少 70%。候选在校准集找不到符合约束的阈值时，仅报告平衡已知接受率和最差未知类型检出率的诊断点。上线判断需要结合实际手机拍摄域和完整标注。

## 锁定测试结果

| 指标 | 演示默认阈值 | 校准诊断点 |
| --- | ---: | ---: |
| 已知食物误拒 | 2/21 | 0/21 |
| 词表外食物检出 | 5/13 | 0/13 |
| 非食物检出 | 1/6 | 1/6 |
| 端到端食材 F1 | 0.451 | 0.561 |
| 食材阈值 | 0.70 | 0.95 |
| 已知分阈值 | 0.5851 | 0.0111 |

校准集没有可同时达到两项目标的分数切点，锁定测试也没有达到这两个目标。候选的食材 F1 较高，但漏过了锁定测试的 13 张词表外食物。候选阈值用于诊断，暂无合格的上线候选。

这批公开照片提供了真实、可追溯的外部测试。Nutrition5k 以固定机位的单食材餐盘为主，Open Images 非食物照片只有 6 张进入测试。结果反映该取样下的具体错误，实际手机拍摄的食堂混合菜仍需要单独验收。

## 复现

从仓库根目录下载清单选定的原图。照片放在忽略目录，清单保留来源和 SHA-256。

```powershell
$artifactRoot = Join-Path $PWD 'artifacts/public-food-acceptance'
$photos = Join-Path $artifactRoot 'photos'
$inputs = Join-Path $artifactRoot 'browser-inputs'
$bench = 'food-trainning/benchmarks/public-food-acceptance'
New-Item -ItemType Directory -Force $photos | Out-Null
Import-Csv "$bench/manifest.csv" | ForEach-Object {
  curl.exe --fail --silent --show-error -o (Join-Path $photos $_.file) $_.source_url
  if ($LASTEXITCODE -ne 0) { throw "下载失败 $($_.file)" }
}
```

另开终端运行 `npm --prefix apps/web run dev -- --port 5177`。用已安装的 Playwright 和 Chromium 生成与演示页一致的 JPEG。环境没有默认 Chromium 时，可用 `DEMO_CHROME_PATH` 指向已安装的 Chrome。可用 `DEMO_PLAYWRIGHT_PATH` 指向本机的 Playwright 包目录。

```powershell
node food-trainning/tools/prepare_food_acceptance_inputs.mjs "$photos" "$inputs"
cd food-trainning
./.venv/Scripts/python.exe -m tools.eval_food_acceptance `
  --manifest benchmarks/public-food-acceptance/manifest.csv `
  --images "$photos" `
  --browser-inputs "$inputs" `
  --checkpoint runs/ing_dinov2_hybrid/best.pt `
  --output benchmarks/public-food-acceptance/metrics.json
```

[公开图片和标注清单](manifest.csv) · [逐项结果和哈希](metrics.json)
