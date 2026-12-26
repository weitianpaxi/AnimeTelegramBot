# 115 Anime Agent 架构决策记录 (ADR)

> 本文档记录项目从「Telegram 人工点选下载机器人」演进为「Cloudflare 托管 Remote MCP Server + Gemini Agent Skill 双层自主追番代理」的关键架构决策、安全边界、接口契约与接入指引。

---

## 一、演进背景与目标

在 v1.x 阶段，**115 Anime Telegram Bot** 已经沉淀了稳定的 Serverless 动漫检索与归档能力：
- 多源聚合检索（Mikan Project XML + DMHY RSS）与日语原名回退；
- Bangumi (bgm.tv) 官方译名、前传图谱季度推导与单集播出日期 KV 缓存；
- 资源多版本聚类打分、115 离线 40 位 Hex SHA1 校验、杂鱼清理、Emby/Infuse/Jellyfin 合规重命名；
- 4 小时 Cron 自动追更调度器、延迟整理闭环、失败防抖告警及日报/周报；
- 本地播放器 Deep Link 与签名 HLS/TS 反代。

但在纯 Telegram 交互模式下，仍存在两个明显瓶颈：
1. **筛番成本高**：用户需要提前知道片名，手动 `/search` 或 `/sub` 逐个点选版本卡片，难以完成“帮我筛一遍本季高分奇幻番并排除不喜欢题材”的开放式策展；
2. **缺乏长期品味记忆与自愈巡检**：系统能记住单部番的字幕组与画质锁，但无法跨番剧沉淀个人观影口味（偏好/雷区题材、最低评分、信任/拉黑字幕组、自动订阅策略），也难以主动联合诊断缺集、48 小时卡死任务与集数偏移。

因此，本次演进目标为：
- 在**不破坏既有 Telegram Bot 能力**的前提下，向 **Gemini Agent / Antigravity / Gemini CLI** 暴露标准化的远程 **MCP 2025-03-26 Streamable HTTP** 服务端点（`POST /mcp`）；
- 配套可复用的 **Agent Skill**（`anime-115-agent`），沉淀筛番策展、品味记忆、自愈审计与安全红线的标准作业程序（SOP）；
- 保持**零新增运行时依赖**、**Fail-Closed 安全门禁** 与 **纯 Agent / Telegram 可选** 双模运行。

---

## 二、总体架构与数据流

```mermaid
flowchart LR
  subgraph Client["Agent 客户端层 (Brain)"]
    AG["Gemini Agent / Antigravity"]
    Skill["anime-115-agent Skill (SOP 与护栏)"]
    AG --> Skill
  end

  subgraph TG["Telegram 入口 (可选并存)"]
    UserTG["Telegram 用户"]
    BotAPI["Telegram Bot API"]
    UserTG --> BotAPI
  end

  subgraph Worker["Cloudflare Worker (Hands 与调度层)"]
    Auth["MCP Fail-Closed 鉴权 (MCP_AUTH_TOKEN + timingSafeEqual)"]
    MCP["POST /mcp (MCP 2025-03-26 Streamable HTTP)"]
    TGHandler["/webhook 与 Slash 指令处理器"]
    Cron["4 小时 Cron 调度器 (0 */4 * * *)"]
    Stream["/play /stream /ts (HMAC STREAM_SECRET)"]
    Domain["领域服务 (Bangumi / Aggregator / Cluster / AgentProfile / Subscription / 115)"]
    Auth --> MCP
    MCP --> Domain
    TGHandler --> Domain
    Cron --> Domain
    Stream --> Domain
  end

  subgraph Storage["状态与持久化"]
    KV["Cloudflare KV (CONFIG_KV)"]
  end

  subgraph External["外部上游服务"]
    BGM["Bangumi API v0 (日历 / 发现 / 详情 / 分集)"]
    RSS["Mikan & DMHY RSS"]
    U115["115 Web API 与离线队列"]
  end

  AG -- "HTTPS + Bearer / X-MCP-Token" --> Auth
  BotAPI -- "HTTPS + TG_WEBHOOK_SECRET" --> TGHandler
  Domain <--> KV
  Domain <--> BGM
  Domain <--> RSS
  Domain <--> U115
```

