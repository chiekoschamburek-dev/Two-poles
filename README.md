# 两仪 · 演示版

首页双栏并排。左侧运动区上方是「跟练」，下方是「动作分析」。右侧整栏是「拍照识别」入口。

| 页面 | 操作 |
| --- | --- |
| 跟练 `/execution` | 选择深蹲、坐站或站姿弯举，打开摄像头后查看骨架和完成次数。 |
| 动作分析 `/analysis` | 选择本地动作视频，查看测量和规则提示，也可点「生成分析建议」获取 GLM 解读。 |
| 拍照识别 `/food` | 在手机上拍照，或选择本地图片。模型列出可能的食材，低置信度时仍列出候选并提示仅供参考。 |

## 本机启动

需要 Node.js 24 和有 PyTorch 的 Python 环境。

```sh
npm ci --prefix apps/web
npm run dev
```

打开终端显示的本机网址。浏览器在本机处理摄像头和视频，照片通过本机的 Python 服务推理。手机局域网访问可用 `npm run dev -- --host 0.0.0.0`。手机浏览器实时跟练需要 HTTPS，并应让同源的 `/api/food` 代理到 Python 服务。

食物服务优先从 `food-trainning/runs/ing_dinov2_hybrid_real_unknown/best.pt` 读真实域重训的未收录头；文件不存在时回退 `runs/ing_dinov2_hybrid/best.pt`。新签出时需要复制对应的本地训练产物，或用 `DEMO_FOOD_CHECKPOINT` 指定路径。DINOv2 主干首次使用时需要已缓存的 timm 权重或联网下载。

本机存在 `food-trainning/runs/ing_dinov2_localized/best.pt` 时，服务在整图通过拒识后补查番茄、鸡蛋、土豆和绿叶菜。局部头复用 DINOv2 主干，对相邻图像块和放大的局部重新打分。重新训练时，从 `food-trainning` 目录运行以下命令，并将数据路径替换为已有的 FoodSeg103 标注目录。

```powershell
./.venv/Scripts/python.exe -m tools.train_localized_ingredients --data 'D:/path/to/foodseg103' --thresholds benchmarks/localized-ingredients/thresholds.json
```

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
| `DEMO_FOOD_CHECKPOINT` | 指定自训权重文件；默认优先真实域 unknown 头，缺失时回退 hybrid。 |
| `DEMO_FOOD_DEVICE` | 默认使用 `cpu`，亦可指定已配置的设备，例如 `cuda:0`。 |
| `DEMO_FOOD_PORT` | Python 服务端口，默认 `8789`，开发和预览共用。 |

## GLM 动作解读

动作分析完成后点击「生成分析建议」。浏览器发送动作名称、拍摄视角、测量值、规则关注项和证据限制的摘要。原始视频、截图、关键点坐标和文件名留在设备上。

`npm run dev` 和 `npm run preview` 通过同源的 `POST /api/motion/interpret` 请求 GLM。已有 `apps/web/.env` 中的 `LLM_DEFAULT_BASE_URL`、`LLM_DEFAULT_API_KEY` 和 GLM 模型名可直接复用，独立 Git 工作目录也能读取主目录的配置。也可在终端环境或项目根目录的 `.env.local` 配置以下变量。

| 变量 | 用途 |
| --- | --- |
| `MOTION_GLM_API_KEY` | GLM 服务端密钥，也可使用 `ZHIPUAI_API_KEY`。 |
| `MOTION_GLM_BASE_URL` | 对话接口地址，默认 `https://open.bigmodel.cn/api/paas/v4`。 |
| `MOTION_GLM_MODEL` | 模型名，默认 `glm-4.7-flash`。 |

服务在响应超时、模型不可用或未配置时在解读卡片显示提示，动作分析结果可继续使用。

## 验证

- `npm run check` 检查前端类型、动作自检、合成序列、冻结夹具回放、上传计分、GLM 接口和正式构建。
- `npm run eval:upload -- --gate` 用 Chrome 从动作分析页面上传库内原视频，核对媒体读取、动作识别、完整次数和半程误计。
- `npm run build` 后运行 `npm run preview`，同时启动构建版网页和食物服务。
- `npm run food:serve` 单独启动模型服务。健康检查为 `GET /api/food/health`。
- 食物模型的训练、评测和类别映射见 [food-trainning](food-trainning/README.md)。

## 动作分析回放

在「动作分析」选择一个本地视频即可开始。可识别的动作会自动跑完，证据不足的动作和拍摄视角可用页面上的选项快速纠正。「跑姿」结果先显示步频、视频内的速度变化和可用的动作观察。速度变化由侧拍中髋部相对支撑脚的位移估计，只比较同一段视频里前后快慢。正拍、背拍或有效步数不足时，仍可查看其他已测结果。跑步摆臂可展开逐个周期查看关键帧。

结果页直接展示动作测量和曲线。每项数据说明对应的动作变化并保留测量单位。拖动曲线下方的时间条可读出这一刻的数值，也可以打开原片核对对应动作。

视频分析的「逐次测量」列出每次完整动作的主关节可测帧比例。关节可见度不足时，对应测量值留空。断帧或主关节可测帧不足时，暂停计算该次节奏和逐次角速度峰值。跟练完成一次动作后也会检查该次采样质量。

深蹲的「逐次测量与回放」会显示本次测量侧。点击「开始下蹲」「最低点」或「回位」可打开测量回放。原片会叠加测量侧的髋、膝、踝与膝角，可随时关闭标记。没能定位的阶段会标为「未定位」，仍可打开这次动作的片段查看。可用 `npm run eval:replay -- --gate --phases` 对照冻结样本的完整次数、半程和逐次时间偏差。

在动作分析结果或预检拒绝页选「导出关键点记录」。JSON 记录粗扫、预检精扫和正式分析各自的区间、采样时间、关节坐标、可见度、缓存来源和算法版本。原始画面留在浏览器中。

在演示仓库根目录回放这份 JSON。

```powershell
npm run eval:trace -- 'C:/path/to/twopoles-motion-trace.json' --compare
```

回放直接使用已有关键点。命令分别比较粗扫得出的采样决策、预检结果和正式分析结果。`--compare` 在发生差异时返回非零退出码。去掉此选项可在改动算法后输出新结果，方便核查次数、重复边界和规则结果的变化。预检拒绝的记录包含前两阶段。

食物模型的裁剪对照、标注来源和复现命令见 [食堂照片实验](food-trainning/benchmarks/gold100/demo-framing.md)。

公开实拍的拒识阈值验收、固定清单与复现方法见 [公开食材拒识实验](food-trainning/benchmarks/public-food-acceptance/README.md)。

重训未知输出与两个独立判断的比较见 [难负样本拒识实验](food-trainning/benchmarks/food-rejection-refit/README.md)。

含词表内外食材的餐盘阈值对照见 [混合餐盘拒识校准](food-trainning/benchmarks/mixed-food-rejection/README.md)。
