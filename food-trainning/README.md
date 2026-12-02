# 独立食物识别模型（food-trainning）

> **实跑结果见 [RESULTS.md](RESULTS.md)**
> - 整道菜识别：Food-101 官方测试集 25,250 张上 **Top-1 86.17% / Top-5 96.85% / Macro-F1 86.12%**（12 轮、28 分钟，RTX 5060 Laptop 8 GB）。
> - 拆食材：在同一份 FoodSeg103 上对比过 **多标签（A）vs 检测（B）**，A 胜出（mAP 0.412 vs 0.226），见第 8 节。
> - **2026-11-28 重训复现**：Top-1 **86.13%** / Top-5 **96.99%** / Macro-F1 **86.08%**；拆食材 mAP 0.4457、开集未知检出 77.3%（原权重随 D 盘清理丢失，本目录是重训产物）。

用 EfficientNet-B0 + ImageNet 预训练权重微调：输入一张**以单道食物为主体**的照片，输出得分最高的前 3 个已知类别。

本工程**完全独立**：不 import `apps/web/`（旧 `UI/`）、不改现有项目任何文件，所有产物都落在本目录（当前仓库 `.gitignore` 第 32 行已忽略整个 `food-trainning/`）。
同目录的 `food-recognition-training.zip` 是最初的参考实现（已随 2026-11-27 D 盘清理丢失），本工程没有解压或复用它的代码。

## 0. 环境：项目内 `.venv` 已就绪

> **2026-11-28 恢复说明**：原 `D:\python` 环境已随 D 盘清理丢失；当前使用项目内 `.venv`（Python 3.13.18 + torch 2.11.0+cu128 + torchvision 0.26.0+cu128）。下面命令里的 `python` 请先执行 `.venv\Scripts\Activate.ps1`，或直接替换为 `.venv\Scripts\python.exe`。

本机实测（2026-11-26；2026-11-28 在原路径重建并重训）：

| 项 | 值 |
| --- | --- |
| Python | 3.13.18 @ `.venv\Scripts\python.exe`（项目内 venv；旧 `D:\python` 已丢失） |
| torch / torchvision | 2.11.0+cu128 / 0.26.0+cu128 |
| GPU | RTX 5060 Laptop 8 GB（sm_120，CUDA 可用） |
| 纯 GPU 训练速度 | EfficientNet-B0 @224、bs=64：**611 img/s**，峰值显存约 5.2 GB |
| 数据下载 | 4.65 GiB，16 线程分段 **9–11 MB/s**（单流只有 1 MB/s），MD5 与官方值一致 |

参考 zip 里那套 `py -3.12 -m venv` + `pip install torch --index-url .../cu128` 不必再执行；2026-11-28 已按上表版本在项目内 `.venv` 重建（约 3 GB）。
唯一前提是 `.\.venv\Scripts\python.exe food.py check` 能打印 GPU 名称与 `CUDA 自检 16`。

## 1. 30 秒自检

```powershell
cd "D:\桌面\project\two-poles\Two-poles\food-trainning"
.\.venv\Scripts\python.exe food.py check
.\.venv\Scripts\python.exe -m pytest -q   # 7 项离线自检，含 CPU 端到端训练，约 10 秒
```

## 2. Food-101 通用基线（101 类）

```powershell
# ① 下载 + MD5 校验 + 解压（约 20 分钟；中断后重跑会自动续传，已完成分块不重下）
python food.py download

# ② 建图像缓存（约 3 分钟，1.9 GB）：把图裁成 256×256 中心正方形，训练时 CPU 只剩解码
python food.py cache --dataset food101

# ③ 冒烟：每类 12 张、1 轮，确认能出权重
python food.py train --dataset food101 --epochs 1 --max-per-class 12 --workers 0 --run runs/smoke

# ④ 正式训练 12 轮（约 30 分钟；建议后台跑）
python food.py train --dataset food101 --epochs 12 --batch-size 64 --workers 6 `
    --loader process --image-cache data\cache-256-food-101 --run runs/food101

# ⑤ 独立测试（官方 test 25,250 张）+ 生成报告
python food.py test --dataset food101 --run runs/food101 --image-cache data\cache-256-food-101

