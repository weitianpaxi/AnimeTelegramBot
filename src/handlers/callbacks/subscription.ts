import { AnimeSubscription, Env, InlineKeyboardButton } from "../../types";
import { StorageService } from "../../services/storage";
import { SubscriptionService } from "../../services/subscription";
import { escapeHtml, TelegramService } from "../../services/telegram";
import { BangumiService } from "../../services/bangumi";
import { SubscriptionScheduler } from "../../services/scheduler";
import { U115Client } from "../../services/u115";
import {
  getUtf8ByteLength,
  SubQuickActionPayload,
  TELEGRAM_MAX_CALLBACK_BYTES,
} from "../magnetShared";

export function renderSubscriptionList(subs: AnimeSubscription[]): {
  text: string;
  inline_keyboard: InlineKeyboardButton[][];
} {
  if (subs.length === 0) {
    return {
      text: "📋 <b>当前暂无追更订阅</b>\n\n发送 <code>/sub 作品名 [字幕组]</code> 即可开启新番自动追更！",
      inline_keyboard: [],
    };
  }

  let text = `📋 <b>当前正在追更的动漫列表 (共 ${subs.length} 部)</b>：\n\n`;
  const keyboard: InlineKeyboardButton[][] = [];

  subs.forEach((sub, idx) => {
    const statusIcon =
      sub.status === "active" ? "🟢 追更中" : sub.status === "paused" ? "⏸️ 已暂停" : "🎊 已完结";
    const groupStr = sub.subgroup
      ? `• 字幕组：<b>${escapeHtml(sub.subgroup)}</b>\n`
      : `• 字幕组：<b>多源适配</b>\n`;
    const epsStr = sub.totalEps
      ? `已下载 ${sub.downloadedEpisodes.length} / 全 ${sub.totalEps} 集`
      : `已下载 ${sub.downloadedEpisodes.length} 集`;
    const lastCheckStr = sub.lastCheckedAt
      ? new Date(sub.lastCheckedAt).toLocaleString("zh-CN", {
          timeZone: "Asia/Shanghai",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        })
      : "未检查";

    text +=
      `${idx + 1}. 🎬 <b>《${escapeHtml(sub.officialTitle)}》</b> (Season ${sub.season})\n` +
      `   ${groupStr}` +
      `   • 进度：${epsStr} | 状态：${statusIcon}\n` +
      `   • 上次巡检：${escapeHtml(lastCheckStr)}\n\n`;

    const toggleText = sub.status === "active" ? "⏸️ 暂停" : "▶️ 恢复";
    const shortName =
      sub.officialTitle.length > 7 ? sub.officialTitle.slice(0, 6) + ".." : sub.officialTitle;

    keyboard.push([
      {
        text: `${toggleText} 《${shortName}》`,
        callback_data: `toggle_sub:${sub.id}`,
      },
      {
        text: `🗑️ 取消订阅`,
        callback_data: `unsub_btn:${sub.id}`,
      },
    ]);
  });

  text += `💡 系统每 12 小时（每天 2 次）自动轮询下载最新剧集并规范重命名！您也可以随时发送 <code>/checksub</code> 立即检查。`;

  keyboard.push([
    {
      text: "🔄 立即全量追更巡检",
      callback_data: "check_subs_now",
    },
  ]);

  return { text, inline_keyboard: keyboard };
}

/**
 * Ensures any legacy oversized subscription IDs stay strictly <= 64 UTF-8 bytes using ActionSession.
 */
export async function ensureCompactSubscriptionKeyboard(
  keyboard: InlineKeyboardButton[][],
  storage?: StorageService
): Promise<InlineKeyboardButton[][]> {
  if (!storage) return keyboard;
  return Promise.all(
    keyboard.map((row) =>
      Promise.all(
        row.map(async (btn) => {
          if (!btn.callback_data || getUtf8ByteLength(btn.callback_data) <= TELEGRAM_MAX_CALLBACK_BYTES) {
            return btn;
          }
          if (btn.callback_data.startsWith("toggle_sub:")) {
            const subId = btn.callback_data.replace("toggle_sub:", "");
            const actionId = await storage.saveActionSession<{ subId: string }>({ subId });
            return { ...btn, callback_data: `tgl_s:${actionId}` };
          }
          if (btn.callback_data.startsWith("unsub_btn:")) {
            const subId = btn.callback_data.replace("unsub_btn:", "");
            const actionId = await storage.saveActionSession<{ subId: string }>({ subId });
            return { ...btn, callback_data: `uns_s:${actionId}` };
          }
          return btn;
        })
      )
    )
  );
}

