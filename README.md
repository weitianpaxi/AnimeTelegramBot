# 115 Anime Telegram Bot (Cloudflare Workers)

> 🚀 **基于 Cloudflare Workers (Serverless) 架构构建的 Telegram 智能动漫下载、追更、媒体库归档与本地高清串流播放机器人。**

在 Telegram 聊天窗口中直接发送动漫作品名或磁力链接，机器人自动执行多源检索（蜜柑计划 + 动漫花园）、Bangumi 真实季度推导、字幕组多版本聚类评分、自动剔除广告杂鱼文件，并直接下发至 115 网盘目标目录（`/[作品名]/Season N/` 或专属磁力目录），同时自动生成可调起本地高清播放器（IINA / nPlayer / PotPlayer / VLC / Infuse / MX Player）的直链，实现 **“发送即下载，下载即归档，全端一键直达播放”**。

---

## 🌟 核心特性

### 1. 🧲 磁力直接下发与离线下载生命周期闭环
- **一键直发**：直接在聊天框粘贴单条或多条磁力链接（支持任意参数顺序如 `magnet:?xt=urn:btih:...` 或 `magnet:?dn=...&xt=urn:btih:...`）即可推送到 115。
- **40 位 Hex SHA1 强校验**：自动识别 Base32 编码磁链并规范化转换，校验 40 位 Hex InfoHash，确保 115 离线接口可靠接收。
- **智能杂鱼与广告文件清理**：任务下发后自动扫描清理种子内置的宣发文本、垃圾广告 `.url` / `.html`，并自动修剪空文件夹，纯净保留正片媒体与字幕。
- **秒传与后台下载闭环**：
  - 秒传资源：立即完成清洗并呈现本地播放器直调按钮；
  - 后台拉取资源：提供友好进度提示，启动 **受 Workers `waitUntil` 预算保护的后台异步短轮询**（约 20 秒内完成自动检测并切换为播放卡片），并附带 **「🔄 刷新下载进度 / 播放」** 交互按钮供随时手动刷新；
  - 任务已存在容错：重新发送相同磁链时自动穿透检索已完成文件，直接提取播放直链。
- **专属目录隔离**：初次发送磁链时交互式引导建立「磁力下载」专属目录，支持通过 `/setmagnet` 随时切换。

### 2. 🍿 多端自适应本地播放器直调 (Deep Link)
- **零网页开销**：全面移除网页端浏览器播放器，专注于通过 URL Scheme 直调本地高清硬件解码播放器。
- **自适应平台识别 (User-Agent)**：
  - **macOS**：主推 **🍎 IINA** (`iina://weblink?url=...`)，次选 **🔮 Infuse**、**🟧 VLC**；
  - **iOS / iPadOS**：主推 **📱 nPlayer** (`nplayer-...`)，次选 **🔮 Infuse**、**🟧 VLC**；
  - **Windows**：主推 **⚡ PotPlayer** (`potplayer://...`)，次选 **🟧 VLC**；
  - **Android**：主推 **📱 nPlayer**，次选 **🎬 MX Player** (`intent://...`)、**🟧 VLC**；
  - **全平台通用**：一键复制 HMAC 签名串流直链，附带跨设备客户端菜单。
- **115 官方原码直链与 HLS 反代穿透**：
  - 集成 115 官方原码直链接口（RSA 公钥 + 动态密钥置换加解密），原画输出；
  - 遇到转码流时，自动将 M3U8 切片与 `#EXT-X-KEY` / `#EXT-X-MAP` URI 重写为带 HMAC 签名的 `/ts` 反代链接，注入 `Referer` / `Origin` 并限制允许访问的 115 域名白名单（`.115.com` / `.anxia.com` / `.115vod.com`），兼顾播放兼容与防盗用安全。

