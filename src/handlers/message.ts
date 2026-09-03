import { Env, InlineKeyboardButton, SourceType, TelegramMessage, UserConfig } from "../types";
import { StorageService } from "../services/storage";
import { SubscriptionService } from "../services/subscription";
import { SubscriptionScheduler } from "../services/scheduler";
import { TelegramService } from "../services/telegram";
import { U115Client } from "../services/u115";
import { searchAnimeResources } from "../services/aggregator";
import { BangumiService } from "../services/bangumi";
import { ReleaseClusterService } from "../services/cluster";
import { SearchSessionService } from "../services/searchSession";
import { cleanMagnet, extractMagnetDn, formatBytes } from "../utils/parser";
import { generateStreamToken } from "../utils/security";
import {
  renderFolderBrowser,
  renderSourceSelector,
  renderSubscriptionList,
} from "./callback";
import { renderClusterSelectionCard } from "./card";

/**
 * Handles incoming text messages and commands from Telegram.
 */
export async function handleMessage(
  message: TelegramMessage,
  env: Env,
  detectedHost?: string,
  ctx?: ExecutionContext
): Promise<void> {
  const tg = new TelegramService(env.TG_BOT_TOKEN);
  const storage = new StorageService(env.CONFIG_KV);
  const subService = new SubscriptionService(env.CONFIG_KV);
  const chatId = message.chat.id;
  const userId = message.from ? String(message.from.id) : "";
  const text = (message.text || message.caption || "").trim();

  // Access Control: check if user is the authorized admin
  if (env.TG_ADMIN_ID && env.TG_ADMIN_ID !== "YOUR_TELEGRAM_USER_ID" && userId !== String(env.TG_ADMIN_ID)) {
    await tg.sendMessage(chatId, "⛔ 抱歉，该机器人为私有专用。");
    return;
  }

  if (!text) return;

  // 1. Priority Check: Direct magnet links (single or multiple)
  const magnetMatches = text.match(/magnet:\?xt=urn:btih:[a-zA-Z0-9]+[^\s]*/gi);
  if (magnetMatches && magnetMatches.length > 0) {
    await handleDirectMagnetDownload(tg, storage, env, chatId, magnetMatches, detectedHost, ctx);
    return;
  }

  // Command: /start or /help
  if (text === "/start" || text === "/help") {
    await sendHelpMessage(tg, chatId);
    return;
  }

  // Command: /login
  if (text === "/login") {
    await handleLoginCommand(tg, storage, chatId);
    return;
  }

  // Command: /status
  if (text === "/status") {
    await handleStatusCommand(tg, storage, subService, chatId, env, detectedHost);
    return;
  }

  // Command: /setdomain or /domain [域名]
  if (
    text === "/setdomain" ||
    text === "/domain" ||
    text.startsWith("/setdomain ") ||
    text.startsWith("/domain ")
  ) {
    const rawDomain = text.replace(/^\/(setdomain|domain)\s*/, "").trim();
    await handleSetDomainCommand(tg, storage, env, chatId, rawDomain, detectedHost);
    return;
  }

  // Command: /setwebhook [url]
  if (text === "/setwebhook" || text.startsWith("/setwebhook ")) {
    const rawUrl = text.replace(/^\/setwebhook\s*/, "").trim();
    const targetWebhook = rawUrl || "https://api.weitianshu.me/webhook";
    const res = await tg.setWebhook(targetWebhook);
    if (res.ok) {
      await tg.sendMessage(
        chatId,
        `✅ *Telegram Webhook 已成功迁移！*\n\n` +
          `🔗 *新 Webhook 统一入口*：\`${targetWebhook}\`\n` +
          `🌐 *主 API 域名*：\`api.weitianshu.me\`\n` +
          `🎬 *流媒体播放域名*：\`play.weitianshu.me\``
      );
    } else {
      await tg.sendMessage(chatId, `❌ Webhook 切换失败：${res.description || "未知错误"}`);
    }
    return;
  }

  // Command: /webhookinfo
  if (text === "/webhookinfo") {
    const info = await tg.getWebhookInfo();
    const infoText =
      info.ok && info.result
        ? `📡 *Telegram Webhook 状态*：\n` +
          `• 🔗 URL: \`${info.result.url || "未设置"}\`\n` +
          `• 📦 待处理 Update 数: *${info.result.pending_update_count ?? 0}*\n` +
          `• ⚡ 自定义证书: *${info.result.has_custom_certificate ? "是" : "否"}*\n` +
          (info.result.last_error_message
            ? `• ⚠️ 最近报错: \`${info.result.last_error_message}\`\n`
            : `• ✨ 状态: *正常运转中*\n`)
        : `❌ 获取 Webhook 信息失败：${info.description || "未知错误"}`;
    await tg.sendMessage(chatId, infoText);
    return;
  }

  // Command: /source [auto|mikan|dmhy]
  if (text === "/source" || text.startsWith("/source ")) {
    const rawArg = text.replace(/^\/source\s*/, "").trim().toLowerCase();
    await handleSourceCommand(tg, storage, chatId, rawArg);
    return;
  }

  // Command: /setpath or /folder (anime default path)
  if (text === "/setpath" || text === "/folder" || text.startsWith("/setpath ") || text.startsWith("/folder ")) {
    const rawPath = text.replace(/^\/(setpath|folder)\s*/, "").trim();
    await handleSetPathCommand(tg, storage, chatId, rawPath);
    return;
  }

  // Command: /setmagnet or /magnetpath (magnet dedicated path)
  if (
    text === "/setmagnet" ||
    text === "/magnetpath" ||
    text.startsWith("/setmagnet ") ||
    text.startsWith("/magnetpath ")
  ) {
    const rawPath = text.replace(/^\/(setmagnet|magnetpath)\s*/, "").trim();
    await handleSetMagnetCommand(tg, storage, chatId, rawPath);
    return;
  }

  // Command: /search <作品名> (Interactive multi-version selector)
  if (text.startsWith("/search ") || text === "/search") {
    const raw = text.replace(/^\/search\s*/, "").trim();
    if (!raw) {
      await tg.sendMessage(chatId, "💡 请输入要搜索的动漫名称，例如：`/search 葬送的芙莉莲`");
      return;
    }
    await handleSearchCommand(tg, storage, chatId, raw);
    return;
  }

  // Command: /sub <作品名> [字幕组]
  if (text.startsWith("/sub ") || text.startsWith("/subscribe ")) {
    const raw = text.replace(/^\/(sub|subscribe)\s+/, "").trim();
    if (!raw) {
      await tg.sendMessage(chatId, "💡 请输入要订阅追更的动漫名称，例如：`/sub 葬送的芙莉莲 喵萌奶茶屋`");
      return;
    }
    const parts = raw.split(/\s+/);
    const animeName = parts[0];
    const subgroup = parts.slice(1).join(" ");
    await handleSubCommand(tg, storage, subService, chatId, animeName, subgroup);
    return;
  }

  // Command: /unsub <作品名>
  if (text.startsWith("/unsub ") || text.startsWith("/unsubscribe ")) {
    const raw = text.replace(/^\/(unsub|unsubscribe)\s+/, "").trim();
    if (!raw) {
      await tg.sendMessage(chatId, "💡 请输入要取消订阅的动漫名称，例如：`/unsub 葬送的芙莉莲`");
      return;
    }
    await handleUnsubCommand(tg, subService, chatId, raw);
    return;
  }

  // Command: /subs or /sublist
  if (text === "/subs" || text === "/sublist" || text === "/sub") {
    await handleSubsCommand(tg, subService, chatId);
    return;
  }

  // Command: /checksub or /check
  if (text === "/checksub" || text === "/check") {
    await handleCheckSubCommand(tg, env, chatId);
    return;
  }

  // Command: /delete or /rm <name>
  if (text.startsWith("/delete") || text.startsWith("/rm")) {
    const raw = text.replace(/^\/(delete|rm)\s*/, "").trim();
    if (!raw) {
      await tg.sendMessage(chatId, "💡 请输入要删除的动漫名称，例如：`/delete 猫与龙`");
      return;
    }
    await handleDeleteCommand(tg, storage, subService, chatId, raw);
    return;
  }

  // Command: /organize or /rename or /clean <name> [season]
  if (
    text.startsWith("/organize") ||
    text.startsWith("/rename") ||
    text.startsWith("/clean")
  ) {
    const raw = text.replace(/^\/(organize|rename|clean)\s*/, "").trim();
    if (!raw) {
      await tg.sendMessage(chatId, "💡 请输入要整理规整的动漫名称，例如：`/organize 猫与龙`");
      return;
    }
    const [name, seasonStr] = raw.split(/\s+/);
    const season = seasonStr ? parseInt(seasonStr, 10) || 1 : 1;
    await handleOrganizeCommand(tg, storage, chatId, name, season);
    return;
  }

  // Command: /dl <name> [group] or natural query <name> [group]
  if (text.startsWith("/dl ") || !text.startsWith("/")) {
    const raw = text.startsWith("/dl ") ? text.replace(/^\/dl\s+/, "").trim() : text;
    if (!raw) {
      await tg.sendMessage(chatId, "💡 请输入动漫名称，例如：`/dl 葬送的芙莉莲 喵萌奶茶屋`");
      return;
    }

    const parts = raw.split(/\s+/);
    const animeName = parts[0];
    const subgroup = parts.slice(1).join(" ");

    await handleDownloadCommand(tg, storage, chatId, animeName, subgroup);
    return;
  }
}

