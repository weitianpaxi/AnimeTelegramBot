import { Env, InlineKeyboardButton, UserConfig } from "../../types";
import { StorageService } from "../../services/storage";
import { TelegramService } from "../../services/telegram";
import { U115Client } from "../../services/u115";
import { extractMagnetDn, formatBytes } from "../../utils/parser";
import { generateStreamToken } from "../../utils/security";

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

  for (const f of folders.slice(0, 15)) {
    const displayName = f.name.length > 25 ? f.name.slice(0, 23) + "..." : f.name;
    keyboard.push([
      {
        text: `📁 ${displayName}`,
        callback_data: `${browsePrefix}:${f.cid}`,
      },
    ]);
  }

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

  keyboard.push([
    {
      text: targetType === "magnet" ? `✅ 将当前路径设为磁力下载目录` : `✅ 将当前路径设为动漫默认目录`,
      callback_data: `${selectPrefix}:${cid}`,
    },
  ]);

  return { text, inline_keyboard: keyboard };
}

export async function handleBrowseDirCallback(
  tg: TelegramService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const cid = data.replace("browse_dir:", "").trim() || "0";
  const config = await storage.getUserConfig();

  if (!config || !config.cookie) {
    await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
    return;
  }

  const client = new U115Client(config.cookie);
  const { text, inline_keyboard } = await renderFolderBrowser(client, cid, "anime");

  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, text, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard },
    });
  }
  await tg.answerCallbackQuery(callbackId);
}

export async function handleSelectDirCallback(
  tg: TelegramService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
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
}

export async function handleBrowseMagDirCallback(
  tg: TelegramService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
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
}

export async function handleSelectMagDirCallback(
  tg: TelegramService,
  storage: StorageService,
  env: Env,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string,
  detectedHost?: string
): Promise<void> {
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

  const pendingMagnets = chatId ? await storage.getPendingMagnets(chatId) : null;
  if (pendingMagnets && pendingMagnets.length > 0 && chatId) {
    await storage.deletePendingMagnets(chatId);
    const pushRes = await client.addOfflineTasks(pendingMagnets, cid);
    const hashes = pendingMagnets.map((m) => m.replace(/magnet:\?xt=urn:btih:/i, "").slice(0, 40));

    if (pushRes.state) {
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

      if (messageId) {
        await tg.editMessageText(
          chatId,
          messageId,
          `🎉 *磁力保存目录已设置，并已自动推送到 115 并完成清理！*\n\n` +
            `📁 *保存路径*：\`${currentPath}\`\n` +
            `🔢 *任务数量*：${pendingMagnets.length} 个离线任务\n` +
            `${videoDetailText}` +
            `${cleanText}\n` +
            `🔗 *任务列表*：\n` +
            pendingMagnets.slice(0, 3).map((m) => `• \`${m.slice(0, 55)}...\``).join("\n") +
            (pendingMagnets.length > 3 ? `\n• ...等共 ${pendingMagnets.length} 个任务` : "") +
            `${playTip}`,
          {
            parse_mode: "Markdown",
            reply_markup: { inline_keyboard: inlineButtons },
          }
        );
      }
    } else if (messageId) {
      await tg.editMessageText(
        chatId,
        messageId,
        `🎉 *磁力保存目录已设置*：\`${currentPath}\`\n\n` +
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
}

export async function handleSetMagQuickCallback(
  tg: TelegramService,
  storage: StorageService,
  env: Env,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  detectedHost?: string
): Promise<void> {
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

  const pendingMagnets = chatId ? await storage.getPendingMagnets(chatId) : null;
  if (pendingMagnets && pendingMagnets.length > 0 && chatId) {
    await storage.deletePendingMagnets(chatId);
    const pushRes = await client.addOfflineTasks(pendingMagnets, targetCid);
    const hashes = pendingMagnets.map((m) => m.replace(/magnet:\?xt=urn:btih:/i, "").slice(0, 40));

    if (pushRes.state) {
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
          reply_markup: { inline_keyboard: inlineButtons },
        }
      );
    }
  }
}