### 3. 🔍 智能多源聚合、Bangumi 元数据与版本聚类
- **多源并发搜索引擎**：深度整合 **蜜柑计划 (Mikan Project)** 结构化 XML 与 **动漫花园 (DMHY)**，`auto` 模式下并发聚合双源并支持结合日语原名补充检索，支持通过 `/source` 自由切换优先策略（智能聚合 / 仅蜜柑 / 仅花园）。
- **Bangumi 真实季度推导**：自动请求 Bangumi (bgm.tv) API v0，利用前传关系图谱推导规范官方中文译名与真实季度（如将《第二季 Part 2》精确归档为 `Season 2`）。
- **智能聚类打分引擎**：将海量发布项按字幕组、1080P/4K 画质、简繁双语自动合并聚类，按综合品质打分排序，通过 Telegram 交互卡片清晰展示。
- **集数自选与单集挑选**：支持一键下载完整合集，或展开「选集菜单」单独挑选任意单集下载。

### 4. 🔔 4 小时云端定时自动追更与日报/周报 (Serverless Cron)
- **定时巡检调度**：基于 Cloudflare Workers 定时触发器（每 4 小时，`0 */4 * * *`，即 **北京时间 00/04/08/12/16/20 点**），调用 `SubscriptionScheduler.runScheduled`，无需服务器挂机。
- **增量 Diff 与延迟整理闭环**：智能对比已下载/待整理集数与最新发布（支持 `episodeOffset` 偏移、严格季度与播出日期防误抓、锁定偏好与粘性字幕组）；非秒传任务先记入待整理队列，后续巡检自动补整理并支持完结自动归档，连续失败防抖告警。
- **日报与周报**：北京时间每日 **20:00** 有动态、告警或明日更新时发送精简日报；每周日 **20:00** 发送完整周报；也可通过 `/summary`（别名 `/subsummary`、`/report`）随时查看追更总览与缺集诊断。
- **智能向导与交互看板**：`/sub` 支持多候选番剧切换、版本选择与 115 目录/已推送双源进度同步；`/subs` 提供分页筛选看板、详情页、偏好编辑（或 `/subedit <作品名> key=value ...`）、单条巡检/整理/同步、暂停/恢复与退订；`/checksub` 可随时手动全量巡检。

### 5. 🧹 媒体库整理与合规重命名
- **影视刮削规范重命名**：一键递归展平目录、清理广告杂鱼与空目录，并规范重命名为 Emby / Infuse / Jellyfin 刮削识别标准格式（自动保留多语言字幕后缀防止同名覆盖）：
  `/[作品名]/Season [N]/[作品名] S[Season]E[Episode].mkv`
- **一键清库删除**：`/delete <作品名>` 支持将指定番剧目录移至 115 回收站，并自动连带取消追更订阅与清理关联离线任务（交互卡片内操作提供二次确认）。

### 6. 🌐 安全架构、域名解耦与权限保护
- **Fail-Closed 管理员权限校验**：强制要求配置有效的 `TG_ADMIN_ID`；未配置、为空或仍为模板占位符 `YOUR_TELEGRAM_USER_ID` 时，机器人拒绝一切消息与按钮回调请求。
- **Webhook 与流媒体独立密钥**：支持配置 `TG_WEBHOOK_SECRET`（严格校验 `X-Telegram-Bot-Api-Secret-Token` 请求头）与 `STREAM_SECRET`（独立签名 `/play`、`/stream`、`/ts` Token，未设置时回退使用 `TG_BOT_TOKEN`）。
- **凭证保存机制**：115 Cookie 保存于 Cloudflare Workers KV，依赖 Cloudflare KV 静态加密保护；所有配置与密钥均与代码仓库隔离。
- **域名配置与运维指令**：支持绑定自定义域名（例如 `api.yourdomain.com` 作为 Webhook 与管理入口，`play.yourdomain.com` 作为播放器与切片反代出口），并提供 `/setdomain`、`/setwebhook`、`/webhookinfo` 运维指令。

---

## 📁 代码目录与模块分工