# ⑥ 预测单张（走原始图片，和上线时一致）
python food.py predict --run runs/food101 "D:\照片\午饭.jpg"
```

- 训练集划分：官方 `train` 75,750 张中**按类确定性留出 10%** 做验证集（68,175 / 7,575）；官方 `test` 25,250 张只在第 ⑤ 步用一次。
- 验证集切分与 `--seed` 无关（种子由类名决定），换 seed 做对比实验时指标仍可比。
- 中断后接着跑：原命令原样加 `--resume`；改了数据或轮数就换新 `--run` 目录。

### 为什么需要 `cache` 和 `--loader`

这两步都是为了不让 GPU 空转，数字都是本机实测：

| 配置 | 单张成本 / 吞吐 | 说明 |
| --- | --- | --- |
| 原图 解码 + 随机裁剪 + ColorJitter | 10.3 ms/张 | 太慢 |
| 去掉 ColorJitter（hue 要转 HSV，占 5.5 ms） | 2.7 ms/张 | `light` 档默认配置 |
| 缓存图 + CPU 增强 | 线程载入 435 img/s（独立测）；进训练循环后只有 **165 img/s** | 线程受 GIL 限制 |
| 缓存图 + GPU 增强（`--gpu-aug auto`） | 增强本身 5.6 ms/批(64 张) | 把裁剪/翻转/亮度搬到 GPU |
| 进程 worker（`--loader process`） | **≈510 img/s** | 与 GPU 的 611 img/s 基本匹配 |

`--loader auto`（默认）会自动探测：能用进程 worker 就用，不能就回退线程并在日志里写明。
**注意**：本机沙箱禁止创建命名管道，进程 worker 会直接 `WinError 5`，此时只能用线程版（1200 万级像素/秒的差距就在这）。在不带这层限制的环境里 `--loader auto` 会自己选进程版。

## 3. 自建菜品路线（你真正会拍的中餐）

### 3.1 收集与标注

把照片按菜名放成"一层子目录 = 一个类"：

```
我的照片/
├── 番茄炒蛋/  IMG_0001.jpg  IMG_0002.jpg  …
├── 宫保鸡丁/  IMG_0101.jpg  …
└── 红烧肉/    IMG_0201.jpg  …
```

建议 **10–15 个常见、易标注**的类，每类约 100 张不同场次/来源的手机原图；类别边界要提前定死（"炒饭"和"蛋炒饭"算不算一类）。

### 3.2 一条命令完成去重、切分、体检

```powershell
python food.py prepare --src "D:\我的照片" --out data\my_dishes
```

它做四件事，都是为了"测试分数别注水"：

1. **去重**：SHA-256 完全相同 + dHash 汉明距离 ≤ 5 的近重复（重拍/裁剪/改尺寸），只留一张；
2. **按拍摄场次分组再切分**：EXIF 时间取整 10 分钟算一个场次，同一场次的图整体进 train 或 val 或 test —— 连拍跨组会让准确率凭空高几个点；若某类场次少于 3 个（例如整批图没有 EXIF），自动退化为逐张切分并**明确告警**；
3. **体检**：每类 <8 张报错、<20 张警告、空目录报错、类名去空格；
4. 产出 `dataset_report.md`（每类张数、丢弃明细）与 `dataset_manifest.csv`（逐图来源场次清单）。

### 3.3 训练与验收

```powershell
python food.py prepare --check --out data\my_dishes        # 随时复查目录树
python food.py train --dataset folder --data data\my_dishes --freeze-epochs 2 --epochs 20 --run runs/my_dishes
python food.py test  --dataset folder --data data\my_dishes --run runs/my_dishes
python food.py predict --run runs/my_dishes "D:\照片\今天的午饭.jpg"
```

- `--freeze-epochs 2`：前 2 轮只训分类头再全量解冻，小数据集更稳。
- 数据量少时加 `--aug strong`（RandAugment + RandomErasing）；此时载入不是瓶颈，用 CPU 增强即可（不加 `--image-cache`）。
- **验收只看独立 test**。首版可把 Top-1 ≥ 80%、Macro-F1 ≥ 0.75 当试验目标，同时报告每类样本数。

## 4. 产物（`runs/<名字>/`）

| 文件 | 内容 |
| --- | --- |
| `best.pt` | 最佳权重 + `classes`（类序即推理口径）+ `config` + `arch` + 指标 |
| `last.pt` | 最近一轮 + 优化器/调度器/scaler，供 `--resume` |
| `history.json` / `.csv` | 每轮训练损失、Top-1、Top-5、Macro-F1、耗时、img/s |
| `test_metrics.json` | 独立测试指标（0–1），含最佳轮次与 TTA 口径 |
| `test_confusion.csv` | 行=真实类、列=预测类（UTF-8 BOM，Excel 直接开） |
| `test_per_class.csv` | 逐类精确率/召回率/F1/支持数 |
| `rejection.json` | 拒识阈值（同分布精度校准，**不是开集检测**） |
| `curves.png` / `report.md` | 训练曲线与图文报告（环境、配置、逐轮、测试、逐类、混淆对、限制） |
| `run.log` / `command.txt` / `config.json` | 完整日志、原始命令、配置，便于复现 |

## 5. 常见问题

**载入很慢、GPU 利用率不高** → 先确认三件事：`--image-cache` 指向的是**正方形**缓存（`cache` 命令默认就是）、`--gpu-aug auto` 生效（日志会写 `train_transform: gpu`）、`--loader` 不是被迫回退线程（日志会写 `线程×N（进程 worker 不可用）`）。

**`--loader process` 报 `WinError 5`** → 当前环境禁止命名管道，去掉该参数用默认的线程版即可。

**显存不够** → `--batch-size 32`；换 `--arch efficientnet_b2` / `convnext_tiny` 时本来就该用 32。

**下载慢或断** → 重跑 `python food.py download`：分块存在 `data/.food-101.tar.gz.parts/`，已完成的不重下；要保留压缩包加 `--keep-archive`。

**PowerShell 的 `curl`/`Invoke-WebRequest` 下载失败** → 本机 PowerShell 的 TLS 被拦，下载一律用 `food.py download`（Python 侧正常）。

**`--resume` 报参数不一致** → 故意的：`config` 与 `classes` 变了就不能续训（否则验证集/类序错位）。换新 `--run`。

**能识别的只有已知类别** → 对未收录的菜、非食物、多菜合照，Top-3 依然会给分数。`rejection.json` 的阈值只是"同分布内"的精度校准，不是开集检测；业务侧必须允许用户改判。

**根目录两个 `pytest-cache-files-*` 目录删不掉** → pytest 早期在本机 ACL 下创建失败留下的空目录（已用 `-p no:cacheprovider` 关掉缓存，不会再生成）。它们权限异常、删不掉也不影响任何功能。

## 6. 自检覆盖

```powershell
python -m pytest -q               # 全部（含 CPU 端到端，约 10 秒）
python -m pytest -q -m "not slow" # 跳过端到端
```

覆盖：验证集切分确定性（与全局 seed 无关）、指标数学（含 Macro-F1 手算）、拒识阈值精度约束、`prepare` 精确去重与按场次切分、**全场次相同时的退化路径**、CPU 端到端 `train → test → predict`、单类别数据必须被拒。

## 7. 与参考 zip 的差异

| 方面 | 参考实现 | 本工程 | 原因 |
| --- | --- | --- | --- |
| 下载 | torchvision 单流 | 16 线程分段 + 逐块重试 + 续传 + MD5 | 实测 1.0 → 9–11 MB/s |
| batch | 32 | 64 | 实测 339 → 611 img/s |
| 验证集 | 随 `--seed` 变 | 按类名确定性留出 | 换 seed 的实验才可比 |
| 选轮次 | Top-1 | Macro-F1（可切回 top1） | 自建类不均衡时 top-1 掩盖小类 |
| 数据载入 | 进程 worker | 线程预取 + 进程 worker 自动择优 | 沙箱禁止管道时自动降级，不直接崩 |
| 图文预处理 | 无 | 256×256 中心正方形缓存 + GPU 批量增强 | CPU 增强受 GIL 限制，只有 GPU 的 1/4 |
| 小数据集 | 无 | `--freeze-epochs` + `--aug strong` | 10–15 类 × 100 张的标准做法 |
| 自建数据 | 手工分好目录 | `prepare` 自动去重/按场次切分/体检 | 防连拍跨组导致虚高 |
| 测试 | 单次 | 翻转 TTA + 逐类 P/R/F1 + 混淆对 + 拒识阈值 | 不只报一个 accuracy |
| 产物 | JSON/CSV | 另加 `report.md` + `curves.png` + `run.log` | 报告要能直接看 |

## 8. 食材级识别（拆一道菜里的食材）：A/B 实验

前面都是**整道菜识别**（一张图一个答案）。如果你要的是「这道菜里有哪几样食材」，那是另一个任务，
本工程里已经做过两条路线的对比，结论是**多标签分类（A）明显优于检测+分类（B）**。

```powershell
# ① 取数据（FoodSeg103：103 个食材级类别 + 像素掩码，train 4,983 / val 1,068 / test 1,067）
python tools\fetch_foodseg103.py