async function sendHelpMessage(tg: TelegramService, chatId: number | string): Promise<void> {
  const helpText =
    `🎬 *115 动漫自动归档下载机器人 (v1.4)*\n\n` +
    `📖 *支持的指令：*\n` +
    `• \`/search 作品名\` — 搜索动漫并交互式选择不同字幕组/画质/版本\n` +
    `• \`/dl 作品名 [字幕组]\` — 直接下载或智能弹出多版本交互选择卡片\n` +
    `• \`/sub 作品名 [字幕组]\` — 订阅新番，开启每 12 小时自动追更\n` +
    `• \`/unsub 作品名\` — 取消指定新番的自动追更订阅\n` +
    `• \`/subs\` — 查看当前所有追更列表及进度\n` +
    `• \`/checksub\` — 立即手动触发一次全量追更巡检\n` +
    `• \`/organize 作品名\` — 自动移动已完成离线文件并按 Bangumi 标准重命名\n` +
    `• \`/delete 作品名\` — 从 115 中删除指定番剧目录并移除离线任务\n` +
    `• \`/setpath [路径]\` — 设置动漫番剧保存根目录（支持按钮点选或输入路径）\n` +
    `• \`/setmagnet [路径]\` — 设置磁力直下专属保存目录（支持按钮点选或输入路径）\n` +
    `• \`/setdomain [域名]\` — 设置 Worker 串流播放域名（如需绑定独立自定义域名）\n` +
    `• \`/setwebhook [url]\` — 将 Telegram Webhook 一键切换至统一入口 (默认 api.weitianshu.me)\n` +
    `• \`/webhookinfo\` — 查看当前 Webhook 运行状态与待处理 Update 数\n` +
    `• \`/source [auto|mikan|dmhy]\` — 配置动漫检索数据源\n` +
    `• \`/status\` — 检查 115 登录、域名、保存目录与订阅状态\n` +
    `• \`/login\` — 获取 115 登录二维码并扫码绑定\n` +
    `• 直接发送 \`magnet:?xt=urn:btih:...\` — 自动秒推至磁力专属保存目录并附带播放链接\n` +
    `• 直接发送 \`作品名 [字幕组]\` — 快速触发检索与下载\n\n` +
    `💡 *使用示例：*\n` +
    `• \`/search 葬送的芙莉莲\` (选字幕组/清晰度/选集)\n` +
    `• \`/dl 猫与龙 LoliHouse\`\n` +
    `• \`/sub 败犬女主太多了\`\n` +
    `• \`/setdomain bot.yourdomain.com\` (自定义串流域名)\n` +
    `• 直接粘贴磁链推送到 115 并一键拉起 IINA / nPlayer 播放\n\n` +
    `✨ *特性说明：*\n` +
    `支持磁力直下专属目录归档、多字幕组智能聚类、单集自选下载、IINA/nPlayer 串流直播、Bangumi 权威元数据与 12 小时云端定时自动追更！`;

  await tg.sendMessage(chatId, helpText);
}