```text
115-anime-telegram-bot/
├── .github/
│   └── workflows/
│       └── deploy.yml              # CI/CD: PR/Push 自动 typecheck & test 门禁，通过后部署 Workers
├── src/
│   ├── index.ts                    # Worker 主入口：HTTP 路由、Webhook/管理接口鉴权与 4 小时 Cron 调度 (runScheduled)
│   ├── config/
│   │   └── constants.ts            # 全局常量、API 接口端点、默认 UA 与 KV 键名
│   ├── handlers/
│   │   ├── message.ts              # Telegram 文本指令总路由与 Fail-Closed ACL 分发器
│   │   ├── callback.ts             # Telegram 内联按钮回调总路由器与 ACL 校验
│   │   ├── card.ts                 # 多版本聚类卡片与交互式选集面板 UI 渲染器
│   │   ├── magnetShared.ts         # 磁力离线响应格式化、播放直链构建与状态卡片共享辅助模块
│   │   ├── stream.ts               # 自适应本地播放器落地页与签名 M3U8/TS 切片反向代理
│   │   ├── messages/               # 专注指令子模块 (按业务领域拆分)
│   │   │   ├── anime.ts            # /search, /dl 动漫检索与下载
│   │   │   ├── magnet.ts           # 磁力直接发送处理、异步短轮询、/setmagnet, /checkmag
│   │   │   ├── organize.ts         # /organize, /delete, /setpath 媒体库管理
│   │   │   ├── subscription.ts     # /sub (智能向导), /subedit, /unsub, /subs, /summary, /checksub 追更订阅管理
│   │   │   └── system.ts           # /start, /help, /login, /status (含追番总结入口), /setdomain, /source
│   │   └── callbacks/              # 专注回调子模块 (按业务领域拆分)
│   │       ├── browser.ts          # 目录树浏览、点选与快速创建「磁力下载」目录
│   │       ├── cluster.ts          # 多版本选卡、选集菜单、单集下载与版本订阅（透传偏好与已推送集数）
│   │       ├── login.ts            # 115 扫码状态轮询与凭证绑定
│   │       ├── magnet.ts           # 磁力离线进度实时刷新与任务撤销
│   │       ├── organize.ts         # 媒体库整理与番剧删除确认操作
│   │       ├── settings.ts         # 数据源偏好切换
│   │       └── subscription.ts     # 追更分页筛选看板、详情页、偏好编辑、单条巡检/整理/同步、智能向导与快速订阅
│   ├── services/
│   │   ├── agentProfile.ts         # Agent 观影品味档案 KV 服务与候选匹配/版本排序纯函数
│   │   ├── aggregator.ts           # 智能多源聚合搜索服务 (Mikan + DMHY 并发聚合)
│   │   ├── bangumi.ts              # Bangumi (bgm.tv) 元数据、日历/发现/详情、多候选检索、季度图谱推导与单集播出日期 KV 缓存
│   │   ├── cluster.ts              # 资源多版本智能聚类与偏好评分引擎 (画质/语言标签/字幕组锁定与粘性)
│   │   ├── dmhy.ts                 # 动漫花园 (DMHY) RSS 解析与去重服务
│   │   ├── scheduler.ts            # 4 小时 Cron 定时追更调度器 (增量 Diff、延迟整理闭环、防抖告警与日报/周报，Telegram 可选)
│   │   ├── searchSession.ts        # 临时搜索会话 KV 服务 (规避 64 字节 callback_data 限制)
│   │   ├── storage.ts              # 用户配置、登录会话、待处理磁链与短 ID 动作会话 KV 服务 (含选番向导会话)
│   │   ├── subscription.ts         # 新番追更订阅数据服务 (CRUD、归一化、状态机、活动事件日志与日报/周报状态)
│   │   ├── subscriptionDigest.ts   # 追更缺集诊断、上海时区日期/周次工具与日报/周报/总结 HTML 渲染器
│   │   ├── telegram.ts             # Telegram Bot API 交互封装 (含 HTML 转义与实体解析降级重试)
│   │   ├── u115.ts                 # 115 网盘门面客户端 (Facade，对外保持向后兼容，含 scanSeasonEpisodes)
│   │   ├── u115/                   # 115 核心功能模块化拆分
│   │   │   ├── auth.ts             # 扫码登录全流程与用户信息接口
│   │   │   ├── fs.ts               # 目录树创建、分页列举、严格列举与递归路径解析
│   │   │   ├── offline.ts          # 离线任务提交、分页查询、删除与任务视频精确定位
│   │   │   ├── organize.ts         # 媒体库规范重命名 (支持 episodeOffset)、递归展平、杂鱼清理、进度扫描与番剧清理
│   │   │   └── stream.ts           # 原画直链 (Chrome downurl) 与 HLS M3U8 解析
│   │   └── providers/
│   │       └── mikan.ts            # 蜜柑计划 (Mikan) 结构化 XML RSS 解析与 Base32 转换
│   ├── mcp/                        # 零依赖原生 MCP 2025-03-26 Streamable HTTP 服务端 (/mcp)
│   │   ├── protocol.ts             # JSON-RPC 2.0 解析、鉴权校验与 HTTP 响应封装
│   │   ├── registry.ts             # Tools / Resources / Prompts 统一注册与分发
│   │   ├── resources.ts            # 4 个只读 application/json 资源 (anime://*)
│   │   ├── prompts.ts              # 3 个策展与巡检 Prompt 模板
│   │   └── tools/                  # 18 个业务工具 (discovery / profile / subscriptions / drive)
│   ├── types/                      # 严格 TypeScript 类型体系 (含 agent.ts)
│   └── utils/
│       ├── crypto115.ts            # 115 官方原画直链 RSA/对称加解密工具 (UTF-8 安全)
│       ├── parser.ts               # 标题正则解析器、langTag 字幕语言检测 (CHS_JP/CHS_CHT/CHS/CHT)、Base32 转 Hex SHA1、发布项去重与容量格式化
│       └── security.ts             # HMAC-SHA256 安全签名与恒定时间校验 (Stream / TS Token)
├── .agents/skills/anime-115-agent/ # 工作区自动发现的 Agent Skill (SKILL.md)
├── agent/                          # MCP 客户端配置模板 (mcp_config.example.json) 与可复制插件包 (plugin/)
├── docs/
│   └── AGENT_ARCHITECTURE_DECISIONS.md # Remote MCP + Skill 演进 ADR 架构文档
├── test/                           # Vitest 自动化单元测试套件 (含 agentProfile/bangumiDiscover/mcp 等)
├── wrangler.example.toml           # Cloudflare Workers 配置模板 (安全隔离)
├── package.json
└── tsconfig.json
```