# ② 训练两臂 + 在同一测试集上比较 + 出报告（约 45 分钟；A 用 15 轮、B 用 8 轮）
$env:PYTHONPATH="."; python tools\run_ab_compare.py --epochs-a 15 --epochs-b 8 --runs runs\ab_compare

# ③ 只看已有结果的评估（不动权重）
$env:PYTHONPATH="."; python tools\run_ab_compare.py --skip-train --runs runs\ab_compare

# ④ 看某张图的实际输出（预测集合 vs 真值集合）
$env:PYTHONPATH="."; python tools\demo_ingredients.py --count 4
```

| 指标 | A 多标签 | B 检测 |
| --- | ---: | ---: |
| 测试集 mAP | **0.4117** | 0.2256 |
| macro-F1 | **0.3708** | 0.1925 |
| micro-F1 | **0.5543** | 0.4691 |
| 参数量 / 权重 | **4.1 M / 16.8 MB** | 19.5 M / 78.1 MB |
| 单图延迟（GPU） | **29.6 ms** | 38.8 ms |
| 训练耗时 | **10 分钟** | 32 分钟 |

结论：拆食材用 A。B 的定位 mAP@0.5 只有 0.3375，想靠它做份量估计会引入新的误差。
**但两条路的绝对值都还不能直接上线**（整套完全命中率 3.75%），正确用法是「给候选 + 用户勾选」，
与 `plan.md` 里"识别结果一律是候选、用户确认才落库"的既定口径一致。

完整推理、两个工作点、逐类 AP 与样例见 [RESULTS.md](RESULTS.md) 第 4 节和 `runs/ab_compare/compare.md`。

### 8.1 确定用 A 之后：加数据（合成样本 + 分辨率）

外部没有第二个食材级数据集（UECFoodPix 是菜名级、Nutrition5k 无食材标签），所以用**现有掩码造数据**：
`tools/make_synth.py` 把稀有类的实例按掩码抠出来、羽化边缘、缩放后贴到不含该类的背景图上。

```powershell
# 45 个稀有类各合成 100 张 → 训练集 4,983 → 9,483
python tools\make_synth.py --rare-threshold 60 --copies 100

