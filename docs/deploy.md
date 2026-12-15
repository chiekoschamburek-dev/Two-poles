# 部署与发布

本文说明阿里云 ESA「函数和 Pages」、独立 Node API 主机与 Android 安装包的部署结构、配置和发布顺序。

## 总体结构

- 阿里云 ESA「函数和 Pages」承载前端静态资源、SPA 回退、`/api/llm/*` 模型代理，并在边缘函数中把 `/api/v1/*` 转发到独立 Node 主机。ESA 函数不是目录路由，而是单入口 `entry` 边缘函数。
- 独立主机运行 Node 24 + SQLite API 服务（`apps/api`），需要持久磁盘；不能放进 ESA 边缘函数运行时。
- Android 安装包放在 `apps/web/public/apk/`，随前端构建发布到 ESA 静态托管。

配置优先级：根目录 `esa.jsonc` 的优先级高于控制台配置。

## ESA Pages 配置

`esa.jsonc`：

```jsonc
{
  "entry": "./apps/api/llm.js",
  "installCommand": "cd apps/web && npm ci --include=dev",
  "buildCommand": "cd apps/web && npm ci --include=dev && VITE_API_BASE_URL=same-origin npm run build",
  "assets": {
    "directory": "./apps/web/dist",
    "notFoundStrategy": "singlePageApplication"
  }
}
```

- 生产分支设为 `main`；根目录 `/`；静态资源目录 `./apps/web/dist`；函数入口 `apps/api/llm.js`（不是 `functions` 目录）。
- 安装与构建命令必须带 `--include=dev`，否则构建期缺少 `vue-tsc`/`vite`。
- 前端构建需要 `VITE_API_BASE_URL=same-origin` 时才启用账号同步；未设置时为纯本机模式。

`apps/api/llm.js` 路由职责：

- `GET /api/llm/status`：返回 `{ available, model }`，不返回密钥。
- `GET /api/llm/ping`：部署自检。
- `POST /api/llm/chat`：OpenAI 兼容转发；使用默认模型前先向 Node 的 `/api/v1/llm/reserve` 预占额度。
- `/api/v1/*`：方法、头、体、Cookie 原样转发到 `API_ORIGIN`，响应与 Set-Cookie 原样返回。
- `/apk/*`：静态资产分发，不走 SPA 回退。
- 其余 HTML 导航回退到 `index.html`。

边缘函数与源站约定：

- ESA 运行时禁止直接 `fetch` 裸 IP（防 SSRF），`API_ORIGIN` 必须使用域名。
- 浏览器到 ESA 为 HTTPS；边缘到源站默认使用 HTTPS，公网 `http` 的 `API_ORIGIN` 直接返回 503；仅 localhost/127.0.0.1 且显式设置 `ALLOW_INSECURE_API_ORIGIN=true` 时才允许 HTTP 调试。
- ESA 网关在空闲超时后会断开长连接；函数在等待上游时定期写入空白字符保活，前端解析 JSON 时允许前导空白。
- 函数环境变量中配置默认模型：`LLM_DEFAULT_BASE_URL`、`LLM_DEFAULT_API_KEY`（加密存储）、`LLM_DEFAULT_MODEL`、`LLM_RESERVE_SECRET`（与 Node 侧同值并加密存储）。函数变量修改后需重新生成版本并发布。
- 默认模型调用受 Node 侧日/分钟预算约束；自定义模型代理需显式设置 `ALLOW_CUSTOM_LLM_PROXY=true`，并限制上游地址为 HTTPS 公网域名。

## 独立 Node API 主机

### 环境要求

- Node 24 与持久磁盘；SQLite 数据目录独立备份。
- 必须配置：`AUTH_SECRET`（随机生成，生产缺失或仍为默认值会拒绝启动）、`IDENTIFIER_SECRET`、`COOKIE_SECURE=true`、精确 `CORS_ORIGINS`、`TWOPOLES_TIMEZONE`（主机为 UTC 时设 `Asia/Shanghai`）、`LLM_RESERVE_SECRET`，以及与边缘一致的可信客户端 IP 头配置。
- 反向代理需保留 `Authorization`、`If-Match`、`Idempotency-Key`、`Set-Cookie` 与 `Cookie`，并确保 `/api/v1` 前缀不被剥离。
- 建议使用 systemd 常驻 Node 进程，nginx 反向代理到监听端口（默认 `127.0.0.1:8787`）。
- 源站需要 TLS 证书并开放 HTTPS；若边缘到源站使用 HTTPS，则必须配置证书，否则 `/api/v1/*` 会返回 503。