---

## 🤖 指令与交互矩阵

### 常用命令列表（可直接复制给 [@BotFather](https://t.me/BotFather) `/setcommands`）

```text
search - 搜索动漫并弹出版本选卡与选集
dl - 下载指定番剧（可指定字幕组）
sub - 智能向导订阅新番（4小时云端自动追更）
subedit - 修改订阅偏好（字幕组/画质/语言/偏移/起始集）
unsub - 取消指定番剧的自动追更订阅
subs - 分页筛选追更列表、详情与单条操作
summary - 查看追更总览、缺集诊断与近 7 天动态
checksub - 立即手动触发全量追更巡检
checkmag - 检查活跃磁力离线进度并生成播放按钮
setmagnet - 设置直接发送磁力的保存目录
organize - 整理媒体库并规范重命名
delete - 删除指定番剧及关联离线任务
setpath - 设置动漫默认保存根目录
source - 设置检索源策略 (auto/mikan/dmhy)
status - 查看 115 账号与系统运行状态
login - 手机扫码登录 115 网盘
setdomain - 绑定用于本地播放串流的自定义域名
setwebhook - 一键迁移 Webhook 至当前域名
webhookinfo - 查看当前 Telegram Webhook 连接状态
help - 查看帮助说明与使用指南
```

### 详细指令用法说明

