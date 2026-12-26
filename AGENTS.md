# 🤖 AGENTS.md — 115 Anime Telegram Bot AI 代理操作守则与架构规范

本文档是专供 **AI Agents**（如 Antigravity / Claude / Copilot 等）在阅读、维护、重构或拓展本项目代码时**必须严格遵守的操作准则、架构蓝图与开发规范**。

---

## ⚡ AI 核心操作准则与绝对红线 (Mandatory Rules)

1. **测试先行，零报错交付**：
   - 任何代码改动、重构或新增功能后，必须在终端执行并通过：
     ```bash
     npm run typecheck && npm run test
     ```
   - 若在共享主仓库 `node_modules` 的 Git Worktree 中运行检查，可直接调用主仓库中的 `tsc` 与 `vitest` 并设置 `NODE_PATH`（确保同样达到 TypeScript 0 错误且全量测试 100% 通过）。
   - 只有在 TypeScript 类型检查 0 错误、Vitest 全量测试用例 100% 通过的前提下，方可进行 `git commit` 与 `git push`。

2. **自动化 CI/CD 交付规范**：
   - 本项目配置了 GitHub Actions 持续集成与部署流程（`.github/workflows/deploy.yml`）；
   - `test` 作业在 `push`（`main`）、`pull_request`（`main`）及 `workflow_dispatch` 时运行 `npm run typecheck && npm run test`；
   - `deploy` 作业依赖 `needs: test` 且仅在 `github.event_name != 'pull_request'` 时触发部署至 Cloudflare Workers。无需向用户索取权限手动执行 `wrangler deploy`；
   - CI 生成 `wrangler.toml` 时强制校验 `vars.TG_ADMIN_ID` 或 `secrets.TG_ADMIN_ID`（严禁硬编码个人 ID 回退，也严禁在日志中打印 Token 或 ID）。

3. **配置、权限与敏感信息隔离**：
   - 本地 `wrangler.toml` 包含实际敏感 ID，已由 `.gitignore` 排除；版本库中仅允许提交与维护 `wrangler.example.toml` 模板（保留 `<YOUR_KV_NAMESPACE_ID>` 与 `YOUR_TELEGRAM_USER_ID` 占位符）。
   - **Fail-Closed 管理员门禁**：`TG_ADMIN_ID` 为必填项；若未设置、为空或仍为 `"YOUR_TELEGRAM_USER_ID"`，必须拒绝一切消息与内联按钮回调。
   - **Webhook、MCP 与流媒体密钥**：
     - 配置 `TG_WEBHOOK_SECRET` 后，入口 `POST` 请求必须校验 `X-Telegram-Bot-Api-Secret-Token` 请求头（恒定时间比对，不匹配返回 `401`）；
     - `/setwebhook` 与 `/webhookinfo` HTTP 管理端点受 `TG_BOT_TOKEN` 保护，支持 `X-Admin-Secret`、`Authorization: Bearer` 或 `?secret=`（恒定时间比对），其中 `/setwebhook` 默认绑定目标为 `https://<host>/webhook`（除非显式传入 `?url=`）；
     - **Remote MCP 端点 (`POST /mcp`) 独立 Fail-Closed 门禁**：受 Worker Secret `MCP_AUTH_TOKEN` 保护（与 `TG_BOT_TOKEN` 严格隔离）；未设置、为空或仍为 `"YOUR_MCP_AUTH_TOKEN"` 时必须返回 `503`；缺失或无效令牌返回 `401`；仅接受请求头 `Authorization: Bearer <token>` 或 `X-MCP-Token`（严禁 URL 查询参数传参）并使用恒定时间 `timingSafeEqual` 比对；
     - `/play`、`/stream`、`/ts` 使用 `STREAM_SECRET || TG_BOT_TOKEN` 进行 HMAC-SHA256 签名与校验（纯 Agent 模式下 `TG_BOT_TOKEN` 可留空，推荐显式配置 `STREAM_SECRET`）；
     - **高危 MCP 工具保护与入参校验**：所有 MCP 工具在 `src/mcp/registry.ts` 分发前均须通过 `src/mcp/validator.ts` 的零依赖 JSON Schema 前置参数校验；`library_delete_anime` 必须执行绑定预览计划的两步 Dry-Run/Confirm（`confirm: false` 持久化并生成绑定 `planId` 与精确目标的预览，经确认后携带 `planId` 与 `confirm: true` 执行；实时状态漂移返回 `PLAN_CHANGED` 拒绝执行，范围歧义返回 `AMBIGUOUS_TARGET` 且禁止静默回退父目录）；`profile_get` 与 `anime://profile` 严禁泄露 115 Cookie 或任何密钥。
   - **115 Cookie 存储说明**：115 Cookie 保存于 Cloudflare Workers KV，依赖 Cloudflare KV 静态加密保护；请勿误述为自定义 AES 存储。
   - 严禁将 Telegram Token、MCP Auth Token、115 Cookie、KV 命名空间 ID、个人域名或个人账号 ID 硬编码提交到版本控制中。

