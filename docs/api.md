# TwoPoles API

Node 24 + 内置 `node:sqlite` + 原生 HTTP，服务端无额外依赖。提供可选账号、档案、训练、餐食、计划版本、动作分析、体重、周报、同步、导出与清除等接口；部署与网关转发见 [deploy.md](deploy.md)。

## 目录

```
apps/api/
├── index.mjs           # 启动入口（读 PORT/HOST，启动 HTTP 服务）
├── http/app.mjs        # createApiServer：请求体、CORS、限流、认证、路由、序列化
├── http/routes/        # auth、account、sessions、meals、plans、analyses、reports、export 等
├── db/
│   ├── schema.mjs      # 表结构
│   ├── migrations.mjs  # 幂等迁移
│   ├── tx.mjs          # 事务辅助
│   └── index.mjs       # openDatabase + 迁移编排
├── auth.mjs / report.mjs / export-worker.mjs
├── llm.js              # ESA 边缘函数入口（/api/llm/* 与 /api/v1/* 转发）
└── api.test.mjs        # 端到端测试（内存 SQLite）
```

## 运行

```bash
cd apps/api
npm start               # 默认 http://127.0.0.1:8787/api/v1
node --test api.test.mjs
```

前端默认纯本机模式。启用账号与同步：

```bash
# 前端开发服务
VITE_API_BASE_URL=same-origin npm run dev
```

`same-origin` 让浏览器请求同源 `/api/v1`，Vite 开发服务将其代理到 `127.0.0.1:8787`；也可直接填 `http://127.0.0.1:8787`，由 `CORS_ORIGINS` 放行并携带凭据。

