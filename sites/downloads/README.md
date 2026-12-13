# Learning Studio v5.6 的 COS 下载入口

两站的管理工具教程沿用 v5.6 学习空间布局，直接提供三组按系统和架构标注的安装包按钮：星芒 AI 管理工具、Codex 桌面端离线包、Claude Desktop 离线包。管理工具是主下载入口；另外两组仅在正常安装失败或网络异常时备用。按钮直接访问对应 COS 文件，不再打开飞书；Codex Windows 安装包与许可文件并列，Claude Windows 完整 MSIX 不需要单独许可文件。

下载区域提供 Windows 与 macOS，两类系统的图标、架构选项和安装说明对三个产品保持一致。Linux 只出现在 docs-new 的管理工具一组（管理工具 0.2.27 起只有星芒站那套出 Linux 包，x64 与 arm64 两个 DEB）：`xingmang/latest.json` 里有 `platform: linux`、`kind: installer` 的条目时，docs-new 的公开清单带上它们，页面多出「Linux」按钮、面板里给查架构的命令、`sudo apt install` 命令和 `/guide/manager-linux` 安装页的链接；清单里没有时按钮不出现，不显示「暂未提供」。docs-sub 的公开清单和页面一律去掉 Linux，安装页只在 `newapi/pages/` 下，构建后 `tools/check-site-isolation.mjs` 核对 docs-sub 既没有这一页、也没有页面链到它。Codex 与 Claude 两份清单里的 Linux 条目仍按原 schema 校验，两站都不公开；COS 已有文件不删除。

管理工具为主下载区，两个桌面客户端归入备用安装包区域。系统按钮保持一排，点击后在正常文档流中展开选项，不覆盖后续内容；一次只展开一个系统面板，可再次点击收起，Escape 返回触发按钮。桌面端的双选项并排，窄屏纵向排列。

芯片选项使用 Intel / AMD、ARM、Apple 芯片、Intel 芯片等可识别名称。Claude Mac 按 DMG 拖拽安装、PKG 安装向导区分，明确两者均为通用包；版本、大小、配套许可及折叠的安装说明和摘要放在相应文件旁。工具接入与下载标题使用本地品牌素材，来源和许可见 `../theme/assets/brands/README.md`。

- 按量站：`https://docs-new.solov.cc/guide/manager#download-installers`
- 订阅站：`https://docs-sub.solov.cc/guide/manager#download-installers`
- 原 `/guide/download` 兼容跳转到本站上述选择区。

## 更新来源

两站读取固定 COS 桶的 `xingmang/latest.json`（docs-sub 另读 `xingmang/api/latest.json`，见下一节）、`chatgpt/latest.json` 和 `xingmang/offline/claude/latest.json`。Claude 安装包固定存放于 `xingmang/offline/claude/<platform-id>/sha256-<digest>/<fixed-fileName>`，复用已授权的 `xingmang/*` 存储范围；同源入口仍为 `/cos-download-index/claude.json`。索引由管理工具仓库的发布同步和官方包定时同步工作流生成；安装包来自不可变版本目录。用户下载文件直接访问 COS，教程站提供经过校验和公开投影的静态 JSON。星芒管理工具的清单还要过一遍管理工具的撤回名单，被撤回的版本不再提供（见下面「撤回名单与退回上一版」）。

浏览器读取同源 `/cos-download-index/xingmang.json`、`/cos-download-index/chatgpt.json` 与 `/cos-download-index/claude.json`。现有 Pages CI 使用 Node 有界读取这三份公开 COS 清单，执行相同的 schema 校验和公开字段投影，写入两站静态资源。`_routes.json` 的 exclude 是这三条精确路径（include 另有 `/api/*`，见下面「登录后下载」）；exclude 优先，索引直接由静态 ASSETS 服务，不经过 Worker。`_headers` 对索引强制 JSON、no-store 和 nosniff。没有新源主机、上传密钥或用户请求头转发。

