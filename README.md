# 115 Anime Telegram Bot (Cloudflare Workers)

基于 Cloudflare Workers 的 Serverless 动漫自动归档与 115 离线下载 Telegram 机器人。

在 Telegram 聊天窗口中发送动漫名称，机器人自动检索动漫花园 (DMHY) 资源、去重解析单集/合集、在 115 网盘中自适应创建影视刮削标准目录（`/[作品名]/Season 1/`）并直接下发离线下载，实现 **"下载即归档，电视端（Infuse / Kodi / Emby）挂载即看"**。

---

## 🌟 核心特性

- 📱 **手机扫码免密鉴权**：在 Telegram 聊天窗口发送 `/login` 直接接收 115 登录二维码图片，手机扫码确认后自动提取并加密持久化 Cookie 至 Cloudflare KV。
- 🔍 **全自动资源检索与去重**：实时解析 DMHY RSS，智能提取字幕组、合集（如 01-12）、单集、清晰度（4K / 1080p / 720p）与简繁语言（CHS / CHT），智能去重并按集数升序排列。
- 📁 **网盘目录自适应建构与直接落盘**：自动在 115 中检查并创建 `/[作品名]/Season 1/` 目录结构，提交离线下载时直接指定目标目录 CID，无需事后手动整理。
- 🔒 **访问控制 (ACL)**：配置管理员 Telegram User ID，拦截非授权用户的交互请求。
- ⚡ **7×24 小时零成本无服运行**：基于 Cloudflare Workers + KV，完全脱离本地物理机依赖。

---

## 📁 目录结构

```
115-anime-telegram-bot/
├── .github/
│   └── workflows/
│       └── deploy.yml              # CI/CD: 自动化部署到 Cloudflare Workers
├── src/
│   ├── index.ts                    # 入口文件：Webhook 路由与请求生命周期分发
│   ├── config/
│   │   └── constants.ts            # 全局常量、API 接口常量、默认配置
│   ├── handlers/
│   │   ├── message.ts              # 处理 Telegram 文本消息与指令 (/dl, /login, /status)
│   │   └── callback.ts             # 处理 Telegram Inline Keyboard 按钮回调
│   ├── services/
│   │   ├── u115.ts                 # 115 网盘 API 封装 (扫码、鉴权、目录管理、离线下载)
│   │   ├── dmhy.ts                 # DMHY 检索与 RSS XML 正则/语义解析器
│   │   ├── storage.ts              # Cloudflare KV 配置持久化适配器
│   │   └── telegram.ts             # Telegram Bot API 交互封装 (Message, Photo, Keyboard)
│   ├── types/
│   │   ├── 115.ts                  # 115 API 响应与数据结构类型定义
│   │   ├── anime.ts                # 动漫元数据、集数与磁链结构定义
│   │   ├── telegram.ts             # Telegram Update, Message, Callback 结构定义
│   │   └── index.ts                # 统一导出所有类型，并定义 Env 等
│   └── utils/
│       └── parser.ts               # 发布标题正则表达式解析器 (字幕组/集数/清晰度提取)
├── test/
│   ├── parser.test.ts              # 标题解析单元测试
│   └── dmhy.test.ts                # DMHY 检索与去重解析单元测试
├── .gitignore
├── package.json
├── tsconfig.json
├── wrangler.toml                   # Cloudflare Workers 核心配置文件
└── README.md                       # 项目说明与部署指南
```

---

## 🚀 部署与使用指南

### 1. 准备工作