4. **Telegram 回调数据长度限制 (`callback_data` <= 64 bytes) 与 HTML 安全**：
   - Telegram 对内联键盘按钮的 `callback_data` 限制为最大 **64 字节**（UTF-8）；
   - **绝对禁止**在 `callback_data` 中直接传递长作品名、磁链或 JSON 序列化字符串；
   - **必须**使用 `SearchSessionService`（10 分钟 TTL，`sel_cls:s_abc123:c0` 等）或 `StorageService.saveActionSession` / `getActionSession`（24 小时 TTL，`<= 16` 字符短 ID，如 `sub_q:<id>`、`ask_del:<id>`、`cfm_del:<id>`、`del_t:<id>`）将完整载荷暂存至 Cloudflare KV；
   - 向 Telegram 发送包含动态片名、字幕组、文件名或错误信息的消息时，统一使用 `escapeHtml`（`src/services/telegram.ts`）并采用 HTML 模式（`TelegramService` 亦具备 HTTP 400 实体解析失败自动降级纯文本重试机制）。

5. **115 离线与 Web API 核心约束**：
   - **40 位 Hex SHA1 强校验**：115 离线接口拒绝 32 字符的 Base32 磁力链接哈希，必须调用 `cleanMagnet`（内部通过 `base32ToHex` 规范化并校验 `/^[a-f0-9]{40}$/i`）；提取原始 `dn` 显示名应在调用 `cleanMagnet` 之前通过 `extractMagnetDn` 完成；
   - **离线 API 数组参数格式**：`POST https://115.com/web/lixian/?ct=lixian&ac=add_task_urls`，提交参数必须为索引数组键名格式（`url[0]=...&url[1]=...`），不可使用单一字段；
   - **目录与整理安全边界**：禁止对 CID `"0"`（网盘根目录）执行 `organizeSeasonDir`；`mkdir` 失败必须抛出异常而非返回父级 CID；递归展平与清理前必须使用 `listFilesStrict` 确保接口失败不会误判为空目录；
   - **刮削命名规范**：115 季度目录严格遵循 `Season N` 规范（如 `Season 2`），媒体文件重命名严格对齐 Emby / Infuse / Jellyfin 零填充规范（`[官方译名] S[Season]E[Episode].mkv`），使用 `sanitizeDriveName` 清洗非法路径字符，并在多字幕文件冲突时保留语言标识或追加消歧后缀。

---

## 📌 项目概述与架构蓝图 (Project Overview)

**115 Anime Telegram Bot** 是一个基于 **Cloudflare Workers (Serverless)** 架构构建的 Telegram 智能动漫下载、追更与归档机器人。

### 技术栈
- **Runtime**：Cloudflare Workers (V8 Serverless)
- **语言**：TypeScript (ES2022, 严格模式)
- **存储**：Cloudflare Workers KV
- **测试框架**：Vitest
- **CI/CD**：GitHub Actions + Wrangler CLI
- **集成服务**：115 Web API, Telegram Bot API, Bangumi API v0, Mikan Project RSS, 动漫花园 (DMHY) RSS

---

## 📁 代码目录与模块分工 (Codebase Architecture)

