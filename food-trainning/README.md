# 独立食物识别模型（food-trainning）

本目录是独立的食物识别训练与评测工程：用 EfficientNet-B0（ImageNet 预训练）或 DINOv2 特征 + MLP 头做整道菜分类与食材级多标签识别。代码、文档与基准入库；数据集、权重、缓存与虚拟环境留在本机，不入库。

## 1. 路线概览

| 路线 | 任务 | 方法 |
|---|---|---|
| 整道菜识别 | 一张图一个菜名 | EfficientNet-B0 微调（Food-101 101 类），或自建菜名目录训练 |
| 食材级识别 | 一张图多个食材 | 多标签分类头（103 类 FoodSeg103 食材） |
| 开集拒识 | 判断是否属于已知 103 类 | 104 类多标签头中的“未收录”列（hybrid 复用） |
| 特征路线 | 小样本/快速迭代 | DINOv2 ViT-B/14 冻结特征 + 轻量 MLP 头 |

识别路线共用 `food.py` 统一命令行；训练产物写到 `runs/<名字>/`。实验指标与对比结论见 [RESULTS.md](RESULTS.md)。

## 2. 环境与自检

- Python 3.13 + PyTorch（CUDA 可选）+ torchvision；依赖见 `requirements.txt`。
- 项目内 `.venv` 可直接使用；若无环境，按 `requirements.txt` 创建 venv 并安装对应 CUDA 版本的 PyTorch。

```powershell
.\.venv\Scripts\python.exe food.py check      # 环境与 GPU 自检
.\.venv\Scripts\python.exe -m pytest -q       # 离线自检（含 CPU 端到端训练）
```

## 3. 整道菜识别（Food-101 基线）

```powershell
python food.py download                                     # 下载并校验数据集
python food.py cache --dataset food101                      # 生成 256×256 中心裁剪缓存
python food.py train --dataset food101 --epochs 12 --batch-size 64 --workers 6 --loader process --image-cache data\cache-256-food-101 --run runs/food101
python food.py test --dataset food101 --run runs/food101 --image-cache data\cache-256-food-101
python food.py predict --run runs/food101 "照片.jpg"
```

- 训练集从官方 train 按类确定性留出 10% 作为验证集（种子由类名决定，与 `--seed` 无关）；官方 test 只在最终测试使用。
- 中断后可在原命令加 `--resume` 续训；修改数据或轮数时应换新的 `--run` 目录。
- `cache` + `--loader process` 用于避免数据载入成为 GPU 瓶颈；`--loader auto` 会探测进程 worker，不可用时回退线程。
- 可选 `--gpu-aug auto` 将裁剪、翻转与亮度调整搬到 GPU。
- 默认采用 AdamW、余弦退火、label smoothing 与混合精度，按 Macro-F1 选择最佳轮次。

## 4. 自建菜品路线

按“一层子目录 = 一个类”整理照片：

```powershell
python food.py prepare --src "照片目录" --out data\my_dishes
python food.py prepare --check --out data\my_dishes
python food.py train --dataset folder --data data\my_dishes --freeze-epochs 2 --epochs 20 --run runs/my_dishes
python food.py test  --dataset folder --data data\my_dishes --run runs/my_dishes
python food.py predict --run runs/my_dishes "照片.jpg"
```

`prepare` 的处理：

1. 去重：SHA-256 完全相同 + dHash 汉明距离很小的近重复只保留一张；
2. 按拍摄场次分组切分：同一场次的图片整体进入 train/val/test，避免连拍跨组导致测试虚高；缺少 EXIF 时退化为逐张切分并告警；
3. 体检：空目录或样本过少报错/告警；
4. 输出 `dataset_report.md` 与 `dataset_manifest.csv`。

`--freeze-epochs` 先冻结主干训练分类头再解冻；小数据集可加 `--aug strong`。验收只使用独立 test 集，并同时报告每类样本数。

## 5. 产物与常见问题

`runs/<名字>/` 主要内容：

| 文件 | 内容 |
|---|---|
| `best.pt` | 最佳权重 + 类别列表 + 配置 + 架构 + 指标 |
| `last.pt` | 最近一轮权重与优化器状态，供 `--resume` |
| `history.json` / `.csv` | 每轮训练损失、Top-1、Top-5、Macro-F1、耗时 |
| `test_metrics.json` / `test_per_class.csv` / `test_confusion.csv` | 独立测试指标、逐类指标与混淆矩阵 |
| `rejection.json` | 同分布精度校准的拒识阈值（不是开集检测） |
| `report.md` / `curves.png` / `run.log` / `config.json` | 图文报告与复现信息 |

常见问题：

- 载入慢或 GPU 利用率低：确认缓存目录为正方形缓存、`--gpu-aug` 生效、使用进程 worker。
- 显存不足：降低 `--batch-size` 或换更小骨干。
- 下载中断：重跑下载命令会续传分块。
- `--resume` 参数不一致：配置或类别变化后不允许续训，应使用新的 `--run`。
- 已知类别外的照片：分类器仍会给 Top-3 分数，业务侧必须允许用户改判；拒识阈值只是同分布精度校准。

## 6. 食材级识别

