import {
  AnimeSubscription,
  Env,
  InlineKeyboardButton,
  SourceType,
  TelegramCallbackQuery,
  UserConfig,
} from "../types";
import { StorageService } from "../services/storage";
import { SubscriptionService } from "../services/subscription";
import { TelegramService } from "../services/telegram";
import { U115Client } from "../services/u115";
import { BangumiService } from "../services/bangumi";
import { SubscriptionScheduler } from "../services/scheduler";
import { SearchSessionService } from "../services/searchSession";
import { extractMagnetDn, formatBytes } from "../utils/parser";
import { generateStreamToken } from "../utils/security";
import {
  renderClusterSelectionCard,
  renderEpisodePicker,
} from "./card";

/**
 * Renders subscription list text and interactive control buttons.
 */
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

/**
 * Renders data source selector text and inline keyboard.
 */
export function renderSourceSelector(currentSource: SourceType = "auto"): {
  text: string;
  inline_keyboard: InlineKeyboardButton[][];
} {
  const sourceNameMap: Record<SourceType, string> = {
    auto: "🤖 智能多源聚合 (优先蜜柑，无果回退动漫花园)",
    mikan: "🍊 仅蜜柑计划 (Mikan Project)",
    dmhy: "🌸 仅动漫花园 (DMHY)",
  };

  const text =
    `⚙️ *配置动漫检索数据源*\n\n` +
    `📍 *当前策略*：${sourceNameMap[currentSource]}\n\n` +
    `请在下方选择您偏好的检索数据源：`;

  const keyboard: InlineKeyboardButton[][] = [
    [
      {
        text: currentSource === "auto" ? "✅ 🤖 智能多源聚合 (推荐)" : "🤖 智能多源聚合 (推荐)",
        callback_data: "set_source:auto",
      },
    ],
    [
      {
        text: currentSource === "mikan" ? "✅ 🍊 仅蜜柑计划 (Mikan)" : "🍊 仅蜜柑计划 (Mikan)",
        callback_data: "set_source:mikan",
      },
    ],
    [
      {
        text: currentSource === "dmhy" ? "✅ 🌸 仅动漫花园 (DMHY)" : "🌸 仅动漫花园 (DMHY)",
        callback_data: "set_source:dmhy",
      },
    ],
  ];

  return { text, inline_keyboard: keyboard };
}

/**
 * Renders directory browser text and inline keyboard for Telegram (supporting anime or magnet directory selection).
 */
export async function renderFolderBrowser(
  client: U115Client,
  cid: string = "0",
  targetType: "anime" | "magnet" = "anime"
): Promise<{ text: string; inline_keyboard: InlineKeyboardButton[][] }> {
  const { folders, currentPath, parentCid } = await client.listSubFolders(cid);
  const browsePrefix = targetType === "magnet" ? "browse_mag_dir" : "browse_dir";
  const selectPrefix = targetType === "magnet" ? "select_mag_dir" : "select_dir";
  const titleLabel = targetType === "magnet" ? "🧲 *选择磁链直下默认保存目录*" : "📁 *选择动漫默认保存目录*";

  const text =
    `${titleLabel}\n\n` +
    `📍 *当前路径*：\`${currentPath}\`\n` +
    `🔢 *当前 CID*：\`${cid}\`\n\n` +
    `请在下方点击子文件夹进入，或直接设为保存目录：`;

  const keyboard: InlineKeyboardButton[][] = [];

  // Folder navigation buttons (up to 15 folders)
  for (const f of folders.slice(0, 15)) {
    const displayName = f.name.length > 25 ? f.name.slice(0, 23) + "..." : f.name;
    keyboard.push([
      {
        text: `📁 ${displayName}`,
        callback_data: `${browsePrefix}:${f.cid}`,
      },
    ]);
  }

  // Control row
  const controlRow: InlineKeyboardButton[] = [];
  if (cid !== "0") {
    controlRow.push({
      text: "🔙 返回上一级",
      callback_data: `${browsePrefix}:${parentCid}`,
    });
  }
  controlRow.push({
    text: "🔄 刷新",
    callback_data: `${browsePrefix}:${cid}`,
  });
  keyboard.push(controlRow);

  // Confirm selection button
  keyboard.push([
    {
      text: targetType === "magnet" ? `✅ 将当前路径设为磁力下载目录` : `✅ 将当前路径设为动漫默认目录`,
      callback_data: `${selectPrefix}:${cid}`,
    },
  ]);

  return { text, inline_keyboard: keyboard };
}

