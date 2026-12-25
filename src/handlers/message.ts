import { Env, TelegramMessage } from "../types";
import { StorageService } from "../services/storage";
import { SubscriptionService } from "../services/subscription";
import { escapeHtml, TelegramService } from "../services/telegram";
import { extractExplicitSeason } from "../services/u115/organize";
import { isAuthorizedAdminUser } from "./magnetShared";
import { getPlayDomain } from "./stream";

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
  handleSummaryCommand,
  handleSubEditCommand,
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
  handleSummaryCommand,
  handleSubEditCommand,
  handleSetPathCommand,
  handleOrganizeCommand,
  handleDeleteCommand,
};

const KNOWN_SUBGROUPS = new Set([
  "lolihouse",
  "lilith-raws",
  "nc-raws",
  "vcb-studio",
  "vcb",
  "sweetsub",
  "nekomoe",
  "sakurato",
  "ani",
  "xksub",
  "opfans",
  "dhr",
  "airota",
  "mingy",
  "kirara",
  "喵萌奶茶屋",
  "喵萌production",
  "爱恋字幕社",
  "极影字幕社",
  "动漫国字幕组",
  "天使动漫",
  "悠哈璃羽字幕社",
  "诸神字幕组",
  "幻樱字幕组",
  "澄空学园",
  "千夏字幕组",
  "桜都字幕组",
  "北宇治字幕组",
  "豌豆字幕组",
  "拨雪寻春",
  "霜庭云花",
  "梦蓝字幕组",
  "轻之国度",
  "华盟字幕社",
  "雪飘工作室",
  "风车字幕组",
  "幻之字幕组",
  "星空字幕组",
  "云光字幕组",
  "白恋字幕组",
  "织梦字幕组",
]);

const EXPLICIT_SUBGROUP_SUFFIX_RE = /(?:字幕组|字幕社|汉化组|压制组|[-_](?:raws?|subs?))$/i;
const SEASON_MARKER_TOKEN_RE =
  /^(?:第[一二三四五六七八九十\d]+[季期部]|s\d{1,2}|season|part|cour|vol\.?\d{0,2}|final|最终季|完结篇|剧场版|ova|oad|sp|\d{1,2}(?:st|nd|rd|th)?)$/i;
const NON_GROUP_BRACKET_RE =
  /^(?:\d{4}|(?:2160|1080|720|480)[pi]|4k|s\d{1,2}|season\s*\d{1,2}|第[一二三四五六七八九十\d]+[季期部]|ova|oad|sp|movie|剧场版)$/i;