export async function handleListSubsCallback(
  tg: TelegramService,
  subService: SubscriptionService,
  callbackId: string,
  chatId: number | string | undefined,
  storage?: StorageService
): Promise<void> {
  const subs = await subService.getAllSubscriptions();
  const rendered = renderSubscriptionList(subs);
  const inline_keyboard = await ensureCompactSubscriptionKeyboard(
    rendered.inline_keyboard,
    storage
  );

  await tg.answerCallbackQuery(callbackId);
  if (chatId) {
    await tg.sendMessage(chatId, rendered.text, {
      parse_mode: "HTML",
      reply_markup: inline_keyboard.length > 0 ? { inline_keyboard } : undefined,
    });
  }
}

export async function handleSubQuickCallback(
  tg: TelegramService,
  storage: StorageService,
  subService: SubscriptionService,
  callbackId: string,
  chatId: number | string | undefined,
  data: string
): Promise<void> {
  let cid = "";
  let animeName = "";
  let officialName = "";
  let japaneseName: string | undefined;
  let subgroup: string | undefined;
  let season = 1;
  let totalEps: number | undefined;

  if (data.startsWith("sub_q:")) {
    const actionId = data.replace("sub_q:", "").trim();
    const payload = await storage.getActionSession<SubQuickActionPayload>(actionId);
    if (!payload) {
      await tg.answerCallbackQuery(callbackId, "❌ 该操作会话已过期，请重新搜索或使用 /sub 指令", true);
      return;
    }
    cid = payload.cid || "";
    animeName = payload.animeName;
    officialName = payload.officialTitle || payload.animeName;
    japaneseName = payload.japaneseName;
    subgroup = payload.subgroup || undefined;
    season = payload.season || 1;
    totalEps = payload.totalEps;
  } else {
    // Legacy fallback for pre-migration buttons
    const parts = data.replace("sub_quick:", "").split(":");
    cid = parts[0] || "";
    animeName = parts[1] || "";
    officialName = animeName;
    subgroup = parts.slice(2).join(":") || undefined;

    if (animeName) {
      try {
        const meta = await BangumiService.matchAnime(animeName, storage.getKv());
        if (meta) {
          officialName = meta.officialTitle;
          japaneseName = meta.name || undefined;
          season = meta.season;
          totalEps = meta.totalEps;
        }
      } catch {}
    }
  }

  if (!officialName) {
    await tg.answerCallbackQuery(callbackId, "❌ 参数无效，无法创建订阅", true);
    return;
  }

  const config = await storage.getUserConfig();
  let resolvedCid = cid && cid !== "0" ? cid : "";
  if (!resolvedCid && config?.cookie) {
    try {
      const client = new U115Client(config.cookie);
      resolvedCid = await client.ensureAnimeDir(officialName, season, config.anime_root_cid || "0");
    } catch {
      resolvedCid = "";
    }
  }

  const rootPath = config?.anime_root_path || "";
  const targetPath = rootPath
    ? `${rootPath}/${officialName}/Season ${season}/`
    : `/${officialName}/Season ${season}/`;

  await subService.addSubscription({
    animeName: animeName || officialName,
    officialTitle: officialName,
    japaneseName,
    subgroup,
    season,
    targetCid: resolvedCid,
    targetPath,
    downloadedEpisodes: [],
    totalEps,
    source: config?.preferred_source || "auto",
    status: "active",
  });

  await tg.answerCallbackQuery(callbackId, `🎉 已成功订阅《${officialName}》！`);
  if (chatId) {
    await tg.sendMessage(
      chatId,
      `🔔 <b>《${escapeHtml(officialName)}》已加入自动追更！</b>\n\n` +
        `📺 <b>目标季度</b>：Season ${season}\n` +
        `🏷️ <b>字幕组</b>：${escapeHtml(subgroup || "多源适配")}\n` +
        `📁 <b>保存目录</b>：<code>${escapeHtml(targetPath)}</code>\n\n` +
        `系统每 12 小时自动巡检最新单集，下载后将主动通知您！`,
      { parse_mode: "HTML" }
    );
  }
}