/**
 * Handles incoming inline keyboard callback queries from Telegram.
 */
export async function handleCallback(
  callbackQuery: TelegramCallbackQuery,
  env: Env,
  detectedHost?: string,
  ctx?: ExecutionContext
): Promise<void> {
  const tg = new TelegramService(env.TG_BOT_TOKEN);
  const storage = new StorageService(env.CONFIG_KV);
  const subService = new SubscriptionService(env.CONFIG_KV);
  const callbackId = callbackQuery.id;
  const chatId = callbackQuery.message?.chat.id;
  const messageId = callbackQuery.message?.message_id;
  const data = callbackQuery.data || "";

  // ACL Check on callback
  if (
    env.TG_ADMIN_ID &&
    env.TG_ADMIN_ID !== "YOUR_TELEGRAM_USER_ID" &&
    String(callbackQuery.from.id) !== String(env.TG_ADMIN_ID)
  ) {
    await tg.answerCallbackQuery(callbackId, "⛔ 私有机器人，无权操作。", true);
    return;
  }

  // 1. Handle 115 QR Login Check
  if (data.startsWith("check_login:")) {
    const uid = data.replace("check_login:", "").trim();
    const session = await storage.getLoginSession(uid);

    if (!session) {
      await tg.answerCallbackQuery(
        callbackId,
        "❌ 该二维码已过期或不存在，请重新发送 /login 获取新二维码",
        true
      );
      return;
    }

    const { status, msg } = await U115Client.getQrStatus(session);

    if (status === 2) {
      // User confirmed login on mobile app
      const loginResult = await U115Client.loginWithQr(uid);
      if (loginResult && loginResult.cookie) {
        const userConfig: UserConfig = {
          cookie: loginResult.cookie,
          user_name: loginResult.user_name,
          updated_at: new Date().toISOString(),
        };

        await storage.saveUserConfig(userConfig);
        await storage.deleteLoginSession(uid);

        await tg.answerCallbackQuery(callbackId, "🎉 登录成功！");
        if (chatId) {
          await tg.sendMessage(
            chatId,
            `🎉 *115 登录成功！*\n` +
              `👤 账号：*${userConfig.user_name}*\n` +
              `🔐 凭证已安全加密保存至 Cloudflare KV。\n\n` +
              `现在您可以随时发送 \`/dl <作品名>\` 或直接发送作品名下载动漫了！`
          );
        }
      } else {
        await tg.answerCallbackQuery(
          callbackId,
          "❌ 换取 115 登录凭证失败，请重新获取二维码尝试。",
          true
        );
      }
    } else if (status === 1) {
      await tg.answerCallbackQuery(
        callbackId,
        "📱 手机已扫码，请在 115 App 上点击【确认登录】后再点此按钮！",
        true
      );
    } else if (status === 0) {
      await tg.answerCallbackQuery(
        callbackId,
        "⏳ 尚未检测到扫码，请使用 115 手机 App 扫描二维码后重试。",
        true
      );
    } else {
      await tg.answerCallbackQuery(
        callbackId,
        `❌ 二维码已失效或状态异常 (${msg || "已过期"})，请重新发送 /login。`,
        true
      );
    }
    return;
  }

  // 2. Handle Folder Browser Navigation: browse_dir:<cid>
  if (data.startsWith("browse_dir:")) {
    const cid = data.replace("browse_dir:", "").trim() || "0";
    const config = await storage.getUserConfig();

    if (!config || !config.cookie) {
      await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
      return;
    }

    const client = new U115Client(config.cookie);
    const { text, inline_keyboard } = await renderFolderBrowser(client, cid);

    if (chatId && messageId) {
      await tg.editMessageText(chatId, messageId, text, {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard },
      });
    }
    await tg.answerCallbackQuery(callbackId);
    return;
  }

  // 3. Handle Folder Selection: select_dir:<cid>
  if (data.startsWith("select_dir:")) {
    const cid = data.replace("select_dir:", "").trim() || "0";
    const config = await storage.getUserConfig();

    if (!config || !config.cookie) {
      await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
      return;
    }

    const client = new U115Client(config.cookie);
    const { currentPath } = await client.listSubFolders(cid);

    const updatedConfig: UserConfig = {
      ...config,
      anime_root_cid: cid,
      anime_root_path: currentPath,
      updated_at: new Date().toISOString(),
    };

    await storage.saveUserConfig(updatedConfig);
    await tg.answerCallbackQuery(callbackId, "🎉 默认目录保存成功！");

    const sampleDir = currentPath === "/" ? "/[作品名]/Season 1/" : `${currentPath}/[作品名]/Season 1/`;

    if (chatId && messageId) {
      await tg.editMessageText(
        chatId,
        messageId,
        `🎉 *动漫默认保存目录设置成功！*\n\n` +
          `📁 *保存路径*：\`${currentPath}\`\n` +
          `🔢 *目录 CID*：\`${cid}\`\n\n` +
          `📺 以后所有动漫下载将自动保存在：\n\`${sampleDir}\``,
        { parse_mode: "Markdown" }
      );
    }
    return;
  }

  // 4. Handle Source Preference Selection: set_source:<type>
  if (data.startsWith("set_source:")) {
    const newSource = data.replace("set_source:", "").trim() as SourceType;
    const config = (await storage.getUserConfig()) || {
      cookie: "",
      updated_at: new Date().toISOString(),
    };

    const updatedConfig: UserConfig = {
      ...config,
      preferred_source: newSource,
      updated_at: new Date().toISOString(),
    };

    await storage.saveUserConfig(updatedConfig);
    await tg.answerCallbackQuery(callbackId, "🎉 数据源偏好已更新！");

    const sourceNameMap: Record<SourceType, string> = {
      auto: "🤖 智能多源聚合 (优先蜜柑，无果回退动漫花园)",
      mikan: "🍊 仅蜜柑计划 (Mikan Project)",
      dmhy: "🌸 仅动漫花园 (DMHY)",
    };

    if (chatId && messageId) {
      await tg.editMessageText(
        chatId,
        messageId,
        `🎉 *数据源配置已更新！*\n\n` +
          `📍 *当前策略*：${sourceNameMap[newSource]}\n\n` +
          `后续所有搜索将按照此策略自动获取动漫资源。`,
        { parse_mode: "Markdown" }
      );
    }
    return;
  }

  // 5. Handle Quick Subscription from /dl card: sub_quick:<cid>:<name>:<group>
  if (data.startsWith("sub_quick:")) {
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
    return;
  }

  // 6. Handle Toggle Subscription Status: toggle_sub:<id>
  if (data.startsWith("toggle_sub:")) {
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
    return;
  }

  // 7. Handle Unsubscribe button: unsub_btn:<id>
  if (data.startsWith("unsub_btn:")) {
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
    return;
  }

  // 8. Handle Check Subs Now button: check_subs_now
  if (data === "check_subs_now") {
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
    return;
  }

  // 9. Handle Ask Delete Confirmation: ask_delete:<cid>:<name>
  if (data.startsWith("ask_delete:")) {
    const parts = data.replace("ask_delete:", "").split(":");
    const cid = parts[0];
    const name = parts.slice(1).join(":");

    if (chatId && messageId) {
      await tg.editMessageText(
        chatId,
        messageId,
        `⚠️ *危险操作确认*\n\n确定要从 115 网盘中删除《*${name}*》的对应目录及离线任务吗？\n（相关文件将移至 115 回收站）`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: "💥 确认彻底删除",
                  callback_data: `confirm_delete:${cid}:${name}`,
                },
                {
                  text: "❌ 取消",
                  callback_data: `cancel_delete:${name}`,
                },
              ],
            ],
          },
        }
      );
    }
    await tg.answerCallbackQuery(callbackId);
    return;
  }

  // 10. Handle Confirm Delete: confirm_delete:<cid>:<name>
  if (data.startsWith("confirm_delete:")) {
    const parts = data.replace("confirm_delete:", "").split(":");
    const cid = parts[0];
    const name = parts.slice(1).join(":");
    const config = await storage.getUserConfig();

    if (!config || !config.cookie) {
      await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
      return;
    }

    const client = new U115Client(config.cookie);
    const rootCid = config.anime_root_cid || "0";
    const res = await client.deleteAnimeAndTasks(name, rootCid, cid);

    // Also remove from subscriptions if exists
    await subService.removeSubscription(name);

    await tg.answerCallbackQuery(callbackId, "🗑️ 已完成删除！");

    if (chatId && messageId) {
      await tg.editMessageText(
        chatId,
        messageId,
        `🗑️ *《${res.officialTitle}》已成功清理！*\n\n` +
          `📁 *文件夹删除*：${res.deletedFolder ? "✅ 已删除" : "已移至回收站或不存在"}\n` +
          `📥 *离线任务清理*：${res.deletedTasksCount} 个任务已移除\n\n` +
          `网盘空间已释放。`,
        { parse_mode: "Markdown" }
      );
    }
    return;
  }

  // 11. Handle Cancel Delete: cancel_delete
  if (data.startsWith("cancel_delete")) {
    await tg.answerCallbackQuery(callbackId, "已取消删除操作。");
    if (chatId && messageId) {
      await tg.editMessageText(chatId, messageId, "👌 操作已取消，文件与任务已保留。");
    }
    return;
  }

  // 12. Handle Cluster Download Selection: sel_cls:<sessionId>:<clusterId>
  if (data.startsWith("sel_cls:")) {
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
    return;
  }

  // 13. Handle Episode Picker Menu: ep_menu:<sessionId>:<clusterId>
  if (data.startsWith("ep_menu:")) {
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
    return;
  }

  // 14. Handle Single Episode Pick: pick_ep:<sessionId>:<clusterId>:<epNum>
  if (data.startsWith("pick_ep:")) {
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
    return;
  }

  // 15. Handle Subscribe Specific Cluster: sub_cls:<sessionId>:<clusterId>
  if (data.startsWith("sub_cls:")) {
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
    return;
  }

  // 16. Handle Back to Cluster Selection Card: back_cls:<sessionId>
  if (data.startsWith("back_cls:")) {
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
    return;
  }

  // 17. Handle Magnet Folder Browser Navigation: browse_mag_dir:<cid>
  if (data.startsWith("browse_mag_dir:")) {
    const cid = data.replace("browse_mag_dir:", "").trim() || "0";
    const config = await storage.getUserConfig();

    if (!config || !config.cookie) {
      await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
      return;
    }

    const client = new U115Client(config.cookie);
    const { text, inline_keyboard } = await renderFolderBrowser(client, cid, "magnet");

    if (chatId && messageId) {
      await tg.editMessageText(chatId, messageId, text, {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard },
      });
    }
    await tg.answerCallbackQuery(callbackId);
    return;
  }

  // 18. Handle Magnet Folder Selection: select_mag_dir:<cid>
  if (data.startsWith("select_mag_dir:")) {
    const cid = data.replace("select_mag_dir:", "").trim() || "0";
    const config = await storage.getUserConfig();

    if (!config || !config.cookie) {
      await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
      return;
    }

    const client = new U115Client(config.cookie);
    const { currentPath } = await client.listSubFolders(cid);

    const updatedConfig: UserConfig = {
      ...config,
      magnet_root_cid: cid,
      magnet_root_path: currentPath,
      updated_at: new Date().toISOString(),
    };

    await storage.saveUserConfig(updatedConfig);
    await tg.answerCallbackQuery(callbackId, "🎉 磁力直下目录设置成功！");

    // Check if there are pending magnets from first-time trigger
    const pendingMagnets = chatId ? await storage.getPendingMagnets(chatId) : null;
    if (pendingMagnets && pendingMagnets.length > 0 && chatId) {
      await storage.deletePendingMagnets(chatId);
      const pushRes = await client.addOfflineTasks(pendingMagnets, cid);
      const hashes = pendingMagnets.map((m) => m.replace(/magnet:\?xt=urn:btih:/i, "").slice(0, 40));

      if (pushRes.state) {
        // Wait for cloud initialization then clean
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const cleanStats = await client.cleanJunkAndEmptyFolders(cid);

        let cleanText = "";
        let videoDetailText = "";
        const inlineButtons: InlineKeyboardButton[][] = [];

        if (pendingMagnets.length === 1) {
          const taskHash = hashes[0];
          const magnetDn = extractMagnetDn(pendingMagnets[0]);
          const taskInfo = await client.findTaskVideoFile(taskHash, cid, magnetDn);

          if (taskInfo.status === "completed" && taskInfo.video && taskInfo.video.pickcode) {
            const cleanStats = await client.cleanJunkAndEmptyFolders(taskInfo.taskFolderCid || cid);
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
              env.WORKER_DOMAIN || config.worker_domain || detectedHost || "115-anime-telegram-bot.workers.dev";
            const playBase = `https://${workerDomain}/play?p=${encodeURIComponent(mainVideo.pickcode)}&sign=${encodeURIComponent(token)}&n=${encodeURIComponent(mainVideo.name)}`;

            videoDetailText =
              `\n🎬 *主视频*：\`${mainVideo.name}\` (${formatBytes(mainVideo.size) || "未知大小"})\n` +
              `⚡ *状态*：*云端秒传/下载完成*，已智能清洗就绪\n`;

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
          const cleanStats = await client.cleanJunkAndEmptyFolders(cid);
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
            callback_data: `browse_mag_dir:${cid === "0" ? "0" : cid}`,
          },
        ]);

        const playTip =
          inlineButtons.length > 2
            ? `\n\n🍿 *点击下方按钮可直接在 IINA / nPlayer 中串流播放！*`
            : `\n\n💡 若任务处于后台下载中，下载完成后即可在对应目录观看。`;

        await tg.editMessageText(
          chatId,
          messageId!,
          `🎉 *磁力直下目录配置成功，并已完成下载推送与清理！*\n\n` +
            `📁 *保存目录*：\`${currentPath}\` (CID: \`${cid}\`)\n` +
            `🔢 *任务数量*：${pendingMagnets.length} 个离线任务\n` +
            `${videoDetailText}` +
            `${cleanText}\n` +
            `🔗 *任务列表*：\n` +
            pendingMagnets.slice(0, 3).map((m) => `• \`${m.slice(0, 55)}...\``).join("\n") +
            (pendingMagnets.length > 3 ? `\n• ...等共 ${pendingMagnets.length} 个任务` : "") +
            `${playTip}`,
          {
            parse_mode: "Markdown",
            reply_markup: {
              inline_keyboard: inlineButtons,
            },
          }
        );
      } else {
        await tg.editMessageText(
          chatId,
          messageId!,
          `🎉 *磁力直下目录配置成功！*\n\n` +
            `📁 *保存目录*：\`${currentPath}\`\n\n` +
            `⚠️ 自动推送暂存任务失败：${pushRes.error_msg || "未知错误"}，请重新发送磁链。`,
          { parse_mode: "Markdown" }
        );
      }
    } else if (chatId && messageId) {
      await tg.editMessageText(
        chatId,
        messageId,
        `🎉 *磁力直下默认保存目录设置成功！*\n\n` +
          `📁 *保存路径*：\`${currentPath}\`\n` +
          `🔢 *目录 CID*：\`${cid}\`\n\n` +
          `以后所有直接发送的磁力链接将自动下载到该目录。`,
        { parse_mode: "Markdown" }
      );
    }
    return;
  }

  // 19. Handle Quick Create Magnet Directory: set_mag_quick
  if (data === "set_mag_quick") {
    const config = await storage.getUserConfig();
    if (!config || !config.cookie) {
      await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
      return;
    }

    const client = new U115Client(config.cookie);
    const baseCid = config.anime_root_cid || "0";
    const basePath = config.anime_root_path || "";
    const { cid: targetCid } = await client.ensureDirectDownloadDir(baseCid, "磁力下载");
    const targetPath = basePath === "/" || !basePath ? "/磁力下载" : `${basePath}/磁力下载`;

    const updatedConfig: UserConfig = {
      ...config,
      magnet_root_cid: targetCid,
      magnet_root_path: targetPath,
      updated_at: new Date().toISOString(),
    };

    await storage.saveUserConfig(updatedConfig);
    await tg.answerCallbackQuery(callbackId, "🎉 已创建「磁力下载」专属目录！");

    // Check if there are pending magnets
    const pendingMagnets = chatId ? await storage.getPendingMagnets(chatId) : null;
    if (pendingMagnets && pendingMagnets.length > 0 && chatId) {
      await storage.deletePendingMagnets(chatId);
      const pushRes = await client.addOfflineTasks(pendingMagnets, targetCid);
      const hashes = pendingMagnets.map((m) => m.replace(/magnet:\?xt=urn:btih:/i, "").slice(0, 40));

      if (pushRes.state) {
        // Wait for cloud initialization then locate specific task
        await new Promise((resolve) => setTimeout(resolve, 2000));

        let cleanText = "";
        let videoDetailText = "";
        const inlineButtons: InlineKeyboardButton[][] = [];

        if (pendingMagnets.length === 1) {
          const taskHash = hashes[0];
          const magnetDn = extractMagnetDn(pendingMagnets[0]);
          const taskInfo = await client.findTaskVideoFile(taskHash, targetCid, magnetDn);

          if (taskInfo.status === "completed" && taskInfo.video && taskInfo.video.pickcode) {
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
              env.WORKER_DOMAIN || config.worker_domain || detectedHost || "115-anime-telegram-bot.workers.dev";
            const playBase = `https://${workerDomain}/play?p=${encodeURIComponent(mainVideo.pickcode)}&sign=${encodeURIComponent(token)}&n=${encodeURIComponent(mainVideo.name)}`;

            videoDetailText =
              `\n🎬 *主视频*：\`${mainVideo.name}\` (${formatBytes(mainVideo.size) || "未知大小"})\n` +
              `⚡ *状态*：*云端秒传/下载完成*，已智能清洗就绪\n`;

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
            ? `\n\n🍿 *点击下方按钮可直接在 IINA / nPlayer 中串流播放！*`
            : `\n\n💡 若任务处于后台下载中，下载完成后即可在对应目录观看。`;

        await tg.editMessageText(
          chatId,
          messageId!,
          `🎉 *专属目录已创建，并已自动推送到 115 并完成清理！*\n\n` +
            `📁 *保存路径*：\`${targetPath}\`\n` +
            `🔢 *任务数量*：${pendingMagnets.length} 个离线任务\n` +
            `${videoDetailText}` +
            `${cleanText}\n` +
            `🔗 *任务列表*：\n` +
            pendingMagnets.slice(0, 3).map((m) => `• \`${m.slice(0, 55)}...\``).join("\n") +
            (pendingMagnets.length > 3 ? `\n• ...等共 ${pendingMagnets.length} 个任务` : "") +
            `${playTip}`,
          {
            parse_mode: "Markdown",
            reply_markup: {
              inline_keyboard: inlineButtons,
            },
          }
        );
      } else {
        await tg.editMessageText(
          chatId,
          messageId!,
          `🎉 *专属目录已创建！*\n\n` +
            `📁 *保存路径*：\`${targetPath}\`\n\n` +
            `⚠️ 自动推送暂存任务失败：${pushRes.error_msg || "未知错误"}，请重新发送磁链。`,
          { parse_mode: "Markdown" }
        );
      }
    } else if (chatId && messageId) {
      await tg.editMessageText(
        chatId,
        messageId,
        `🎉 *磁力直下专属目录创建成功！*\n\n` +
          `📁 *保存路径*：\`${targetPath}\`\n` +
          `🔢 *目录 CID*：\`${targetCid}\`\n\n` +
          `以后所有直接发送的磁力链接将自动下载到该目录。`,
        { parse_mode: "Markdown" }
      );
    }
    return;
  }

  // 20. Handle Delete Offline Task: del_task:<hashes>
  if (data.startsWith("del_task:")) {
    const hashes = data.replace("del_task:", "").split(",").filter(Boolean);
    const config = await storage.getUserConfig();

    if (!config || !config.cookie) {
      await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
      return;
    }

    const client = new U115Client(config.cookie);
    await client.deleteOfflineTasks(hashes, true);
    await tg.answerCallbackQuery(callbackId, "🗑️ 已撤销并删除该离线任务！");

    if (chatId && messageId) {
      await tg.editMessageText(
        chatId,
        messageId,
        `🗑️ *离线任务已成功撤销并删除！*\n\n关联的 ${hashes.length} 个离线任务与文件已从 115 中清理。`,
        { parse_mode: "Markdown" }
      );
    }
    return;
  }

  // 21. Handle Refresh/Check Magnet Task: check_mag:<hash>
  if (data.startsWith("check_mag:")) {
    const taskHash = data.replace("check_mag:", "").trim();
    await handleCheckMagnetTaskCallback(tg, storage, env, callbackId, chatId, messageId, taskHash, detectedHost);
    return;
  }
}

/**
 * Handles checking a single magnet offline task progress or completion.
 * Updates message with media details and player launch buttons if completed.
 */
async function handleCheckMagnetTaskCallback(
  tg: TelegramService,
  storage: StorageService,
  env: Env,
  callbackId: string,
  chatId?: number | string,
  messageId?: number,
  taskHash?: string,
  detectedHost?: string
): Promise<void> {
  if (!chatId || !messageId || !taskHash) {
    await tg.answerCallbackQuery(callbackId, "参数错误", true);
    return;
  }

  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.answerCallbackQuery(callbackId, "❌ 未登录 115", true);
    return;
  }

  const client = new U115Client(config.cookie);
  const targetCid = config.magnet_root_cid || config.anime_root_cid || "0";
  const targetPath = config.magnet_root_path || "/磁力下载";

  const taskInfo = await client.findTaskVideoFile(taskHash, targetCid);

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
    const token = await generateStreamToken(mainVideo.pickcode, env.TG_BOT_TOKEN);
    const workerDomain =
      env.WORKER_DOMAIN || config.worker_domain || detectedHost || "play.weitianshu.me";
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
    await tg.answerCallbackQuery(callbackId, "🎉 离线下载已完成！已为您生成播放直链！", true);
  } else if (taskInfo.status === "downloading") {
    const percent = taskInfo.percentDone ?? 0;
    const inlineButtons: InlineKeyboardButton[][] = [
      [
        {
          text: "🔄 刷新下载进度 / 播放",
          callback_data: `check_mag:${taskHash}`,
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
      `✅ *已成功提交 115 磁力离线下载！*\n\n` +
      `📁 *保存目录*：\`${targetPath}\`\n\n` +
      `⏳ *任务状态*：*115 后台离线下载中* (${percent}%)\n` +
      `💡 提示：该资源非云端秒传，115 正在拉取数据，下载完成后即可直接播放。\n\n` +
      `💡 可随时点击下方「🔄 刷新下载进度 / 播放」按钮检查最新进度。`;

    await tg.editMessageText(chatId, messageId, updatedText, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: inlineButtons },
    });
    await tg.answerCallbackQuery(callbackId, `⏳ 115 后台下载中 (${percent}%)`);
  } else if (taskInfo.status === "failed") {
    await tg.answerCallbackQuery(callbackId, `❌ 离线下载失败: ${taskInfo.error_msg || "未知错误"}`, true);
  } else {
    await tg.answerCallbackQuery(callbackId, "⏳ 任务仍在队列中，请稍候刷新...", false);
  }
}

