import { Env, TelegramMessage } from "../types";
import { StorageService } from "../services/storage";
import { SubscriptionService } from "../services/subscription";
import { TelegramService } from "../services/telegram";

// Sub-modules
import {
  sendHelpMessage,
  handleLoginCommand,
  handleStatusCommand,
  handleSetDomainCommand,
  handleSourceCommand,
} from "./messages/system";

import {
  handleDirectMagnetDownload,
  handleSetMagnetCommand,
  handleCheckMagCommand,
  pollMagnetTaskUntilComplete,
} from "./messages/magnet";

import {
  handleSearchCommand,
  handleDownloadCommand,
} from "./messages/anime";

import {
  handleSubCommand,
  handleUnsubCommand,
  handleSubsCommand,
  handleCheckSubCommand,
} from "./messages/subscription";

import {
  handleSetPathCommand,
  handleOrganizeCommand,
  handleDeleteCommand,
} from "./messages/organize";

// Re-export all handlers for seamless backward compatibility
export {
  sendHelpMessage,
  handleLoginCommand,
  handleStatusCommand,
  handleSetDomainCommand,
  handleSourceCommand,
  handleDirectMagnetDownload,
  handleSetMagnetCommand,
  handleCheckMagCommand,
  pollMagnetTaskUntilComplete,
  handleSearchCommand,
  handleDownloadCommand,
  handleSubCommand,
  handleUnsubCommand,
  handleSubsCommand,
  handleCheckSubCommand,
  handleSetPathCommand,
  handleOrganizeCommand,
  handleDeleteCommand,
};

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

  // Command: /checkmag or /tasks
  if (text === "/checkmag" || text === "/tasks") {
    await handleCheckMagCommand(tg, storage, env, chatId, detectedHost);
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

  // Command: /search <作品名>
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