async function handleSetDomainCommand(
  tg: TelegramService,
  storage: StorageService,
  env: Env,
  chatId: number | string,
  rawDomain: string,
  detectedHost?: string
): Promise<void> {
  const config = (await storage.getUserConfig()) || {
    cookie: "",
    updated_at: new Date().toISOString(),
  };

  const currentDomain = env.WORKER_DOMAIN || config.worker_domain || detectedHost || "未配置 (随请求自动识别)";

  if (!rawDomain) {
    await tg.sendMessage(
      chatId,
      `🌐 *Worker 串流播放域名设置*\n\n` +
        `📍 *当前有效域名*：\`${currentDomain}\`\n\n` +
        `💡 *说明与用法*：\n` +
        `• 针对国内直连 \`workers.dev\` 可能会被网络阻断（ERR_CONNECTION_CLOSED）的情况，可在 Cloudflare Worker 控制台绑定您自己的自定义域名（如 \`bot.yourdomain.com\`）。\n` +
        `• 绑定自定义域名后，发送指令即可生效：\n  \`/setdomain bot.yourdomain.com\`\n\n` +
        `• 若要恢复为随请求自动检测域名，发送：\n  \`/setdomain auto\` 或 \`/setdomain reset\``,
      { parse_mode: "Markdown" }
    );
    return;
  }

  if (rawDomain.toLowerCase() === "auto" || rawDomain.toLowerCase() === "reset") {
    const updatedConfig: UserConfig = {
      ...config,
      worker_domain: detectedHost,
      updated_at: new Date().toISOString(),
    };
    await storage.saveUserConfig(updatedConfig);
    await tg.sendMessage(
      chatId,
      `🎉 *已恢复自动识别域名策略！*\n\n当前识别到的域名为：\`${detectedHost || "随请求动态获取"}\``,
      { parse_mode: "Markdown" }
    );
    return;
  }

  const cleanDomain = rawDomain.replace(/^https?:\/\//i, "").replace(/\/+$/, "").trim();
  const updatedConfig: UserConfig = {
    ...config,
    worker_domain: cleanDomain,
    updated_at: new Date().toISOString(),
  };

  await storage.saveUserConfig(updatedConfig);

  await tg.sendMessage(
    chatId,
    `🎉 *Worker 串流域名设置成功！*\n\n` +
      `🌐 *自定义域名*：\`${cleanDomain}\`\n\n` +
      `后续生成的 IINA、nPlayer 及网页播放直链将统一使用该域名：\n\`https://${cleanDomain}/play?...\``,
    { parse_mode: "Markdown" }
  );
}

async function handleLoginCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string
): Promise<void> {
  await tg.sendMessage(chatId, "🔄 正在向 115 请求登录二维码...");

  const token = await U115Client.requestQrToken();
  if (!token) {
    await tg.sendMessage(chatId, "❌ 获取 115 登录二维码失败，请稍后重试。");
    return;
  }

  // Save session to KV with 300s TTL
  await storage.saveLoginSession(token, 300);

  const qrImageUrl = U115Client.getQrImageUrl(token.uid);

  await tg.sendPhoto(chatId, qrImageUrl, {
    caption:
      "📱 *请使用 115 手机 App 扫描上方二维码*\n" +
      "并在手机点击【确认登录】后，点击下方按钮：",
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: "✅ 我已在手机上确认登录",
            callback_data: `check_login:${token.uid}`,
          },
        ],
      ],
    },
  });
}

async function handleStatusCommand(
  tg: TelegramService,
  storage: StorageService,
  subService: SubscriptionService,
  chatId: number | string,
  env?: Env,
  detectedHost?: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 尚未登录 115，请发送 `/login` 扫码登录。");
    return;
  }

  const client = new U115Client(config.cookie);
  const info = await client.getUserInfo();

  if (info) {
    const updatedDate = config.updated_at
      ? new Date(config.updated_at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })
      : "未知";
    const currentAnimePath = config.anime_root_path || "/";
    const currentAnimeCid = config.anime_root_cid || "0";
    const currentMagnetPath = config.magnet_root_path || "未独立配置 (默认动漫目录下「磁力下载」)";
    const currentMagnetCid = config.magnet_root_cid || currentAnimeCid;
    const currentSource: SourceType = (config.preferred_source as SourceType) || "auto";
    const currentDomain = env?.WORKER_DOMAIN || config.worker_domain || detectedHost || "随请求自动识别";

    const sourceMap: Record<SourceType, string> = {
      auto: "🤖 智能多源聚合 (Mikan + DMHY)",
      mikan: "🍊 仅蜜柑计划 (Mikan)",
      dmhy: "🌸 仅动漫花园 (DMHY)",
    };

    const subs = await subService.getAllSubscriptions();
    const activeSubsCount = subs.filter((s) => s.status === "active").length;

    await tg.sendMessage(
      chatId,
      `✅ *115 状态正常*\n` +
        `👤 账号: *${info.user_name}*\n` +
        `🕒 授权更新时间: ${updatedDate}\n` +
        `📁 动漫默认保存目录: \`${currentAnimePath}\` (CID: \`${currentAnimeCid}\`)\n` +
        `🧲 磁力直下保存目录: \`${currentMagnetPath}\` (CID: \`${config.magnet_root_cid || "自动"}\`)\n` +
        `🔗 统一 API 入口: \`https://api.weitianshu.me\`\n` +
        `🎬 流媒体直链入口: \`https://play.weitianshu.me\`\n` +
        `🌐 活跃解析域名: \`${currentDomain}\`\n` +
        `🌐 数据源策略: *${sourceMap[currentSource]}*\n` +
        `🔔 活跃追更订阅: *${activeSubsCount}* 部 (总订阅: ${subs.length} 部)\n` +
        `⏰ 自动巡检策略: *每天 2 次（每 12 小时）*\n\n` +
        `💡 如需管理，请点击下方快捷按钮：`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "📋 查看追更列表",
                callback_data: "check_subs_now",
              },
              {
                text: "📁 修改动漫保存目录",
                callback_data: `browse_dir:${currentAnimeCid === "0" ? "0" : currentAnimeCid}`,
              },
            ],
            [
              {
                text: "🧲 修改磁力保存目录",
                callback_data: `browse_mag_dir:${currentMagnetCid === "0" ? "0" : currentMagnetCid}`,
              },
              {
                text: "🌐 配置数据源",
                callback_data: "set_source:auto",
              },
            ],
          ],
        },
      }
    );
  } else {
    await tg.sendMessage(chatId, "⚠️ 115 登录凭证已失效，请重新发送 `/login` 扫码。");
  }
}

async function handleSourceCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string,
  arg: string
): Promise<void> {
  const config = (await storage.getUserConfig()) || {
    cookie: "",
    updated_at: new Date().toISOString(),
  };

  if (!arg) {
    // Show interactive source selector
    const current = config.preferred_source || "auto";
    const { text, inline_keyboard } = renderSourceSelector(current);
    await tg.sendMessage(chatId, text, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard },
    });
    return;
  }

  if (arg !== "auto" && arg !== "mikan" && arg !== "dmhy") {
    await tg.sendMessage(
      chatId,
      "💡 无效的数据源参数。支持：`/source auto`、`/source mikan` 或 `/source dmhy`"
    );
    return;
  }

  const updatedConfig: UserConfig = {
    ...config,
    preferred_source: arg,
    updated_at: new Date().toISOString(),
  };

  await storage.saveUserConfig(updatedConfig);

  const sourceNameMap: Record<SourceType, string> = {
    auto: "🤖 智能多源聚合 (优先蜜柑，无果回退动漫花园)",
    mikan: "🍊 仅蜜柑计划 (Mikan Project)",
    dmhy: "🌸 仅动漫花园 (DMHY)",
  };

  await tg.sendMessage(
    chatId,
    `🎉 *数据源策略已更新！*\n\n` +
      `📍 *当前策略*：${sourceNameMap[arg]}\n\n` +
      `后续所有搜索将按照此策略自动获取动漫资源。`
  );
}

