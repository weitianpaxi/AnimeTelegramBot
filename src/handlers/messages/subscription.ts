import { Env } from "../../types";
import { escapeHtml, TelegramService } from "../../services/telegram";
import { StorageService } from "../../services/storage";
import { SubscriptionService } from "../../services/subscription";
import { U115Client } from "../../services/u115";
import { BangumiService } from "../../services/bangumi";
import { SubscriptionScheduler } from "../../services/scheduler";
import {
  ensureCompactSubscriptionKeyboard,
  renderSubscriptionList,
} from "../callbacks/subscription";

export async function handleSubCommand(
  tg: TelegramService,
  storage: StorageService,
  subService: SubscriptionService,
  chatId: number | string,
  name: string,
  subgroup?: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 <code>/login</code> 完成 115 扫码登录！", {
      parse_mode: "HTML",
    });
    return;
  }

  await tg.sendMessage(chatId, `🔍 正在检索《<b>${escapeHtml(name)}</b>》的元数据与目录...`, {
    parse_mode: "HTML",
  });

  let officialTitle = name;
  let japaneseName: string | undefined;
  let season = 1;
  let totalEps: number | undefined;

  try {
    const meta = await BangumiService.matchAnime(name, storage.getKv());
    if (meta) {
      officialTitle = meta.officialTitle;
      japaneseName = meta.name || undefined;
      season = meta.season;
      totalEps = meta.totalEps;
    }
  } catch {}

  const client = new U115Client(config.cookie);
  const rootCid = config.anime_root_cid || "0";
  const rootPath = config.anime_root_path || "";

  let targetCid: string;
  try {
    targetCid = await client.ensureAnimeDir(officialTitle, season, rootCid);
  } catch (err: any) {
    await tg.sendMessage(
      chatId,
      `❌ <b>创建 115 追更目录失败</b>：${escapeHtml(err?.message || String(err))}`,
      { parse_mode: "HTML" }
    );
    return;
  }

  const targetPath = rootPath
    ? `${rootPath}/${officialTitle}/Season ${season}/`
    : `/${officialTitle}/Season ${season}/`;

  await subService.addSubscription({
    animeName: name,
    officialTitle,
    japaneseName,
    subgroup: subgroup || undefined,
    season,
    targetCid,
    targetPath,
    downloadedEpisodes: [],
    totalEps,
    source: config.preferred_source || "auto",
    status: "active",
  });

  const groupTip = subgroup
    ? `• <b>字幕组</b>：${escapeHtml(subgroup)}\n`
    : `• <b>字幕组</b>：多源适配 (任意字幕组)\n`;
  const epsTip = totalEps ? `• <b>总集数</b>：全 ${totalEps} 集\n` : "";

  await tg.sendMessage(
    chatId,
    `🎉 <b>《${escapeHtml(officialTitle)}》追更订阅成功！</b>\n\n` +
      `📺 <b>目标季度</b>：Season ${season}\n` +
      `${groupTip}` +
      `${epsTip}` +
      `📁 <b>保存目录</b>：<code>${escapeHtml(targetPath)}</code>\n\n` +
      `⏰ 系统每 12 小时会自动在云端检测并下载最新发布的单集！`,
    {
      parse_mode: "HTML",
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

export async function handleUnsubCommand(
  tg: TelegramService,
  subService: SubscriptionService,
  chatId: number | string,
  name: string
): Promise<void> {
  const success = await subService.removeSubscription(name);
  if (success) {
    await tg.sendMessage(
      chatId,
      `🗑️ 已成功取消《<b>${escapeHtml(name)}</b>》的自动追更订阅！`,
      { parse_mode: "HTML" }
    );
  } else {
    await tg.sendMessage(
      chatId,
      `⚠️ 未找到匹配《<b>${escapeHtml(name)}</b>》的活跃订阅。请发送 <code>/subs</code> 查看当前列表。`,
      { parse_mode: "HTML" }
    );
  }
}

export async function handleSubsCommand(
  tg: TelegramService,
  subService: SubscriptionService,
  chatId: number | string,
  storage?: StorageService
): Promise<void> {
  const subs = await subService.getAllSubscriptions();
  const rendered = renderSubscriptionList(subs);
  const inline_keyboard = await ensureCompactSubscriptionKeyboard(
    rendered.inline_keyboard,
    storage
  );
  await tg.sendMessage(chatId, rendered.text, {
    parse_mode: "HTML",
    reply_markup: inline_keyboard.length > 0 ? { inline_keyboard } : undefined,
  });
}

export async function handleCheckSubCommand(
  tg: TelegramService,
  env: Env,
  chatId: number | string
): Promise<void> {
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
      `📋 <b>订阅总数</b>：${res.total} 部 (本次巡检 ${res.checked} 部)\n` +
      `🆕 <b>发现更新</b>：${res.updated} 部 (共新增推送 ${res.newEpisodesCount} 集)${detailStr}\n\n` +
      `下次定时巡检将在 12 小时后自动运行。`,
    { parse_mode: "HTML" }
  );
}