页面初始化只读取三份小清单，安装说明与摘要区不再触发请求。索引或安装包还未上传时，不会编造下载地址。页面显示准备状态，并提供重试和本站客服入口。提供哪个系统以实际清单为准，不根据文件名猜测；Codex Mac 完整 ZIP、星芒 DMG 与 Claude Mac Universal 包分别说明，不将 Universal 复制成两份架构包。显示名称使用 Codex 桌面端，内部仍保留 `chatgpt` 产品与官方文件名。

## 两站各给各的管理工具（0.2.27 起）

管理工具从 0.2.27 起每次发版出两套包：星芒站那套只认星芒账号，历史站那套只认历史账号，两站完全分开（yoyo 2026-12-04 定）。教程站跟着分开：docs-new 只提供星芒站那套，docs-sub 只提供历史站那套，Codex 与 Claude 两份清单两站仍然一样。

| | docs-new（`newapi`） | docs-sub（`sub2api`） |
|---|---|---|
| 源清单 | `xingmang/latest.json` | `xingmang/api/latest.json` |
| 安装包目录 | `xingmang/releases/<版本>/` | `xingmang/api/releases/<版本>/` |
| 撤回名单 | `…/xingmang-manager/service-status.json` | `…/xingmang-manager-api/service-status.json` |
| 写进 | `newapi/public/cos-download-index/xingmang.json` | `sub2api/public/cos-download-index/xingmang.json` |

历史站那套由管理工具仓库发版工作流的 `cos-sync-api` 作业传到 COS，跟星芒站那套同一个桶、同样的文件名，只是放在 `xingmang/api/` 下。两套文件名相同，所以分辨只靠目录：每一项的地址必须在本站那套的目录里，混进对方目录的一项会让本次 CI 失败。

docs-sub 怎么切过去，不留空档：

- `xingmang/api/latest.json` 存在：只用它，并只按历史站的撤回名单挑版本。这份名单由第一次出两套包的发版写好，所以清单出现以后名单读不到（404 也算）同样让 CI 失败。
- 它还不存在（404）：星芒站清单的版本低于 0.2.27 时，docs-sub 照旧提供星芒站那一份（0.2.26 及以前的包两种账号都能登录），历史站名单这时不读；星芒站清单已经是 0.2.27 或更新时，那一版只认星芒账号，不能挂到 docs-sub。上一次部署已经给出安装包的，本次 CI 失败、保留上一次部署（日志写「保留现有镜像」），等历史站清单出来再一次切过去；从没部署过的才显示「暂未提供」。
- 星芒站撤回名单只管 docs-new，历史站撤回名单只管 docs-sub。

浏览器端同样按站检查：页面读同源的 `xingmang.json` 时带上本站编号，docs-new 拒绝历史站目录里的地址，docs-sub 拒绝 0.2.27 起的星芒站目录地址。CI 写文件和存缓存前，每一项再按它自己那一站的规则重查一遍，把一站的清单交给另一站会被拒绝；缓存按站分目录（`.cos-index-cache/<站>/<产品>.json`），对应的 Actions 缓存键是 `cos-index-mirror-v2-`。

保留的 Pages Function（`functions/cos-download-index/[product].js`）只认星芒站那份清单，三条索引路由已经从它排除；不要把 docs-sub 的路由交回给它，否则 docs-sub 会把星芒站那套挂出来。

## 首次上线顺序

1. 先上传已经核验的安装包，再上传对应索引。核对匿名读取、文件大小、Content-Type 与完整摘要。Codex Windows MSIX 和离线许可必须同版本、同架构；Claude Windows 完整 MSIX 使用 `SkipLicense`，不混用 Codex 许可。
2. 完成本地 mock 测试、两站实际 VitePress 构建和 Pages Functions 编译。
3. 提交 PR，完成检查后按用户授权合并。原生产 `sites` 工作流在 main 合并后部署两站；没有新服务器或 SSH 配置要求。保留既有 Cloudflare Secrets。
4. 上线后验收两站的选择区、各平台真实下载与旧路由跳转，再发布指向该入口的管理工具版本。

后续只更新 COS 索引即可更新下载选项，教程无需随每次发布修改文件 URL。关闭生产同步不会删除已发布对象。教程源码验证不代表已部署，下载通过也不等于用户安装成功。