```text
src/
├── config/
│   └── constants.ts        # 全局常量、API 端点、默认 UA 与 KV 键名定义
├── handlers/
│   ├── callback.ts         # Telegram 内联按钮总路由器 (含 Fail-Closed ACL)
│   ├── card.ts             # 交互式多版本聚类卡片与选集面板 UI 渲染器
│   ├── magnetShared.ts     # 磁力离线响应格式化、播放直链构建与状态卡片共享辅助模块
│   ├── message.ts          # Telegram 文本消息与 Slash 指令总分发器 (含 @bot 剥离、多词片名与 ACL)
│   ├── stream.ts           # 本地播放器拉起落地页 (自适应 UA/XSS 防护) 与签名 M3U8/TS 反向代理
│   ├── callbacks/          # 专注回调子模块 (按业务领域拆分)
│   │   ├── browser.ts      # 目录树浏览、点选与快速创建「磁力下载」目录
│   │   ├── cluster.ts      # 多版本选卡、选集菜单、单集下载与订阅回跳（透传画质/语言/Bangumi 元数据与已推送集数）
│   │   ├── login.ts        # 115 扫码状态轮询与凭证绑定 (保留已有 UserConfig 字段)
│   │   ├── magnet.ts       # 磁力离线进度实时刷新与任务撤销
│   │   ├── organize.ts     # 媒体库整理与番剧删除确认操作
│   │   ├── settings.ts     # 数据源偏好切换
│   │   └── subscription.ts # 追更分页看板与状态筛选、详情页、偏好编辑、单条巡检/整理/同步、智能选番向导与快速订阅
│   └── messages/           # 专注指令子模块 (按业务领域拆分)
│       ├── anime.ts        # /search, /dl 动漫检索与下载
│       ├── magnet.ts       # 磁力直接发送处理、受预算限制短轮询、/setmagnet, /checkmag
│       ├── organize.ts     # /organize, /delete, /setpath 媒体库管理
│       ├── subscription.ts # /sub (智能向导), /subedit, /unsub, /subs, /summary, /checksub 追更订阅管理
│       └── system.ts       # /start, /help, /login, /status (含追番总结入口), /setdomain, /source
├── services/
│   ├── agentProfile.ts     # Agent 观影品味档案 KV 服务 (agent_taste_profile)、候选匹配 (evaluateAnimeCandidate) 与版本排序 (rankClustersForProfile)
│   ├── aggregator.ts       # 智能多源聚合搜索服务 (Mikan + DMHY 并发聚合与日语原名检索)
│   ├── bangumi.ts          # Bangumi (bgm.tv) 元数据、放送日历 (getAiringCalendar)、多条件发现 (discoverAnime)、详情 (getSubjectDetail)、多候选检索 (searchAnimeCandidates)、前传图谱季度推导与单集播出日期 KV 缓存 (getEpisodes)
│   ├── cluster.ts          # 资源多版本智能聚类与评分引擎 (画质/语言标签/字幕组锁定与粘性 lastSubgroup)
│   ├── dmhy.ts             # 动漫花园 (DMHY) RSS 解析器与去重
│   ├── libraryRules.ts     # 跨适配层共享规则 (Season N 路径构建、权威 subscriptionId 目标解析、目录条目对齐、待整理对账与绑定删除计划解析/漂移校验)
│   ├── scheduler.ts        # 4 小时 Cron 定时追更调度器 (0 */4 * * *，北京时间 00/04/08/12/16/20 点；runScheduled 于 20:00 发日报、周日 20:00 发完整周报；含延迟整理闭环、未锁定订阅 blockedSubgroups 过滤、失败防抖告警、集数偏移与 Telegram 可选守卫)
│   ├── searchSession.ts    # 临时搜索会话 KV 服务 (规避 64 字节 callback_data 限制)
│   ├── storage.ts          # 用户配置 (115 Cookie 依赖 KV 静态加密保护)、登录会话、待处理磁链与短 ID 动作会话服务 (含选番向导与紧凑按钮会话)
│   ├── subscription.ts     # 新番追更订阅数据服务 (CRUD、历史字段归一化、季度消歧、状态机、活动事件日志与日报/周报状态持久化)
│   ├── subscriptionDigest.ts # 追更缺集诊断、上海时区日期/周次工具与巡检汇总/日报/周报/手动总结 HTML 渲染器
│   ├── telegram.ts         # Telegram Bot API 交互封装 (含 escapeHtml 与实体解析失败降级重试)
│   ├── u115.ts             # 115 网盘门面客户端 (Facade，对外保持向后兼容，暴露 scanSeasonEpisodes)
│   ├── u115/               # 115 核心功能模块化拆分
│   │   ├── auth.ts         # 扫码登录全流程与用户信息接口
│   │   ├── fs.ts           # 目录树创建 (Season N 命名)、分页列举、严格列举 (listFilesStrict) 与路径解析
│   │   ├── offline.ts      # 离线任务提交、分页查询、删除与视频文件精确定位
│   │   ├── organize.ts     # 媒体库规范重命名 (支持 episodeOffset)、递归展平、广告杂鱼清理、进度扫描 (scanSeasonEpisodes) 与番剧彻底清理
│   │   └── stream.ts       # 原画直链 (Chrome downurl) 与 HLS M3U8 解析
│   └── providers/
│       └── mikan.ts        # 蜜柑计划 (Mikan) 结构化 XML RSS 解析器与 Base32 磁链转换
├── mcp/                    # 零依赖原生 TypeScript MCP 2025-03-26 Streamable HTTP 服务端 (/mcp)
│   ├── protocol.ts         # 无状态 JSON-RPC 2.0 协议编解码、MCP_AUTH_TOKEN Header 鉴权 (timingSafeEqual) 与 CORS 响应
│   ├── registry.ts         # Tools (18) / Resources (4) / Prompts (3) 统一注册、Schema 前置校验与调用分发
│   ├── validator.ts        # 零依赖 JSON Schema 工具入参前置校验器 (在 registry.ts 分发前拦截非法参数)
│   ├── resources.ts        # 只读 application/json 资源 (anime://status, profile, subscriptions, digest/weekly)
│   ├── prompts.ts          # 策展与巡检 Prompt 模板 (curate_season_anime, weekly_tracking_review, pick_best_release)
│   └── tools/
│       ├── discovery.ts    # anime_get_calendar, anime_discover, anime_get_details, anime_search_resources
│       ├── profile.ts      # profile_get, profile_update
│       ├── subscriptions.ts # subscription_list, subscription_upsert, subscription_update, subscription_remove, subscription_check, subscription_summary
│       └── drive.ts        # download_episodes, offline_tasks_status, library_organize, library_delete_anime, drive_status_and_auth, drive_folders
├── types/
│   ├── 115.ts              # 115 API 请求与响应类型
│   ├── agent.ts            # AgentTasteProfile、Bangumi 发现/详情/日历与 MCP JSON-RPC 契约类型
│   ├── anime.ts            # 动漫资源、发布项、字幕语言标签与 Bangumi 候选/单集类型
│   ├── cluster.ts          # 聚类卡片与搜索会话类型定义
│   ├── index.ts            # 全局类型汇总结构与 Worker 环境接口 (Env，含 MCP_AUTH_TOKEN?)
│   ├── subscription.ts     # 追更订阅模型 (含可选 agentNote/tags)、偏好、待整理队列、活动事件日志与日报/周报状态类型
│   └── telegram.ts         # Telegram Update, Message, CallbackQuery 类型
├── utils/
│   ├── crypto115.ts        # 115 API 加密与解密工具 (UTF-8 安全编解码)
│   ├── parser.ts           # 标题正则解析器、langTag 字幕语言检测 (CHS_JP/CHS_CHT/CHS/CHT)、画质/版本规范化、Base32 转 Hex 转换器、发布项去重与容量格式化
│   └── security.ts         # HMAC-SHA256 安全签名、TS Token 与恒定时间校验 (timingSafeEqual)
└── index.ts                # Cloudflare Worker 纯净主入口 (HTTP 路由、/mcp 鉴权分发、管理鉴权、Webhook Secret 与 4 小时 scheduled Cron 调度 runScheduled)

.agents/skills/anime-115-agent/SKILL.md  # 工作区自动发现的 Agent Skill (SOP)
agent/                                   # MCP 客户端配置模板 (mcp_config.example.json) 与可复制插件包 (plugin/)
docs/AGENT_ARCHITECTURE_DECISIONS.md     # Remote MCP + Skill 架构演进 ADR 文档
```