| 指令 / 输入 | 参数 | 功能说明 | 示例 |
|---|---|---|---|
| `magnet:?...` | 磁力链接 | 直接粘贴单条或多条磁链，推送到专属磁力目录并执行广告清理与就绪检测 | 直接发送磁链 |
| `/checkmag` 或 `/tasks` | 无 | 检查当前 115 活跃离线任务进度，已完成的任务直接附带播放按钮 | `/checkmag` |
| `/setmagnet` | `[路径]`（可选） | 交互式按钮浏览目录，或直接输入路径设置磁链直下默认保存目录 | `/setmagnet /影视/磁力下载` |
| `/search` | `<作品名>` | 搜索作品，推导季度并弹出多版本画质/字幕组交互选卡与选集菜单 | `/search 葬送的芙莉莲` |
| `/dl` | `<作品名> [字幕组]` | 若指定字幕组直接推送；未指定且存在多版本则弹出选卡选择 | `/dl 葬送的芙莉莲 喵萌奶茶屋` |
| `/sub` | `<作品名> [字幕组]` | 智能选番向导（多候选切换、版本选择、115 与已推送双源进度同步），加入 4 小时云端增量自动追更队列（无参数时返回用法提示） | `/sub 胆大党 喵萌奶茶屋` |
| `/subedit` | `<作品名> key=value ...` | 修改订阅偏好（`group`/`quality`/`lang`/`offset`/`start`，支持 `group=auto` 解锁与 `season=N` 消歧） | `/subedit 葬送的芙莉莲 quality=1080p lang=CHS_JP offset=0` |
| `/unsub` | `<作品名>` | 取消指定番剧的自动追更订阅 | `/unsub 胆大党` |
| `/subs` 或 `/sublist` | 无 | 分页追更看板（状态筛选、详情页、偏好编辑、单条巡检/整理/同步、暂停/恢复/退订） | `/subs` |
| `/summary`（`/subsummary` / `/report`） | 无 | 查看追更总览、缺集诊断与近 7 天动态 | `/summary` |
| `/checksub` | 无 | 立即手动触发一次全量追更巡检并合并输出汇总，不等待定时 Cron | `/checksub` |
| `/organize` | `<作品名> [季度]` | 递归展平作品目录、清理广告与空目录，并按 Emby 规范批量重命名 | `/organize 葬送的芙莉莲` |
| `/delete` | `<作品名>` | 将指定番剧目录移至 115 回收站，并同步清理关联离线任务与追更订阅 | `/delete 葬送的芙莉莲` |
| `/setpath` | `[路径]`（可选） | 交互式按钮浏览目录，或输入路径指定动漫番剧默认存储根目录 | `/setpath /影视/动漫` |
| `/source` | `[auto\|mikan\|dmhy]` | 切换数据源偏好（智能聚合 / 仅蜜柑计划 / 仅动漫花园） | `/source auto` |
| `/status` | 无 | 查看 115 账号状态、动漫与磁力目录路径、数据源策略及活跃追更数（含追番总结快捷按钮） | `/status` |
| `/login` | 无 | 获取 115 手机登录二维码，使用 115 App 扫码确认后一键绑定凭证 | `/login` |
| `/setdomain` | `[域名]` | 设置用于生成本地播放器唤起链接的专属域名 | `/setdomain play.yourdomain.com` |
| `/setwebhook` | `[url]`（可选） | 将 Telegram Webhook 绑定至当前请求域名 `/webhook`（或指定 URL），并自动附带 `TG_WEBHOOK_SECRET` | `/setwebhook` |
| `/webhookinfo` | 无 | 查询 Telegram 官方当前记录的 Webhook 状态、报错信息与待处理任务 | `/webhookinfo` |
| `/help` 或 `/start` | 无 | 查看机器人帮助指南与功能介绍 | `/help` |

---

## 🧠 Gemini Agent & Remote MCP Server (`/mcp`)

除了完整的 Telegram Bot 交互外，本项目还内置了零依赖原生 TypeScript 实现的 **MCP `2025-03-26` Streamable HTTP** 远程服务端（`POST https://<YOUR_WORKER_DOMAIN>/mcp`）及配套的 **Agent Skill (`anime-115-agent`)**，支持 Gemini Agent / Antigravity / Gemini CLI 进行自主筛番策展、长期品味记忆与追踪自愈巡检：

- **双模并存 & Telegram 可选**：与 Telegram Bot 共享同一份 `CONFIG_KV` 与 4 小时 Cron 调度器；若仅使用 Agent 模式且 `TG_BOT_TOKEN` 留空，调度器会静默跳过 Telegram 推送（推荐同时配置 `STREAM_SECRET` 以独立签名 `/play`、`/stream`、`/ts`）。
- **独立 Fail-Closed 鉴权**：`/mcp` 由独立 Worker Secret `MCP_AUTH_TOKEN` 保护（未配置或为占位符返回 `503`，缺失/错误返回 `401`）；仅接受请求头 `Authorization: Bearer <token>` 或 `X-MCP-Token` 并采用恒定时间 `timingSafeEqual` 比对（禁用 Query String 传参）。
- **完整能力矩阵**：
  - **18 个 MCP Tools**：Discovery（`anime_get_calendar`、`anime_discover`、`anime_get_details`、`anime_search_resources`）、Taste Profile（`profile_get`、`profile_update`）、Subscriptions（`subscription_list`、`subscription_upsert`、`subscription_update`、`subscription_remove`、`subscription_check`、`subscription_summary`）、Drive / Offline / Auth（`download_episodes`、`offline_tasks_status`、`library_organize`、`library_delete_anime`、`drive_status_and_auth`、`drive_folders`）。
  - **4 个只读 Resources (`application/json`)**：`anime://status`、`anime://profile`、`anime://subscriptions`、`anime://digest/weekly`。
  - **3 个 Prompts**：`curate_season_anime`、`weekly_tracking_review`、`pick_best_release`。
