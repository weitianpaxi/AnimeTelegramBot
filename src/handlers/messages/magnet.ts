import { Env, UserConfig } from "../../types";
import { TelegramService } from "../../services/telegram";
import { StorageService } from "../../services/storage";
import { U115Client } from "../../services/u115";
import { InlineKeyboardButton } from "../../types/telegram";
import { cleanMagnet, extractMagnetDn, formatBytes } from "../../utils/parser";
import { generateStreamToken } from "../../utils/security";
import { renderFolderBrowser } from "../callback";

export async function handleDirectMagnetDownload(
  tg: TelegramService,
  storage: StorageService,
  env: Env,
  chatId: number | string,
  rawMagnets: string[],
  detectedHost?: string,
  ctx?: ExecutionContext
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 `/login` 完成 115 扫码登录！");
    return;
  }

  // Normalize all magnet links to 40-char Hex SHA1
  const cleanMagnets = rawMagnets.map((m) => cleanMagnet(m.trim())).filter(Boolean);
  if (cleanMagnets.length === 0) {
    await tg.sendMessage(chatId, "❌ 未能识别到有效的磁力链接。");
    return;
  }

  // Check if user has configured magnet_root_cid
  if (!config.magnet_root_cid) {
    // First-time setup flow: save pending magnets into KV
    await storage.savePendingMagnets(chatId, cleanMagnets);

    await tg.sendMessage(
      chatId,
      `🧲 *检测到 ${cleanMagnets.length} 个磁力下载链接！*\n\n` +
        `由于您是首次使用磁力直下功能，请选择默认保存的专属文件夹：\n\n` +
        `💡 *选项说明*：\n` +
        `1️⃣ *快速创建*：在当前动漫根目录下自动新建并绑定「磁力下载」子文件夹\n` +
        `2️⃣ *自定义浏览*：在 115 网盘目录树中点选已有文件夹`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "⚡ 在动漫目录下新建「磁力下载」并开始",
                callback_data: "set_mag_quick",
              },
            ],
            [
              {
                text: "📂 浏览网盘选择指定文件夹",
                callback_data: "browse_mag_dir:0",
              },
            ],
          ],
        },
      }
    );
    return;
  }

  // Config exists: push immediately to magnet_root_cid
  const client = new U115Client(config.cookie);
  const targetCid = config.magnet_root_cid;
  const targetPath = config.magnet_root_path || "/磁力下载";

  await tg.sendMessage(
    chatId,
    `🧲 正在向 115 提交 *${cleanMagnets.length}* 个磁链离线任务并执行杂鱼广告自动清理...`
  );

  const pushRes = await client.addOfflineTasks(cleanMagnets, targetCid);
  const hashes = cleanMagnets.map((m) => m.replace(/magnet:\?xt=urn:btih:/i, "").slice(0, 40));

  const isAlreadyExists =
    !pushRes.state &&
    (String(pushRes.error_msg || "").includes("存在") ||
      String(pushRes.error_msg || "").includes("已经") ||
      String(pushRes.error_msg || "").includes("重复") ||
      String(pushRes.errcode || "") === "10008");

  if (pushRes.state || isAlreadyExists) {
    // Wait for 115 cloud cache initialization (秒传 / 云端落地)
    await new Promise((resolve) => setTimeout(resolve, 2000));

    let cleanText = "";
    let videoDetailText = "";
    const inlineButtons: InlineKeyboardButton[][] = [];
    let singleTaskInfo: {
      status: "completed" | "downloading" | "failed" | "not_found";
      percentDone?: number;
      video?: any;
      taskFolderCid?: string;
    } | null = null;

    if (cleanMagnets.length === 1) {
      const taskHash = hashes[0];
      const magnetDn = extractMagnetDn(cleanMagnets[0]);
      const taskInfo = await client.findTaskVideoFile(taskHash, targetCid, magnetDn);
      singleTaskInfo = taskInfo;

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
          env.WORKER_DOMAIN || config.worker_domain || detectedHost || "play.weitianshu.me";
        const playBase = `https://${workerDomain}/play?p=${encodeURIComponent(mainVideo.pickcode)}&sign=${encodeURIComponent(token)}&n=${encodeURIComponent(mainVideo.name)}`;

        videoDetailText =
          `\n🎬 *主视频*：\`${mainVideo.name}\` (${formatBytes(mainVideo.size) || "未知大小"})\n` +
          `⚡ *状态*：*云端已就绪/下载完成*，已智能清洗完毕\n`;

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
        ? `\n\n🍿 *点击下方按钮可直接在本地播放器中串流播放！*`
        : `\n\n💡 若任务处于后台下载中，下载完成后即可点击「🔄 刷新下载进度 / 播放」直接拉起播放。`;

    const titlePrefix = isAlreadyExists
      ? "✅ *115 离线任务已同步并完成杂鱼清理！*"
      : "✅ *已成功提交 115 磁力离线下载并完成杂鱼清理！*";

    const msgId = await tg.sendMessageGetId(
      chatId,
      `${titlePrefix}\n\n` +
        `📁 *保存目录*：\`${targetPath}\`\n` +
        `🔢 *任务数量*：${cleanMagnets.length} 个离线任务\n` +
        `${videoDetailText}` +
        `${cleanText}\n` +
        `🔗 *任务列表*：\n` +
        cleanMagnets.slice(0, 3).map((m) => `• \`${m.slice(0, 55)}...\``).join("\n") +
        (cleanMagnets.length > 3 ? `\n• ...等共 ${cleanMagnets.length} 个任务` : "") +
        `${playTip}`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: inlineButtons,
        },
      }
    );

    // Background polling for single downloading task
    if (ctx && msgId && cleanMagnets.length === 1 && singleTaskInfo?.status === "downloading") {
      ctx.waitUntil(
        pollMagnetTaskUntilComplete(
          tg,
          client,
          chatId,
          msgId,
          hashes[0],
          targetCid,
          targetPath,
          extractMagnetDn(cleanMagnets[0]),
          env,
          detectedHost
        )
      );
    }
  } else {
    await tg.sendMessage(
      chatId,
      `❌ *推送离线任务失败*\n\n` +
        `⚠️ *错误原因*：${pushRes.error_msg || "未知错误"}\n` +
        `📁 *目标目录*：\`${targetPath}\``
    );
  }
}

