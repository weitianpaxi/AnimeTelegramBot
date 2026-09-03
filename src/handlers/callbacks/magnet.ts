import { Env, InlineKeyboardButton } from "../../types";
import { StorageService } from "../../services/storage";
import { TelegramService } from "../../services/telegram";
import { U115Client } from "../../services/u115";
import { formatBytes } from "../../utils/parser";
import { generateStreamToken } from "../../utils/security";

export async function handleDelTaskCallback(
  tg: TelegramService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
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
}

export async function handleCheckMagnetTaskCallback(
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