---

## 三、架构决策记录 (ADRs)

### ADR-01：Remote MCP + Skill 双层架构（复用既有 Worker）

- **背景与备选方案对比**：

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| 仅 Skill（无 MCP） | 无服务端改动 | 缺乏确定性 API、115 Cookie 无法安全隔离，Agent 需直接拼 HTTP/脚本 | 否决 |
| 仅 MCP（无 Skill） | 工具契约清晰 | 模型易跳过品味查询、未验源直接订阅、误用删除或索要 Cookie | 否决 |
| 独立新建 MCP Worker | 物理隔离部署 | 需重复维护两套 KV 绑定、领域服务、115 客户端与 Cron，一致性差 | 否决 |
| **复用既有 Worker + Remote MCP + Skill** | 单一事实源、共享 KV 与 4h Cron、职责清晰（**MCP = 手，Skill = 脑**） | 需严格隔离 `/mcp` 与 `/webhook` 鉴权并控制模块耦合 | **采纳** |

- **决策**：
  - 在现有 Cloudflare Worker 上新增 `/mcp` 远程端点作为 Agent 的**执行手脚（Hands）**，所有确定性计算、鉴权、KV 读写与 115 操作均收敛在服务端；
  - 新增工作区自动发现技能 `.agents/skills/anime-115-agent/SKILL.md` 及可复制分发插件包 `agent/plugin/` 作为 Agent 的**策展大脑（Brain）**；
  - **禁止**在 `.agents/plugins/` 下放置含占位符 URL 的活跃 `mcp_config.json`，避免 Antigravity 自动发现后尝试连接无效地址。

### ADR-02：零依赖原生 TypeScript 实现 MCP 2025-03-26 Streamable HTTP

- **背景**：Cloudflare Workers 对冷启动时延、包体积和 Node.js API 兼容性敏感；官方部分 SDK 依赖重量级传输抽象与长连接状态机。
- **决策**：
  - 采用零新增运行时依赖的原生 TypeScript 实现无状态 JSON-RPC 2.0 **MCP 2025-03-26 Streamable HTTP** 传输层（`src/mcp/protocol.ts`、`src/mcp/registry.ts` 与 `src/mcp/validator.ts`）：
    - `POST /mcp`：处理 JSON-RPC 2.0 请求（支持 `initialize`、`notifications/initialized`、`ping`、`tools/list`、`tools/call`、`resources/list`、`resources/read`、`prompts/list`、`prompts/get`）；
    - `OPTIONS /mcp`：返回 `204`（CORS 预检）；
    - `GET /mcp`：返回 `405`（无状态 Worker 不维持 SSE 长连接流）；
    - `DELETE /mcp`：返回 `204`（无会话状态需要销毁）。
  - **统一前置 Schema 入参校验**：在 `src/mcp/registry.ts` 分发调用任意工具 Handler 之前，先由零依赖原生 JSON Schema 校验器 `src/mcp/validator.ts`（`validateToolArguments`）对参数执行一致性强校验（覆盖类型与联合类型、必填字段、`additionalProperties: false`、枚举值、数值边界与数组元素），不合法入参直接返回 `INVALID_ARGUMENT` 且不触发任何 KV 或 115 副作用；
  - 工具调用响应同时返回人类可读文本 `content` 与强类型结构化载荷 `structuredContent`，兼顾不同 MCP 客户端解析习惯；
  - 零外部 SDK 依赖带来极小打包体积、极快冷启动以及完全确定性的 Vitest 单元测试体验。

### ADR-03：面向 Agent 的领域能力扩展与品味记忆闭环

