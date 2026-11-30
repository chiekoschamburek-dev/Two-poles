# 两仪 · 演示版

左侧的运动区有「跟练」和「动作分析」，右侧的饮食区有「拍照识别」。打开网页即可使用。

| 页面 | 操作 |
| --- | --- |
| 跟练 `/` | 选择深蹲、坐站或站姿弯举，打开摄像头后查看骨架和完成次数。 |
| 动作分析 `/analysis` | 选择本地动作视频，确认动作和视角，查看次数或步态、规则提示、关键帧及运动学曲线。 |
| 拍照识别 `/food` | 在手机上拍照，或选择本地图片。模型列出可能的食材，低置信度时提示重拍。 |

## 本机启动

需要 Node.js 24 和有 PyTorch 的 Python 环境。

```sh
npm ci --prefix apps/web
npm run dev
```

打开终端显示的本机网址。浏览器在本机处理摄像头和视频，照片通过本机的 Python 服务推理。手机局域网访问可用 `npm run dev -- --host 0.0.0.0`。手机浏览器实时跟练需要 HTTPS，并应让同源的 `/api/food` 代理到 Python 服务。

食物服务默认从 `food-trainning/runs/ing_dinov2_hybrid/best.pt` 读项目自训权重。新签出时需要复制这份本地训练产物，或用 `DEMO_FOOD_CHECKPOINT` 指定路径。DINOv2 主干首次使用时需要已缓存的 timm 权重或联网下载。

已有训练环境可直接复用。新建仅用于演示的环境时，装 PyTorch、torchvision、timm、NumPy 和 Pillow 即可。以下是 Windows PowerShell 的 CPU 环境示例。

```powershell
py -m venv food-trainning/.venv
food-trainning/.venv/Scripts/python.exe -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
food-trainning/.venv/Scripts/python.exe -m pip install timm numpy pillow
```

脚本会自动发现 `food-trainning/.venv`。可选环境变量如下。

| 变量 | 用途 |
| --- | --- |
| `DEMO_PYTHON` | 指定其他虚拟环境中的 Python 可执行文件路径。 |
| `DEMO_FOOD_CHECKPOINT` | 指定自训权重文件。 |
| `DEMO_FOOD_DEVICE` | 默认使用 `cpu`，亦可指定已配置的设备，例如 `cuda:0`。 |
| `DEMO_FOOD_PORT` | Python 服务端口，默认 `8789`，开发和预览共用。 |

## 验证

- `npm run check` 检查前端类型、动作自检、合成序列、冻结夹具回放以及正式构建。
- `npm run build` 后运行 `npm run preview`，同时启动构建版网页和食物服务。
- `npm run food:serve` 单独启动模型服务。健康检查为 `GET /api/food/health`。
- 食物模型的训练、评测和类别映射见 [food-trainning](food-trainning/README.md)。

## 动作分析回放

在动作分析结果或预检拒绝页选「导出关键点记录」。JSON 记录粗扫、预检精扫和正式分析各自的区间、采样时间、关节坐标、可见度、缓存来源和算法版本。原始画面留在浏览器中。

在演示仓库根目录回放这份 JSON。

```powershell
npm run eval:trace -- 'C:/path/to/twopoles-motion-trace.json' --compare
```

回放直接使用已有关键点。命令分别比较粗扫得出的采样决策、预检结果和正式分析结果。`--compare` 在发生差异时返回非零退出码。去掉此选项可在改动算法后输出新结果，方便核查次数、重复边界和规则结果的变化。预检拒绝的记录包含前两阶段。

食物模型的裁剪对照、标注来源和复现命令见 [食堂照片实验](food-trainning/benchmarks/gold100/demo-framing.md)。

公开实拍的拒识阈值验收、固定清单与复现方法见 [公开食材拒识实验](food-trainning/benchmarks/public-food-acceptance/README.md)。

重训未知输出与两个独立判断的比较见 [难负样本拒识实验](food-trainning/benchmarks/food-rejection-refit/README.md)。