# 最终配方：320px + 合成，不加类别平衡采样
$env:PYTHONPATH="."; python tools\train_ingredients.py --run runs\ing_final --size 320 --synth --epochs 22
```

| 配置 | test mAP | macro-F1 | micro-F1 |
| --- | ---: | ---: | ---: |
| 256 基线 | 0.4117 | 0.3708 | 0.5543 |
| 320 只有 | 0.4386 | 0.3911 | 0.5747 |
| 320 + 合成 + **平衡采样** | 0.4331 | 0.4033 | 0.5758 |
| 320 + 合成（不加平衡采样） | 0.4581 | 0.4133 | 0.5830 |
| **320 + 合成 + 22 轮（`runs/ing_final`）** | **0.4644** | 0.4094 | **0.5991** |

最终模型 vs 基线：mAP **+12.8%**、micro-F1 +8.1%、**整套完全命中率 3.75% → 9.56%**、
每图预测项数 4.73 → 3.08（真值 3.64，不再多报一堆）。

两条要记住的结论：

1. **合成数据确实有效，而且补在了该补的地方**：被补的 43 类平均 AP +0.034，未补的 58 类只 +0.009。
2. **类别平衡采样是负作用（−0.025 mAP）**：`pos_weight` 已经在损失里处理不平衡，再叠加超采样等于双重补偿。
   去掉之后 mAP 从 0.4331 回到 0.4581。

提高分辨率几乎免费：本机瓶颈在数据载入而不是 GPU，320px 的训练时长和 256px 基本一样（9.6 分钟 vs 10 分钟）。
但合成数据解决的是**样本量不足**，不是**域偏移** —— 你的食堂照片里出现 FoodSeg103 没有的菜时，合成再多也没用。

### 8.2 接入准备：类别映射 / 开集拒识 / 一条命令跑完

```powershell
# 一张照片 → 食材候选（中文名）+ 按类别分组 + 8 类覆盖 + 开集判断
python food.py ingest "D:\照片\午饭.jpg"
python food.py ingest "D:\照片\午饭.jpg" --json     # 给前端/机器用

