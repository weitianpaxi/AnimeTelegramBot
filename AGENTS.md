# 🤖 AGENTS.md — 115 Anime Telegram Bot 开发者与 Agent 开发指南

本文档为参与本项目（**115 Anime Telegram Bot**）代码维护、功能迭代与重构的 AI Agents 及人类开发者提供全景式的架构说明、开发规范与核心约定。

---

## 📌 项目概述 (Project Overview)

**115 Anime Telegram Bot** 是一个基于 **Cloudflare Workers (Serverless)** 架构构建的 Telegram 智能动漫下载、追更与归档机器人。

### 核心能力体系
1. **多源动漫检索**：聚合 **蜜柑计划 (Mikan Project)** 结构化 RSS 与 **动漫花园 (DMHY)**，支持多字幕组与清晰度智能聚类；
2. **元数据标准化 (Bangumi)**：深度集成 **Bangumi (bgm.tv) REST API**，自动识别官方标准中文译名与真实剧集季度（Season N）；
3. **115 网盘全自动离线与归档**：
   - 自动在 115 指定目录树中创建 `/[动漫保存根路径]/[官方译名]/Season [N]/` 规范目录；
   - 自动提交磁力链接离线下载任务；
   - 下载完成后自动展平嵌套子目录，过滤广告垃圾文件，并将视频与字幕重命名为 **Infuse / Emby / Jellyfin 秒级刮削规范**（`[作品名] S01E01.mkv`）；
4. **定时增量追更系统 (v1.2)**：基于 Cloudflare Workers Cron Triggers（每天 2 次 / 每 12 小时），在云端无服务器自动轮询新番单集，推送并主动发送 Telegram 通知；
5. **交互式选卡与选集下载 (v1.3)**：模糊搜索时以 Telegram 内联卡片呈现多版本对比（画质、语言、大小、合集/单集），并支持点选指定集数下载。

---

## 🛠️ 技术栈与依赖 (Tech Stack)

| 领域 | 核心技术 / 库 | 说明 |
|---|---|---|
| **Runtime** | Cloudflare Workers (V8 Serverless) | 100% 边缘无服务器计算，零运维成本 |
| **语言** | TypeScript (ES2022) | 严格类型检查 (`tsc --noEmit`) |
| **存储** | Cloudflare Workers KV | 存储 115 Cookie、用户偏好、订阅列表及临时搜索会话 |
| **测试框架** | Vitest | 单元测试套件，执行快速且兼容 ESM |
| **部署工具** | Wrangler CLI + GitHub Actions | 自动化 CI/CD 持续交付 |
| **外部 API** | 115 Drive Web API, Telegram Bot API, Bangumi API v0, Mikan RSS, DMHY RSS | 外部数据与网盘交互 |

---

## 📁 目录结构与架构全景 (Codebase Architecture)