无需启动后端的 MSW 联调：设置 `VITE_API_MOCK=true` 后运行 `npm run dev`，提供单账号内存假服务；仅用于开发，生产产物不包含 MSW。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` / `HOST` | `8787` / `127.0.0.1` | 监听地址 |
| `TWOPOLES_DB` | 相对路径 `data/twopoles.sqlite` | SQLite 文件；测试用 `:memory:` |
| `AUTH_SECRET` | 开发默认值 | access token HMAC。生产环境缺失或仍为开发默认值时拒绝启动 |
| `IDENTIFIER_SECRET` | 跟随 `AUTH_SECRET` | 账号标识哈希盐；建议长期独立设置 |
| `COOKIE_SECURE` | `false` | HTTPS 部署时设为 `true` |
| `CORS_ORIGINS` | 本地 5173 | 逗号分隔的精确白名单 |
| `TRUSTED_CLIENT_IP_HEADER` | 空 | 边缘/反代写入的可信客户端 IP 头；设置后只认该头，不回退到可伪造的 XFF |
| `TWOPOLES_TIMEZONE` | 系统时区 | 周界与 CSV 时间列使用的 IANA 时区 |
| `LLM_DAILY_REQUEST_LIMIT` | `200` | 默认模型代理的全局日上限 |
| `LLM_IP_DAILY_REQUEST_LIMIT` | `40` | 单调用方日上限 |
| `LLM_IP_MINUTE_REQUEST_LIMIT` | `6` | 单调用方分钟上限 |
| `LLM_RESERVE_SECRET` | 空 | 预占接口共享密钥；生产必填，未配置时 `/llm/reserve` 返回 403 |
| `LLM_RESERVE_OPEN` | 空 | 仅供本机调试：设为 `true` 时允许未配置密钥的预占，生产不要设置 |

## 接口

- `POST /auth/device|register|login|refresh|bind|logout`
- `POST /auth/delete-account`（需二次确认令牌）
- `GET/PUT /profile`
- `GET/POST /sessions`、`PATCH /sessions/:id/feedback`、`DELETE /sessions/:id`
- `GET/POST /meals`、`PATCH/DELETE /meals/:id`、`GET /meals/:id/thumb`
- `GET/POST /analyses`、`PATCH/DELETE /analyses/:id`
- `GET/POST /body-metrics`、`DELETE /body-metrics/:id`（体重一天一条，同一天再次 POST 按日期修正）
- `GET /plans/current`、`POST /plans`、`POST /plans/adjustments`（body 带 planId，也支持 `/plans/:id/adjustments`）、`POST /plans/adjustments/:id/accept`
- `GET /reports/weekly`
- `GET /sync?since=&limit=&offset=`（增量带墓碑；首次全量分页，`hasMore` 标明是否还有下一页）
- `GET/PUT /settings/privacy`
- `PUT /adjustment-resolutions`（`{ key, status, updatedAt }`，按 `updatedAt` last-write-wins，重复同一时间戳幂等）
- `GET/POST /export`、`GET /export/:id`、`GET /export/:id/download`
- `POST /llm/reserve`（需 `X-LLM-Reserve-Secret`，供边缘函数预占默认模型额度）
- `POST /data/wipe`（需二次确认令牌）
- `GET /health`

约定：

- 统一错误包体 `{ code, message, detail? }`。
- 训练、餐食、计划、分析等创建支持 `Idempotency-Key`；同一 key 换方法或路径视为新请求。
- access token 只在内存，refresh token 只在 HttpOnly cookie；刷新时旧 token 撤销与新 token 写入在同一事务内完成，短宽限期用于并发刷新。
- 密码使用异步 scrypt，哈希串带参数版本；账号登录失败次数与注册/绑定按 IP 限流。
- 普通资源按用户隔离；训练/餐食删除为软删除，出现在 `/sync.deleted` 中，已软删的 clientId 不能重建。
- 餐食缩略图不随 `/sync` 与列表下发，按需用 `/meals/:id/thumb` 获取并写回本机。
- 列表接口支持 `limit`/`offset`，默认 200、最大 500，响应带 `nextOffset`；`/sync` 的 `plans` 支持按 `since` 增量。

### 账号与数据纪元

- `POST /auth/register`：账号不存在时创建并返回 `existing: false`；已存在且密码正确直接登录返回 `existing: true`；已存在但密码错误返回 `409 register_failed`，文案不确认账号是否存在。两条路径执行同样重的 scrypt，降低时序枚举。
- 账号数据纪元：响应头 `X-Data-Version` 与 `/sync` 的 `dataVersion` 标识当前账号数据版本。`POST /data/wipe` 硬删除数据并把纪元 +1；其他设备发现纪元变大时清掉本机旧副本再全量拉取；携带旧纪元的写入返回 `409 data_stale`。
- `PATCH` 接口只写请求体里实际出现的字段；显式 `null` 才清空。登录连续失败达到阈值后返回 429，成功登录会清零。

### 计划版本

- 已有周计划的新版本写入、创建调整、接受调整需要 `If-Match` 头；缺失返回 428，版本不一致返回 400 或 `409 conflict`（带 `detail.latest`）。
- 接受调整在 `BEGIN IMMEDIATE` 事务内检查最新版本并生成下一版；锁定与已完成项保持不变；已接受建议的重放返回原结果。

### 导出与清理

- `POST /export` 立即返回 `202 {jobId, format, status:'pending'}`；异步 worker 从 SQLite 快照生成 JSON/CSV，作业持久化，超时作业标记 failed。
- 新建导出会清空该用户此前完成的导出内容（只保留最新一份）；CSV 带 UTF-8 BOM 并转义单元格，RPE 缺失保留 null/未记录。
- 保留期清理启动时与定时运行：过期 refresh token、过期幂等键、旧审计日志、旧导出作业、无数据的匿名设备账号。

## 前端落点

- `src/services/api/http.ts`：超时、token 注入、401 单次 refresh、`ApiError`
- `src/services/api/*.ts`：profile / sessions / meals / plans / reports / settings / sync / analyses / bodyMetrics / adjustments
- `src/services/outbox.ts`：同 clientId 的创建/反馈/更新合并
- `src/services/sync.ts`：首次分页全量补传、增量拉取、冲突标记与数据纪元处理
- `src/services/storage.ts`：`twopoles.v1.*` 分类 key 与旧 `twopoles_state` 迁移
- `src/mocks/*`：开发用 MSW 契约适配器
- `src/views/SettingsView.vue`：登录/设备账号、同步状态、冲突处理与数据管理

## 测试

```bash
npm run typecheck
npm run selfcheck      # 领域逻辑、存储、迁移、动作与助手规则等纯逻辑断言
npm run test:sync      # MSW、401、重试、并发编辑、离线恢复、计划版本、换账号隔离、冲突恢复
npm run test:api       # 根目录：API 端到端测试（内存 SQLite，含认证、同步、导出、LLM 预占等）
npm run build
```

## 部署边界与剩余工作

这是需要持久磁盘的 Node 服务，不能运行在 ESA 边缘函数运行时中。ESA 负责静态站点与 `/api/llm/*`；`/api/v1/*` 由边缘函数转发到独立 Node 24 主机，详情见 [deploy.md](deploy.md)。生产环境需设置独立随机 `AUTH_SECRET`、`COOKIE_SECURE=true`、精确 `CORS_ORIGINS` 与可信代理 IP 头。

尚未实现：

- 独立云端识别接口 `/meals/recognize`（现由 `/api/llm/chat` 代理视觉模型完成）。
- 服务端 `/assistant/*`：会话、记忆与配额；助手目前在客户端编排并直连 `/api/llm/*`。
- `/plans/generate` 等服务端模型生成接口；服务端只保存并校验本机生成的计划。
- 设备账号向既有正式账号的合并事务。
- 列表分页为 `limit/offset`（无 keyset cursor）；`planHistory` 需客户端按周聚合；备份轮换由部署侧脚本负责。