- **背景**：旧版仅支持基于片名的模糊搜索与单番设置，缺少本季广播表、条件发现、题材/评价详情与跨番剧品味持久化。
- **决策**：
  1. **Bangumi 发现增强**（`src/services/bangumi.ts`，增量扩展不破坏旧接口）：
     - `getAiringCalendar`：拉取每日放送表并缓存于 KV `bgm_calendar_v1`（6h TTL）；
     - `discoverAnime`：按关键词、标签、开播日期区间、评分上下限与排序方式（`score` / `heat` / `rank` / `match`）筛选番剧并推导季度；
     - `getSubjectDetail`：拉取评分排名、标签热度、收藏统计与动画关联（前传/续作），复用初始关联查询避免重复请求，缓存于 KV `bgm_subj:<subjectId>`（24h TTL）。
  2. **跨番剧品味档案**（`src/types/agent.ts`、`src/services/agentProfile.ts`，KV 键 `agent_taste_profile`）：
     - 持久化 `favoriteGenres`、`dislikedGenres`、`minScore`、`preferredQuality`、`preferredLang`、`preferredSubgroups`、`blockedSubgroups`、`autoSubscribePolicy`（`ask_first` / `auto_high_confidence`）、`notes` 与 `updatedAt`；
     - 提供纯函数 `evaluateAnimeCandidate`（输出 `strong_match` / `possible_match` / `mismatch` 与理由）和 `rankClustersForProfile`（结合 `ReleaseClusterService.scoreRelease`、合集/集数加成以及字幕组偏好 `+150` / 拉黑 `-500` 排序），避免依赖大模型幻觉做机械打分；
     - **`blockedSubgroups` 跨推荐与自动追更联动**：全局 `blockedSubgroups` 不仅用于 `anime_search_resources` 的版本推荐排序，也直接作用于 `SubscriptionScheduler`（`selectEpisodesForSubscription`）对**未锁定字幕组**订阅的 4 小时 Cron 及手动自动追更下载；当某条订阅显式配置了单番 `subgroup` 锁定时，显式字幕组锁定优先级高于全局 `blockedSubgroups`。
  3. **共享适配规则与目录命名一致性**（`src/services/libraryRules.ts`、`src/services/u115/fs.ts`）：
     - 将 Telegram 与 MCP 共享的核心适配规则收敛至 `src/services/libraryRules.ts`，统一权威 `subscriptionId` 目标解析与冲突校验、目录条目与订阅精确匹配、扫描后的 `pendingOrganize` 对账、绑定删除计划解析与集数合并，避免多端逻辑分叉；
     - **目录与文件命名解耦**：115 网盘季度目录命名严格遵循 `Season N` 规范（例如 `Season 2`，由 `formatSeasonFolderName` / `buildAnimeSeasonPath` 与 `ensureAnimeDir` 统一生成，不做零填充），而零填充格式（如 `S02E01`）仅保留用于 Emby / Infuse / Jellyfin 媒体文件名。
  4. **订阅备注与标签**：在 `AnimeSubscription` 上增量增加可选字段 `agentNote` 与 `tags`，记录 Agent 推荐/订阅依据。
  5. **Resources 与 Prompts**：以 `application/json` 暴露 4 个只读上下文资源（降低工具往返成本），并提供 3 个参数化 Prompt 模板固化典型策展与巡检指令。

### ADR-04：安全边界与防误操作护栏

- **MCP 独立 Fail-Closed 门禁与入参校验**：
  - 使用独立 Worker Secret `MCP_AUTH_TOKEN` 保护 `/mcp`，**与 `TG_BOT_TOKEN` 完全隔离**；
  - 若 `MCP_AUTH_TOKEN` 未配置、为空字符串或仍为占位符 `YOUR_MCP_AUTH_TOKEN`，`/mcp` 一律返回 `503`（Fail-Closed，拒绝服务）；
  - 仅接受请求头鉴权：`Authorization: Bearer <token>` 或 `X-MCP-Token: <token>`，**严格禁止通过 URL Query String 传递 Token**（防止日志与代理泄漏）；
  - 校验统一采用恒定时间比对 `timingSafeEqual`，缺失或不匹配一律返回 `401`；
  - 所有工具调用在进入处理器前均经过 `src/mcp/validator.ts` 与 `src/mcp/registry.ts` 的零依赖 JSON Schema 强校验，拒绝畸形参数产生副作用。