# 模型配方
python tools\make_synth.py --rare-threshold 60 --copies 100      # 合成稀有类
python tools\make_unknown_pool.py                                 # 未知菜品池（训练/评测按类隔离）
$env:PYTHONPATH="."; python tools\train_ingredients.py --run runs\ing_unknown --size 320 --synth --unknown --epochs 22
$env:PYTHONPATH="."; python tools\calibrate_abstain.py --run runs\ing_unknown   # 标定开集拒识
python food.py ingest "D:\照片\午饭.jpg"                           # 端到端
```

- **类别映射**：`foodkit/mapping.py` 把 103 个英文类名映射成中文名 + 现有项目的 10 个 `FoodCategory`，
  103/103 全覆盖（蔬菜 31、水果 21、其他 14、谷薯 12、肉类 10…）。水产并入肉类；"8 类覆盖"取前 8 个，
  与 `UI` 的 `FOOD_CATEGORIES.slice(0, 8)` 同口径。pytest 里有一条断言守住这张表。
- **开集拒识**（`abstain.json`）：把「未收录」做成第 104 类后，**未知检出率 19.3% → 79.6%**
  （AUROC 0.961，阈值按已知图接受 95% 选）。代价是食材 mAP 0.4644 → 0.4426。
  取舍建议：用带未收录头的 `runs/ing_unknown`（`ingest` 已默认用它）——"少认一样"远比
  "把寿司说成胡萝卜还很有把握"好接受。马氏距离在两条路上都失效（AUROC 0.40~0.53），别再用。
- **别指望它自动落库**：整套完全命中率约 10%，正确用法是「给候选 + 人工确认」。

### 8.3 真实食堂照片库与域偏移测试

```powershell
# 采集（必应图片，需 cookie 会话）；自动去重 + 尺寸过滤
python tools\collect_cafeteria_photos.py --target 340

# 剔除白底/灰底商品图 → 生成联系表 → 人工筛（把不要的拖进 rejected/ 也算）
python tools\filter_cafeteria_photos.py --dir data\cafeteria_web\images --apply
python tools\make_contact_sheet.py --dir data\cafeteria_web\images

