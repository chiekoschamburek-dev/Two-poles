# 两仪 · TwoPoles

运动与饮食双极协同 App。产品以本机优先和离线可用为基础，可选账号登录、跨设备同步和 Node 后端导出；前端支持 PWA 和 Capacitor Android。

## 技术栈

- 前端：Vue 3、TypeScript、Pinia、Vue Router、Vite
- 端侧能力：MediaPipe Pose Landmarker、EfficientDet、IndexedDB、Service Worker
- 安卓：Capacitor 8 与 Android 原生本地通知
- 后端：Node.js 24、原生 HTTP、内置 `node:sqlite`
- 部署：阿里云 ESA Pages、边缘函数和独立 Node API 主机

## 仓库结构

```text
Two-poles/
├── apps/
│   ├── web/                    # 前端、PWA、动作评测、Capacitor Android
│   │   ├── public/             # 静态资源、演示视频、PWA 与 APK
│   │   ├── scripts/            # 构建、图标、资产与评测脚本
│   │   ├── src/
│   │   │   ├── components/     # 布局、通用组件、双极、饮食、档案、报告
│   │   │   ├── composables/    # 姿态、计数、语音、分析、提醒和唤醒锁
│   │   │   ├── services/       # 规则、存储、同步、API、识别和运动学
│   │   │   ├── stores/app.ts   # Pinia 主状态
│   │   │   ├── views/          # 路由页面
│   │   │   └── router/index.ts # 前端路由
│   │   └── android/            # Capacitor 原生工程
│   └── api/                    # 可选账号、同步、报告、导出与 SQLite
│       ├── http/routes/        # auth、profile、sessions、meals、plans 等路由
│       ├── db/                 # schema、迁移、事务和数据库入口
│       ├── llm.js              # /api/llm/* 模型代理边缘入口
│       └── api.test.mjs        # Node API 集成测试
├── assets/                     # 品牌、ER 图、架构图和界面素材
├── docs/
│   ├── product/                # 产品设计与路线规划
│   ├── specs/                  # 功能规格
│   ├── adr/                    # 架构决策记录
│   ├── web.md                  # 前端工程说明
│   ├── api.md                  # 后端接口说明
│   ├── deploy.md               # 部署说明
│   ├── pipelines.md            # 动作分析与食物识别流程
│   ├── motion-analysis-v2.md   # 动作分析引擎 v2
│   └── project-overview.md     # 全项目详细解析
├── tools/review/               # 文档审查与修复脚本
├── .github/workflows/ci.yml    # 持续集成
├── CONTEXT.md                  # 领域术语和当前口径
├── esa.jsonc                   # ESA 静态站点与边缘函数配置
└── package.json                # 根目录统一脚本入口
```

完整解析见 [docs/project-overview.md](docs/project-overview.md)。领域术语以 [CONTEXT.md](CONTEXT.md) 为准。

## 快速开始

根目录提供统一脚本：

```bash
npm install
npm run dev
```

打开 `http://localhost:5173`。

前端默认纯本机运行，不需要启动后端。首次使用实时姿态分析时：

```bash
cd apps/web
npm run camera:assets
```

摄像头只能在 localhost 或 HTTPS 上使用。

## 可选后端

启动 Node API：

```bash
cd apps/api
npm start
```

默认监听 `http://127.0.0.1:8787/api/v1`。

另一终端启动前端并连接后端：

```bash
# PowerShell
$env:VITE_API_BASE_URL="same-origin"
npm run dev
```

完整接口和环境变量见 [docs/api.md](docs/api.md)。生产环境必须设置独立随机的 `AUTH_SECRET`，并配置 HTTPS、刷新 Cookie 和精确 CORS 白名单。

## 常用检查

```bash
npm run check         # 类型检查 + 自检 + API 测试 + 动作评测门禁 + 构建
npm run typecheck
npm run selfcheck
npm run test:api
npm run eval:replay -- --gate
npm run build
```

部分端到端脚本位于前端包中：

```bash
cd apps/web
npm run test:sync
npm run verify:web
npm run verify:execution
npm run eval:fixtures
```

## 部署

- 静态站点、PWA 和 `/api/llm/*`：阿里云 ESA Pages/边缘函数。
- `/api/v1/*`：独立部署到 Node 24 主机，不由 ESA 静态入口直接承载。
- Android：通过 Capacitor 同步原生工程并构建 APK；页面更新可通过线上 WebView 即时生效，原生插件或权限变更才需要换包。

详细步骤见 [docs/deploy.md](docs/deploy.md)。

## 文档导航

| 主题 | 文档 |
|---|---|
| 全项目架构、数据流和模块职责 | [docs/project-overview.md](docs/project-overview.md) |
| 前端页面、组件、状态与端侧能力 | [docs/web.md](docs/web.md) |
| 后端接口、认证、同步和 SQLite | [docs/api.md](docs/api.md) |
| 部署、LLM 密钥和 APK 发布 | [docs/deploy.md](docs/deploy.md) |
| 动作分析与食物识别管线 | [docs/pipelines.md](docs/pipelines.md) |
| 动作分析引擎 v2 | [docs/motion-analysis-v2.md](docs/motion-analysis-v2.md) |
| 产品设计与路线规划 | [docs/product/](docs/product/) |
| 功能规格 | [docs/specs/](docs/specs/) |
| 架构决策记录 | [docs/adr/](docs/adr/) |
| 领域术语 | [CONTEXT.md](CONTEXT.md) |
