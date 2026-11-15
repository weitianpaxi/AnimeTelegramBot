import { StorageService } from "../../services/storage";
import { SubscriptionService } from "../../services/subscription";
import { escapeHtml, TelegramService } from "../../services/telegram";
import { U115Client } from "../../services/u115";
import { DeleteActionPayload } from "../magnetShared";

export async function handleAskDeleteCallback(
  tg: TelegramService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  let actionId = "";
  let payload: DeleteActionPayload | null = null;

  if (data.startsWith("ask_del:")) {
    actionId = data.replace("ask_del:", "").trim();
    payload = await storage.getActionSession<DeleteActionPayload>(actionId);
    if (!payload) {
      await tg.answerCallbackQuery(callbackId, "❌ 该操作会话已过期，请使用 /delete 指令操作", true);
      return;
    }
  } else {
    // Legacy fallback
    const parts = data.replace("ask_delete:", "").split(":");
    const cid = parts[0] || "";
    const name = parts.slice(1).join(":");
    payload = { cid, name };
    actionId = await storage.saveActionSession<DeleteActionPayload>(payload);
  }

  const displayName = payload.officialTitle || payload.name;

  if (chatId && messageId) {
    await tg.editMessageText(
      chatId,
      messageId,
      `⚠️ <b>危险操作确认</b>\n\n确定要从 115 网盘中删除《<b>${escapeHtml(displayName)}</b>》的对应目录及离线任务吗？\n（相关文件将移至 115 回收站）`,
      {
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "💥 确认彻底删除",
                callback_data: `cfm_del:${actionId}`,
              },
              {
                text: "❌ 取消",
                callback_data: "cxl_del",
              },
            ],
          ],
        },
      }
    );
  }
  await tg.answerCallbackQuery(callbackId);
}

export async function handleConfirmDeleteCallback(
  tg: TelegramService,
  storage: StorageService,
  subService: SubscriptionService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  let payload: DeleteActionPayload | null = null;

  if (data.startsWith("cfm_del:")) {
    const actionId = data.replace("cfm_del:", "").trim();
    payload = await storage.getActionSession<DeleteActionPayload>(actionId);
    if (!payload) {
      await tg.answerCallbackQuery(callbackId, "❌ 该操作会话已过期，请使用 /delete 指令操作", true);
      return;
    }
  } else {
    const parts = data.replace("confirm_delete:", "").split(":");
    payload = {
      cid: parts[0] || "",
      name: parts.slice(1).join(":"),
    };
  }

  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
    return;
  }

  const client = new U115Client(config.cookie);
  const rootCid = config.anime_root_cid || "0";
  const res = await client.deleteAnimeAndTasks(payload.name, rootCid, payload.cid || undefined);

  const primaryRemoveKey = payload.officialTitle || payload.name;
  const removed = await subService.removeSubscription(primaryRemoveKey, payload.season);
  if (!removed && payload.name && payload.name !== primaryRemoveKey) {
    await subService.removeSubscription(payload.name, payload.season);
  }

  await tg.answerCallbackQuery(callbackId, "🗑️ 已完成删除！");

  if (chatId && messageId) {
    await tg.editMessageText(
      chatId,
      messageId,
      `🗑️ <b>《${escapeHtml(res.officialTitle)}》已成功清理！</b>\n\n` +
        `📁 <b>文件夹删除</b>：${res.deletedFolder ? "✅ 已删除" : "已移至回收站或不存在"}\n` +
        `📥 <b>离线任务清理</b>：${res.deletedTasksCount} 个任务已移除\n\n` +
        `网盘空间已释放。`,
      { parse_mode: "HTML" }
    );
  }
}

export async function handleCancelDeleteCallback(
  tg: TelegramService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined
): Promise<void> {
  await tg.answerCallbackQuery(callbackId, "已取消删除操作。");
  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, "👌 操作已取消，文件与任务已保留。", {
      parse_mode: "HTML",
    });
  }
}