食材识别回答“这张照片包含哪些食材”。数据使用 FoodSeg103（103 个食材级类别与像素掩码，train 4,983 / val 1,068 / test 1,067，平均每图约 3.64 类）。

### 6.1 任务口径与方案

- 任务统一为“这张照片包含哪些类别”，不要求框的位置；
- 多标签分类（每类 sigmoid）与检测器（每类取最高分框）在同一数据与测试集上对比，多标签方案更优：模型更小、更快、训练成本更低，指标也更高；
- 阈值都在验证集上选，测试集只用于出成绩；
- 长尾类别样本少，提升主要依赖补数据与合适的数据增强。

```powershell
python tools\fetch_foodseg103.py
python tools\make_synth.py --rare-threshold 60 --copies 100     # 用掩码合成稀有类样本
$env:PYTHONPATH="."; python tools\train_ingredients.py --run runs\ing_final --size 320 --synth --epochs 22
```

数据增强与训练要点：

- 输入采用 320px 分辨率；
- 用现有掩码把稀有类实例贴到背景图上合成样本，提升被补类表现；
- 类别不平衡已由 `pos_weight` 处理，不叠加类别平衡采样（过度补偿会降低 mAP）；
- 合成数据解决样本量不足，不解决域偏移：训练集中没有的新菜仍需真实数据补充。

### 6.2 类别映射与端到端推理

```powershell
python food.py ingest "照片.jpg"
python food.py ingest "照片.jpg" --json
```

- `foodkit/mapping.py` 把 103 个英文类名映射到中文名与项目的 10 个 `FoodCategory`，全部覆盖并与前端类别口径一致（水产并入肉类；8 类覆盖取前 8 个）；
- `ingest` 输出食材候选、按类别分组、覆盖分析与开集判断；
- 整套完全命中率仍不高，正确用法是“给候选 + 用户确认”，不自动落库。

### 6.3 开集拒识（未收录食材）

- 单纯用已知类概率阈值做开集检测效果有限；马氏距离在两条特征路线上均失效，不采用；
- 把“未收录”作为第 104 类训练多标签头，以留出的未知菜类别评测，未知评分显著优于 max_prob；
- `dinov2_unknown`：单模型 103 已知类 + 第 104 未收录类；
- `dinov2_hybrid`：103 类食材头 + 复用 104 类头的未收录列，共享一次特征前向，同时兼顾食材质量与开集能力；
- 拒识阈值按“已知图接受率”目标在真实域验证集上校准。

### 6.4 真实域测试与阈值

- FoodSeg103 上学到的食材特征在真实食堂照片上存在域偏移：常见主食与蔬菜可迁移，做法级中餐菜名不迁移；
- 真实照片上概率分布整体变平，阈值必须在真实域验证集重新校准，不能直接沿用 FoodSeg103 的验证阈值；
- 公开网页图片只在本机做内部评测、不分发，目录在 `.gitignore` 忽略范围内；
- gold100 人工复核基准用于真实场景比较，详见 [benchmarks/gold100/README.md](benchmarks/gold100/README.md)。

## 7. DINOv2 特征路线

冻结 DINOv2 ViT-B/14 特征后训练轻量 MLP 头，提供三类 checkpoint：

- `dinov2_mlp`：103 类食材，食材指标最好，无开集头；
- `dinov2_unknown`：103 类 + 第 104 未收录类，单模型开集，已知食材指标略降；
- `dinov2_hybrid`：食材头 + 未收录列组合，推荐同时需要食材质量与开集能力时使用。

```powershell
.\.venv\Scripts\python.exe tools\probe_pretrained.py
.\.venv\Scripts\python.exe tools\train_dinov2_head.py
.\.venv\Scripts\python.exe tools\train_dinov2_unknown.py
.\.venv\Scripts\python.exe tools\build_dinov2_hybrid.py
.\.venv\Scripts\python.exe food.py ingest "照片.jpg" --backend dinov2_hybrid --threshold 0.3
```

要点：

- 开集头以“未收录”类为训练目标，阈值在真实域验证集校准；不同方案结果见 [RESULTS.md](RESULTS.md)；
- Top-k 指标与阈值无关，更适合作为候选 UI 的召回上限；
- DINOv2 ViT-B/14 约 86M 参数，适合服务端 GPU，移动端需要蒸馏/量化；
- `tools/train_dinov2_dual.py` 是未采用的二分类未知头实验。

## 8. 数据与产物位置

- 数据集、缓存、特征、权重与虚拟环境都在本机，不入库；`.gitignore` 仅保留代码、文档与基准。
- 仓库内的基准文件：`benchmarks/gold100/`（人工复核标注与指标快照）。
- 代码索引：
  - `food.py`：命令行入口（download / cache / prepare / train / test / predict / ingest / check）
  - `foodkit/`：数据、模型、增强、度量、多标签头、DINOv2 头、开集拒识、映射、报告等
  - `tools/`：各类训练、评测、合成、采集与特征抽取脚本
  - `tests/`：离线自检

## 9. 明确不做

- 不做份量/热量回归：单目照片无法给出准确重量，模型只回答“是什么”。
- 不直接连生产前端：模型输出应作为候选，由前端用户确认后落库。
- 不提供在线服务或移动端推理产物；上线前需要导出格式（ONNX/TFLite 等）与真实域数据再训练。
