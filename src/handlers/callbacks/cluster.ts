import { Env } from "../../types";
import { StorageService } from "../../services/storage";
import { SubscriptionService } from "../../services/subscription";
import { TelegramService } from "../../services/telegram";
import { U115Client } from "../../services/u115";
import { SearchSessionService } from "../../services/searchSession";
import { renderClusterSelectionCard, renderEpisodePicker } from "../card";

export async function handleSelClsCallback(
  tg: TelegramService,
  storage: StorageService,
  env: Env,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const parts = data.replace("sel_cls:", "").split(":");
  const sessionId = parts[0];
  const clusterId = parts[1];
  const session = await SearchSessionService.getSession(env.CONFIG_KV, sessionId);

  if (!session) {
    await tg.answerCallbackQuery(callbackId, "❌ 该搜索会话已过期，请重新发起搜索", true);
    return;
  }

  const cluster = session.clusters.find((c) => c.clusterId === clusterId);
  if (!cluster) {
    await tg.answerCallbackQuery(callbackId, "❌ 未找到对应版本资源", true);
    return;
  }

  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
    return;
  }

  await tg.answerCallbackQuery(callbackId, `📦 正在推送【${cluster.groupName}】版本...`);

  const client = new U115Client(config.cookie);
  const rootCid = config.anime_root_cid || "0";
  const rootPath = config.anime_root_path || "";
  const targetCid = await client.ensureAnimeDir(session.officialTitle, session.season, rootCid);
  const magnets = cluster.releases.map((r) => r.magnet);
  const pushRes = await client.addOfflineTasks(magnets, targetCid);

  const savePathDisplay = rootPath
    ? `${rootPath}/${session.officialTitle}/Season ${session.season}/`
    : `/${session.officialTitle}/Season ${session.season}/`;

  if (chatId && messageId) {
    if (pushRes.state) {
      await tg.editMessageText(
        chatId,
        messageId,
        `✅ *【${cluster.groupName}】版本已推送到 115 网盘！*\n\n` +
          `🎬 *作品*：《${session.officialTitle}》 (Season ${session.season})\n` +
          `🏷️ *字幕组*：${cluster.groupName}\n` +
          `📺 *画质语言*：${cluster.quality} • ${cluster.lang}\n` +
          `📁 *保存目录*：\`${savePathDisplay}\`\n` +
          `🔢 *推送数量*：${magnets.length} 个任务 (${cluster.totalSizeFormatted})\n\n` +
          `电视端挂载（Infuse / Emby / Kodi）刷新后即可直接播放！`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: "🔔 订阅此版本追更",
                  callback_data: `sub_quick:${targetCid}:${session.officialTitle}:${cluster.groupName}`,
                },
                {
                  text: "🗑️ 撤销/删除",
                  callback_data: `ask_delete:${targetCid}:${session.officialTitle}`,
                },
              ],
            ],
          },
        }
      );
    } else {
      await tg.editMessageText(
        chatId,
        messageId,
        `❌ *推送离线任务失败*：${pushRes.error_msg || "未知错误"}\n\n请检查 115 空间是否充足。`,
        { parse_mode: "Markdown" }
      );
    }
  }

  // Auto organize in background
  try {
    await new Promise((r) => setTimeout(r, 2500));
    await client.organizeSeasonDir(
      session.animeName,
      session.season,
      targetCid,
      rootCid,
      session.officialTitle
    );
  } catch {}
}

export async function handleEpMenuCallback(
  tg: TelegramService,
  env: Env,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const parts = data.replace("ep_menu:", "").split(":");
  const sessionId = parts[0];
  const clusterId = parts[1];
  const session = await SearchSessionService.getSession(env.CONFIG_KV, sessionId);

  if (!session) {
    await tg.answerCallbackQuery(callbackId, "❌ 该搜索会话已过期，请重新发起搜索", true);
    return;
  }

  const { text, inline_keyboard } = renderEpisodePicker(session, clusterId);
  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, text, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard },
    });
  }
  await tg.answerCallbackQuery(callbackId);
}

