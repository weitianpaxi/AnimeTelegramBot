# 🤖 AGENTS.md — 115 Anime Telegram Bot AI 代理操作守则与架构规范

本文档是专供 **AI Agents**（如 Antigravity / Claude / Copilot 等）在阅读、维护、重构或拓展本项目代码时**必须严格遵守的操作准则、架构蓝图与开发规范**。

---

## ⚡ AI 核心操作准则与绝对红线 (Mandatory Rules)

1. **测试先行，零报错交付**：
   - 任何代码改动、重构或新增功能后，必须在终端执行并通过：
     ```bash
     npm run typecheck && npm run test
     ```
   - 只有在 TypeScript 类型检查 0 错误、Vitest 全量测试用例 100% 通过的前提下，方可进行 `git commit` 与 `git push`。

2. **自动化 CI/CD 交付规范**：
   - 本项目配置了 GitHub Actions 持续集成与部署流程（`.github/workflows/deploy.yml`）；
   - 代码推送到远端 `main` 分支后，CI 会自动构建并部署至 Cloudflare Workers。无需向用户索取权限手动执行 `wrangler deploy`。

3. **配置与敏感信息隔离**：
   - 本地 `wrangler.toml` 包含实际敏感 ID，已由 `.gitignore` 排除；
   - 版本库中仅允许提交与维护 `wrangler.example.toml` 模板；
   - 严禁将 Telegram Token、115 Cookie、KV 命名空间 ID 或个人 ID 硬编码提交到版本控制中。

4. **Telegram 回调数据长度限制 (`callback_data` < 64 bytes)**：
   - Telegram 对内联键盘按钮的 `callback_data` 限制为最大 **64 字节**；
   - **绝对禁止**在 `callback_data` 中直接传递长作品名、磁链或 JSON 序列化字符串；
   - **必须**使用 `SearchSessionService` 将完整检索及聚类数据暂存至 Cloudflare KV（10 分钟 TTL），`callback_data` 仅传递短 ID（如 `sel_cls:s_abc123:c0`）。