# 在整批真实照片上跑模型，出逐图 CSV 与汇总
$env:PYTHONPATH="."; python tools\eval_on_folder.py --dir data\cafeteria_web\images --run runs\ing_unknown
```

现有库：**150 张**（来自 76 个域名，`data/cafeteria_web/manifest_final.csv` 可逐张追溯来源）。
实测结果是这一轮最重要的发现之一：

| 指标 | FoodSeg103 | 真实食堂照片（阈值 0.78 / 0.50） |
| --- | ---: | ---: |
| 一张图识别出 0 样 | — | **54% / 46%** |
| 平均食材数/图 | ~5 | **1.21 / 1.97** |
| 被判为未收录 | — | **54%** |

**读法**：主食和常见蔬菜（米饭、鸡蛋、黄瓜、洋葱、青椒、番茄、鸡鸭肉、猪肉）能迁移；
但"红烧肉、地三鲜"这种**做法级的中餐菜名根本不迁移** —— 模型学的是食材，不是菜。
一半餐盘它选择沉默，这对产品是好事（不瞎报），但也意味着**离"拍照记一餐"还差真实数据**。

⚠️ 这些图是公开网页图片，**只在本机做内部评测、不再分发**；目录在 `.gitignore` 忽略范围内。

**标注 + 真实准确率**（用项目自带端点里的视觉模型 `zai-org/GLM-5.3-Flash`）：

```powershell
python tools\auto_label.py --dir data\cafeteria_web\images --out data\cafeteria_web\annotations.csv --concurrency 8
$env:PYTHONPATH="."; python tools\score_on_annotations.py --labels data\cafeteria_web\annotations.csv --run runs\ing_unknown
```

| 项 | 值 |
| --- | --- |
| 标注 | 150 张 → 136 张判为有餐食，平均 5.54 样/张 |
| 真实场景 F1（阈值 0.15） | **0.239**（精确率 0.241 / 召回率 0.237） |
| 对比 FoodSeg103 的 micro-F1 | 0.599 |
| 完全命中率 | **0%**（没有一张全部猜对） |
| 被判「未收录」 | 50% |
| **阈值必须重调** | 0.78 → **0.15**（沿用离线阈值召回率只剩 8%） |

标注是 VLM 生成的、非人工金标准（抽检发现它把影棚餐盘商品图也当成"有食物"），
所以 0.239 更接近"与 VLM 标注的一致度"；但方向和量级与 6.2 的结论互相印证。

### 8.4 DINOv2 + MLP 实验线（2026-11-30）

DINOv2 冻结特征 + 2 层 MLP 头，是目前真实场景候选召回最强的一版。提供三个 checkpoint：
- `dinov2_mlp`：103 类已知食材，食材质量最好，但没有开集头；
- `dinov2_unknown`：103 类 + 第 104 类「未收录」，单模型开集，但已知食材指标会下降；
- `dinov2_hybrid`：103 类食材头 + 复用 104 类头的未收录列，共享同一次 DINOv2 前向；**同时要食材质量和开集时用这个**。

```powershell
# 1) 抽特征（B0/DINOv2/CLIP；只需跑一次，约 10 分钟）
.\.venv\Scripts\python.exe tools\probe_pretrained.py

# 2) 用 DINOv2 特征训练 MLP 头 → runs/ing_dinov2_mlp/best.pt
.\.venv\Scripts\python.exe tools\train_dinov2_head.py

# 2b) 带未收录头 → runs/ing_dinov2_unknown/best.pt（会额外抽未知池特征）
.\.venv\Scripts\python.exe tools\train_dinov2_unknown.py

# 2c) 组合双头 → runs/ing_dinov2_hybrid/best.pt（推荐）
.\.venv\Scripts\python.exe tools\build_dinov2_hybrid.py