---

## 🤖 指令与端点映射表 (Commands & Endpoints Matrix)

| 指令 / 端点 | 处理入口 | 功能说明 |
|---|---|---|
| `magnet:?...` | `handleDirectMagnetDownload` (`messages/magnet.ts`) | 直接粘贴单/多条磁力链接（支持任意参数顺序），一键推送到 115 磁力专属保存目录 |
| `/setmagnet [路径]` | `handleSetMagnetCommand` (`messages/magnet.ts`) | 交互式按钮浏览目录或输入路径设置磁力直下专属保存目录 |
| `/checkmag` 或 `/tasks` | `handleCheckMagCommand` (`messages/magnet.ts`) | 检查活跃 115 离线下载任务进度，并为已完成视频生成播放按钮 |
| `/search <作品名>` | `handleSearchCommand` (`messages/anime.ts`) | 搜索动漫，聚类出所有字幕组/画质版本并弹出交互卡片 |
| `/dl <作品名> [字幕组]` | `handleDownloadCommand` (`messages/anime.ts`) | 若指定字幕组直接推送；若未指定且多版本则弹出选卡 |
| `/sub <作品名> [字幕组]` | `handleSubCommand` (`messages/subscription.ts`) | 智能选番向导（多候选切换、选版本与 115 目录/已推送双源进度同步），加入 4 小时云端自动增量追更队列（无参数时提示用法） |
| `/subedit <作品名> key=value ...` | `handleSubEditCommand` (`messages/subscription.ts`) | 修改订阅偏好（`group`/`quality`/`lang`/`offset`/`start`，支持 `group=auto` 解锁与 `season=N` 消歧，支持引号或 `|` 分隔多词片名） |
| `/unsub <作品名>` | `handleUnsubCommand` (`messages/subscription.ts`) | 取消指定番剧的自动追更订阅 |
| `/subs` 或 `/sublist` | `handleSubsCommand` (`messages/subscription.ts`) | 分页追更看板（状态筛选、详情页、偏好编辑器、单条巡检/整理/同步、暂停/恢复/取消） |
| `/summary`（别名 `/subsummary`、`/report`） | `handleSummaryCommand` (`messages/subscription.ts`) | 查看追更总览、缺集诊断与近 7 天动态总结 |
| `/checksub` 或 `/check` | `handleCheckSubCommand` (`messages/subscription.ts`) | 立即手动触发一次全量追更巡检并合并输出汇总，不等待定时 Cron |
| `/organize <作品名> [季度]` | `handleOrganizeCommand` (`messages/organize.ts`) | 手动整理指定番剧：递归展平子目录、删空目录与杂鱼文件并规范重命名 |
| `/delete <作品名>` | `handleDeleteCommand` (`messages/organize.ts`) | 将该番剧文件夹移至 115 回收站，清理关联离线任务并移除对应订阅 |
| `/setpath [路径]` | `handleSetPathCommand` (`messages/organize.ts`) | 交互式按钮浏览目录或输入路径设置动漫番剧保存根目录 |
| `/source [auto\|mikan\|dmhy]` | `handleSourceCommand` (`messages/system.ts`) | 设置检索源策略（智能聚合 / 仅蜜柑 / 仅花园） |
| `/setdomain [域名]` | `handleSetDomainCommand` (`messages/system.ts`) | 设置或重置用于生成播放直链的自定义域名 |
| `/setwebhook [url]` | `message.ts` / `index.ts` | Bot 内指令或受 `TG_BOT_TOKEN` 保护的 HTTP `/setwebhook` 端点，默认绑定 `https://<host>/webhook` 并附带 `TG_WEBHOOK_SECRET` |
| `/webhookinfo` | `message.ts` / `index.ts` | 查询当前 Telegram Webhook 状态、最近报错与待处理数 |
| `/status` | `handleStatusCommand` (`messages/system.ts`) | 查看 115 账号状态、动漫与磁力保存目录、活跃域名、数据源及活跃追更数（附带 `📊 追番总结` 快捷按钮） |
| `/login` | `handleLoginCommand` (`messages/system.ts`) | 获取 115 登录二维码图片，手机扫码并在 App 确认后一键绑定（保留现有配置） |
| `/help` 或 `/start` | `sendHelpMessage` (`messages/system.ts`) | 查看帮助说明与可用指令列表 |
| `POST /mcp` | `src/mcp/protocol.ts` (`index.ts`) | 远程 MCP `2025-03-26` Streamable HTTP 端点（无状态 JSON-RPC 2.0，`MCP_AUTH_TOKEN` Fail-Closed Header 鉴权，`OPTIONS` -> 204、`GET` -> 405、`DELETE` -> 204；暴露 18 Tools、4 Resources、3 Prompts） |
| `GET /play`, `/stream`, `/ts` | `handlers/stream.ts` | 播放器 Deep Link 落地页、原画/代理流分发与签名防盗链 HLS 切片代理 |