- **凭证零泄漏与鉴权错误显式透传**：
  - `profile_get`、`anime://profile` 与 `drive_status_and_auth` 均经过脱敏处理，**永不返回** 115 Cookie、Webhook Secret、`TG_BOT_TOKEN`、`MCP_AUTH_TOKEN` 或 `STREAM_SECRET`；
  - Skill 与插件规则严禁 Agent 向用户索取原始 115 Cookie，登录/续期统一走 `drive_status_and_auth` 二维码扫码流；
  - `subscription_check` 在 115 未登录或凭证失效时显式返回 `115_NOT_AUTHENTICATED` / `115_AUTH_EXPIRED`，防止将鉴权失败误判为空巡检。
- **高危操作两步绑定计划与物理边界**：
  - **`library_delete_anime` 绑定 KV 预览计划与漂移防护**：强制执行两步操作：默认 `confirm: false` 仅做 Dry-Run 预览，解析并持久化绑定 KV 预览计划（返回 `planId` 以及精确的 `targetFolderCid`、`matchedTaskHashes` 与 `matchedSubscriptionIds`）；当请求指定季数找不到对应季目录或目标范围存在歧义时返回 `AMBIGUOUS_TARGET` / 无目录结果，**严禁静默回退到父级系列目录**；用户显式确认后需携带 `planId` 与 `confirm: true` 执行，执行前重新校验实时状态，若目录、离线任务或关联订阅相对预览发生变更则拒绝执行并返回 `PLAN_CHANGED` 要求重新预览；
  - **`download_episodes` 单任务安全清理边界**：单文件离线任务完成时，仅当任务拥有经校验的独立专属子目录（且该目录既不同于保存目标目录 `targetCid` 也非网盘根目录 `"0"`）时才执行递归杂鱼清理；直接落于共享目标目录或季度目录的单文件任务一律跳过递归清理，保护共享季度目录中的 `.nfo`、海报/剧照等元数据文件；
  - `library_organize` 严禁对 115 根目录 CID `"0"` 执行整理；`mkdir` 失败必须抛错；递归展平与清理前必须通过 `listFilesStrict` 防止接口抖动误删；
  - 所有磁链下发前必须经过 `cleanMagnet` 规范化为 40 位 Hex SHA1，离线提交遵循 `url[0]=...&url[1]=...` 索引数组格式。

### ADR-05：双模并存与 Telegram 可选化演进

- **决策**：
  - **完整保留 Telegram Bot 全部指令、回调卡片与权限门禁**，用户可同时通过 Telegram 和 Gemini Agent 操作同一份 `CONFIG_KV` 订阅与配置状态；
  - **纯 Agent 模式（Telegram 可选）**：在 `src/services/scheduler.ts` 中对所有 Telegram 消息发送路径增加 `env.TG_BOT_TOKEN` 与 `targetChatId` 守卫。当 `TG_BOT_TOKEN` 留空时，4 小时 Cron 巡检、延迟整理、完结归档与活动日志照常运行，静默跳过 Telegram 推送而不报错；
  - 在纯 Agent 模式下，推荐显式配置 `STREAM_SECRET` 用于 HMAC-SHA256 签名 `/play`、`/stream` 与 `/ts` 链接，避免因未配置 `TG_BOT_TOKEN` 导致流媒体签名缺少密钥。

---

## 四、MCP 接口契约全景矩阵