## 静态镜像自动更新

`sites` 工作流保留 main 推送与手动触发，并每六小时刷新三份公开清单后使用已有 Pages 凭据部署两站。可以手动触发以立即反映刚完成的 COS 同步。读取仅限固定 HTTPS、10 秒、256 KiB，拒绝重定向；源失败或无效 schema 使本次 CI 失败，不发布替代空数据。

首次 404 的产品通常生成对应合法空清单，页面显示准备中。Codex 桌面端已有安装包完成上传、但总索引尚未发布时，使用 `chatgpt-verified-baseline.json` 中经过完整匿名下载与摘要核验的固定备用清单。没有已发布历史时，它仅在 `chatgpt/latest.json` 返回 404 时启用，有效上游清单优先；页面展示包的实际版本，不宣称最新版。403、超时、网络错误和无效 schema 仍使部署失败。星芒管理工具与 Claude 不使用该备用清单。

从已经发布的固定备用清单切换到第一份完整来源清单期间，自动同步可能先发布只有一个平台的新索引。仅当缓存的 Codex 公开清单与固定备用清单完全相同，且有效、非空的新来源仍缺少备用清单中的某个平台时，教程继续发布同一备用清单，保留已经可用的下载。比较前，旧缓存与固定备用清单均投影为 Windows x64/ARM64、macOS ARM64/x64 四项；新来源覆盖这四项后即可整体切换，不等待 Linux，也不混合新旧条目或不同 Windows 版本。有效空清单仍立即清空；没有缓存或缓存已切换为不同清单后，有效上游恢复直接优先，不将任意旧缓存作为兜底。

Actions 缓存仅记录曾读取到的公开规范清单，恢复时再次验证路径、大小和 schema；如果该产品已有有效安装包而源后来 404，则停止部署，保留现有站点。唯一例外是缓存中的 Codex 清单与固定备用清单的公开内容完全相同，此时允许继续发布同一清单。不同的已发布清单不会被旧备用清单覆盖，因此不会因上游暂时缺失而退回旧版本或丢失平台。镜像生成文件和缓存均不进入 Git，缓存不含任何凭据。

固定备用清单的 Windows 包为 `26.930.2377.0`：2026-10-04（北京时间）重新完整读取了 COS 的 x64、ARM64 MSIX 及各自许可，检查了 SHA-256、有效 Microsoft Marketplace 签名、`OpenAI.Codex` 身份与 `9PLM9XGG6VKS` 许可产品标识。清单只保存公开路径、大小、摘要与校验类型，不保存本机路径或凭据。更新固定清单必须重新核对相应文件，不能从目录名猜测缺失平台。

同日完整匿名读取的另外五包为 macOS ARM64/x64 ZIP、Linux ARM64/x64 DEB 与 x64 RPM，正文 SHA-256 和大小均与先前从官方 `persistent.oaistatic.com` HTTPS 下载的原包记录一致。Mac appcast 对应 `26.930.21537`、build `12776`；Linux 原包元数据版本也是 `26.930.21537`。这些历史核验记录保留在固定 JSON 中，当前只投影其中的 Windows/macOS 四个下载条目。这里没有声称 Mac/Linux 原生签名验证或安装验收已完成。

## 撤回名单与退回上一版

管理工具撤回一个版本时，客户端几分钟内就不再升级到它；教程下载页在下一次 `sites` 运行时跟上。生成星芒管理工具清单之前，CI 先读一次撤回名单：固定地址 `https://updatesnew.shenfengwl.fun/xingmang-manager/service-status.json`，即管理工具仓库 service-status、rollback-release 两个工作流写入、0.2.10 起的客户端读取的那一份；docs-sub 用历史站那套时读 `https://updatesnew.shenfengwl.fun/xingmang-manager-api/service-status.json`，规则相同。读取同样限 10 秒、拒绝重定向、不带凭据，正文上限 16 KiB，只接受 200。名单读法与客户端 `electron/service-status.ts` 一致：去掉开头的 v，最多看前 100 条，认不出的条目丢掉；`badVersions` 字段不存在表示没有撤回（名单清空时工作流会删掉这个字段）。读不到（包括 404）、正文不是 JSON 对象、`badVersions` 存在但不是数组时，本次 CI 失败，两站保持上一次部署：既不会把撤回的版本重新挂上，也不会因为一次读取失败撤掉全部下载。维护提示与分批放量不影响下载页。

