# 部署到阿里云 ESA「函数和 Pages」：模型密钥与 `/api/llm/*`

> 注意：这里用的是**阿里云边缘安全加速 ESA**，不是腾讯 EdgeOne。
> ESA 的函数不是 `/functions` 目录路由，而是一个**单入口 `entry` 边缘函数**；
> 之前在 `functions/` 下写的多文件路由不会被识别。

## 账号与同步 API（2026-11-03）

`apps/api/index.mjs` 是新增的 Node 24 + SQLite 服务，提供 `/api/v1/*`。当前 ESA 的入口仍为 `apps/api/llm.js`，发布现有 `esa.jsonc` 不会自动部署账号后端。要启用账号同步，需要：

1. 在有持久磁盘的 Node 24 主机上运行 `cd apps/api && npm start`，将 `TWOPOLES_DB` 指向持久目录，并设置独立随机的 `AUTH_SECRET`（`openssl rand -hex 32`；`NODE_ENV=production` 下缺失或仍是开发默认值时服务**直接拒绝启动**）、`COOKIE_SECURE=true` 和精确的 `CORS_ORIGINS`；主机是 UTC 时再设 `TWOPOLES_TIMEZONE=Asia/Shanghai`，否则“本周”“今天”和 CSV 时间列会按 UTC 算。
2. 配置站点同源 `/api/v1/*` 回源到该服务，保留 Authorization / If-Match / Idempotency-Key、Set-Cookie 和 Cookie；HTTPS 由入口代理终止。SQLite 文件需独立备份；当前没有自动保留期或备份轮换作业。
3. 前端构建时设置 `VITE_API_BASE_URL=same-origin`。仅设置这个变量不会创建后端或回源规则。未配置时保持纯本机模式。

独立反向代理的路由示例（不要把 `/api/v1` 前缀剥掉）：

