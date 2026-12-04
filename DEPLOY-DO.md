# DEPLOY-DO.md — 部署指南（手机操作）

把带 DO 渠道的 ImgBed（2.7.9 + DO）部署到你自己的 Cloudflare 账号。分两步：**先部署 DO Worker，再部署 Pages 项目并绑上它**。全程免费套餐，不用绑卡（R2 才要绑卡，DO 渠道不用 R2）。

> 代码在 `~/workspace/imgbed-do/` 这个目录里，部署前先让 Kylie 把它推到你的 GitHub 仓库（下面第 0 步）。不要直接从上游 MarSeventh 的仓库部署——那是没有 DO 渠道的原版。

## 第 0 步：代码进 GitHub（一次）

1. 在 GitHub 新建一个仓库（例如 `CloudFlare-ImgBed-DO`），先留空。
2. 让 Kylie 把 `imgbed-do/` 的全部文件推到这个仓库的 `main` 分支。
3. 以后上游有更新想合进来时，先在电脑/另外分支合，确认没把 `CHANGES-DO.md` 里列的 DO 改动覆盖掉再推。不要在 GitHub 网页上点上游的 Sync fork——会把 DO 改动抹掉。

## 第 1 步：部署 DO Worker（先做这一步）

DO 类不能放在 Pages 项目里，必须先有一个独立的 Worker。

### 手机做法：Dashboard 粘贴代码

1. 打开 Cloudflare Dashboard → 左侧 **Workers & Pages** → **Create** → **Worker**（或“创建 Worker”）。
2. 名字填 `imgbed-files-do`（Worker 的名字，部署后地址是 `https://imgbed-files-do.<你的子域名>.workers.dev`）。
3. 点 **Deploy** 先部署一次默认模板（只是为了建出 Worker），然后点 **Edit code**（编辑代码）。
4. 把 `do-worker/src/index.js` 的**全部内容**删掉旧代码、粘贴进去，点 **Save and deploy**（保存并部署）。
5. 验证：手机浏览器打开 `https://imgbed-files-do.<你的子域名>.workers.dev/`，应看到 `{"status":"ok","service":"imgbed-files-do","channel":"DO"}`。
6. 确认 DO 类已注册：进这个 Worker 的 **Settings（设置）→ Durable Objects**，应能看到 `ImgBedFiles` 这个类。如果列表里没有这个类，说明 Dashboard 部署没注册上，改用下面的 wrangler 方式部署一次（只需要一次，之后 Dashboard 改代码也能用）。

### 备选：wrangler 命令行（有电脑时，一次就行）

```bash
cd do-worker
npx wrangler deploy
```

`do-worker/wrangler.toml` 里已有迁移配置（`new_sqlite_classes = ["ImgBedFiles"]`），部署即注册类。验证同上，打开 Worker 地址看 `{"status":"ok",...}`。

## 第 2 步：创建 Pages 项目

1. Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**。
2. 选第 0 步的仓库，点 **Begin setup**。
3. 设置这样填（照着官方文档的配置）：

   | 设置 | 填什么 |
   |---|---|
   | Project name（项目名） | 自己起，例如 `imgbed-do` |
   | Production branch（生产分支） | `main` |
   | Build command（构建命令） | `npm install` |
   | Build output directory（构建输出目录） | `/frontend-dist` |
   | 其他 | 保持默认 |

4. 点 **Save and Deploy**，等部署完成（第一次约 1–2 分钟）。先别急着用，还要绑两个东西。

## 第 3 步：绑 KV（元数据库）

1. 进刚建好的 Pages 项目 → **Settings（设置）→ Functions → KV namespace bindings** → **Add binding**。
2. **Variable name** 填 `img_url`，**KV namespace** 选一个现有的，或点新建一个（名字随意，例如 `imgbed-meta`）。
3. 保存。

> 说明：KV 只存文件元数据（文件名、大小、渠道名……），不存图片本体。图片本体在 DO 里。

## 第 4 步：绑 DO（文件本体）

1. 同一个页面往下找 **Durable Object bindings** → **Add binding**。
2. **Variable name** 填 `IMG_FILES`（必须一字不差，大写）。
3. **Durable Object namespace** 下拉里选 `imgbed-files-do` 的 `ImgBedFiles`（第 1 步部署的 Worker）。
4. 保存后**重新部署一次** Pages 项目（Deployments → 找到最新一次 → `⋯` → **Retry deployment**，或推一次代码触发重新部署）。绑定只在部署时生效，不重新部署绑定是空的。