- **关键文档与配置模板**：
  - 架构决策记录（ADR）：[`docs/AGENT_ARCHITECTURE_DECISIONS.md`](docs/AGENT_ARCHITECTURE_DECISIONS.md)
  - MCP 客户端配置模板：[`agent/mcp_config.example.json`](agent/mcp_config.example.json)（替换 `<YOUR_WORKER_DOMAIN>` 与 `<YOUR_MCP_AUTH_TOKEN>` 后合并至 `~/.gemini/config/mcp_config.json`）
  - 工作区自动发现 Skill：[`.agents/skills/anime-115-agent/SKILL.md`](.agents/skills/anime-115-agent/SKILL.md)
  - 独立可复制插件包：`agent/plugin/`（请勿将含占位符的活跃 `mcp_config.json` 放入 `.agents/plugins/`）

---

## 🚀 部署指南

本项目基于 **Cloudflare Workers**，无需购置 VPS，支持免费额度极速部署。

### 1. 准备工作

1. **Telegram Bot Token**：在 Telegram 联系 [@BotFather](https://t.me/BotFather) 创建 Bot 并获取 `TG_BOT_TOKEN`；
2. **管理员 Telegram ID**：在 Telegram 联系 [@userinfobot](https://t.me/userinfobot) 获取你的数字 User ID（用于 Fail-Closed 管理员访问控制，`TG_ADMIN_ID` 未配置或保留占位符时 Bot 将拒绝所有请求）；
3. **Cloudflare 账号**：准备好 Node.js（>= 20，CI 环境使用 Node 22）与 Wrangler CLI。

### 2. 初始化与配置

```bash
# 1. 克隆你的项目仓库并进入目录
git clone <your-repo-url>
cd <project-dir>

# 2. 安装依赖
npm install

# 3. 登录 Cloudflare
npx wrangler login

# 4. 创建持久化 KV 命名空间
npx wrangler kv namespace create CONFIG_KV

# 5. 复制配置文件模板
cp wrangler.example.toml wrangler.toml
```

将创建 KV 输出的 `id` 填入本地 `wrangler.toml` 中的 `kv_namespaces` 字段（替换 `<YOUR_KV_NAMESPACE_ID>`）。

### 3. 配置安全密钥与环境变量

编辑本地 `wrangler.toml`：
```toml
[vars]
TG_ADMIN_ID = "YOUR_TELEGRAM_USER_ID"    # 必填：替换为你的管理员 Telegram 数字 User ID
```

配置 Worker 密钥（Secrets）：
```bash
# 启用 /mcp（Remote MCP Server）时必填：独立鉴权令牌（与 TG_BOT_TOKEN 隔离，Fail-Closed 返回 503/401）
npx wrangler secret put MCP_AUTH_TOKEN

# 推荐（纯 Agent 模式强烈建议配置）：流媒体签名密钥（独立签名 /play、/stream、/ts 链接，避免复用 TG_BOT_TOKEN）
npx wrangler secret put STREAM_SECRET

# Telegram 模式必填，纯 Agent 模式可选留空：Telegram Bot Token（同时作为 /setwebhook 与 /webhookinfo 管理接口鉴权凭证）
npx wrangler secret put TG_BOT_TOKEN

# 推荐：Webhook Secret Token（启用后严格校验 X-Telegram-Bot-Api-Secret-Token 请求头，防止伪造 POST）
npx wrangler secret put TG_WEBHOOK_SECRET
```

> 💡 **关于 115 登录凭证安全性**：完成 `/login` 扫码后，**115 Cookie 保存于 Cloudflare Workers KV，依赖 Cloudflare KV 静态加密保护**。请勿将任何个人 Token、Cookie 或账号 ID 提交到 Git 仓库。

*(可选)* 若希望为播放和 API 绑定自定义域名，可在 `wrangler.toml` 的 `routes` 中添加（使用 Wrangler 原生 `custom_domain = true` 语法，勿加 `/*` 后缀或 `zone_name`）：
```toml
routes = [
  { pattern = "api.yourdomain.com", custom_domain = true },
  { pattern = "play.yourdomain.com", custom_domain = true }
]
```

*(可选)* 若使用 GitHub Actions 自动部署（`.github/workflows/deploy.yml`）：
- PR 与 Push 到 `main` 时会自动执行 `npm run typecheck && npm run test` 质量门禁，测试全部通过后才会触发非 PR 事件部署；
- 需要在 GitHub Repository Settings 中配置：
  - **Secrets**：`CLOUDFLARE_API_TOKEN`（或 `CF_API_TOKEN`），可选 `CLOUDFLARE_ACCOUNT_ID`（或 `CF_ACCOUNT_ID`）、`KV_NAMESPACE_ID`；
  - **Variables 或 Secrets**：`TG_ADMIN_ID`（**必填**，CI 不设任何硬编码默认 ID，未配置时将直接报错中止）；
  - **可选 Variables / Secrets**：`CUSTOM_DOMAINS`（英文逗号分隔的自定义域名列表）。

### 4. 部署与绑定 Webhook

```bash
# 执行部署
npm run deploy
```

部署成功后，推荐使用 Worker 内置的受保护端点 `https://<your-domain>/setwebhook` 绑定 Webhook：
- **鉴权方式**：请求须携带与 `TG_BOT_TOKEN` 一致的管理密钥，支持 `X-Admin-Secret` 请求头（推荐）、`Authorization: Bearer <TG_BOT_TOKEN>` 请求头或 `?secret=<TG_BOT_TOKEN>` 查询参数；
- **默认目标地址**：未传 `?url=` 参数时，自动绑定为 `https://<host>/webhook`（若配置了 `TG_WEBHOOK_SECRET`，会自动将其同步下发给 Telegram）：

```bash
# 方式一：通过 Worker 内置 /setwebhook 端点一键绑定（推荐）
curl -H "X-Admin-Secret: <YOUR_TG_BOT_TOKEN>" \
  "https://<your-worker-or-domain>/setwebhook"

# 如需显式指定 Webhook URL，可附加 ?url= 参数：
curl -H "Authorization: Bearer <YOUR_TG_BOT_TOKEN>" \
  "https://<your-worker-or-domain>/setwebhook?url=https://<your-domain>/webhook"

# 方式二：直接调用 Telegram Bot API（若配置了 TG_WEBHOOK_SECRET 请一并传入 secret_token）
curl -F "url=https://<your-worker-or-domain>/webhook" \
  -F "secret_token=<YOUR_TG_WEBHOOK_SECRET>" \
  https://api.telegram.org/bot<YOUR_TG_BOT_TOKEN>/setWebhook
```

返回结果中 `"ok":true` 即表示绑定成功！同样可以通过 `X-Admin-Secret` 请求 `https://<your-worker-or-domain>/webhookinfo` 查询当前 Webhook 状态。

在 Telegram 中向你的机器人发送 `/login`，扫码即可开始畅享极速离线与追更！

---

## 🧪 质量保证与自动化测试

本项目坚持 **“测试先行，零报错交付”** 准则，所有核心逻辑均配备基于 Vitest 的隔离 Mock 单元测试，并由 GitHub Actions 在每次 PR 与 Push 时自动执行门禁检查。

```bash
# 运行 TypeScript 严格模式类型检查与 Vitest 全量单元测试
npm run typecheck && npm run test
```

### 测试套件覆盖范围（`test/`）
- `test/agentProfile.test.ts`: Agent 观影品味档案归一化/边界校验与候选匹配/版本排序确定性打分
- `test/parser.test.ts`: 标题正则解析、季度/剧场版/批次边界识别、`langTag` 字幕语言检测、Base32 转 Hex SHA1 校验与容量格式化
- `test/magnet.test.ts`: 磁链提取（任意参数顺序）、Base32 规范化、首次暂存 KV 与专属目录清理
- `test/bangumi.test.ts`: Bangumi 元数据匹配、多候选检索、基于「前传」关系图谱的季度推导与单集播出日期 KV 缓存
- `test/bangumiDiscover.test.ts`: Bangumi 放送日历（`bgm_calendar_v1` 缓存）、多条件发现与番剧详情（`bgm_subj:` 缓存及动画关联）
- `test/mikan.test.ts` & `test/dmhy.test.ts`: 蜜柑计划与动漫花园 RSS XML 解析、超时控制与去重保留多版本
- `test/aggregator.test.ts`: 多源并发聚合搜索 (`auto` / `mikan` / `dmhy`) 与日语原名回退检索
- `test/cluster.test.ts`: 发布版本聚类、`scoreRelease` 偏好打分与粘性字幕组排序算法、选卡与选集卡片渲染
- `test/digest.test.ts`: 上海时区日期/周次工具、缺集诊断与 Bangumi 单集缓存、巡检汇总/日报/周报/手动总结 HTML 渲染与去重
- `test/session.test.ts` & `test/storage.test.ts`: KV 搜索会话、用户配置、`worker_domain` 保护、待处理磁链详情与短 ID 动作会话
- `test/subscription.test.ts` & `test/scheduler.test.ts`: 追更订阅 CRUD、归一化与活动日志/日报状态持久化；4 小时调度 `runScheduled`（日报/周报）、延迟整理闭环、失败防抖与 48h 告警、优先级轮转、集数偏移与子请求预算控制
- `test/path.test.ts` & `test/organize.test.ts`: 115 目录分页列举、`listFilesStrict` 异常保护、路径解析、递归展平、`episodeOffset` 重命名、`scanSeasonEpisodes` 扫描及媒体库安全删除
- `test/telegram.test.ts` & `test/handlers.test.ts`: Telegram HTML 转义与实体错误降级重试、Fail-Closed ACL、`@bot` 指令与多词片名解析、`<= 64` 字节 `callback_data` 强制校验、`/sub` 智能向导、`/subs` 看板与 `/summary`/`/subedit`
- `test/stream.test.ts`: HMAC-SHA256 Token 签名与恒定时间校验、`/ts` 签名与域名白名单防护、`/play` XSS 防护、M3U8 重写与 `crypto115` UTF-8 往返编解码
- `test/mcp.test.ts`: `/mcp` Fail-Closed `MCP_AUTH_TOKEN` 鉴权（503/401/Header-only）、HTTP 方法语义、18 Tools / 4 Resources / 3 Prompts 契约与 `library_delete_anime` 两步 Dry-Run/Confirm 保护

---

## 🗺️ 迭代路线图

- [x] **v1.0**: 动漫花园 (DMHY) 搜索与 115 基础离线自动建目录。
- [x] **v1.1**: 接入蜜柑计划 (Mikan Project) XML RSS 与 Base32 磁链规范化。
- [x] **v1.2**: 引入 Cloudflare Workers Cron Triggers，实现每 12 小时云端全自动追更巡检。
- [x] **v1.3**: Telegram 交互式多版本聚类选卡、打分排序算法与单集选集菜单。
- [x] **v1.4**: 磁力直接发送离线、广告杂鱼自动清洗、专属目录推导与 `/setmagnet` 目录点选。
- [x] **v1.5**: 接入 115 官方 Chrome 原码直链加解密算法，破解防盗链与 HLS 相对切片动态反代。
- [x] **v1.6**: 全面升级自适应多端本地播放器（IINA / nPlayer / PotPlayer / VLC / Infuse / MX Player）Deep Link 调起。
- [x] **v1.7**: 离线任务生命周期闭环（受预算保护的后台短轮询、进度手动刷新、重复任务自动穿透）。
- [x] **v1.8**: 全面解耦微模块架构，强化 Fail-Closed 权限门禁、Webhook/流媒体签名隔离、严格目录整理安全防护与自动化 CI 质量门禁。
