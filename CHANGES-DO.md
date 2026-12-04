# CHANGES-DO.md — Durable Object (SQLite) 存储渠道

基于上游 CloudFlare-ImgBed **2.7.9**（commit `32f01da`），新增一个存储渠道 **DO**：图片文件本体存进一个 Cloudflare Durable Object（SQLite），不再经过 R2 / Telegram / Discord / S3 / HuggingFace / WebDAV。

**只动文件本体**：元数据库保持原样（KV `img_url` 或 D1，用户自己选），文件名、大小、渠道名等元数据照常写进元数据库；只有文件字节进 DO。**纯加法**：所有现有渠道一行逻辑都没改，见末尾“未改动证明”。

## 设计

- **一个 DO 类、一个实例**：类名 `ImgBedFiles`（`do-worker/src/index.js`），实例名固定为 `imgbed-files`，所有图片共用这一个对象（单写者、强一致）。
- **SQLite 表**：`files(key TEXT PRIMARY KEY, data BLOB, mime TEXT, size INTEGER, created INTEGER)`。
- **接口用 `stub.fetch()`（HTTP 风格），不用 RPC**：DO 对外暴露 `PUT /<key>`（存）、`GET /<key>`（取，404 表示不存在）、`DELETE /<key>`（删，幂等）。选 fetch 而不是 RPC，是因为它是 Pages Functions 调用 DO 的标准写法、DO 本身保持一个可 curl 调试的普通 HTTP 服务、且与项目里其他存储适配器的风格一致。
- **绑定名 `IMG_FILES`**：Pages Functions 通过 `env.IMG_FILES` 拿到 DO 命名空间；未配置时适配器返回 null，调用方报明确错误而不是抛 TypeError。
- **为什么 DO 不能放在 Pages 项目里**：Cloudflare 文档明确说明 Pages 项目内无法创建/部署 DO 类（[Pages › Functions › Bindings › Durable Objects](https://developers.cloudflare.com/pages/functions/bindings/)），类必须放在一个 Worker 里，Pages 项目再绑定它的命名空间。所以 `do-worker/` 是一个独立的小 Worker 项目，先部署它，再绑给 Pages。
- **单文件上限 20 MB（v1）**：与前端分块上传阈值（>20 MB 的文件走分块，16 MB 一块）对齐。DO 不支持分块上传，超过 20 MB 的文件直接拒绝（413），前端初始化分块时也会被拒绝（400）。大文件请用其他渠道。

## 缓存：完全跟随项目原有行为，没有自定义

（按用户纠正：缓存保持 ImgBed 项目本身的做法，不加自定义 Cache API 层、不自创 max-age。）

- DO 的读分支 `handleDOFile`（`functions/file/[[path]].js`）是照着现有 `handleR2File` 一比一镜像的：同样走 `setCommonHeaders(headers, encodedFileName, fileType, getFileCacheControl(context))`，同样支持 Range（206）与 HEAD。
- 本地实测公开文件响应头：`Cache-Control: public, max-age=2592000`（30 天，项目默认值 `FILE_CACHE_CONTROL.PUBLIC`）；管理员预览走 PRIVATE；带过期时间的文件按项目规则 cap（private，max-age ≤ min(剩余时间, 3600)）。
- 没有加 `immutable`（项目本身也不用；且上传同名覆盖时 immutable 会让浏览器长期拿旧图）。
- 注意：之前有一版 steering 要求加自定义缓存（`public, max-age=86400` + `caches.default`），已被用户纠正撤销，本版代码里没有任何自定义缓存逻辑。

## 改动的文件（11 改 + 5 新）

### 新增

| 文件 | 说明 |
|---|---|
| `functions/utils/storage/doAPI.js` | DO 存储适配器（与其他适配器同风格）：`DurableObjectFilesAPI`，`fromEnv(env)` 取 `env.IMG_FILES`，`putFile` / `getFile` / `deleteFile` 经 `stub.fetch()` 调用 DO；`DO_MAX_FILE_BYTES = 20 MB`；`DO_INSTANCE_NAME = 'imgbed-files'`；key 按段 URL 编码（文件名可含 `/`）。 |
| `do-worker/src/index.js` | DO Worker 本体：`ImgBedFiles extends DurableObject`，`blockConcurrencyWhile` 里建表，PUT/GET/DELETE 三个方法，20 MB 双重校验（Content-Length 与实际字节）；默认导出只做健康检查（`/` 与 `/health` 返回 `{"status":"ok","service":"imgbed-files-do","channel":"DO"}`）。 |
| `do-worker/wrangler.toml` | Worker 名 `imgbed-files-do`，`compatibility_date = 2025-09-01`，绑定 `IMG_FILES`，migration v1 `new_sqlite_classes = ["ImgBedFiles"]`。部署：`cd do-worker && npx wrangler deploy`。 |
| `do-worker/package.json` | 只有 `wrangler` 依赖与 `deploy` / `dev` 脚本。 |
| `do-worker/README.md` | DO Worker 的说明与部署命令。 |

### 修改

| 文件 | 改动 |
|---|---|
| `functions/upload/index.js` | 渠道映射加 `'do'` → `'DO'`；分派链加 DO 分支；新增 `uploadFileToDO`（照着 `uploadFileToCloudflareR2` / `uploadFileToS3` 的形状：20 MB 校验 → `doAPI.putFile` → `metadata.Channel = "DO"`、`metadata.DOFileKey` → `db.put` → `endUpload`）；`tryRetry` 的渠道列表与两条分派链都加上 `'DO'`。 |
| `functions/file/[[path]].js` | `serveFileContent` 加 DO 分支；新增 `handleDOFile`（镜像 `handleR2File`：Range 切片、HEAD、`setCommonHeaders` + `getFileCacheControl`，200/206/500）。 |
| `functions/api/manage/delete/[[path]].js` | `deleteStoredFile` 加 DO 分支；新增 `deleteDOFile` 辅助函数。 |
| `functions/api/manage/rename/[[path]].js` | 重命名加 DO 分支；新增 `moveDOFile` 辅助函数（读旧 key → 写新 key → 删旧 key）。 |
| `functions/api/manage/move/[[path]].js` | 移动加 DO 分支；共用 `moveDOFile`（同上）。 |
| `functions/upload/chunkUpload.js` | 分块上传初始化与每块处理都拒绝 DO（400，文案与 WebDAV 的拒绝同款）——DO v1 只走直接上传。 |
| `functions/api/channels.js` | 通道列表加 `do` 组（类型 `'DO'`），前端据此知道有这个渠道。 |
| `functions/api/manage/sysConfig/upload.js` | `getUploadConfig` 加 DO 组：绑定存在时自动种一个固定（fixed）的 `DO_env` 条目并启用；fallback 默认对象加 `do: { channels: [] }`。 |
| `functions/utils/sysConfig.js` | `fetchUploadConfig` 的渠道过滤与 fallback 默认对象都加上 `do`。 |
| `functions/api/manage/sysConfig/page.js` | 默认上传渠道下拉选项加 `Durable Object` / `do`（没有这一项，管理后台选不了 DO 做默认渠道）。 |
| `deploy/worker/wrangler.toml` | 加注释的 DO 绑定块 + 顶部说明（见下“Worker 部署变体”）。默认仍是注释状态，不影响现有部署。 |

### 前端（未改，也改不了）

前端只有预编译的 `frontend-dist/`（源码在另一个仓库）。核实结果：

- 上传表单从 `GET /api/channels` 拿渠道列表、默认渠道来自 `defaultUploadChannel`——后端接好后，把默认渠道设为 `do` 就能用 DO 上传；也可以直接调 API（`POST /upload?uploadChannel=do`）。
- 每次上传时弹出的渠道选择框是写死的六个选项（TG/R2/S3/DC/HF/WD），**选不了 DO**；管理后台的渠道列表页会把 `do` 显示为 `do`（有 fallback，不会坏）。
- 管理后台“渠道设置”页保存时，请求体只含六个已知组，会把 `do` 组（以及 `fileExpiry`、`fileFormat`）丢掉——所以 DO 渠道的启用状态**不靠 KV 持久化，靠绑定存在自动种 `DO_env`**。见 `DEPLOY-DO.md` 的说明。

### Worker 部署变体（`deploy/worker/`）

- Pages 是主推部署方式；Worker 变体（`deploy/worker/generate-routes.js` + `generate-toml.js`）复用同一套 Functions 代码，同样能走 DO 渠道。
- 但要注意：`generate-toml.js` 的 `managedKeys` 不含 `durable_objects`，它生成的 `wrangler.toml` 写不出 DO 绑定；`deploy/worker/wrangler.toml` 里已放好注释版的绑定块（`[[durable_objects.bindings]]` + `[[migrations]]`，指向外部 DO Worker，用 `script_name = "imgbed-files-do"`），用 Worker 部署时手动取消注释即可。migration 本身只存在 `do-worker/`（类在那里定义）。
- **不要在仓库根目录加带 DO 绑定的 wrangler.toml**：会干扰生产 Pages 部署（Pages 不能托管 DO 类）。

## 免费额度（Cloudflare 官方定价文档，2026-12-05 核实）

| 项目 | 免费额度 |
|---|---|
| DO SQLite 存储 | **5 GB 总量 / 账号**（不是 10 GB；10 GB 是付费版单对象上限，不要再写错） |
| DO 请求 | 100k / 天 / 账号 |
| DO 行读取 | 5M / 天 |
| DO 行写入 | 100k / 天 |
| KV（元数据 `img_url`） | 1 GB 总量，100k 读/天，1000 写/天 |

按一张小图几十 KB 算，5 GB 约放 10 万张以上；当前 234 个文件约 15–20 MB，绰绰有余。

## 本地测试证据（2026-12-05，沙箱内实测）

环境：Node v22.20.0（CI 同款；系统 Node 24 编译 better-sqlite3 失败）、wrangler 4.110.0；`wrangler pages dev` + `--do IMG_FILES=ImgBedFiles@imgbed-files-do`，DO Worker 另起 `wrangler dev`（本地模式，`[connected]`）。

- `npm run test:server`：通过（18 个路由与管理中间件、worker 入口、server headers）。
- `npm test`（mocha 全套）：**284 passing**，0 失败。
- `GET /api/channels`：返回 `do: [{ name: "DO_env", type: "DO" }]`。
- 上传 197 字节 PNG（`POST /upload?uploadChannel=do`）：HTTP 200，`[{"src":"/file/1796405711332_test-icon.png"}]`。
- 取回 `/file/1796405711332_test-icon.png`：HTTP 200，197 字节，**sha256 与原文件完全一致**；响应头 `Cache-Control: public, max-age=2592000`、`Content-Type: image/png`、`Accept-Ranges: bytes`；第二次取回 0.01 秒；Range 请求 `bytes=0-99` 返回 206，前 100 字节正确。
- 直接查 DO 的 SQLite 文件：上传后 `files` 表有 1 行（key、mime `image/png`、size 197、data 长度 197）；删除后 0 行。
- 删除（`DELETE /api/manage/delete/<id>`）：HTTP 200，`{"success":true,"existed":true}`；DO 表行数回到 0。
- 重命名（`POST /api/manage/rename/<id>`，`{"newFileId":"renamed-icon.png"}`）：HTTP 200，元数据 `Channel: "DO"`、`DOFileKey: "renamed-icon.png"`；DO 表只剩新 key；取回新文件字节一致。
- 分块上传初始化（`initChunked=true&uploadChannel=do`）：HTTP 400，明确提示 DO 不支持分块。
- 21 MB 文件直接上传：HTTP 413，明确提示超 20 MB 上限。
- 带变换参数取图（`/file/<id>?w=32&h=32`）：HTTP 200，正常返回原图（本地未启用图片变换时按项目逻辑回落到原图；生产上开启变换后走 `/cdn-cgi/image`，源就是本应用自己的 `/file/` 地址，与渠道无关）。
- 全部 12 个改动文件 `node --check` 通过。

### 没有实测到的（实话实说）

- **删除后取图返回 500 而不是 404**：这是上游原有行为，与 DO 无关。验证：一个从未存在过的 id 取图同样返回 500（`Error: Failed to fetch image`）。原因是 KV 后端下缺失的记录返回 `{value: null, metadata: null}` 而不是 null，代码走到 Telegraph 兜底分支去拉 `https://telegra.ph/...`，沙箱里的 workerd TLS 被中间人代理拦住（日志 `WRONG_VERSION_NUMBER`），于是 500。生产环境（真实 Cloudflare）上 Telegraph 拉不到会走 `return404`。DO 渠道本身的删除已用 SQLite 表验证（行数 0）。
- **S3 / Telegram 等现有渠道**：没有 S3 凭证与 Telegram Bot，做不了真上传；只做了代码级核实——整个 diff 只有 2 行删除（`upload/index.js` 的重试渠道列表、`sysConfig/upload.js` 的 fallback 默认对象），两处都是把原列表扩了一个 DO 元素，没有任何一行现有渠道逻辑被改；其余全是新增行。`npm test` 284 项通过也覆盖了现有路由。
- **生产部署**：沙箱没有 Cloudflare 凭证，没有部署、没有建 GitHub 仓库、没有推送，部署步骤见 `DEPLOY-DO.md`，需用户在自己的账号里操作。
- 本地 dev 的一个坑（已解决，写在这里备查）：`wrangler pages dev` 默认兼容日期取当天（2026-12-04），沙箱的 workerd 二进制只支持到 2026-07-15，会报 `requires compatibility date`；本地测试加 `--compatibility-date 2025-09-01` 即可。生产不受影响。

## 已知限制

1. 单文件 ≤ 20 MB；超过走分块会被拒绝，大文件请用 R2 / Telegram 等渠道。
2. 单 DO 实例 = 单写者：SQLite 同一时间只有一个写事务，并发上传多时会排队（小图、个人用量无感；高并发场景不适合）。
3. fork 与上游分叉：上游更新不会自动合进来，合的时候注意 `functions/upload/index.js` 等文件的冲突。
4. 管理后台“渠道设置”页保存会丢 `do` 组——不影响使用（DO 启用状态由绑定决定），但别指望在那里开关 DO。
5. 每次上传的渠道选择框选不了 DO——用默认渠道或直接调 API。
6. 元数据仍在 KV `img_url`（或 D1）：DO 只存文件本体；换元数据库不影响 DO 渠道。
7. 同名上传会覆盖：DO 里 `INSERT OR REPLACE`，旧字节直接被替换（与 R2 同名覆盖行为一致）。