```text
/Users/hangzhang/Anime_Telegram_Bot/
├── .github/
│   └── workflows/
│       └── deploy.yml          # GitHub Actions 自动化部署至 Cloudflare Workers
├── src/
│   ├── config/
│   │   └── constants.ts        # 全局常量、API 端点与 KV 键名定义
│   ├── handlers/
│   │   ├── callback.ts         # Telegram 内联按钮 (Callback Query) 路由器与交互处理
│   │   ├── card.ts             # 交互式多版本聚类卡片与选集面板 UI 渲染器
│   │   └── message.ts          # Telegram 文本消息与 Slash 指令总分发器
│   ├── services/
│   │   ├── aggregator.ts       # 智能多源聚合搜索服务 (Mikan + DMHY)
│   │   ├── bangumi.ts          # Bangumi (bgm.tv) 元数据与季度推导服务
│   │   ├── cluster.ts          # 资源多版本智能聚类与评分引擎 (画质/语言/字幕组)
│   │   ├── scheduler.ts        # Cron 定时追更调度器 (增量 Diff、推送与通知)
│   │   ├── searchSession.ts    # 临时搜索会话 KV 管理 (解决 64 字节 callback_data 限制)
│   │   ├── storage.ts          # 用户配置与 115 扫码登录会话 KV 服务
│   │   ├── subscription.ts     # 新番追更订阅数据服务 (CRUD 与状态机)
│   │   ├── telegram.ts         # Telegram Bot API 交互封装
│   │   ├── u115.ts             # 115 网盘核心客户端 (扫码登录、目录树、离线、整理重命名、清理删除)
│   │   └── providers/
│   │       ├── dmhy.ts         # 动漫花园 (DMHY) RSS 解析器与去重
│   │       └── mikan.ts        # 蜜柑计划 (Mikan) 结构化 XML RSS 解析器与 Base32 磁链处理
│   ├── types/
│   │   ├── 115.ts              # 115 API 请求与响应类型定义
│   │   ├── anime.ts            # 动漫资源、发布项、Bangumi 元数据类型
│   │   ├── cluster.ts          # 聚类卡片与搜索会话类型定义
│   │   ├── index.ts            # 全局类型汇总与环境接口 (Env)
│   │   ├── subscription.ts     # 追更订阅数据模型与巡检结果类型
│   │   └── telegram.ts         # Telegram Update, Message, CallbackQuery, Keyboard 类型
│   ├── utils/
│   │   └── parser.ts           # 标题正则解析器、Base32 转 Hex 转换器、容量格式化
│   └── index.ts                # Cloudflare Worker 主入口 (fetch Webhook + scheduled Cron)
├── test/                       # 单元测试目录 (9 个测试套件)
│   ├── bangumi.test.ts
│   ├── cluster.test.ts
│   ├── dmhy.test.ts
│   ├── mikan.test.ts
│   ├── parser.test.ts
│   ├── path.test.ts
│   ├── scheduler.test.ts
│   ├── session.test.ts
│   └── subscription.test.ts
├── AGENTS.md                   # 开发者与 Agent 开发手册 (本文档)
├── README.md                   # 用户使用与部署指南
├── package.json
├── tsconfig.json
├── wrangler.example.toml       # Wrangler 配置文件模板 (供 git 追踪)
└── wrangler.toml               # 本地实际配置文件 (包含实际 KV ID 与 TG Admin ID)
```

---

## 🤖 机器人指令与功能映射表 (Commands Matrix)

| 指令 | 对应处理函数 (`message.ts`) | 核心功能说明 |
|---|---|---|
| `/search <作品名>` | `handleSearchCommand` | 模糊搜索，聚类出所有字幕组/画质版本并弹出交互卡片 |
| `/dl <作品名> [字幕组]` | `handleDownloadCommand` | 若指定字幕组直接秒推；若未指定且多版本则弹出选卡 |
| `/sub <作品名> [字幕组]` | `handleSubCommand` | 订阅指定番剧，加入 12 小时云端自动增量追更队列 |
| `/unsub <作品名>` | `handleUnsubCommand` | 取消指定番剧的自动追更订阅 |
| `/subs` 或 `/sublist` | `handleSubsCommand` | 查看当前所有追更订阅、更新进度与操作按钮（暂停/删除） |
| `/checksub` | `handleCheckSubCommand` | 立即手动触发一次全量追更巡检，不等待定时 Cron |
| `/organize <作品名>` | `handleOrganizeCommand` | 手动整理指定番剧：展平嵌套子目录、删空目录与垃圾文件并重命名 |
| `/delete <作品名>` | `handleDeleteCommand` | 从 115 中彻底删除该番剧文件夹，并清理全部关联离线任务 |
| `/setpath [路径]` | `handleSetPathCommand` | 交互式按钮浏览目录或输入路径（如 `/影视/动漫`）设置保存根目录 |
| `/source [auto\|mikan\|dmhy]` | `handleSourceCommand` | 设置检索源策略（智能聚合 / 仅蜜柑 / 仅花园） |
| `/status` | `handleStatusCommand` | 查看 115 账号状态、当前保存目录、数据源及活跃追更数 |
| `/login` | `handleLoginCommand` | 获取 115 登录二维码图片，手机扫码并在 App 确认后一键绑定 |
| `/help` 或 `/start` | `sendHelpMessage` | 查看帮助说明与可用指令列表 |

---