### 限流与可信 IP

- 限流按客户端 IP 分桶；边缘转发时源站只能看到边缘出口 IP，因此应由边缘写入真实客户端 IP（例如 `x-client-ip`），源站设置 `TRUSTED_CLIENT_IP_HEADER=x-client-ip` 并透传。未配置该变量时服务端只使用直连地址，不信任客户端自带 XFF。
- 服务端另有按账号的登录限流（如登录失败计数）作为兜底。
- 默认部署下 `LLM_IP_*` 预算近似第二个全局桶，按用户分桶需配置可信 IP 头；全局日预算不受影响。

### 更新流程（在 Node 主机上）

ESA 构建只更新前端静态资源，不会更新 Node API。修改 `apps/api/*` 后需单独发布：

1. 备份远端 `server/` 目录（带时间戳，便于回滚）。
2. 上传 `apps/api`（排除本地 `data/` 与 `.env`），保持相对目录结构。
3. 运行 `node --check server/index.mjs` 校验入口。
4. 重启服务并验证 `GET /api/v1/health` 返回正常。
5. 新表由幂等迁移自动创建；需要查库时注意 SQLite WAL（同时复制 `.sqlite`、`-wal`、`-shm` 再读，避免读到旧快照）；真实 HTTP 断言使用临时库另起实例验证，不在生产库建测试数据。

回滚：恢复备份的 `server/` 目录并重启服务。

Node API 兼容旧客户端：客户端对未部署的新接口有 404 兜底（队列延后重试），因此可先发前端后发 API（涉及 `/llm/reserve` 时则必须先发 Node API，再发 ESA 边缘函数）。

## Android 安装包发布

- `npm run build` 末尾会读取 `android/app/build.gradle` 与 `public/apk/twopoles-debug.apk`，生成 `dist/apk/version.json`（versionCode/versionName/size/sha256/url）。该文件是构建产物，不提交。
- APK 缺失时构建直接失败，避免静默生成旧清单导致 App 永远收不到更新提示。
- 正式分发应使用 release 签名包，并通过 `scripts/write-apk-version.mjs --apk <file> --url <地址>` 生成对应清单；debug APK 只适合内部测试链路。
- 发布后应实际下载 APK 并核对大小与 SHA-256，避免把 `200 OK` 的 SPA 回退页面误判为成功。
- `public/mediapipe` 与 `public/demo-videos` 随仓库提交以避免干净签出后离线分析缺资源；如要移除需同时修改 CI、ESA 构建（先执行 `npm run camera:assets`）与 Capacitor 的 `prepare-capacitor-dist`。

## 发布顺序与验证

- 涉及默认模型预占时：先发布 Node API（含 `/llm/reserve`）→ 再发布 ESA 边缘函数。旧 Node 缺少预占路由时默认模型会按 503 失败关闭。
- 更新 Node API 后验证 `/api/v1/health`、`/sync` 或相关接口返回 JSON 而不是 HTML；未登录请求应返回 `401 {"code":"unauthorized"}`，返回 HTML 说明请求被 SPA 回退截走。
- ESA 发布后验证 `/api/llm/ping` 返回 JSON 而不是 HTML；如返回 HTML 检查 `esa.jsonc` entry、控制台函数路径、函数发布状态与域名绑定。
- 验证 `/api/llm/chat`：`POST` 非导航请求应返回 JSON；返回 `text/html` 说明被 SPA 回退截走。
- 前端对 `/api/llm/*` 返回 HTML 的情况有明确错误提示（`spa-fallback`），不会伪装成空结果或离线结果。

## 安全边界

- 模型密钥只存在于函数变量或用户本机配置，不进入前端包。
- 默认不开放任意自定义 `baseUrl`；开放时需同时配置 WAF/频率限制与预算。
- 请求体上限按约 6 MB 处理，照片在浏览器先压缩到 1024px。
- 数据库备份、保留期与导出清理由部署侧与 API 的定时清理机制共同承担；生产环境必须使用独立 `AUTH_SECRET`、`COOKIE_SECURE=true` 和精确 CORS 白名单。