## 第 5 步：设管理员密码

1. 打开你的 Pages 地址（例如 `https://imgbed-do.pages.dev`）。
2. 进管理后台（右上角或 `/admin`），第一次没有密码是直接放行的——进去后到 **设置 → 安全设置**，把管理员用户名和密码设好并保存。
3. 设好后退出再登录一次，确认密码生效。

## 第 6 步：启用 DO 渠道

1. 管理后台 → **设置 → 上传设置**（Upload settings）。
2. 找到 **默认上传渠道**（Default upload channel），下拉里选 **Durable Object**，保存。
3. 完成。之后上传的图片默认进 DO。

> 注意两点，都是因为前端是预编译的、改不了：
>
> - **“添加渠道”表单里没有 DO**：不用加。只要第 4 步的绑定在，DO 渠道（`DO_env`）会自动出现并启用。
> - **每次上传时弹出的渠道选择框选不了 DO**：上传走默认渠道（就是上面设的 DO）。如果某次想指定渠道，直接调 API：`POST /upload?uploadChannel=do`。

## 验证部署成功

1. 传一张小图（手机相册里随便一张）。
2. 打开它的 `/file/xxxx.png` 链接，能正常显示。
3. （可选）看响应头应有 `Cache-Control: public, max-age=2592000`——这是项目本身的公开文件缓存策略。

## 免费额度（官方定价，2026-12-05 核实）

| 项目 | 免费额度 |
|---|---|
| DO SQLite 存储 | **5 GB 总量 / 账号**（所有 DO 共用；10 GB 是付费版单对象上限，别记错） |
| DO 请求数 | 100k / 天 / 账号 |
| DO 行读取 | 5M / 天 |
| DO 行写入 | 100k / 天 |
| KV（元数据） | 1 GB 总量，100k 读/天，1000 写/天 |

小图几十 KB 一张的话，5 GB 能放十万张以上；234 个文件才 15–20 MB。

## 已知限制（部署前先知道）

- **单文件 ≤ 20 MB**：超过的直接传会报 413；前端对 >20 MB 的文件会自动走分块上传，DO 会报 400 拒绝。大文件请用 R2 / Telegram 等渠道。
- **单 DO 实例单写者**：同一时间只有一个写事务，并发上传多时会排队。个人图床无感；高并发不适合。
- **同名上传会覆盖**：传同名文件会直接替换旧图（与 R2 行为一致），浏览器缓存最长 30 天后才取新图。
- **fork 与上游分叉**：上游更新要手动合，别点 Sync fork。
- **渠道设置页保存会丢 `do` 组**：不影响使用（DO 靠绑定启用），但别指望在那里开关 DO。
- **元数据仍在 KV**：DO 只存文件本体；以后想换 D1 做元数据库不影响 DO 渠道。

## 故障排查

| 现象 | 原因 / 做法 |
|---|---|
| 上传报错 `DO binding not configured` 或 `DO channel is not configured` | `IMG_FILES` 绑定没加上或没重新部署：检查第 4 步，变量名必须是 `IMG_FILES`，绑完要点 Retry deployment |
| 上传报 413 | 文件超过 20 MB，换个渠道传 |
| 上传报 400 `does not support chunked uploads` | 文件超过 20 MB 触发了分块，同上，换个渠道 |
| 传完打不开 /file/ 链接 | 先看上传设置的默认渠道是不是 Durable Object；再看第 4 步的绑定在不在 |
| 打开 `imgbed-files-do...workers.dev/` 不是 `{"status":"ok"...}` | DO Worker 没部署好，回到第 1 步重新粘贴代码部署 |
| 管理后台登录不上 | 密码存在 KV 里；确认第 3 步的 KV 绑定变量名是 `img_url`，且部署后没换过 KV 命名空间 |

## 如果用 Worker 部署方式（不是 Pages）

仓库里 `deploy/worker/` 是 Worker 部署变体，复用同一套 Functions 代码。`deploy/worker/wrangler.toml` 里已放好注释版的 DO 绑定块（`[[durable_objects.bindings]]` + `[[migrations]]`，`script_name = "imgbed-files-do"`），用 Worker 方式部署时把注释取消即可；migration 本身在 `do-worker/` 里。注意 `generate-toml.js` 生成的配置不含 `durable_objects`，不要用它覆盖手工加好的绑定。手机用户建议直接用上面 Pages 方式，不用走这条路。