```nginx
location /api/v1/ {
    proxy_pass http://127.0.0.1:8787;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

使用独立 API 域名时需与站点同站，并在 CORS_ORIGINS 中精确放行前端 origin。refresh cookie 使用 SameSite=Lax；任意跨站部署仅靠 CORS 不足以续期。Node 服务不能直接放进 ESA 的边缘函数运行时。

限流按客户端 IP 分桶，而这条链路（边缘函数 → 源站）里源站只能看到边缘的出口 IP；nginx 再用 `$remote_addr` 覆盖 `X-Forwarded-For` 的话，所有用户会共用一个登录限流桶。正确做法是让边缘在转发 `/api/v1/*` 时写入真实客户端 IP（例如 `x-client-ip`），源站设置 `TRUSTED_CLIENT_IP_HEADER=x-client-ip` 并透传；未配置该变量时服务端退回直连地址，不会退回去信任客户端自带的 XFF。服务端另有按账号的登录限流（10 次/分钟）作为兜底。接口与已知边界见 [api.md](api.md)。

### 实际落地（2026-11-14）：`/api/v1/*` 由边缘函数转发，不走回源规则

实测结论：本站以「函数和 Pages」接入，**函数路由覆盖整个主机名，ESA 的「DNS 记录（源站改写）」等回源规则对函数路由的流量不生效**——`/api/v1/*` 会先被 `llm.js` 的 `/api/*` 兜底拦成 404。因此转发做在函数里：

- `apps/api/llm.js` 在 `/api/*` 兜底之前，把 `GET/POST/PATCH/DELETE /api/v1/*` 原样（方法、头、体、Cookie）转发到函数变量 `API_ORIGIN`（默认 `http://origin.bupt-empty-classrom.top`），响应连同 Set-Cookie 原样返回。**ESA 运行时禁止 fetch 裸 IP（防 SSRF）**，源站必须用域名：`origin.bupt-empty-classrom.top` 是一条 A 记录直指 Node 主机、**代理加速关闭**（DNS 仅解析）的记录；换服务器时改这条记录的值，或改 `API_ORIGIN` 函数变量，无需重新发版。
- `/apk/twopoles-debug.apk` 由 ESA Pages 作为静态资源分发。签名 APK 放在 `apps/web/public/apk/`，构建后应出现在 `apps/web/dist/apk/`。这样直接点击链接会命中安装包，避免缺失资源被 SPA 回退为 `index.html`。边缘函数仍保留原有 nginx 源站转发，`sw.js` 对 `/apk/` 直连放行。发布后应实际下载文件并核对大小或 SHA-256，避免把 `200 OK` 的网页回退误判为成功。
- Node 主机侧：systemd 常驻 `/opt/twopoles/server/index.mjs`（对应仓库 `apps/api/`），nginx :80 反代 `127.0.0.1:8787`；SQLite 在 `/opt/twopoles/data/`，每日 `VACUUM INTO` 快照备份（保留 7 份）。

### 更新 Node API（`/opt/twopoles`，主机 `8.160.176.215`）

ESA 的构建只产出前端静态资源，**不会更新这台主机上的 API**。改了 `apps/api/*` 之后必须单独操作。部署目标是主机上的 `server/` 目录（保持仓库 `apps/api/` 的相对结构，systemd 入口仍是 `server/index.mjs`）：

```bash
# 1. 先备份远端 server 目录（目录名带时间戳，出问题可整体回滚）
ssh root@8.160.176.215 'set -e; cd /opt/twopoles; cp -a server server.bak-$(date +%Y%m%d-%H%M)'

# 2. 上传 apps/api（排除本机 data/ 与 .env），保持相对目录结构
tar -C apps/api -czf - --exclude=data --exclude=.env . \
  | ssh root@8.160.176.215 'tar -C /opt/twopoles/server -xzf -'
ssh root@8.160.176.215 '/opt/node/current/bin/node --check /opt/twopoles/server/index.mjs'

# 3. 重启并验证
ssh root@8.160.176.215 'systemctl restart twopoles-api
  sleep 3; systemctl is-active twopoles-api
  curl -s http://127.0.0.1:8787/api/v1/health'
```

新表由迁移自动创建（`db/migrations.mjs` 是幂等的），不需要手工迁移；需要查表时见下面的验证要点。

验证要点：

- `GET /api/v1/health` 返回 `{"ok":true,...}`，`systemctl is-active` 为 `active`。
- 新表已存在：对 `/opt/twopoles/data/twopoles.sqlite` 查 `sqlite_master`。**注意 WAL**：只读打开带 `-wal` 的库可能读到 checkpoint 前的旧快照，把 `.sqlite`、`-wal`、`-shm` 三个文件一起复制到 `/tmp` 再查。
- 需要真实 HTTP 断言时，用**临时库**另起一个实例（`PORT=8799 TWOPOLES_DB=/tmp/verify.sqlite AUTH_SECRET=verify-secret`），跑完即删；不要在生产库里建测试账号。
- 从公网域名验证时，未登录请求应返回 `application/json` 的 `401 {"code":"unauthorized"}`；返回 HTML 说明请求被 SPA 回退截走，函数转发没生效。

回滚：`cd /opt/twopoles && rm -rf server && cp -a server.bak-<时间戳> server && systemctl restart twopoles-api`。

Node API 是**旧版本也能跑**的：客户端对未部署的新接口做 404 兜底（队列延后重试、不产生冲突），所以可以前端先发、API 后跟进。
- 试用期内 `COOKIE_SECURE=false`（与 http 直连 IP 的调试入口共用一套环境）；IP 入口退役后切 `true`。
- 安卓 App（Capacitor）的构建顺序与镜像配置见 [README.md](../README.md) 的「安卓 App（Capacitor）」一节；改原生代码/图标才需要重出 APK，纯网页更新对 App 零发版。

## 结构

```
esa.jsonc                     # 根目录：entry / 安装 / 构建 / 静态资源
apps/web/dist/                      # Vite 构建产物，静态托管
apps/api/llm.js              # 唯一的边缘函数入口
apps/web/src/services/llm.ts        # 前端调用 /api/llm/*
```

`apps/api/llm.js` 用 ESA 的运行时签名：

```js
export default {
  async fetch(request, context, env) {
    // env.LLM_DEFAULT_* 是「函数变量」，不是 Pages 的构建环境变量
  }
}
```

它处理三个路由，其余 HTML 导航回退到 `index.html`：

- `GET /api/llm/status` → `{ available, model }`，不返回 key
- `GET /api/llm/ping` → 部署自检
- `POST /api/llm/chat` → OpenAI 兼容转发

## esa.jsonc

根目录的 [esa.jsonc](../esa.jsonc)：

```jsonc
{
  "entry": "./apps/api/llm.js",
  "installCommand": "cd apps/web && npm install --include=dev",
  "buildCommand": "cd apps/web && npm install --include=dev && VITE_API_BASE_URL=same-origin npm run build",
  "assets": {
    "directory": "./apps/web/dist",
    "notFoundStrategy": "singlePageApplication"
  }
}
```

说明：

- `esa.jsonc` 的优先级**高于控制台**；改了它要重新推到 GitHub 才会生效。
- 构建命令里必须带 `--include=dev`，否则 ESA 按 production 安装，`vue-tsc`/`vite` 不在，构建会报
  `vue-tsc: command not found`。
- 静态资源目录是 `./apps/web/dist`；不要写成 `./dist`，根目录是仓库根时那是错的路径。

## 控制台对应配置

| 字段 | 值 |
|---|---|
| 生产分支 | `main` |
| 根目录 | `/` |
| 安装命令 | `cd apps/web && npm install --include=dev` |
| 构建命令 | `cd apps/web && npm install --include=dev && VITE_API_BASE_URL=same-origin npm run build` |
| 静态资源目录 | `apps/web/dist` |
| 函数文件路径 | `apps/api/llm.js` |
| Node.js 版本 | 22.x |

`esa.jsonc` 存在时以文件为准；控制台里的函数文件路径也应填 `apps/api/llm.js`，不要填 `functions`（那是目录，不是入口文件）。

## 模型密钥：函数变量，不是构建环境变量

在 ESA 控制台：

**边缘计算和 AI → 函数和 Pages → 你的项目 → 函数 → 基本信息 → 函数变量**

切到「生产环境」，添加：

| 键 | 值 | 加密存储 |
|---|---|---|
| `LLM_DEFAULT_BASE_URL` | `https://api.minimax.cn/v1` | 否 |
| `LLM_DEFAULT_API_KEY` | 你的 MiniMax API Key | **是** |
| `LLM_DEFAULT_MODEL` | `MiniMax-M3.1-Flash` | 否 |

- 必须在**函数变量**里配；Pages 构建信息里的「环境变量」只用于构建期，函数运行时读不到。
- 变量修改后要**重新生成版本并部署**才生效。
- 不要把 `.env` 提交到 GitHub；本地 `.env` 只给 Vite 开发用。
- 其他 OpenAI 兼容服务也可以：base URL 末尾不要带 `/chat/completions`，代码会自己拼；
  照片识别要求模型支持 `image_url`。

## 部署与验收

1. 推送改动到 `main`，触发构建；构建日志应显示 `vue-tsc` / `vite build` 成功。
2. 函数入口生效后，访问：

```text
https://你的域名/api/llm/ping
```

期望：

```json
{ "ok": true, "runtime": "aliyun-esa-pages-function", "hasBaseUrl": true, "hasModel": true, "hasApiKey": true }
```

3. 再看状态：

```text
https://你的域名/api/llm/status
```

期望：

```json
{ "available": true, "model": "MiniMax-M3.1-Flash" }
```

4. 回应用点「测试连接」或「用模型规划」，验证 `/api/llm/chat`。
5. 直接打开 `/plan`、`/execution` 等前端路由，确认 SPA 回退没有被函数入口破坏。

如果 `/api/llm/ping` 仍返回 HTML：说明函数入口没有生效。检查：
- `esa.jsonc` 的 `entry` 是否是 `./apps/api/llm.js`；
- 控制台函数文件路径是否也是这个文件（不是 `functions` 目录）；
- 这次构建是否包含该文件、函数是否发布了新版本；
- 域名是否绑定到当前 Pages 项目。

### 验证 `/api/llm/chat` 真的进了函数

`/api/llm/chat` 是 POST 的**非导航请求**；按 ESA Pages 的路由规则，静态资源未命中后应该交给函数入口，
而不是回退到 `index.html`。用下面的命令确认返回的是 JSON 而不是 HTML：

```bash
curl -i -X POST "https://你的域名/api/llm/chat" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  -d '{"useDefault":true,"messages":[{"role":"user","content":"只回复两个字：可用"}]}'
```

- 正常：`Content-Type: application/json`，body 是 `{"text":"可用",...}` 或明确的 `{"error":"..."}`。
- 返回 `text/html` 或 `<!doctype html>`：请求被 SPA 回退截走了。检查上面的 entry、函数发布状态与域名绑定。

前端现在会先看 `Content-Type`：拿到 HTML 会直接提示"线上 /api/llm/* 返回了 HTML，被 SPA 回退"，
并在饮食页/设置页标出"模型代理未生效"，不会再把它伪装成空结果。

### 10 秒网关与长耗时模型

ESA 网关如果 10 秒收不到任何数据会断开（即使最终 HTTP 是 200）。
`apps/api/llm.js` 会在等待上游时每 4 秒写一个空格保持连接，模型结果随后写入同一个流；
前端 `res.json()` 允许 JSON 前有空白。若模型仍然超过函数 110 秒上限，会返回明确的超时错误。

模型代理的请求带 `cache: 'no-store'` 和随机查询参数，避免边缘节点缓存旧的 `/api/llm/*` 响应。
照片识别仍然会先在浏览器压到 1024px；换模型或重试不需要重新上传原图。

## 限制与安全

- ESA 函数单次响应上限 120 秒；网关 10 秒内收不到任何数据会 504。入口会每 4 秒发一个空格保持连接，
  前端 `res.json()` 能正常解析；模型本身仍可能超时或限流。
- 函数代码包上限 4 MB；本入口很小。一次函数最多 4 个子请求；chat 只用 1 个。
- 请求体上限按 6 MB 处理；照片会先在浏览器压到 1024px。
- 默认不开放任意自定义 `baseUrl`：需要用户自带接口时，才在函数变量设
  `ALLOW_CUSTOM_LLM_PROXY=true`，同时给 `/api/llm/chat` 加 WAF/频率限制和预算。
- 服务端 key 只在函数变量中，浏览器只能通过 `/api/llm/status` 拿到 `{available, model}`。

参考：

- [Pages 构建与路由（esa.jsonc / entry）](https://help.aliyun.com/zh/edge-security-acceleration/esa/user-guide/build-pages)
- [函数变量与 env](https://help.aliyun.com/zh/edge-security-acceleration/esa/user-guide/function-variable)
- [边缘函数 fetch 入口示例](https://help.aliyun.com/zh/edge-security-acceleration/esa/user-guide/return-to-1-html-page)
- [函数和 Pages 限制](https://help.aliyun.com/zh/edge-security-acceleration/esa/user-guide/what-is-functions-and-pages)