---

## 🧪 自动化测试套件 (Testing Guide)

本项目测试套件位于 `test/` 目录，由 **Vitest** 驱动，全部设计为隔离的纯函数或 Mock KV 测试，通过 `npm run typecheck && npm run test` 执行全量验证：

- `test/agentProfile.test.ts`: Agent 观影品味档案默认值归一化、更新去重/边界校验、`evaluateAnimeCandidate` 与 `rankClustersForProfile` 确定性打分。
- `test/aggregator.test.ts`: 多源并发聚合搜索 (`auto` / `mikan` / `dmhy`) 与日语原名补充检索。
- `test/bangumi.test.ts`: Bangumi 元数据解析、多候选检索、启发式与「前传」关联图谱季度推导、单集播出日期 KV 缓存与已播出集数计算。
- `test/bangumiDiscover.test.ts`: Bangumi 放送日历（`bgm_calendar_v1` 缓存）、多条件发现筛选与番剧详情（`bgm_subj:` 缓存及动画关联解析）。
- `test/cluster.test.ts`: 发布版本聚类、`scoreRelease` 偏好打分与粘性字幕组排序算法、选卡/选集卡片渲染。
- `test/digest.test.ts`: 上海时区日期/周次工具、缺集诊断与 Bangumi 单集缓存、巡检汇总/日报/周报/手动总结 HTML 渲染与去重。
- `test/dmhy.test.ts` & `test/mikan.test.ts`: 动漫花园与蜜柑计划 RSS XML 解析、超时参数及全量多版本去重保留。
- `test/handlers.test.ts`: Fail-Closed ACL、`@bot` 指令与多词片名解析、`<= 64` 字节回调与 KV 动作会话压缩、`/sub` 智能向导、`/subs` 看板筛选/详情/编辑/单条操作、`/summary`、`/subedit`、磁链 `dn` 提取及 HTML 实体安全。
- `test/libraryRules.test.ts`: 跨适配层共享规则（`Season N` 路径生成、权威 `subscriptionId` 目标解析与冲突拦截、目录条目订阅匹配、扫描后 `pendingOrganize` 对账及绑定删除计划解析/漂移校验）。
- `test/magnet.test.ts`: 磁链正则提取（任意参数顺序）、Base32 转 Hex SHA1、首次暂存 KV 与专属目录清理。
- `test/mcp.test.ts`: `/mcp` Fail-Closed `MCP_AUTH_TOKEN` 鉴权（503/401/Header-only）、HTTP 方法语义（`OPTIONS`/`GET`/`DELETE`/`POST`）、`src/mcp/validator.ts` 入参 Schema 前置校验、18 Tools / 4 Resources / 3 Prompts 契约与 `library_delete_anime` 绑定预览计划（`planId` / `PLAN_CHANGED` / `AMBIGUOUS_TARGET`）保护。
- `test/organize.test.ts`: `organizeSeasonDir` 根目录防护与 `episodeOffset` 偏移映射、`scanSeasonEpisodes` 进度扫描、递归展平、`listFilesStrict` 异常中断、多字幕防覆盖及 `deleteAnimeAndTasks` 安全匹配。
- `test/parser.test.ts`: 标题正则解析、季度/集数/批次边界提取、`langTag` 语言标签检测、Base32 转 Hex SHA1 校验、容量格式化与发布项去重。
- `test/path.test.ts`: 115 路径多层级拆解、分页列举、`mkdir` 异常抛出与 `sanitizeDriveName`。
- `test/scheduler.test.ts`: 4 小时调度与 `runScheduled`（20:00 日报/周日周报）、`selectEpisodesForSubscription`、延迟整理闭环与自动完结、失败防抖与 48h 超时告警、优先级轮转、单条巡检与子请求预算控制。
- `test/session.test.ts`: 搜索会话在 KV 中的存取、随机短 ID 生成与异常兜底。
- `test/storage.test.ts`: 用户配置、`worker_domain` 保护、详细待处理磁链及短 ID 动作会话 KV 存储。
- `test/stream.test.ts`: Webhook / Admin 鉴权、HMAC Stream/TS Token 恒定时间校验、`/ts` 防盗链、`/play` XSS 防护与 `crypto115` UTF-8 编解码。
- `test/subscription.test.ts`: 追更订阅的增删改查、历史字段归一化、季度消歧、进度保留、暂停/恢复状态机、活动事件日志与日报/周报状态持久化。
- `test/telegram.test.ts`: `escapeHtml` 转义与 HTTP 400 实体解析失败自动降级纯文本重试。