### 1. Endpoint 与认证
- **URL**：`POST https://<YOUR_WORKER_DOMAIN>/mcp`
- **协议**：MCP `2025-03-26` Streamable HTTP（无状态 JSON-RPC 2.0）
- **HTTP 方法**：`POST`（业务调用）、`OPTIONS`（`204`）、`GET`（`405`）、`DELETE`（`204`）
- **请求头**：`Authorization: Bearer <YOUR_MCP_AUTH_TOKEN>` 或 `X-MCP-Token: <YOUR_MCP_AUTH_TOKEN>`
- **错误码**：`503`（`MCP_AUTH_TOKEN` 未配置/占位符）、`401`（缺失/无效凭证）

### 2. MCP Tools（共 18 个）

| 分组 | 工具名 | 属性标注 | 核心职责 |
|---|---|---|---|
| Discovery (4) | `anime_get_calendar` | `readOnly` | 获取 Bangumi 当季每日放送表（带 `bgm_calendar_v1` 缓存） |
| Discovery (4) | `anime_discover` | `readOnly` | 按关键词、标签、开播日期、评分区间、排序条件发现新番 |
| Discovery (4) | `anime_get_details` | `readOnly` | 获取单部番剧评分、排名、标签、收藏统计、前传/续作与推导季度（带 `bgm_subj:` 缓存） |
| Discovery (4) | `anime_search_resources` | `readOnly` | 多源聚合检索 Mikan/DMHY 资源，返回聚类与品味排序结果 |
| Taste Profile (2) | `profile_get` | `readOnly` | 读取跨番剧观影品味档案（严格脱敏，不含 Cookie 或密钥） |
| Taste Profile (2) | `profile_update` | `idempotent` | 更新喜好/雷区题材、最低评分、画质/语言、偏好/拉黑字幕组（`blockedSubgroups` 同时作用于推荐排序与未锁定订阅自动下载）与自动订阅策略 |
| Subscriptions (6) | `subscription_list` | `readOnly` | 查询追更订阅列表（支持状态筛选） |
| Subscriptions (6) | `subscription_upsert` | mutating | 新增或更新追更订阅（支持绑定 Bangumi 元数据、字幕组偏好与 `agentNote`/`tags`） |
| Subscriptions (6) | `subscription_update` | `idempotent` | 修改既有订阅的偏好、偏移量 `episodeOffset`、`startEpisode` 或状态（暂停/恢复/完结） |
| Subscriptions (6) | `subscription_remove` | `destructive` | 移除指定追更订阅 |
| Subscriptions (6) | `subscription_check` | mutating | 手动触发全量或单条订阅巡检与延迟整理闭环（115 未登录/凭证过期时显式返回 `115_NOT_AUTHENTICATED` / `115_AUTH_EXPIRED`） |
| Subscriptions (6) | `subscription_summary` | `readOnly` | 获取追更总览、缺集诊断与近期活动事件摘要 |
| Drive / Offline / Auth (6) | `download_episodes` | mutating | 将指定番剧集数/磁链规范化（40 位 Hex SHA1）后推送到 115 离线下载（单文件完成时仅在已验证独立专属子目录内清理杂鱼，保护共享季度目录 `.nfo`/图片等文件） |
| Drive / Offline / Auth (6) | `offline_tasks_status` | `readOnly` | 查询 115 活跃离线任务进度与失败/超时（`>48h`）状态 |
| Drive / Offline / Auth (6) | `library_organize` | mutating | 整理指定番剧季度目录（展平、清理杂鱼、Emby 规范重命名，禁止 CID `"0"`） |
| Drive / Offline / Auth (6) | `library_delete_anime` | `destructive` | 删除番剧目录、关联离线任务与订阅（**强制两步绑定计划**：`confirm: false` 返回带 `planId` 与精确目标的 Dry-Run 预览；`confirm: true` 携带 `planId` 复核无漂移后执行，状态漂移返回 `PLAN_CHANGED`，范围歧义返回 `AMBIGUOUS_TARGET` 且不回退父目录） |
| Drive / Offline / Auth (6) | `drive_status_and_auth` | mutating/status | 检查 115 登录状态并在需要时发起/轮询二维码扫码绑定（绝不索取明文 Cookie） |
| Drive / Offline / Auth (6) | `drive_folders` | `readOnly`/browse | 浏览或定位 115 网盘目录树与目标 CID/路径 |