export async function handlePickEpCallback(
  tg: TelegramService,
  storage: StorageService,
  env: Env,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const parts = data.replace("pick_ep:", "").split(":");
  const sessionId = parts[0];
  const clusterId = parts[1];
  const epNum = parseInt(parts[2], 10);
  const session = await SearchSessionService.getSession(env.CONFIG_KV, sessionId);

  if (!session) {
    await tg.answerCallbackQuery(callbackId, "❌ 该搜索会话已过期，请重新发起搜索", true);
    return;
  }

  const cluster = session.clusters.find((c) => c.clusterId === clusterId);
  const targetRel = cluster?.releases.find((r) => r.episodes.includes(epNum));
  if (!cluster || !targetRel) {
    await tg.answerCallbackQuery(callbackId, `❌ 未找到第 ${epNum} 集的资源`, true);
    return;
  }

  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
    return;
  }

  await tg.answerCallbackQuery(callbackId, `📦 正在推送第 ${epNum} 集...`);

  const client = new U115Client(config.cookie);
  const rootCid = config.anime_root_cid || "0";
  const rootPath = config.anime_root_path || "";
  const targetCid = await client.ensureAnimeDir(session.officialTitle, session.season, rootCid);
  await client.addOfflineTasks([targetRel.magnet], targetCid);

  const savePathDisplay = rootPath
    ? `${rootPath}/${session.officialTitle}/Season ${session.season}/`
    : `/${session.officialTitle}/Season ${session.season}/`;

  if (chatId && messageId) {
    await tg.editMessageText(
      chatId,
      messageId,
      `✅ *第 ${String(epNum).padStart(2, "0")} 集已推送到 115 网盘！*\n\n` +
        `🎬 *作品*：《${session.officialTitle}》 (Season ${session.season})\n` +
        `📺 *集数*：第 *${epNum}* 集\n` +
        `🏷️ *字幕组*：${cluster.groupName}\n` +
        `📁 *保存目录*：\`${savePathDisplay}\`\n\n` +
        `电视端挂载（Infuse / Emby）刷新后即可直接播放！`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "🔢 继续挑选其它集数",
                callback_data: `ep_menu:${sessionId}:${clusterId}`,
              },
              {
                text: "🔙 返回版本列表",
                callback_data: `back_cls:${sessionId}`,
              },
            ],
          ],
        },
      }
    );
  }

  try {
    await new Promise((r) => setTimeout(r, 2500));
    await client.organizeSeasonDir(
      session.animeName,
      session.season,
      targetCid,
      rootCid,
      session.officialTitle
    );
  } catch {}
}

export async function handleSubClsCallback(
  tg: TelegramService,
  storage: StorageService,
  subService: SubscriptionService,
  env: Env,
  callbackId: string,
  chatId: number | string | undefined,
  data: string
): Promise<void> {
  const parts = data.replace("sub_cls:", "").split(":");
  const sessionId = parts[0];
  const clusterId = parts[1];
  const session = await SearchSessionService.getSession(env.CONFIG_KV, sessionId);

  if (!session) {
    await tg.answerCallbackQuery(callbackId, "❌ 该搜索会话已过期，请重新发起搜索", true);
    return;
  }

  const cluster = session.clusters.find((c) => c.clusterId === clusterId);
  if (!cluster) {
    await tg.answerCallbackQuery(callbackId, "❌ 未找到对应版本", true);
    return;
  }

  const config = await storage.getUserConfig();
  const rootPath = config?.anime_root_path || "";
  const targetPath = rootPath
    ? `${rootPath}/${session.officialTitle}/Season ${session.season}/`
    : `/${session.officialTitle}/Season ${session.season}/`;

  await subService.addSubscription({
    animeName: session.animeName,
    officialTitle: session.officialTitle,
    subgroup: cluster.groupName,
    season: session.season,
    targetCid: "0",
    targetPath,
    downloadedEpisodes: [],
    source: config?.preferred_source || "auto",
    status: "active",
  });

  await tg.answerCallbackQuery(callbackId, `🎉 已成功订阅【${cluster.groupName}】！`);
  if (chatId) {
    await tg.sendMessage(
      chatId,
      `🔔 *《${session.officialTitle}》已开启追更！*\n\n` +
        `🏷️ *锁定字幕组*：${cluster.groupName}\n` +
        `📺 *画质*：${cluster.quality}\n` +
        `📁 *保存目录*：\`${targetPath}\`\n\n` +
        `系统每 12 小时会自动在云端巡检并下载该字幕组发布的最新单集！`
    );
  }
}

export async function handleBackClsCallback(
  tg: TelegramService,
  env: Env,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const sessionId = data.replace("back_cls:", "").trim();
  const session = await SearchSessionService.getSession(env.CONFIG_KV, sessionId);

  if (!session) {
    await tg.answerCallbackQuery(callbackId, "❌ 该搜索会话已过期，请重新发起搜索", true);
    return;
  }

  const { text, inline_keyboard } = renderClusterSelectionCard(session);
  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, text, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard },
    });
  }
  await tg.answerCallbackQuery(callbackId);
}