# 3) 推理：默认阈值来自 FoodSeg103 val；真实照片建议从 0.3 起试
.\.venv\Scripts\python.exe food.py ingest "照片.jpg" --backend dinov2_mlp --threshold 0.3
.\.venv\Scripts\python.exe food.py ingest "照片.jpg" --backend dinov2_unknown --threshold 0.3
.\.venv\Scripts\python.exe food.py ingest "照片.jpg" --backend dinov2_hybrid --threshold 0.3
```

| 方案 | FS test mAP | FS micro-F1 | gold100 最佳 F1 | gold Top-3 |
| --- | ---: | ---: | ---: | ---: |
| B0 微调基线 | 0.446 | 0.599 | 0.199 | 32.3% |
| DINOv2 + 线性头 | 0.536 | 0.601 | 0.193 | 46.2% |
| **DINOv2 + MLP** | **0.548** | **0.650** | **0.283** | **58.1%** |

开集方案对比：

| 开集方案 | 食材 gold F1 / Top-3 | 未知 AUROC | 未知检出 |
| --- | ---: | ---: | ---: |
| `dinov2_unknown`（104 类） | 0.221 / 54.8% | 0.941 | 72.7% |
| **`dinov2_hybrid`（103 食材头 + 104 未收录头）** | **0.283 / 62.4%*** | **0.941** | **72.7%** |
| B0 `ing_unknown` | 0.199 / 32.3% | 0.955 | 77.3% |

\* hybrid 的食材指标完全来自 103 类 checkpoint（seed 42，gold Top-3 62.4%）；三种子均值是 58.1%。

真实域重训未收录头（2026-12-02，`tools/train_real_unknown.py`）：

- 保留 `ing_dinov2_hybrid` 的 103 类食材头与 scaler，只重训 104 类头的未收录列：FoodSeg103 known train + 真实域 train（含增强）+ FoodSeg103 unknown_train；真实域 val 用于阈值，test/unknown_eval 只报告。
- `glm_negative` 的 13 张空标签图经人工查看都是食堂/餐柜食物场景，默认按「已知食物」参与训练（`--empty-label-policy known`），不再当负样本。
- 真实 test 的食堂子集接受率 **30.4% → 95.7%**，gold100 误拒率 **62.4% → 0%**，unknown_eval 未知检出 **72.7% → 74.0%**（AUROC 0.941 → 0.938）；整体真实 test 接受率 49.1% → 88.7%（web 果汁/水果仍有误拒）。
- checkpoint：`runs/ing_dinov2_hybrid_real_unknown/best.pt`；`demo_server.py` 默认优先加载，损坏时回退 `runs/ing_dinov2_hybrid/best.pt`。
- 未收录头现在只作低置信度标记：食材头有达到阈值（0.55）的候选就返回，unknown 只在候选旁提示「仅供参考」；只有食材头也为空时才显示未找到可靠候选。

注意：
- 0.283 是在 gold100 上重新选阈值得到的；直接用 FoodSeg103 val 的阈值迁移，gold F1 只有 0.189–0.266，**真实部署必须在真实照片上校准阈值**。
- Top-k 是阈值无关的，更适合候选 UI：Top-3 58.1%、Top-5 72.0%、Top-10 87.3%（B0 微调是 32.3%/37.6%/49.5%）。
- `dinov2_unknown` 的开集头：unknown_head AUROC **0.941**、未知检出 **72.7%** @94.9% 已知接受（B0 `ing_unknown` 是 0.955 / 77.3%）；代价是已知食材下降：FS test mAP 0.540、gold100 最佳 F1 0.221、Top-3 54.8%（103 类版是 0.548 / 0.283 / 58.1%）。
- 取舍：同时要食材质量和开集时用 **`dinov2_hybrid`**（推荐）：食材头保持 103 类（gold F1 0.283 / Top-3 62.4%），未知分数复用 104 类头的第 104 列（AUROC 0.941 / 72.7%），两个头共享同一次 DINOv2 前向。
- 不要用“独立二分类未知头”的实验版：它在留出未知类上 AUROC 0.95，但在完全隔离的 23 个未知类上只有 **0.586**（`tools/train_dinov2_dual.py`，未采用）；说明它对未知类的泛化不如 104 类多标签头。
- 未知评测集是 Food-101 的 23 个未覆盖类（1,610 张），与已知集（FoodSeg103）存在数据集风格差异，AUROC 可能偏乐观；真实食堂里的未知菜还需要另测。
- DINOv2 ViT-B/14 约 86M，适合服务端 GPU；手机端需要蒸馏/量化。
- 特征在 `data/cafeteria_web/probe/`、checkpoint 在 `runs/ing_dinov2_mlp/`、`runs/ing_dinov2_unknown/`、`runs/ing_dinov2_hybrid/`（都被 `.gitignore` 忽略）；代码工具 `tools/probe_pretrained.py`、`tools/train_dinov2_head.py`、`tools/train_dinov2_unknown.py`、`tools/build_dinov2_hybrid.py`、`foodkit/dinov2_head.py` 入库；`tools/train_dinov2_dual.py` 是未采用的二分类实验。

## 9. 边界（本工程明确不做）

- 不做份量/热量回归：单目照片给不出"有多少"，本模型只回答"是哪一类"。
- 不连现有项目、不出 ONNX/TFLite、不起服务：接入 `apps/web/`（旧 `UI/`）是下一轮的事，届时按 `plan.md §1.2` 的"VLM 打标 → 人工抽检 → 小分类器"口径对齐类目。
- Food-101 只是"管线可用"的基线：它的 101 类基本没有中餐，**不能**拿它的分数推断食堂照片的效果。