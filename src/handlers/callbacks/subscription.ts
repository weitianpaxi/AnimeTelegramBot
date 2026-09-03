import { AnimeSubscription, Env, InlineKeyboardButton } from "../../types";
import { StorageService } from "../../services/storage";
import { SubscriptionService } from "../../services/subscription";
import { TelegramService } from "../../services/telegram";
import { BangumiService } from "../../services/bangumi";
import { SubscriptionScheduler } from "../../services/scheduler";

export function renderSubscriptionList(subs: AnimeSubscription[]): {
  text: string;
  inline_keyboard: InlineKeyboardButton[][];
} {
  if (subs.length === 0) {
    return {
      text: "📋 *当前暂无追更订阅*\n\n发送 `/sub 作品名 [字幕组]` 即可开启新番自动追更！",
      inline_keyboard: [],
    };
  }

  let text = `📋 *当前正在追更的动漫列表 (共 ${subs.length} 部)*：\n\n`;
  const keyboard: InlineKeyboardButton[][] = [];

  subs.forEach((sub, idx) => {
    const statusIcon =
      sub.status === "active" ? "🟢 追更中" : sub.status === "paused" ? "⏸️ 已暂停" : "🎊 已完结";
    const groupStr = sub.subgroup ? `• 字幕组：*${sub.subgroup}*\n` : "• 字幕组：*多源适配*\n";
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
      `${idx + 1}. 🎬 *《${sub.officialTitle}》* (Season ${sub.season})\n` +
      `   ${groupStr}` +
      `   • 进度：${epsStr} | 状态：${statusIcon}\n` +
      `   • 上次巡检：${lastCheckStr}\n\n`;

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

  text += `💡 系统每 12 小时（每天 2 次）自动轮询下载最新剧集并规范重命名！您也可以随时发送 \`/checksub\` 立即检查。`;

  keyboard.push([
    {
      text: "🔄 立即全量追更巡检",
      callback_data: "check_subs_now",
    },
  ]);

  return { text, inline_keyboard: keyboard };
}

export async function handleSubQuickCallback(
  tg: TelegramService,
  storage: StorageService,
  subService: SubscriptionService,
  callbackId: string,
  chatId: number | string | undefined,
  data: string
): Promise<void> {
  const parts = data.replace("sub_quick:", "").split(":");
  const cid = parts[0];
  const name = parts[1];
  const subgroup = parts.slice(2).join(":") || undefined;

  let officialName = name;
  let season = 1;
  let totalEps: number | undefined;

  try {
    const meta = await BangumiService.matchAnime(name, storage.getKv());
    if (meta) {
      officialName = meta.officialTitle;
      season = meta.season;
      totalEps = meta.totalEps;
    }
  } catch {}

  const config = await storage.getUserConfig();
  const rootPath = config?.anime_root_path || "";
  const targetPath = rootPath
    ? `${rootPath}/${officialName}/Season ${season}/`
    : `/${officialName}/Season ${season}/`;

  await subService.addSubscription({
    animeName: name,
    officialTitle: officialName,
    subgroup,
    season,
    targetCid: cid,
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
      `🔔 *《${officialName}》已加入自动追更！*\n\n` +
        `📺 *目标季度*：Season ${season}\n` +
        `🏷️ *字幕组*：${subgroup || "多源适配"}\n` +
        `📁 *保存目录*：\`${targetPath}\`\n\n` +
        `系统每 12 小时自动巡检最新单集，下载后将主动通知您！`
    );
  }
}

export async function handleToggleSubCallback(
  tg: TelegramService,
  subService: SubscriptionService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const subId = data.replace("toggle_sub:", "").trim();
  const newStatus = await subService.toggleSubscriptionStatus(subId);

  if (!newStatus) {
    await tg.answerCallbackQuery(callbackId, "❌ 未找到该订阅条目", true);
    return;
  }

  const tip = newStatus === "active" ? "▶️ 已恢复追更！" : "⏸️ 已暂停追更！";
  await tg.answerCallbackQuery(callbackId, tip);

  const subs = await subService.getAllSubscriptions();
  const { text, inline_keyboard } = renderSubscriptionList(subs);

  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, text, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard },
    });
  }
}

export async function handleUnsubBtnCallback(
  tg: TelegramService,
  subService: SubscriptionService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const subId = data.replace("unsub_btn:", "").trim();
  await subService.removeSubscription(subId);

  await tg.answerCallbackQuery(callbackId, "🗑️ 已取消订阅！");

  const subs = await subService.getAllSubscriptions();
  const { text, inline_keyboard } = renderSubscriptionList(subs);

  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, text, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard },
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
    await tg.sendMessage(chatId, "🔄 正在巡检所有已订阅番剧的最新发布状态...");
    const res = await SubscriptionScheduler.runCheck(env, chatId);
    const detailStr =
      res.details.length > 0 ? `\n\n📌 *更新详情*：\n` + res.details.map((d) => `• ${d}`).join("\n") : "";

    await tg.sendMessage(
      chatId,
      `✨ *追更巡检完成！*\n\n` +
        `📋 *订阅总数*：${res.total} 部 (巡检 ${res.checked} 部)\n` +
        `🆕 *发现更新*：${res.updated} 部 (共新增 ${res.newEpisodesCount} 集)${detailStr}\n\n` +
        `下次定时巡检将在 12 小时后自动运行。`
    );
  }
}