5. **115 离线与 Web API 核心约束**：
   - **40 位 Hex SHA1 强校验**：115 离线接口拒绝 32 字符的 Base32 磁力链接哈希，若数据源（如 Mikan）返回 Base32，必须调用 `base32ToHex` 规范化为 40 字符 Hex 哈希；
   - **离线 API 数组参数格式**：`POST https://115.com/web/lixian/?ct=lixian&ac=add_task_urls`，提交参数必须为索引数组键名格式（`url[0]=...&url[1]=...`），不可使用单一字段；
   - **刮削命名规范**：文件重命名必须严格对齐 Emby / Infuse / Jellyfin 规范（`[官方译名] S[Season]E[Episode].mkv`）。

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
│   ├── callback.ts         # Telegram 内联按钮 (Callback Query) 路由器与交互处理
│   ├── card.ts             # 交互式多版本聚类卡片与选集面板 UI 渲染器
│   └── message.ts          # Telegram 文本消息与 Slash 指令总分发器
├── services/
│   ├── aggregator.ts       # 智能多源聚合搜索服务 (Mikan + DMHY)
│   ├── bangumi.ts          # Bangumi (bgm.tv) 元数据与真实季度图谱推导服务
│   ├── cluster.ts          # 资源多版本智能聚类与评分引擎 (画质/语言/字幕组)
│   ├── scheduler.ts        # 12 小时 Cron 定时追更调度器 (增量 Diff、推送与通知)
│   ├── searchSession.ts    # 临时搜索会话 KV 服务 (规避 64 字节 callback_data 限制)
│   ├── storage.ts          # 用户配置与 115 扫码登录会话 KV 服务
│   ├── subscription.ts     # 新番追更订阅数据服务 (CRUD 与状态机)
│   ├── telegram.ts         # Telegram Bot API 交互封装
│   ├── u115.ts             # 115 网盘核心客户端 (扫码登录、目录树、离线、整理重命名、清理删除)
│   └── providers/
│       ├── dmhy.ts         # 动漫花园 (DMHY) RSS 解析器与去重
│       └── mikan.ts        # 蜜柑计划 (Mikan) 结构化 XML RSS 解析器与 Base32 磁链转换
├── types/
│   ├── 115.ts              # 115 API 请求与响应类型
│   ├── anime.ts            # 动漫资源、发布项、Bangumi 元数据类型
│   ├── cluster.ts          # 聚类卡片与搜索会话类型定义
│   ├── index.ts            # 全局类型汇总结构与 Worker 环境接口 (Env)
│   ├── subscription.ts     # 追更订阅数据模型与巡检结果类型
│   └── telegram.ts         # Telegram Update, Message, CallbackQuery 类型
├── utils/
│   └── parser.ts           # 标题正则解析器、Base32 转 Hex 转换器、容量格式化
└── index.ts                # Cloudflare Worker 主入口 (fetch Webhook + scheduled Cron)
```

---

## 🤖 指令与处理函数映射表 (Commands Matrix)

| 指令 / 输入 | 处理入口 (`message.ts`) | 功能说明 |
|---|---|---|
| `magnet:?xt=urn:btih:...` | `handleDirectMagnetDownload` | 直接粘贴单/多条磁力链接，一键推送到 115 磁力专属保存目录 |
| `/setmagnet [路径]` | `handleSetMagnetCommand` | 交互式按钮浏览目录或输入路径设置磁力直下专属保存目录 |
| `/search <作品名>` | `handleSearchCommand` | 模糊搜索，聚类出所有字幕组/画质版本并弹出交互卡片 |
| `/dl <作品名> [字幕组]` | `handleDownloadCommand` | 若指定字幕组直接秒推；若未指定且多版本则弹出选卡 |
| `/sub <作品名> [字幕组]` | `handleSubCommand` | 订阅指定番剧，加入 12 小时云端自动增量追更队列 |
| `/unsub <作品名>` | `handleUnsubCommand` | 取消指定番剧的自动追更订阅 |
| `/subs` 或 `/sublist` | `handleSubsCommand` | 查看当前所有追更订阅、更新进度与操作按钮（暂停/删除） |
| `/checksub` | `handleCheckSubCommand` | 立即手动触发一次全量追更巡检，不等待定时 Cron |
| `/organize <作品名>` | `handleOrganizeCommand` | 手动整理指定番剧：展平嵌套子目录、删空目录与垃圾文件并重命名 |
| `/delete <作品名>` | `handleDeleteCommand` | 从 115 中彻底删除该番剧文件夹，并清理全部关联离线任务 |
| `/setpath [路径]` | `handleSetPathCommand` | 交互式按钮浏览目录或输入路径设置动漫番剧保存根目录 |
| `/source [auto\|mikan\|dmhy]` | `handleSourceCommand` | 设置检索源策略（智能聚合 / 仅蜜柑 / 仅花园） |
| `/status` | `handleStatusCommand` | 查看 115 账号状态、动漫与磁力保存目录、数据源及活跃追更数 |
| `/login` | `handleLoginCommand` | 获取 115 登录二维码图片，手机扫码并在 App 确认后一键绑定 |
| `/help` 或 `/start` | `sendHelpMessage` | 查看帮助说明与可用指令列表 |

---

## 🧪 自动化测试套件 (Testing Guide)

本项目测试套件位于 `test/` 目录，由 **Vitest** 驱动，全部设计为隔离的纯函数或 Mock KV 测试：

- `test/magnet.test.ts`: 磁链正则提取（单条/多条）、Base32 转 Hex SHA1、首次暂存 KV 与专属目录推导。
- `test/parser.test.ts`: 标题正则解析、季度/集数提取、Base32 转 Hex SHA1、容量格式化。
- `test/bangumi.test.ts`: Bangumi 元数据解析、启发式与关联图谱季度推导。
- `test/cluster.test.ts`: 发布版本聚类、打分排序算法、选卡/选集卡片渲染。
- `test/session.test.ts`: 搜索会话在 KV 中的存取与过期。
- `test/subscription.test.ts`: 追更订阅的增删改查与暂停/恢复状态机。
- `test/scheduler.test.ts`: 定时追更调度器的集数 Diff 比对与增量过滤。
- `test/mikan.test.ts` & `test/dmhy.test.ts`: 蜜柑计划与动漫花园 RSS XML 解析与去重。
- `test/path.test.ts`: 115 路径多层级拆解与递归解析。