async function handleSetPathCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string,
  rawPath: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 `/login` 完成 115 扫码登录！");
    return;
  }

  const client = new U115Client(config.cookie);

  if (!rawPath) {
    // Interactive button directory browser
    const currentCid = config.anime_root_cid || "0";
    const { text, inline_keyboard } = await renderFolderBrowser(client, currentCid);
    await tg.sendMessage(chatId, text, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard },
    });
    return;
  }

  // Direct text path resolution (e.g. /影视/动漫)
  await tg.sendMessage(chatId, `🔄 正在解析并创建 115 路径：\`${rawPath}\`...`);
  try {
    const resolved = await client.resolvePathToCid(rawPath, "0");
    const updatedConfig: UserConfig = {
      ...config,
      anime_root_cid: resolved.cid,
      anime_root_path: resolved.path,
      updated_at: new Date().toISOString(),
    };

    await storage.saveUserConfig(updatedConfig);

    const sampleDir = resolved.path === "/" ? "/[作品名]/Season 1/" : `${resolved.path}/[作品名]/Season 1/`;

    await tg.sendMessage(
      chatId,
      `🎉 *动漫默认保存目录设置成功！*\n\n` +
        `📁 *保存路径*：\`${resolved.path}\`\n` +
        `🔢 *目录 CID*：\`${resolved.cid}\`\n\n` +
        `📺 以后所有动漫下载将自动保存在：\n\`${sampleDir}\``
    );
  } catch (err: any) {
    await tg.sendMessage(chatId, `❌ 设置目录失败：${err.message || String(err)}`);
  }
}

async function handleSearchCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string,
  name: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 `/login` 完成 115 扫码登录！");
    return;
  }

  await tg.sendMessage(chatId, `🔍 正在通过 Bangumi 检索《*${name}*》的权威元数据与发布版本...`);

  let officialName = name;
  let originalTitle = "";
  let season = 1;
  let isMultiSeason = false;
  let year: string | undefined;
  let totalEps: number | undefined;
  let score: number | undefined;

  try {
    const meta = await BangumiService.matchAnime(name, storage.getKv());
    if (meta) {
      officialName = meta.officialTitle;
      originalTitle = meta.name;
      season = meta.season;
      isMultiSeason = Boolean(meta.isMultiSeason);
      year = meta.year;
      totalEps = meta.totalEps;
      score = meta.score;
    }
  } catch (err) {
    console.warn("[Bangumi] Search meta match failed:", err);
  }

  // Cascading search with Chinese official title, Japanese original title, and raw user query
  const searchRes = await searchAnimeResources({
    name: officialName,
    japaneseName: originalTitle,
    rawQuery: name,
    source: config.preferred_source || "auto",
  });

  if (searchRes.releases.length === 0) {
    await tg.sendMessage(chatId, `❌ 未找到匹配《*${name}*》的有效资源，请尝试更换关键词。`);
    return;
  }

  const clusters = ReleaseClusterService.clusterReleases(searchRes.releases);
  if (clusters.length === 0) {
    await tg.sendMessage(chatId, `❌ 未能解析出有效版本，请稍后重试。`);
    return;
  }

  // Save session in KV with rich metadata
  const session = await SearchSessionService.saveSession(storage.getKv(), {
    animeName: name,
    officialTitle: officialName,
    originalTitle,
    season,
    isMultiSeason,
    year,
    totalEps,
    score,
    clusters,
  });

  const { text, inline_keyboard } = renderClusterSelectionCard(session);
  await tg.sendMessage(chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard },
  });
}

async function handleSubCommand(
  tg: TelegramService,
  storage: StorageService,
  subService: SubscriptionService,
  chatId: number | string,
  name: string,
  subgroup?: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 `/login` 完成 115 扫码登录！");
    return;
  }

  await tg.sendMessage(chatId, `🔍 正在检索《*${name}*》的元数据与目录...`);

  let officialTitle = name;
  let season = 1;
  let totalEps: number | undefined;

  try {
    const meta = await BangumiService.matchAnime(name, storage.getKv());
    if (meta) {
      officialTitle = meta.officialTitle;
      season = meta.season;
      totalEps = meta.totalEps;
    }
  } catch {}

  const client = new U115Client(config.cookie);
  const rootCid = config.anime_root_cid || "0";
  const rootPath = config.anime_root_path || "";
  const targetCid = await client.ensureAnimeDir(officialTitle, season, rootCid);
  const targetPath = rootPath
    ? `${rootPath}/${officialTitle}/Season ${season}/`
    : `/${officialTitle}/Season ${season}/`;

  await subService.addSubscription({
    animeName: name,
    officialTitle,
    subgroup: subgroup || undefined,
    season,
    targetCid,
    targetPath,
    downloadedEpisodes: [],
    totalEps,
    source: config.preferred_source || "auto",
    status: "active",
  });

  const groupTip = subgroup ? `• *字幕组*：${subgroup}\n` : "• *字幕组*：多源适配 (任意字幕组)\n";
  const epsTip = totalEps ? `• *总集数*：全 ${totalEps} 集\n` : "";

  await tg.sendMessage(
    chatId,
    `🎉 *《${officialTitle}》追更订阅成功！*\n\n` +
      `📺 *目标季度*：Season ${season}\n` +
      `${groupTip}` +
      `${epsTip}` +
      `📁 *保存目录*：\`${targetPath}\`\n\n` +
      `⏰ 系统每 12 小时会自动在云端检测并下载最新发布的单集！`,
    {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: "🔄 立即执行一次巡检",
              callback_data: "check_subs_now",
            },
          ],
        ],
      },
    }
  );
}

async function handleUnsubCommand(
  tg: TelegramService,
  subService: SubscriptionService,
  chatId: number | string,
  name: string
): Promise<void> {
  const success = await subService.removeSubscription(name);
  if (success) {
    await tg.sendMessage(chatId, `🗑️ 已成功取消《*${name}*》的自动追更订阅！`);
  } else {
    await tg.sendMessage(chatId, `⚠️ 未找到匹配《*${name}*》的活跃订阅。请发送 \`/subs\` 查看当前列表。`);
  }
}