### 3. MCP Resources（共 4 个，`application/json`）

| Resource URI | 说明 |
|---|---|
| `anime://status` | 115 登录状态、动漫/磁力目录配置、检索源策略与活跃追更统计 |
| `anime://profile` | 当前观影品味档案 JSON（严格脱敏，不包含任何凭证） |
| `anime://subscriptions` | 全量订阅快照（活跃、暂停、已完结及待整理队列） |
| `anime://digest/weekly` | 近 7 天追更周报、动态事件与缺集诊断快照 |

### 4. MCP Prompts（共 3 个）

| Prompt 名称 | 参数 | 适用场景 |
|---|---|---|
| `curate_season_anime` | 可选：`mood`, `weekday`, `min_score` | 按当前品味档案与心情/星期筛选本季新番并输出推荐清单 |
| `weekly_tracking_review` | 可选：`days` | 复盘近期追更进度、缺集告警与卡死任务并给出修复动作 |
| `pick_best_release` | 必填：`anime_name` | 针对单部作品检索多源版本并推荐最优字幕组/画质/语言组合 |

---

## 五、部署与 Gemini Agent / Antigravity 接入指南

### 1. 配置 Worker Secrets

```bash
# 必填（启用 /mcp 时）：独立的 MCP 访问令牌（可使用高强度随机字符串生成）
npx wrangler secret put MCP_AUTH_TOKEN

# 推荐（纯 Agent 模式强烈建议配置）：用于 /play、/stream、/ts 的 HMAC-SHA256 签名
npx wrangler secret put STREAM_SECRET

# 可选（若同时启用 Telegram Bot，则配置；纯 Agent 模式可留空）
npx wrangler secret put TG_BOT_TOKEN
npx wrangler secret put TG_WEBHOOK_SECRET
```

> 请勿将任何真实 Secret、115 Cookie、KV ID、个人域名或个人 Telegram ID 提交到 Git 仓库。

### 2. 配置 MCP 客户端

复制项目提供的占位符模板 [`agent/mcp_config.example.json`](../agent/mcp_config.example.json)：
- **Antigravity**：合并到 `~/.gemini/config/mcp_config.json`；
- **Gemini CLI**：参考相同 `mcpServers` 结构合并到对应配置文件；
- 将 `<YOUR_WORKER_DOMAIN>` 替换为你的 Worker 自定义域名（或 `*.workers.dev` 域名），将 `<YOUR_MCP_AUTH_TOKEN>` 替换为与 `MCP_AUTH_TOKEN` Secret 一致的令牌：

```json
{
  "mcpServers": {
    "anime-115-agent": {
      "url": "https://<YOUR_WORKER_DOMAIN>/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_MCP_AUTH_TOKEN>"
      }
    }
  }
}
```

### 3. 安装 Skill 与插件包

- **当前仓库自动发现 Skill**：已内置于 [`.agents/skills/anime-115-agent/SKILL.md`](../.agents/skills/anime-115-agent/SKILL.md)，在仓库内打开 Antigravity / Gemini Agent 即可自动识别；
- **独立可复制插件包**：位于 `agent/plugin/`（包含 `plugin.json`、`mcp_config.example.json`、`rules/AGENTS.md` 与 `skills/anime-115-agent/SKILL.md`）。如需全局安装，请复制该目录至你的客户端插件目录，并将其中 `mcp_config.example.json` 重命名为 `mcp_config.json` 且填入真实域名与 Token；
- **注意**：切勿将带占位符 URL 的活跃 `mcp_config.json` 放入 `.agents/plugins/`，否则客户端会自动尝试连接无效占位符地址。