export async function pollMagnetTaskUntilComplete(
  tg: TelegramService,
  client: U115Client,
  chatId: number | string,
  messageId: number,
  taskHash: string,
  targetCid: string,
  targetPath: string,
  magnetDn?: string,
  env?: Env,
  detectedHost?: string
): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    try {
      const taskInfo = await client.findTaskVideoFile(taskHash, targetCid, magnetDn);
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
        const token = await generateStreamToken(mainVideo.pickcode, env?.TG_BOT_TOKEN || "");
        const workerDomain =
          env?.WORKER_DOMAIN || detectedHost || "play.weitianshu.me";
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
        break;
      }
    } catch (err) {
      console.error("[pollMagnetTaskUntilComplete] Poller exception:", err);
    }
  }
}

export async function handleCheckMagCommand(
  tg: TelegramService,
  storage: StorageService,
  env: Env,
  chatId: number | string,
  detectedHost?: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 尚未登录 115，请发送 `/login` 扫码登录。");
    return;
  }

  const client = new U115Client(config.cookie);
  const tasks = await client.getOfflineTasks();

  if (!tasks || tasks.length === 0) {
    await tg.sendMessage(chatId, "📭 当前 115 中没有活跃的离线下载任务。");
    return;
  }

  let text = `📋 *115 离线任务列表 (共 ${tasks.length} 个)*：\n\n`;
  const keyboard: InlineKeyboardButton[][] = [];

  for (const t of tasks.slice(0, 8)) {
    const name = t.name || t.info_hash || "未知任务";
    const percent = typeof t.percentDone === "number" ? t.percentDone : 0;
    const isDone = t.status === 2 || percent === 100;
    const isFailed = t.status === -1;
    const statusText = isDone ? "✅ 已完成" : isFailed ? "❌ 失败" : `⏳ 下载中 (${percent}%)`;
    const taskHash = String(t.info_hash || "").toLowerCase();

    text += `• *${name.slice(0, 35)}${name.length > 35 ? "..." : ""}*\n  状态: ${statusText}\n\n`;

    if (taskHash) {
      keyboard.push([
        {
          text: isDone ? `🍿 播放: ${name.slice(0, 18)}` : `🔄 刷新: ${name.slice(0, 18)}`,
          callback_data: `check_mag:${taskHash}`,
        },
      ]);
    }
  }

  await tg.sendMessage(chatId, text, {
    parse_mode: "Markdown",
    reply_markup: keyboard.length > 0 ? { inline_keyboard: keyboard } : undefined,
  });
}

export async function handleSetMagnetCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string,
  rawPath: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 `/login` 完成 115 扫码登录！");
    return;
  }

  const client = new U115Client(config.cookie);

  if (!rawPath) {
    const currentCid = config.magnet_root_cid || config.anime_root_cid || "0";
    const { text, inline_keyboard } = await renderFolderBrowser(client, currentCid, "magnet");
    await tg.sendMessage(chatId, text, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard },
    });
    return;
  }

  await tg.sendMessage(chatId, `🔄 正在解析并创建 115 磁力目录：\`${rawPath}\`...`);
  try {
    const resolved = await client.resolvePathToCid(rawPath, "0");
    const updatedConfig: UserConfig = {
      ...config,
      magnet_root_cid: resolved.cid,
      magnet_root_path: resolved.path,
      updated_at: new Date().toISOString(),
    };

    await storage.saveUserConfig(updatedConfig);

    await tg.sendMessage(
      chatId,
      `🎉 *磁力直下默认保存目录设置成功！*\n\n` +
        `📁 *保存路径*：\`${resolved.path}\`\n` +
        `🔢 *目录 CID*：\`${resolved.cid}\`\n\n` +
        `以后所有直接发送的磁力链接将自动下载到该目录。`
    );
  } catch (err: any) {
    await tg.sendMessage(chatId, `❌ 设置目录失败：${err.message || String(err)}`);
  }
}