async function handleSubsCommand(
  tg: TelegramService,
  subService: SubscriptionService,
  chatId: number | string
): Promise<void> {
  const subs = await subService.getAllSubscriptions();
  const { text, inline_keyboard } = renderSubscriptionList(subs);
  await tg.sendMessage(chatId, text, {
    parse_mode: "Markdown",
    reply_markup: inline_keyboard.length > 0 ? { inline_keyboard } : undefined,
  });
}

async function handleCheckSubCommand(
  tg: TelegramService,
  env: Env,
  chatId: number | string
): Promise<void> {
  await tg.sendMessage(chatId, "🔄 正在巡检所有已订阅番剧的最新发布状态...");
  const res = await SubscriptionScheduler.runCheck(env, chatId);
  const detailStr =
    res.details.length > 0 ? `\n\n📌 *更新详情*：\n` + res.details.map((d) => `• ${d}`).join("\n") : "";

  await tg.sendMessage(
    chatId,
    `✨ *追更巡检完成！*\n\n` +
      `📋 *订阅总数*：${res.total} 部 (本次巡检 ${res.checked} 部)\n` +
      `🆕 *发现更新*：${res.updated} 部 (共新增推送 ${res.newEpisodesCount} 集)${detailStr}\n\n` +
      `下次定时巡检将在 12 小时后自动运行。`
  );
}

async function handleDeleteCommand(
  tg: TelegramService,
  storage: StorageService,
  subService: SubscriptionService,
  chatId: number | string,
  name: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 `/login` 完成 115 扫码登录！");
    return;
  }

  await tg.sendMessage(chatId, `🗑️ 正在从 115 网盘中查找并清理《*${name}*》的目录与离线任务...`);

  const client = new U115Client(config.cookie);
  const rootCid = config.anime_root_cid || "0";

  try {
    const res = await client.deleteAnimeAndTasks(name, rootCid);
    // Also remove from subscription if exists
    await subService.removeSubscription(name);

    await tg.sendMessage(
      chatId,
      `🗑️ *《${res.officialTitle}》清理完成！*\n\n` +
        `📁 *网盘目录*：${res.deletedFolder ? "✅ 已删除并移至回收站" : "未找到对应文件夹"}\n` +
        `📥 *离线任务*：清理了 ${res.deletedTasksCount} 个离线任务\n` +
        `🔔 *追更订阅*：已同步移除\n\n` +
        `115 网盘空间已释放。`
    );
  } catch (err: any) {
    await tg.sendMessage(chatId, `❌ 删除失败：${err.message || String(err)}`);
  }
}

async function handleOrganizeCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string,
  name: string,
  season: number = 1
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 `/login` 完成 115 扫码登录！");
    return;
  }

  await tg.sendMessage(
    chatId,
    `🔄 正在通过 Bangumi 校验并整理《*${name}*》的离线下载文件与目录...`
  );

  const client = new U115Client(config.cookie);
  const rootCid = config.anime_root_cid || "0";

  try {
    const res = await client.organizeSeasonDir(name, season, undefined, rootCid);
    const sampleText =
      res.sampleNames.length > 0
        ? `\n📌 *重命名示例*：\n` + res.sampleNames.map((s) => `• \`${s}\``).join("\n")
        : "";

    await tg.sendMessage(
      chatId,
      `✨ *《${res.officialTitle}》Season ${res.season} 文件整理完成！*\n\n` +
        `📚 *官方译名*：${res.officialTitle}\n` +
        `🔢 *判定季度*：Season ${res.season}\n` +
        `📦 *提取移动文件数*：${res.moved} 个\n` +
        `🏷️ *规范重命名文件数*：${res.renamed} 个${sampleText}\n\n` +
        `📺 目录已保持扁平化规范，电视端挂载（Infuse / Emby / Kodi）即可秒级刮削海报墙！`
    );
  } catch (err: any) {
    await tg.sendMessage(chatId, `❌ 整理文件失败：${err.message || String(err)}`);
  }
}

