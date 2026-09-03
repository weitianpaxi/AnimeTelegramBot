import { StorageService } from "../../services/storage";
import { SubscriptionService } from "../../services/subscription";
import { TelegramService } from "../../services/telegram";
import { U115Client } from "../../services/u115";

export async function handleAskDeleteCallback(
  tg: TelegramService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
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
}

export async function handleCancelDeleteCallback(
  tg: TelegramService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined
): Promise<void> {
  await tg.answerCallbackQuery(callbackId, "已取消删除操作。");
  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, "👌 操作已取消，文件与任务已保留。");
  }
}