每个平台单独判断：当前版本不在名单里就照常提供；在名单里时，从源清单的 `history`（管理工具发版同步保留的最近 3 个旧版本安装包，逐条按 `files` 的规则校验地址、大小和 SHA-256）里挑最新的一版，它不能在名单里，也不能低于名单里的 `minimumVersion`（否则客户装上就被要求更新）。一个都没有时不提供这个平台，按钮显示「暂未提供」；三个平台都没有时，页面显示安装包准备中。没有任何撤回时，公开清单与过去逐字节相同，`history` 本身从不公开。运行日志 `mirrored` 摘要里星芒那一项的 `withdrawal` 列出每个被撤下的平台、撤下的版本和退回到的版本（`offered` 为 `null` 表示不提供）。Codex 与 Claude 两份清单不读这份名单。

撤回或取消撤回之后要立即生效，在 GitHub Actions 手动运行一次 `sites`（分支选 main），不必等定时运行。这份名单只在 CI 里读取：三条索引路由已从 Pages Functions 排除（见上文），保留的 Function 源码不做这项过滤，不要重新把路由交给它。

## 索引读取诊断

保留的 Function 诊断源码中，502 响应仍使用固定中文错误，另外提供固定枚举 `stage`、`code` 和可选数字 `upstreamStatus`。这些 Function 已从三条索引路径排除，当前静态镜像不会产生这些诊断头。对应响应头是 `X-Xingmang-Index-Stage`、`X-Xingmang-Index-Code`、`X-Xingmang-Upstream-Status`；HEAD 仅返回头。

阶段包括 `init`（尚未发起 fetch）、`transport`（fetch 调用失败）、`response`（响应元数据或重定向）、`status`（非预期 HTTP 状态）、`body`（类型、大小、流或 JSON）、`schema`（产品清单校验）和 `internal`。诊断不会返回原始异常、上游 URL、查询参数、请求头、Cookie 或令牌。只有收到合法 HTTP 状态时才提供 100–599 的数字。

入站 `Request.signal` 和自建取消控制器保持原实现。浏览器请求保留 `credentials: omit`；Worker 上游请求仅使用固定 URL 和构造的 Accept/no-cache 头，不携带浏览器专用 credentials 字段，不转发入站 Cookie/Authorization。当年 Worker「连不上 COS」的原因 2026-12-13 已经查清：`loadCatalogIndex` 给 fetch 传了 `redirect: 'error'`，Workers 不认这个值，fetch 当场抛错，根本没有发出请求（预览部署上实测报 `Invalid redirect value. Use "follow" or "manual"`；同一次实测 `redirect: 'manual'` 读 COS 清单 200）。静态镜像照旧，这份 Function 没改；以后在 Worker 里发请求一律用 `redirect: 'manual'` 再自己判 3xx。仓库和部署工作流没有设置运行时兼容日期，实际值仍可能来自 Pages dashboard。

## 登录后下载与给星芒客户端的临时地址（2026-12-13 起）

yoyo 2026-12-13 定：教程站登录后才能下载，星芒客户端没登录或余额为 $0 不能从桶里下，桶最后改成凭临时地址才能读（锁桶由 yoyo 在腾讯云做，不在本仓）。两边共用的接口约定在项目文件 `存储桶上锁/临时地址服务约定.md`。代码在 `functions/api/`（入口）和 `downloads/` 下的 `gate-handlers.mjs`、`account-check.mjs`、`bucket-sign.mjs`、`download-session.mjs`、`download-gate.mjs`（页面那一侧）。