async function handleDownloadCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string,
  name: string,
  group: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 `/login` 完成 115 扫码登录！");
    return;
  }

  const groupTip = group ? ` (字幕组: *${group}*)` : "";
  await tg.sendMessage(chatId, `🔍 正在检索《*${name}*》${groupTip}...`);

  // 1. Resolve official metadata & Season via Bangumi
  let officialName = name;
  let originalTitle = "";
  let realSeason = 1;
  let isMultiSeason = false;
  let year: string | undefined;
  let totalEps: number | undefined;
  let score: number | undefined;
  let bgmInfoText = "";

  try {
    const bgmMeta = await BangumiService.matchAnime(name, storage.getKv());
    if (bgmMeta) {
      officialName = bgmMeta.officialTitle;
      originalTitle = bgmMeta.name;
      realSeason = bgmMeta.season;
      isMultiSeason = Boolean(bgmMeta.isMultiSeason);
      year = bgmMeta.year;
      totalEps = bgmMeta.totalEps;
      score = bgmMeta.score;

      const yearText = year ? ` (${year})` : "";
      const epsText = totalEps ? `，全 ${totalEps} 集` : "";
      const seasonDisplay = realSeason > 1 ? ` Season ${realSeason}` : isMultiSeason ? ` Season 1` : "";
      bgmInfoText = `\n🏷️ *Bangumi 识别*：《${officialName}》${seasonDisplay}${yearText}${epsText}`;
    }
  } catch (err) {
    console.warn("[Bangumi] Match failed in handleDownloadCommand:", err);
  }

  // 2. Search anime resources across Mikan & DMHY with cascading terms
  const searchResult = await searchAnimeResources({
    name: officialName,
    japaneseName: originalTitle,
    rawQuery: name,
    subgroup: group,
    source: config.preferred_source || "auto",
  });

  const { releases: results, sourceUsed, totalSizeFormatted } = searchResult;

  if (results.length === 0) {
    await tg.sendMessage(
      chatId,
      `❌ 未找到匹配《*${name}*》${group ? ` (字幕组: ${group})` : ""} 的有效资源，请尝试缩短或更换关键词。`
    );
    return;
  }

  // 3. If subgroup was NOT specified and multiple clusters exist, show interactive selection card!
  if (!group) {
    const clusters = ReleaseClusterService.clusterReleases(results);
    if (clusters.length > 1) {
      const session = await SearchSessionService.saveSession(storage.getKv(), {
        animeName: name,
        officialTitle: officialName,
        originalTitle,
        season: realSeason,
        isMultiSeason,
        year,
        totalEps,
        score,
        clusters,
      });

      const { text, inline_keyboard } = renderClusterSelectionCard(session);
      await tg.sendMessage(chatId, text, {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard },
      });
      return;
    }
  }

  // 4. Single group or explicit subgroup: Direct Download
  const sizeText = totalSizeFormatted ? ` (约 *${totalSizeFormatted}*)` : "";
  await tg.sendMessage(
    chatId,
    `📦 找到 *${results.length}* 个有效资源${sizeText}，来自【*${sourceUsed}*】\n正在 115 网盘中创建目录并提交离线任务...`
  );

  const client = new U115Client(config.cookie);
  const rootCid = config.anime_root_cid || "0";
  const rootPath = config.anime_root_path || "";
  const targetCid = await client.ensureAnimeDir(officialName, realSeason, rootCid);

  const magnets = results.map((r) => r.magnet);
  const pushRes = await client.addOfflineTasks(magnets, targetCid);

  if (pushRes.state) {
    const isBatch = results.some((r) => r.isBatch);
    const summaryType = isBatch ? "合集打包" : "单集列表";

    // Check individual task results if available
    let detailedResultText = "";
    if (Array.isArray(pushRes.result)) {
      const successCount = pushRes.result.filter((r: any) => r.state).length;
      const failCount = pushRes.result.length - successCount;
      if (failCount > 0) {
        detailedResultText = `\n⚠️ *注意*：成功 ${successCount} 个，失败 ${failCount} 个`;
      }
    }

    // Display sample episodes/title
    const sampleTitle = results[0].rawTitle;
    const shortTitle = sampleTitle.length > 50 ? sampleTitle.slice(0, 48) + "..." : sampleTitle;
    const savePathDisplay = rootPath
      ? `${rootPath}/${officialName}/Season ${realSeason}/`
      : `/${officialName}/Season ${realSeason}/`;

    await tg.sendMessage(
      chatId,
      `✅ *全部任务已推送到 115 网盘！*\n\n` +
        `🎬 *作品*：《${officialName}》\n` +
        `🌐 *数据来源*：${sourceUsed}${bgmInfoText}\n` +
        `📁 *保存目录*：\`${savePathDisplay}\`\n` +
        `📥 *资源模式*：${summaryType}\n` +
        `🔢 *推送数量*：${magnets.length} 个任务${sizeText}${detailedResultText}\n` +
        `📌 *示例发布*：\`${shortTitle}\`\n\n` +
        `💡 *提示*：下载完成后若需提取子文件夹并批量重命名为刮削格式，可随时发送：\n\`/organize ${officialName}\`\n\n` +
        `📺 电视端挂载（Infuse / Emby / Kodi）刷新后即可直接播放！`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "🔔 订阅此作品自动追更",
                callback_data: `sub_quick:${targetCid}:${officialName}:${group}`,
              },
              {
                text: "🗑️ 撤销/删除",
                callback_data: `ask_delete:${targetCid}:${officialName}`,
              },
            ],
          ],
        },
      }
    );

    // Auto-attempt organizing completed cloud cache downloads in the background
    try {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      await client.organizeSeasonDir(name, realSeason, targetCid, rootCid, officialName);
    } catch {
      // Background auto-organize failure is non-blocking
    }
  } else {
    const errorDetail = pushRes.error_msg || JSON.stringify(pushRes);
    const sampleMagnet = magnets[0] || "无";
    await tg.sendMessage(
      chatId,
      `❌ *推送离线任务失败*\n\n` +
        `⚠️ *错误原因*：${errorDetail}\n` +
        `📁 *目标目录 CID*：\`${targetCid}\`\n` +
        `🔗 *示例磁链*：\`${sampleMagnet}\`\n\n` +
        `💡 提示：如果提示链接错误，请检查 115 账号空间是否充足或 Cookie 是否已过期。`
    );
  }
}

/**
 * Handles direct magnet link offline download submission.
 * Guides first-time user to set up a dedicated magnet folder if not configured.
 */