export async function handleToggleSubCallback(
  tg: TelegramService,
  subService: SubscriptionService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string,
  storage?: StorageService
): Promise<void> {
  let subId = "";
  if (data.startsWith("tgl_s:") && storage) {
    const actionId = data.replace("tgl_s:", "").trim();
    const session = await storage.getActionSession<{ subId: string }>(actionId);
    subId = session?.subId || "";
  } else {
    subId = data.replace("toggle_sub:", "").trim();
  }

  if (!subId) {
    await tg.answerCallbackQuery(callbackId, "❌ 该操作会话已过期，请重新发送 /subs", true);
    return;
  }

  const newStatus = await subService.toggleSubscriptionStatus(subId);

  if (!newStatus) {
    await tg.answerCallbackQuery(callbackId, "❌ 未找到该订阅条目", true);
    return;
  }

  const tip = newStatus === "active" ? "▶️ 已恢复追更！" : "⏸️ 已暂停追更！";
  await tg.answerCallbackQuery(callbackId, tip);

  const subs = await subService.getAllSubscriptions();
  const rendered = renderSubscriptionList(subs);
  const inline_keyboard = await ensureCompactSubscriptionKeyboard(
    rendered.inline_keyboard,
    storage
  );

  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, rendered.text, {
      parse_mode: "HTML",
      reply_markup: inline_keyboard.length > 0 ? { inline_keyboard } : undefined,
    });
  }
}

export async function handleUnsubBtnCallback(
  tg: TelegramService,
  subService: SubscriptionService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string,
  storage?: StorageService
): Promise<void> {
  let subId = "";
  if (data.startsWith("uns_s:") && storage) {
    const actionId = data.replace("uns_s:", "").trim();
    const session = await storage.getActionSession<{ subId: string }>(actionId);
    subId = session?.subId || "";
  } else {
    subId = data.replace("unsub_btn:", "").trim();
  }

  if (!subId) {
    await tg.answerCallbackQuery(callbackId, "❌ 该操作会话已过期，请重新发送 /subs", true);
    return;
  }

  await subService.removeSubscription(subId);
  await tg.answerCallbackQuery(callbackId, "🗑️ 已取消订阅！");

  const subs = await subService.getAllSubscriptions();
  const rendered = renderSubscriptionList(subs);
  const inline_keyboard = await ensureCompactSubscriptionKeyboard(
    rendered.inline_keyboard,
    storage
  );

  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, rendered.text, {
      parse_mode: "HTML",
      reply_markup: inline_keyboard.length > 0 ? { inline_keyboard } : undefined,
    });
  }
}

export async function handleCheckSubsNowCallback(
  tg: TelegramService,
  env: Env,
  callbackId: string,
  chatId: number | string | undefined
): Promise<void> {
  await tg.answerCallbackQuery(callbackId, "🔄 正在立即执行全量追更巡检...");
  if (chatId) {
    await tg.sendMessage(chatId, "🔄 正在巡检所有已订阅番剧的最新发布状态...", {
      parse_mode: "HTML",
    });
    const res = await SubscriptionScheduler.runCheck(env, chatId);
    const detailStr =
      res.details.length > 0
        ? `\n\n📌 <b>更新详情</b>：\n` +
          res.details.map((d) => `• ${escapeHtml(d)}`).join("\n")
        : "";

    await tg.sendMessage(
      chatId,
      `✨ <b>追更巡检完成！</b>\n\n` +
        `📋 <b>订阅总数</b>：${res.total} 部 (巡检 ${res.checked} 部)\n` +
        `🆕 <b>发现更新</b>：${res.updated} 部 (共新增 ${res.newEpisodesCount} 集)${detailStr}\n\n` +
        `下次定时巡检将在 12 小时后自动运行。`,
      { parse_mode: "HTML" }
    );
  }
}
