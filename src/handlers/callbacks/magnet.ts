import { Env } from "../../types";
import { StorageService } from "../../services/storage";
import { escapeHtml, TelegramService } from "../../services/telegram";
import { U115Client } from "../../services/u115";
import {
  buildMagnetCompletedCard,
  buildMagnetProgressCard,
  DeleteTaskActionPayload,
} from "../magnetShared";

export async function handleDelTaskCallback(
  tg: TelegramService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  let hashes: string[] = [];

  if (data.startsWith("del_t:")) {
    const actionId = data.replace("del_t:", "").trim();
    const session = await storage.getActionSession<DeleteTaskActionPayload>(actionId);
    if (!session || !Array.isArray(session.hashes) || session.hashes.length === 0) {
      await tg.answerCallbackQuery(callbackId, "❌ 该任务操作会话已过期，请发送 /checkmag 查看任务", true);
      return;
    }
    hashes = session.hashes.filter(Boolean);
  } else {
    hashes = data.replace("del_task:", "").split(",").map((s) => s.trim()).filter(Boolean);
  }

  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
    return;
  }

  const client = new U115Client(config.cookie);
  const ok = await client.deleteOfflineTasks(hashes, true);

  if (!ok) {
    await tg.answerCallbackQuery(callbackId, "❌ 删除离线任务失败，请稍后重试", true);
    return;
  }

  await tg.answerCallbackQuery(callbackId, "🗑️ 已撤销并删除该离线任务！");

  if (chatId && messageId) {
    await tg.editMessageText(
      chatId,
      messageId,
      `🗑️ <b>离线任务已成功撤销并删除！</b>\n\n关联的 ${hashes.length} 个离线任务与文件已从 115 中清理。`,
      { parse_mode: "HTML" }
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
  taskHashOrData?: string,
  detectedHost?: string
): Promise<void> {
  let taskHash = (taskHashOrData || "").trim();
  if (taskHash.startsWith("chk_m:")) {
    const actionId = taskHash.replace("chk_m:", "").trim();
    const session = await storage.getActionSession<{ hash: string }>(actionId);
    taskHash = session?.hash || "";
  }

  if (!chatId || !messageId || !taskHash) {
    await tg.answerCallbackQuery(callbackId, "❌ 任务参数无效或已过期", true);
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
    const card = await buildMagnetCompletedCard({
      heading: "🎉 <b>115 磁力离线下载已完成并已完成杂鱼清理！</b>",
      targetPath,
      targetCid,
      video: taskInfo.video,
      cleanStats,
      env,
      config,
      detectedHost,
      storage,
      hashes: [taskHash],
    });

    await tg.editMessageText(chatId, messageId, card.text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: card.inline_keyboard },
    });
    await tg.answerCallbackQuery(callbackId, "🎉 离线下载已完成！已为您生成播放直链！", true);
  } else if (taskInfo.status === "downloading") {
    const percent = taskInfo.percentDone ?? 0;
    const card = await buildMagnetProgressCard({
      heading: "✅ <b>已成功提交 115 磁力离线下载！</b>",
      targetPath,
      targetCid,
      taskHash,
      status: "downloading",
      percentDone: percent,
      storage,
    });

    await tg.editMessageText(chatId, messageId, card.text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: card.inline_keyboard },
    });
    await tg.answerCallbackQuery(callbackId, `⏳ 115 后台下载中 (${percent}%)`);
  } else if (taskInfo.status === "failed") {
    await tg.answerCallbackQuery(
      callbackId,
      `❌ 离线下载失败: ${taskInfo.error_msg || "未知错误"}`,
      true
    );
    await tg.editMessageText(
      chatId,
      messageId,
      `❌ <b>115 离线下载失败</b>\n\n` +
        `📁 <b>保存目录</b>：<code>${escapeHtml(targetPath)}</code>\n` +
        `⚠️ <b>错误原因</b>：${escapeHtml(taskInfo.error_msg || "未知错误")}`,
      { parse_mode: "HTML" }
    );
  } else {
    await tg.answerCallbackQuery(callbackId, "⏳ 任务仍在队列中，请稍候刷新...", false);
  }
}