async function handleDirectMagnetDownload(
  tg: TelegramService,
  storage: StorageService,
  env: Env,
  chatId: number | string,
  rawMagnets: string[],
  detectedHost?: string,
  ctx?: ExecutionContext
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 `/login` 完成 115 扫码登录！");
    return;
  }

  // Normalize all magnet links to 40-char Hex SHA1
  const cleanMagnets = rawMagnets.map((m) => cleanMagnet(m.trim())).filter(Boolean);
  if (cleanMagnets.length === 0) {
    await tg.sendMessage(chatId, "❌ 未能识别到有效的磁力链接。");
    return;
  }

  // Check if user has configured magnet_root_cid
  if (!config.magnet_root_cid) {
    // First-time setup flow: save pending magnets into KV
    await storage.savePendingMagnets(chatId, cleanMagnets);

    await tg.sendMessage(
      chatId,
      `🧲 *检测到 ${cleanMagnets.length} 个磁力下载链接！*\n\n` +
        `由于您是首次使用磁力直下功能，请选择默认保存的专属文件夹：\n\n` +
        `💡 *选项说明*：\n` +
        `1️⃣ *快速创建*：在当前动漫根目录下自动新建并绑定「磁力下载」子文件夹\n` +
        `2️⃣ *自定义浏览*：在 115 网盘目录树中点选已有文件夹`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "⚡ 在动漫目录下新建「磁力下载」并开始",
                callback_data: "set_mag_quick",
              },
            ],
            [
              {
                text: "📂 浏览网盘选择指定文件夹",
                callback_data: "browse_mag_dir:0",
              },
            ],
          ],
        },
      }
    );
    return;
  }

  // Config exists: push immediately to magnet_root_cid
  const client = new U115Client(config.cookie);
  const targetCid = config.magnet_root_cid;
  const targetPath = config.magnet_root_path || "/磁力下载";

  await tg.sendMessage(
    chatId,
    `🧲 正在向 115 提交 *${cleanMagnets.length}* 个磁链离线任务并执行杂鱼广告自动清理...`
  );

  const pushRes = await client.addOfflineTasks(cleanMagnets, targetCid);
  const hashes = cleanMagnets.map((m) => m.replace(/magnet:\?xt=urn:btih:/i, "").slice(0, 40));

  const isAlreadyExists =
    !pushRes.state &&
    (String(pushRes.error_msg || "").includes("存在") ||
      String(pushRes.error_msg || "").includes("已经") ||
      String(pushRes.error_msg || "").includes("重复") ||
      String(pushRes.errcode || "") === "10008");

  if (pushRes.state || isAlreadyExists) {
    // Wait for 115 cloud cache initialization (秒传 / 云端落地)
    await new Promise((resolve) => setTimeout(resolve, 2000));

    // For single magnet link, accurately locate THIS specific task
    let cleanText = "";
    let videoDetailText = "";
    const inlineButtons: InlineKeyboardButton[][] = [];
    let singleTaskInfo: {
      status: "completed" | "downloading" | "failed" | "not_found";
      percentDone?: number;
      video?: any;
      taskFolderCid?: string;
    } | null = null;

    if (cleanMagnets.length === 1) {
      const taskHash = hashes[0];
      const magnetDn = extractMagnetDn(cleanMagnets[0]);
      const taskInfo = await client.findTaskVideoFile(taskHash, targetCid, magnetDn);
      singleTaskInfo = taskInfo;

      if (taskInfo.status === "completed" && taskInfo.video && taskInfo.video.pickcode) {
        // Clean the specific task folder if present, otherwise targetCid
        const cleanStats = await client.cleanJunkAndEmptyFolders(taskInfo.taskFolderCid || targetCid);
        if (cleanStats.deletedJunkCount > 0 || cleanStats.deletedEmptyDirsCount > 0) {
          cleanText =
            `\n🧹 *智能清洗统计*：\n` +
            `• 🗑️ 已移除广告杂鱼：*${cleanStats.deletedJunkCount}* 个文件\n` +
            (cleanStats.deletedEmptyDirsCount > 0
              ? `• 📂 已清理空文件夹：*${cleanStats.deletedEmptyDirsCount}* 个\n`
              : "") +
            `• 🎬 纯净保留媒体：*${cleanStats.preservedVideosCount}* 个视频，*${cleanStats.preservedSubsCount}* 个字幕\n`;
        } else if (cleanStats.preservedVideosCount > 0 || cleanStats.preservedSubsCount > 0) {
          cleanText =
            `\n🧹 *智能清洗统计*：未发现杂鱼广告，纯净保留 *${cleanStats.preservedVideosCount}* 个视频，*${cleanStats.preservedSubsCount}* 个字幕\n`;
        }

        const mainVideo = taskInfo.video;
        const token = await generateStreamToken(mainVideo.pickcode, env.TG_BOT_TOKEN);
        const workerDomain =
          env.WORKER_DOMAIN || config.worker_domain || detectedHost || "play.weitianshu.me";
        const playBase = `https://${workerDomain}/play?p=${encodeURIComponent(mainVideo.pickcode)}&sign=${encodeURIComponent(token)}&n=${encodeURIComponent(mainVideo.name)}`;

        videoDetailText =
          `\n🎬 *主视频*：\`${mainVideo.name}\` (${formatBytes(mainVideo.size) || "未知大小"})\n` +
          `⚡ *状态*：*云端已就绪/下载完成*，已智能清洗完毕\n`;

        inlineButtons.push([
          {
            text: "🍿 调起本地播放器 (自适应识别)",
            url: playBase,
          },
        ]);
        inlineButtons.push([
          {
            text: "🍎 IINA (Mac)",
            url: `${playBase}&player=iina`,
          },
          {
            text: "📱 nPlayer (iOS/安卓)",
            url: `${playBase}&player=nplayer`,
          },
        ]);
      } else if (taskInfo.status === "downloading") {
        videoDetailText = `\n⏳ *任务状态*：*115 后台离线下载中* (${taskInfo.percentDone ?? 0}%)\n💡 提示：该资源非云端秒传，115 正在拉取数据，下载完成后即可直接播放。\n`;
        inlineButtons.push([
          {
            text: "🔄 刷新下载进度 / 播放",
            callback_data: `check_mag:${taskHash}`,
          },
        ]);
      } else if (taskInfo.status === "failed") {
        videoDetailText = `\n⚠️ *任务状态*：*离线下载失败* (${taskInfo.error_msg || "未知错误"})\n`;
      } else {
        videoDetailText = `\n⏳ *任务状态*：*已加入 115 离线队列*，等待云端处理落地。\n`;
        inlineButtons.push([
          {
            text: "🔄 刷新下载进度 / 播放",
            callback_data: `check_mag:${taskHash}`,
          },
        ]);
      }
    } else {
      // Multiple magnets: clean targetCid
      const cleanStats = await client.cleanJunkAndEmptyFolders(targetCid);
      if (cleanStats.deletedJunkCount > 0 || cleanStats.deletedEmptyDirsCount > 0) {
        cleanText =
          `\n🧹 *智能清洗统计*：已清理 ${cleanStats.deletedJunkCount} 个垃圾广告文件\n`;
      }
    }

    inlineButtons.push([
      {
        text: "🗑️ 撤销/删除此任务",
        callback_data: `del_task:${hashes.join(",")}`,
      },
      {
        text: "⚙️ 修改磁力保存目录",
        callback_data: `browse_mag_dir:${targetCid}`,
      },
    ]);

    const playTip =
      inlineButtons.length > 2
        ? `\n\n🍿 *点击下方按钮可直接在本地播放器中串流播放！*`
        : `\n\n💡 若任务处于后台下载中，下载完成后即可点击「🔄 刷新下载进度 / 播放」直接拉起播放。`;

    const titlePrefix = isAlreadyExists
      ? "✅ *115 离线任务已同步并完成杂鱼清理！*"
      : "✅ *已成功提交 115 磁力离线下载并完成杂鱼清理！*";

    const msgId = await tg.sendMessageGetId(
      chatId,
      `${titlePrefix}\n\n` +
        `📁 *保存目录*：\`${targetPath}\`\n` +
        `🔢 *任务数量*：${cleanMagnets.length} 个离线任务\n` +
        `${videoDetailText}` +
        `${cleanText}\n` +
        `🔗 *任务列表*：\n` +
        cleanMagnets.slice(0, 3).map((m) => `• \`${m.slice(0, 55)}...\``).join("\n") +
        (cleanMagnets.length > 3 ? `\n• ...等共 ${cleanMagnets.length} 个任务` : "") +
        `${playTip}`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: inlineButtons,
        },
      }
    );

    // If single task is currently downloading, automatically poll in background for up to 40s (8 * 5s)
    if (ctx && msgId && cleanMagnets.length === 1 && singleTaskInfo?.status === "downloading") {
      ctx.waitUntil(
        pollMagnetTaskUntilComplete(
          tg,
          client,
          chatId,
          msgId,
          hashes[0],
          targetCid,
          targetPath,
          extractMagnetDn(cleanMagnets[0]),
          env,
          detectedHost
        )
      );
    }
  } else {
    await tg.sendMessage(
      chatId,
      `❌ *推送离线任务失败*\n\n` +
        `⚠️ *错误原因*：${pushRes.error_msg || "未知错误"}\n` +
        `📁 *目标目录*：\`${targetPath}\``
    );
  }
}

/**
 * Automatically polls a single magnet offline task for up to 40 seconds.
 * If completed within this window, updates the Telegram message in-place with video details and player links.
 */