1. **Telegram 机器人**：在 Telegram 找 [@BotFather](https://t.me/BotFather) 创建 Bot 并获取 `TG_BOT_TOKEN`。
2. **Telegram 用户 ID**：在 Telegram 找 [@userinfobot](https://t.me/userinfobot) 获取你的数字 User ID（用于 `TG_ADMIN_ID`）。
3. **Cloudflare 账号**：安装 Node.js (>= 18) 与 Wrangler CLI。

### 2. 本地配置与初始化

```bash
# 1. 安装依赖
npm install

# 2. 登录 Cloudflare 账号
npx wrangler login

# 3. 创建 Cloudflare KV 命名空间
npx wrangler kv namespace create CONFIG_KV

# 4. 复制配置文件模板
cp wrangler.example.toml wrangler.toml
```

执行第 3 步后将输出形如：
```toml
kv_namespaces = [
  { binding = "CONFIG_KV", id = "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" }
]
```

将该 `id` 填入 `wrangler.toml` 中。

### 3. 配置环境变量与密钥

编辑本地 `wrangler.toml`（该文件已加入 `.gitignore`，不会被提交）：
```toml
[vars]
TG_ADMIN_ID = "123456789" # 替换为你的 Telegram User ID
```

设置 Telegram Bot Token 密钥：
```bash
npx wrangler secret put TG_BOT_TOKEN
# 根据提示输入你的 Bot Token
```

### 4. 部署 Worker

```bash
npm run deploy
```
部署成功后，控制台会输出 Worker 的访问地址，例如：`https://115-anime-telegram-bot.<your-subdomain>.workers.dev`。

### 5. 绑定 Telegram Webhook

执行以下命令将 Telegram Webhook 绑定到你的 Cloudflare Worker：

```bash
curl -F "url=https://115-anime-telegram-bot.<your-subdomain>.workers.dev" \
  https://api.telegram.org/bot<YOUR_BOT_TOKEN>/setWebhook
```

返回 `{"ok":true,"result":true,"description":"Webhook was set"}` 即表示绑定成功。

---

## 💬 机器人指令说明

| 指令 / 消息 | 说明 | 示例 |
|---|---|---|
| `magnet:?xt=urn:btih:...` | 直接发送单/多条磁力链接，一键推送到 115 磁力专属保存目录 | 直接粘贴磁链 |
| `/setmagnet [路径]` | 交互式按钮浏览目录或输入路径设置磁力直下专属保存目录 | `/setmagnet /影视/磁力下载` |
| `/login` | 申请 115 扫码登录二维码，扫码并在手机确认后点击按钮绑定 | `/login` |
| `/status` | 检查 115 登录状态、用户名及绑定的动漫与磁力保存目录 | `/status` |
| `/source [源]` | 配置动漫数据源（智能多源聚合 / 蜜柑计划 / 动漫花园） | `/source auto` |
| `/setpath [路径]` | 交互式按钮浏览目录或直接指定动漫默认存储路径 | `/setpath /影视/动漫` |
| `/search <作品名>` | 搜索动漫并交互式选择不同字幕组/画质/版本与选集 | `/search 葬送的芙莉莲` |
| `/dl <作品名> [字幕组]` | 搜索动漫并推送离线任务至 `/[作品名]/Season N/` | `/dl 葬送的芙莉莲 喵萌奶茶屋` |
| `/sub <作品名> [字幕组]` | 订阅新番，开启每 12 小时云端自动追更巡检 | `/sub 葬送的芙莉莲 喵萌奶茶屋` |
| `/unsub <作品名>` | 取消指定番剧的自动追更订阅 | `/unsub 葬送的芙莉莲` |
| `/subs` 或 `/sublist` | 查看当前正在追更的所有番剧列表及进度 | `/subs` |
| `/checksub` | 立即手动触发一次全量追更巡检 | `/checksub` |
| `/organize <作品名>` | 扫描已完成离线任务，自动展平子目录并按 Emby/Infuse 规范重命名 | `/organize 猫与龙` |
| `/delete <作品名>` | 清除指定番剧在 115 的目录及相关离线下载任务 | `/delete 猫与龙` |
| `<作品名> [字幕组]` | 直接发送动漫名即可快速触发检索与下载 | `败犬女主太多了` |
| `/help` 或 `/start` | 查看帮助说明与可用指令列表 | `/help` |

---

## 🧪 本地测试与类型检查

```bash
# 运行 TypeScript 类型检查
npm run typecheck

# 运行单元测试 (Vitest)
npm run test

# 本地模拟调试
npm run dev
```

---

## 🗺️ 后续迭代路线图

- [x] **v1.1**: 接入 Mikan Project (蜜柑计划) 结构化 RSS 与智能多源聚合引擎。
- [x] **v1.2**: 基于 Cloudflare Workers Cron Triggers 的新番自动定时追更与主动通知机制（每天 2 次）。
- [x] **v1.3**: 检索多字幕组/清晰度时的 Telegram 交互式选卡、自定义选集下载与一键追更绑定。
- [x] **v1.4**: 直接发送磁力链接一键离线下载、首次交互引导设置专属目录与 `/setmagnet` 动态配置。