function stripOuterQuotes(value: string): string {
  const s = value.trim();
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("“") && s.endsWith("”")) ||
    (s.startsWith("「") && s.endsWith("」")) ||
    (s.startsWith("『") && s.endsWith("』")) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function stripOptionalBrackets(value: string): string {
  const s = value.trim();
  if ((s.startsWith("[") && s.endsWith("]")) || (s.startsWith("【") && s.endsWith("】"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function isKnownOrExplicitSubgroup(token: string): boolean {
  const clean = stripOptionalBrackets(token);
  if (!clean || SEASON_MARKER_TOKEN_RE.test(clean)) return false;
  return KNOWN_SUBGROUPS.has(clean.toLowerCase()) || EXPLICIT_SUBGROUP_SUFFIX_RE.test(clean);
}

/**
 * Extracts raw magnet URIs in any parameter order (e.g. `magnet:?dn=...&xt=urn:btih:...`).
 */
export function extractRawMagnetLinks(text: string): string[] {
  if (!text) return [];
  const candidates = text.match(/magnet:\?[^\s"<>]+/gi) || [];
  return candidates
    .map((m) => m.replace(/[,;。，！!]+$/, ""))
    .filter((m) => /[?&]xt=urn:btih:/i.test(m));
}

/**
 * Parses anime title and optional subtitle group without breaking multi-word titles
 * (e.g. `SPY x FAMILY`, `葬送的芙莉莲 第二季`, `Re Zero`), supporting quotes, `|`, and `[group]`.
 */
export function parseAnimeAndSubgroupInput(raw: string): {
  animeName: string;
  subgroup: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { animeName: "", subgroup: "" };
  }

  // 1. Explicit pipe separator: `Title | Group`
  const pipeIdx = trimmed.indexOf("|");
  if (pipeIdx !== -1) {
    const animeName = stripOuterQuotes(trimmed.slice(0, pipeIdx));
    const subgroup = stripOptionalBrackets(stripOuterQuotes(trimmed.slice(pipeIdx + 1)));
    return { animeName, subgroup };
  }

  // 2. Leading quoted title: `"SPY x FAMILY" LoliHouse` or `「葬送的芙莉莲 第二季」 喵萌`
  const quoteMatch =
    trimmed.match(/^"([^"]+)"(?:\s+([\s\S]*))?$/) ||
    trimmed.match(/^“([^”]+)”(?:\s+([\s\S]*))?$/) ||
    trimmed.match(/^「([^」]+)」(?:\s+([\s\S]*))?$/) ||
    trimmed.match(/^『([^』]+)』(?:\s+([\s\S]*))?$/) ||
    trimmed.match(/^'([^']+)'(?:\s+([\s\S]*))?$/);
  if (quoteMatch) {
    const animeName = quoteMatch[1].trim();
    const subgroup = quoteMatch[2] ? stripOptionalBrackets(quoteMatch[2]) : "";
    return { animeName, subgroup };
  }

  // 3. Explicit trailing bracketed subgroup: `SPY x FAMILY [LoliHouse]`
  const bracketMatch = trimmed.match(/^(.*?)\s*[\[【]([^\]】]+)[\]】]\s*$/);
  if (
    bracketMatch &&
    bracketMatch[1].trim() &&
    !NON_GROUP_BRACKET_RE.test(bracketMatch[2].trim())
  ) {
    return {
      animeName: bracketMatch[1].trim(),
      subgroup: bracketMatch[2].trim(),
    };
  }

  // 4. Unquoted multi-word input: only peel last token if it is a known/explicit fansub group
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length >= 2) {
    const lastToken = tokens[tokens.length - 1];
    if (isKnownOrExplicitSubgroup(lastToken)) {
      return {
        animeName: tokens.slice(0, -1).join(" "),
        subgroup: stripOptionalBrackets(lastToken),
      };
    }
  }

  return { animeName: trimmed, subgroup: "" };
}

/**
 * Parses `/organize <name> [season]` arguments without splitting multi-word titles.
 */
export function parseOrganizeInput(raw: string): { name: string; season: number } {
  const trimmed = raw.trim();
  if (!trimmed) return { name: "", season: 1 };

  const pipeIdx = trimmed.indexOf("|");
  if (pipeIdx !== -1) {
    const name = stripOuterQuotes(trimmed.slice(0, pipeIdx));
    const right = trimmed.slice(pipeIdx + 1).trim();
    const seasonNum = parseInt(right, 10);
    return {
      name,
      season: Number.isFinite(seasonNum) && seasonNum >= 1 ? seasonNum : extractExplicitSeason(name) ?? 1,
    };
  }

  const quoteMatch =
    trimmed.match(/^"([^"]+)"(?:\s+([\s\S]*))?$/) ||
    trimmed.match(/^“([^”]+)”(?:\s+([\s\S]*))?$/) ||
    trimmed.match(/^「([^」]+)」(?:\s+([\s\S]*))?$/) ||
    trimmed.match(/^『([^』]+)』(?:\s+([\s\S]*))?$/) ||
    trimmed.match(/^'([^']+)'(?:\s+([\s\S]*))?$/);
  if (quoteMatch) {
    const name = quoteMatch[1].trim();
    const seasonNum = quoteMatch[2] ? parseInt(quoteMatch[2].trim(), 10) : NaN;
    return {
      name,
      season: Number.isFinite(seasonNum) && seasonNum >= 1 ? seasonNum : extractExplicitSeason(name) ?? 1,
    };
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length >= 2) {
    const last = tokens[tokens.length - 1];
    const prev = tokens[tokens.length - 2];
    if (/^\d{1,2}$/.test(last) && !/^(?:season|part|cour|vol\.?|s|第)$/i.test(prev)) {
      const seasonNum = parseInt(last, 10);
      if (seasonNum >= 1 && seasonNum <= 20) {
        return {
          name: tokens.slice(0, -1).join(" "),
          season: seasonNum,
        };
      }
    }
  }

  return {
    name: trimmed,
    season: extractExplicitSeason(trimmed) ?? 1,
  };
}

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

  // Fail-closed Access Control: reject when TG_ADMIN_ID is unset, placeholder, or mismatched
  if (!isAuthorizedAdminUser(env, userId)) {
    await tg.sendMessage(chatId, "⛔ 抱歉，该机器人为私有专用。", { parse_mode: "HTML" });
    return;
  }

  if (!text) return;

  // 1. Priority Check: Direct magnet links (single or multiple, any query parameter order)
  const magnetMatches = extractRawMagnetLinks(text);
  if (magnetMatches.length > 0) {
    await handleDirectMagnetDownload(tg, storage, env, chatId, magnetMatches, detectedHost, ctx);
    return;
  }

  // 2. Slash Commands (strip optional @BotUsername suffix & enforce exact command boundaries)
  if (text.startsWith("/")) {
    const cmdMatch = text.match(/^\/([a-zA-Z0-9_]+)(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]*))?$/);
    if (!cmdMatch) {
      await tg.sendMessage(
        chatId,
        "❓ 未识别的指令格式，请发送 <code>/help</code> 查看支持的指令。",
        { parse_mode: "HTML" }
      );
      return;
    }

    const cmd = `/${cmdMatch[1].toLowerCase()}`;
    const args = (cmdMatch[2] || "").trim();

    switch (cmd) {
      case "/start":
      case "/help":
        await sendHelpMessage(tg, chatId);
        return;

      case "/login":
        await handleLoginCommand(tg, storage, chatId);
        return;

      case "/status":
        await handleStatusCommand(tg, storage, subService, chatId, env, detectedHost);
        return;

      case "/setdomain":
      case "/domain":
        await handleSetDomainCommand(tg, storage, env, chatId, args, detectedHost);
        return;

      case "/setwebhook": {
        if (!args && !detectedHost) {
          await tg.sendMessage(
            chatId,
            "❌ 未指定 Webhook URL 且无法自动识别当前域名，请发送：<code>/setwebhook https://your-domain/webhook</code>",
            { parse_mode: "HTML" }
          );
          return;
        }
        const targetWebhook = args || `https://${detectedHost}/webhook`;
        const webhookSecret = (env as any).TG_WEBHOOK_SECRET as string | undefined;
        const res = await tg.setWebhook(targetWebhook, webhookSecret);
        if (res.ok) {
          const config = await storage.getUserConfig();
          const playHost = getPlayDomain(env, config, detectedHost);
          await tg.sendMessage(
            chatId,
            `✅ <b>Telegram Webhook 已成功设置！</b>\n\n` +
              `🔗 <b>Webhook 地址</b>：<code>${escapeHtml(targetWebhook)}</code>\n` +
              (detectedHost ? `🌐 <b>当前 API 域名</b>：<code>${escapeHtml(detectedHost)}</code>\n` : "") +
              (playHost ? `🎬 <b>流媒体播放域名</b>：<code>${escapeHtml(playHost)}</code>\n` : "") +
              `🔐 <b>Webhook Secret</b>：${webhookSecret ? "已启用" : "未配置"}`,
            { parse_mode: "HTML" }
          );
        } else {
          await tg.sendMessage(
            chatId,
            `❌ Webhook 切换失败：${escapeHtml(res.description || "未知错误")}`,
            { parse_mode: "HTML" }
          );
        }
        return;
      }

      case "/webhookinfo": {
        const info = await tg.getWebhookInfo();
        const infoText =
          info.ok && info.result
            ? `📡 <b>Telegram Webhook 状态</b>：\n` +
              `• 🔗 URL: <code>${escapeHtml(info.result.url || "未设置")}</code>\n` +
              `• 📦 待处理 Update 数: <b>${info.result.pending_update_count ?? 0}</b>\n` +
              `• ⚡ 自定义证书: <b>${info.result.has_custom_certificate ? "是" : "否"}</b>\n` +
              (info.result.last_error_message
                ? `• ⚠️ 最近报错: <code>${escapeHtml(info.result.last_error_message)}</code>\n`
                : `• ✨ 状态: <b>正常运转中</b>\n`)
            : `❌ 获取 Webhook 信息失败：${escapeHtml(info.description || "未知错误")}`;
        await tg.sendMessage(chatId, infoText, { parse_mode: "HTML" });
        return;
      }

      case "/checkmag":
      case "/tasks":
        await handleCheckMagCommand(tg, storage, env, chatId, detectedHost);
        return;

      case "/source":
        await handleSourceCommand(tg, storage, chatId, args.toLowerCase());
        return;

      case "/setpath":
      case "/folder":
        await handleSetPathCommand(tg, storage, chatId, args);
        return;

      case "/setmagnet":
      case "/magnetpath":
        await handleSetMagnetCommand(tg, storage, chatId, args);
        return;

      case "/search":
        if (!args) {
          await tg.sendMessage(
            chatId,
            "💡 请输入要搜索的动漫名称，例如：<code>/search 葬送的芙莉莲</code> 或 <code>/search SPY x FAMILY</code>",
            { parse_mode: "HTML" }
          );
          return;
        }
        await handleSearchCommand(tg, storage, chatId, args);
        return;

      case "/sub":
      case "/subscribe": {
        if (!args) {
          await tg.sendMessage(
            chatId,
            "💡 请输入要订阅追更的动漫名称，例如：\n• <code>/sub 葬送的芙莉莲 喵萌奶茶屋</code>\n• <code>/sub \"SPY x FAMILY\" LoliHouse</code>\n• 查看当前订阅列表请发送 <code>/subs</code>",
            { parse_mode: "HTML" }
          );
          return;
        }
        const { animeName, subgroup } = parseAnimeAndSubgroupInput(args);
        if (!animeName) {
          await tg.sendMessage(
            chatId,
            "💡 请输入有效的动漫名称，例如：<code>/sub 葬送的芙莉莲 喵萌奶茶屋</code>",
            { parse_mode: "HTML" }
          );
          return;
        }
        await handleSubCommand(tg, storage, subService, chatId, animeName, subgroup);
        return;
      }

      case "/unsub":
      case "/unsubscribe":
        if (!args) {
          await tg.sendMessage(
            chatId,
            "💡 请输入要取消订阅的动漫名称，例如：<code>/unsub 葬送的芙莉莲</code>",
            { parse_mode: "HTML" }
          );
          return;
        }
        await handleUnsubCommand(tg, subService, chatId, args);
        return;

      case "/subs":
      case "/sublist":
        await handleSubsCommand(tg, subService, chatId, storage);
        return;

      case "/summary":
      case "/subsummary":
      case "/report":
        await handleSummaryCommand(tg, subService, storage, chatId);
        return;

      case "/subedit":
        if (!args) {
          await tg.sendMessage(
            chatId,
            "💡 请输入作品名和待修改参数，例如：\n" +
              "• <code>/subedit 葬送的芙莉莲 group=喵萌奶茶屋</code>\n" +
              "• <code>/subedit \"SPY x FAMILY\" group=auto quality=1080p lang=CHS_JP offset=0 start=1</code>\n" +
              "• 解锁字幕组：<code>group=auto</code>，多季消歧可加 <code>season=2</code>",
            { parse_mode: "HTML" }
          );
          return;
        }
        await handleSubEditCommand(tg, subService, storage, chatId, args);
        return;

      case "/checksub":
      case "/check":
        await handleCheckSubCommand(tg, env, chatId);
        return;

      case "/delete":
      case "/rm":
        if (!args) {
          await tg.sendMessage(
            chatId,
            "💡 请输入要删除的动漫名称，例如：<code>/delete 猫与龙</code>",
            { parse_mode: "HTML" }
          );
          return;
        }
        await handleDeleteCommand(tg, storage, subService, chatId, args);
        return;

      case "/organize":
      case "/rename":
      case "/clean": {
        if (!args) {
          await tg.sendMessage(
            chatId,
            "💡 请输入要整理规整的动漫名称，例如：<code>/organize 猫与龙</code> 或 <code>/organize SPY x FAMILY 2</code>",
            { parse_mode: "HTML" }
          );
          return;
        }
        const { name, season } = parseOrganizeInput(args);
        await handleOrganizeCommand(tg, storage, chatId, name, season);
        return;
      }

      case "/dl": {
        if (!args) {
          await tg.sendMessage(
            chatId,
            "💡 请输入动漫名称，例如：\n• <code>/dl 葬送的芙莉莲 喵萌奶茶屋</code>\n• <code>/dl \"SPY x FAMILY\" LoliHouse</code>\n• <code>/dl SPY x FAMILY | LoliHouse</code>",
            { parse_mode: "HTML" }
          );
          return;
        }
        const { animeName, subgroup } = parseAnimeAndSubgroupInput(args);
        if (!animeName) {
          await tg.sendMessage(
            chatId,
            "💡 请输入有效的动漫名称，例如：<code>/dl 葬送的芙莉莲 喵萌奶茶屋</code>",
            { parse_mode: "HTML" }
          );
          return;
        }
        await handleDownloadCommand(tg, storage, chatId, animeName, subgroup);
        return;
      }

      default:
        await tg.sendMessage(
          chatId,
          `❓ 未知指令 <code>${escapeHtml(cmd)}</code>，请发送 <code>/help</code> 查看支持的指令列表。`,
          { parse_mode: "HTML" }
        );
        return;
    }
  }

  // 3. Natural language query: <name> [optional subgroup via quote / pipe / known group]
  const { animeName, subgroup } = parseAnimeAndSubgroupInput(text);
  if (!animeName) return;
  await handleDownloadCommand(tg, storage, chatId, animeName, subgroup);
}