async function pollMagnetTaskUntilComplete(
  tg: TelegramService,
  client: U115Client,
  chatId: number | string,
  messageId: number,
  taskHash: string,
  targetCid: string,
  targetPath: string,
  magnetDn?: string,
  env?: Env,
  detectedHost?: string
): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    try {
      const taskInfo = await client.findTaskVideoFile(taskHash, targetCid, magnetDn);
      if (taskInfo.status === "completed" && taskInfo.video && taskInfo.video.pickcode) {
        const cleanStats = await client.cleanJunkAndEmptyFolders(taskInfo.taskFolderCid || targetCid);
        let cleanText = "";
        if (cleanStats.deletedJunkCount > 0 || cleanStats.deletedEmptyDirsCount > 0) {
          cleanText =
            `\n🧹 *智能清洗统计*：\n` +
            `• 🗑️ 已移除广告杂鱼：*${cleanStats.deletedJunkCount}* 个文件\n` +
            (cleanStats.deletedEmptyDirsCount > 0
              ? `• 📂 已清理空文件夹：*${cleanStats.deletedEmptyDirsCount}* 个\n`
              : "") +
            `• 🎬 纯净保留媒体：*${cleanStats.preservedVideosCount}* 个视频，*${cleanStats.preservedSubsCount}* 个字幕\n`;
        } else if (cleanStats.preservedVideosCount > 0 || cleanStats.preservedSubsCount > 0) {
          cleanText =
            `\n🧹 *智能清洗统计*：未发现杂鱼广告，纯净保留 *${cleanStats.preservedVideosCount}* 个视频，*${cleanStats.preservedSubsCount}* 个字幕\n`;
        }

        const mainVideo = taskInfo.video;
        const token = await generateStreamToken(mainVideo.pickcode, env?.TG_BOT_TOKEN || "");
        const workerDomain =
          env?.WORKER_DOMAIN || detectedHost || "play.weitianshu.me";
        const playBase = `https://${workerDomain}/play?p=${encodeURIComponent(mainVideo.pickcode)}&sign=${encodeURIComponent(token)}&n=${encodeURIComponent(mainVideo.name)}`;

        const inlineButtons: InlineKeyboardButton[][] = [
          [
            {
              text: "🍿 调起本地播放器 (自适应识别)",
              url: playBase,
            },
          ],
          [
            {
              text: "🍎 IINA (Mac)",
              url: `${playBase}&player=iina`,
            },
            {
              text: "📱 nPlayer (iOS/安卓)",
              url: `${playBase}&player=nplayer`,
            },
          ],
          [
            {
              text: "🗑️ 撤销/删除此任务",
              callback_data: `del_task:${taskHash}`,
            },
            {
              text: "⚙️ 修改磁力保存目录",
              callback_data: `browse_mag_dir:${targetCid}`,
            },
          ],
        ];

        const updatedText =
          `🎉 *115 磁力离线下载已完成并已完成杂鱼清理！*\n\n` +
          `📁 *保存目录*：\`${targetPath}\`\n` +
          `🎬 *主视频*：\`${mainVideo.name}\` (${formatBytes(mainVideo.size) || "未知大小"})\n` +
          `⚡ *状态*：*云端已就绪*，已智能清洗完毕\n` +
          `${cleanText}\n` +
          `🍿 *点击下方按钮可直接调起本地高清播放器！*`;

        await tg.editMessageText(chatId, messageId, updatedText, {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: inlineButtons },
        });
        break;
      }
    } catch (err) {
      console.error("[pollMagnetTaskUntilComplete] Poller exception:", err);
    }
  }
}

/**
 * Handles /checkmag or /tasks command to inspect current offline tasks and directly play completed ones.
 */
async function handleCheckMagCommand(
  tg: TelegramService,
  storage: StorageService,
  env: Env,
  chatId: number | string,
  detectedHost?: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 尚未登录 115，请发送 `/login` 扫码登录。");
    return;
  }

  const client = new U115Client(config.cookie);
  const tasks = await client.getOfflineTasks();

  if (!tasks || tasks.length === 0) {
    await tg.sendMessage(chatId, "📭 当前 115 中没有活跃的离线下载任务。");
    return;
  }

  let text = `📋 *115 离线任务列表 (共 ${tasks.length} 个)*：\n\n`;
  const keyboard: InlineKeyboardButton[][] = [];

  for (const t of tasks.slice(0, 8)) {
    const name = t.name || t.info_hash || "未知任务";
    const percent = typeof t.percentDone === "number" ? t.percentDone : 0;
    const isDone = t.status === 2 || percent === 100;
    const isFailed = t.status === -1;
    const statusText = isDone ? "✅ 已完成" : isFailed ? "❌ 失败" : `⏳ 下载中 (${percent}%)`;
    const taskHash = String(t.info_hash || "").toLowerCase();

    text += `• *${name.slice(0, 35)}${name.length > 35 ? "..." : ""}*\n  状态: ${statusText}\n\n`;

    if (taskHash) {
      keyboard.push([
        {
          text: isDone ? `🍿 播放: ${name.slice(0, 18)}` : `🔄 刷新: ${name.slice(0, 18)}`,
          callback_data: `check_mag:${taskHash}`,
        },
      ]);
    }
  }

  await tg.sendMessage(chatId, text, {
    parse_mode: "Markdown",
    reply_markup: keyboard.length > 0 ? { inline_keyboard: keyboard } : undefined,
  });
}

/**
 * Handles /setmagnet command to configure dedicated folder for direct magnet downloads.
 */
async function handleSetMagnetCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string,
  rawPath: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 `/login` 完成 115 扫码登录！");
    return;
  }

  const client = new U115Client(config.cookie);

  if (!rawPath) {
    // Interactive button directory browser for magnet
    const currentCid = config.magnet_root_cid || config.anime_root_cid || "0";
    const { text, inline_keyboard } = await renderFolderBrowser(client, currentCid, "magnet");
    await tg.sendMessage(chatId, text, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard },
    });
    return;
  }

  // Direct text path resolution (e.g. /影视/磁力下载)
  await tg.sendMessage(chatId, `🔄 正在解析并创建 115 磁力目录：\`${rawPath}\`...`);
  try {
    const resolved = await client.resolvePathToCid(rawPath, "0");
    const updatedConfig: UserConfig = {
      ...config,
      magnet_root_cid: resolved.cid,
      magnet_root_path: resolved.path,
      updated_at: new Date().toISOString(),
    };

    await storage.saveUserConfig(updatedConfig);

    await tg.sendMessage(
      chatId,
      `🎉 *磁力直下默认保存目录设置成功！*\n\n` +
        `📁 *保存路径*：\`${resolved.path}\`\n` +
        `🔢 *目录 CID*：\`${resolved.cid}\`\n\n` +
        `以后所有直接发送的磁力链接将自动下载到该目录。`
    );
  } catch (err: any) {
    await tg.sendMessage(chatId, `❌ 设置目录失败：${err.message || String(err)}`);
  }
}