## ⚠️ 关键开发准则与陷阱 (Critical Guidelines for Agents)

### 1. 115 离线下载与 Web API 规范
- **离线 API 参数格式**：`POST https://115.com/web/lixian/?ct=lixian&ac=add_task_urls`
  - 必须使用索引数组：`url[0]=...&url[1]=...`，不能使用单一字段；
  - 磁力链接必须使用标准的 **40 字符 Hex SHA1 哈希**（若为 Mikan 等返回的 32 字符 Base32 编码，必须经由 `base32ToHex` 转换，否则 115 会报错 `错误的链接`）。
- **目录创建与列表端点**：
  - 目录列表使用 `https://webapi.115.com/files`；
  - 创建文件夹使用 `https://webapi.115.com/files/add`（参数为 `pid` 和 `cname`）；
  - 移动文件使用 `https://webapi.115.com/files/move`（参数为 `pid` 和 `fid[0]=...`）；
  - 重命名文件使用 `https://webapi.115.com/files/edit`（参数为 `fid` 和 `file_name`）；
  - 删除文件/文件夹使用 `https://webapi.115.com/rb/delete`（参数为 `fid[0]=...`）。

### 2. Telegram 回调数据长度限制 (`callback_data` < 64 bytes)
- Telegram 对内联键盘按钮的 `callback_data` 限制为最大 **64 字节**；
- **禁止**在 `callback_data` 中直接传递长动漫名、磁链或长 JSON；
- **规范方案**：使用 `SearchSessionService` 将完整检索数据存入 KV（10 分钟 TTL），`callback_data` 仅传递短 ID（例如 `sel_cls:s_abc123:c0`，长度仅约 20 字节）。

### 3. 代码提交与部署机制
- **无需手动运行 `wrangler deploy`**：GitHub Actions 配备了自动化 CI/CD，只要向 `main` 分支提交并推送代码，GitHub Actions 会自动完成构建部署；
- **配置隔离**：本地 `wrangler.toml` 包含实际敏感 ID，已加入 `.gitignore`；版本库中请维护 `wrangler.example.toml`；
- **测试通过后方可推送**：在每次执行 `git push` 前，必须先运行并通过：
  ```bash
  npm run typecheck && npm run test
  ```

---

## 🧪 自动化测试规范 (Testing Guide)

本项目测试框架为 **Vitest**。所有服务均设计为依赖注入或纯函数，无需真实网络连接即可运行全套测试：

```bash
# 运行 TypeScript 类型检查
npm run typecheck

# 运行全量单元测试
npm run test
```

### 现有测试套件分布
- `test/parser.test.ts`: 标题正则解析、季度/集数提取、Base32 转 Hex SHA1。
- `test/bangumi.test.ts`: Bangumi 元数据解析、启发式与关联图谱季度推导。
- `test/cluster.test.ts`: 发布版本聚类、打分排序算法、选卡/选集卡片渲染。
- `test/session.test.ts`: 搜索会话在 KV 中的存取与过期。
- `test/subscription.test.ts`: 追更订阅的增删改查与暂停/恢复状态机。
- `test/scheduler.test.ts`: 定时追更调度器的集数 Diff 比对与增量过滤。
- `test/mikan.test.ts` & `test/dmhy.test.ts`: 蜜柑计划与动漫花园 RSS XML 解析与去重。
- `test/path.test.ts`: 115 路径多层级拆解与递归解析。

---

## 🚀 未来版本演进路线 (Roadmap)

- [x] **v1.0**: 基础 115 扫码登录、目录自动创建、离线下载与文件整理重命名。
- [x] **v1.1**: 接入蜜柑计划 (Mikan Project) 结构化 RSS 与智能多源聚合引擎。
- [x] **v1.2**: 基于 Cloudflare Workers Cron Triggers 的新番自动定时追更系统（每天 2 次）。
- [x] **v1.3**: 检索多字幕组/清晰度时的 Telegram 交互式选卡、自定义选集点选下载与一键追更绑定。
- [ ] **v1.4**: Webhook 签名鉴权保护、Infuse 播放历史同步联动与离线下载进度主动轮询通知。
