import { Env } from "../../types";
import { TelegramService } from "../../services/telegram";
import { StorageService } from "../../services/storage";
import { SubscriptionService } from "../../services/subscription";
import { U115Client } from "../../services/u115";
import { BangumiService } from "../../services/bangumi";
import { SubscriptionScheduler } from "../../services/scheduler";
import { renderSubscriptionList } from "../callback";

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

export async function handleUnsubCommand(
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

export async function handleSubsCommand(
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

export async function handleCheckSubCommand(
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