| 地址 | 给谁 | 做什么 |
|---|---|---|
| `POST /api/bucket-ticket` | 星芒客户端 | 带客户端自己的登录凭证，核过「是本站账号且有余额」后，给 1～8 个 `chatgpt/`、`xingmang/offline/` 下的文件各签一个 6 小时的 GET 地址 |
| `POST /api/download-login` | 教程页 | 用账号和密码（星芒站可带两步验证码）登录，成功后种 2 小时的本站 cookie |
| `GET /api/download-session` | 教程页 | 读 cookie：登没登录、显示名 |
| `POST /api/download-logout` | 教程页 | 清 cookie |
| `GET /api/download-link?key=` | 教程页的下载按钮 | 已登录且这个文件在本站公开清单里，302 到 30 分钟的签名地址；没登录时页面跳回下载区（显示登录框），脚本拿 401 |

- **哪一站**只看请求的主机名：`docs-new.solov.cc` 只认星芒站账号（问 xm.solov.cc），`docs-sub.solov.cc` 只认历史站账号（问 api.solov.cc），预览域名（`*.pages.dev`）一律 404。两站的 cookie 互不通用。
- **凭证不落地**：客户端的凭证只转给本站账号站问一次，不存、不记；教程页登录拿到的账号站会话当场退出（星芒站每个账号最多 50 个在线会话），浏览器只拿到本站签的 cookie（站点、账号 id、显示名、到期时间，HMAC-SHA256）。**不调 `/api/user/token`**，那会作废客户在星芒里的登录。
- **余额**跟客户端首页 `homeWalletEmpty` 同一个判断：钱包大于 0，或者有一份生效中、没到期、还有剩余（或不限额）的订阅；星芒站扣费偏好是「只用余额」时订阅不算。订阅读不到当没有。
- **签名**是腾讯云 COS 请求签名 v5（`q-sign-algorithm=sha1`），只签 `host` 头、不签查询参数，所以断点续传用同一个地址；`gate-functions.test.mjs` 里有一组跟腾讯云官方 `cos-nodejs-sdk-v5` 3.0.0 算出来逐字对上的结果。签名用的子账号只给 GetObject/HeadObject。
- **教程页能签的文件**只看本站自己的公开清单（静态资源里的三份 `cos-download-index/*.json`），再按前缀拦一遍：docs-new 是 `xingmang/releases/`、`chatgpt/`、`xingmang/offline/claude/`；docs-sub 是 `xingmang/api/releases/`、`chatgpt/`、`xingmang/offline/claude/`，历史站那套第一次发布之前清单还挂着 0.2.27 以前的星芒站包，所以也认 `xingmang/releases/`（清单里没有的照样拒）。
- **要的 Secret**（每个 Pages 项目各一份，Production 环境）：`COS_SIGNER_SECRET_ID`、`COS_SIGNER_SECRET_KEY`、`DOWNLOAD_SESSION_SECRET`（至少 32 个字符，两站不同）。缺哪个，相关地址回 503 `account-unavailable`，客户端在过渡期照旧走公开地址。
- **出口地址（推测有影响）**：2026-12-13 在预览部署上实测，Pages Functions 访问 xm.solov.cc、api.solov.cc 都通（经 Cloudflare，`/api/status` 200、`/api/user/self` 不带凭证 401），但 Cloudflare 看到的来源地址是所有 Worker 共用的 `2a06:98c0:3600::103`。账号站按来源地址限流的话，教程站的全部登录共用一份额度（星芒站登录类接口默认 20 分钟 20 次，一次登录加退出占 2 次），超了页面显示「登录过于频繁，请稍后再试」。
- 页面上的字（标题、说明、输入框、按钮、报错）以 yoyo 2026-12-13 回「教程登录字」的那一版为准；只有一站要说的话在各站 `site.json` 的 `download_login`（说明、账号输入框名称、注册链接，docs-sub 没有注册链接）。

## 验证

在 `sites` 目录执行：

```sh
npm ci
node --test tools/tests/*.test.mjs studio/tests/*.test.mjs downloads/*.test.mjs
node downloads/mirror.mjs
npm run build
node tools/check-routes.mjs
npx wrangler pages functions build --outdir /path/to/private-local-preview
```

Functions 编译命令只生成本地产物，不部署。公开部署仍按现有 main 工作流和人工审查执行。
