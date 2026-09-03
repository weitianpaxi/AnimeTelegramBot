import { Env, TelegramCallbackQuery } from "../types";
import { StorageService } from "../services/storage";
import { SubscriptionService } from "../services/subscription";
import { TelegramService } from "../services/telegram";

// Sub-modules
import { handleCheckLoginCallback } from "./callbacks/login";
import {
  renderFolderBrowser,
  handleBrowseDirCallback,
  handleSelectDirCallback,
  handleBrowseMagDirCallback,
  handleSelectMagDirCallback,
  handleSetMagQuickCallback,
} from "./callbacks/browser";
import {
  renderSubscriptionList,
  handleSubQuickCallback,
  handleToggleSubCallback,
  handleUnsubBtnCallback,
  handleCheckSubsNowCallback,
} from "./callbacks/subscription";
import {
  renderSourceSelector,
  handleSetSourceCallback,
} from "./callbacks/settings";
import {
  handleSelClsCallback,
  handleEpMenuCallback,
  handlePickEpCallback,
  handleSubClsCallback,
  handleBackClsCallback,
} from "./callbacks/cluster";
import {
  handleAskDeleteCallback,
  handleConfirmDeleteCallback,
  handleCancelDeleteCallback,
} from "./callbacks/organize";
import {
  handleDelTaskCallback,
  handleCheckMagnetTaskCallback,
} from "./callbacks/magnet";

// Re-export UI renderers and handlers for backward compatibility
export {
  renderSubscriptionList,
  renderSourceSelector,
  renderFolderBrowser,
  handleCheckLoginCallback,
  handleBrowseDirCallback,
  handleSelectDirCallback,
  handleBrowseMagDirCallback,
  handleSelectMagDirCallback,
  handleSetMagQuickCallback,
  handleSubQuickCallback,
  handleToggleSubCallback,
  handleUnsubBtnCallback,
  handleCheckSubsNowCallback,
  handleSetSourceCallback,
  handleSelClsCallback,
  handleEpMenuCallback,
  handlePickEpCallback,
  handleSubClsCallback,
  handleBackClsCallback,
  handleAskDeleteCallback,
  handleConfirmDeleteCallback,
  handleCancelDeleteCallback,
  handleDelTaskCallback,
  handleCheckMagnetTaskCallback,
};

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

  // 1. 115 QR Login Check
  if (data.startsWith("check_login:")) {
    await handleCheckLoginCallback(tg, storage, callbackId, chatId, data);
    return;
  }

  // 2. Folder Browser Navigation
  if (data.startsWith("browse_dir:")) {
    await handleBrowseDirCallback(tg, storage, callbackId, chatId, messageId, data);
    return;
  }

  // 3. Folder Selection
  if (data.startsWith("select_dir:")) {
    await handleSelectDirCallback(tg, storage, callbackId, chatId, messageId, data);
    return;
  }

  // 4. Source Preference Selection
  if (data.startsWith("set_source:")) {
    await handleSetSourceCallback(tg, storage, callbackId, chatId, messageId, data);
    return;
  }

  // 5. Quick Subscription from /dl card
  if (data.startsWith("sub_quick:")) {
    await handleSubQuickCallback(tg, storage, subService, callbackId, chatId, data);
    return;
  }

  // 6. Toggle Subscription Status
  if (data.startsWith("toggle_sub:")) {
    await handleToggleSubCallback(tg, subService, callbackId, chatId, messageId, data);
    return;
  }

  // 7. Unsubscribe button
  if (data.startsWith("unsub_btn:")) {
    await handleUnsubBtnCallback(tg, subService, callbackId, chatId, messageId, data);
    return;
  }

  // 8. Check Subs Now button
  if (data === "check_subs_now") {
    await handleCheckSubsNowCallback(tg, env, callbackId, chatId);
    return;
  }

  // 9. Ask Delete Confirmation
  if (data.startsWith("ask_delete:")) {
    await handleAskDeleteCallback(tg, callbackId, chatId, messageId, data);
    return;
  }

  // 10. Confirm Delete
  if (data.startsWith("confirm_delete:")) {
    await handleConfirmDeleteCallback(tg, storage, subService, callbackId, chatId, messageId, data);
    return;
  }

  // 11. Cancel Delete
  if (data.startsWith("cancel_delete")) {
    await handleCancelDeleteCallback(tg, callbackId, chatId, messageId);
    return;
  }

  // 12. Cluster Download Selection
  if (data.startsWith("sel_cls:")) {
    await handleSelClsCallback(tg, storage, env, callbackId, chatId, messageId, data);
    return;
  }

  // 13. Episode Picker Menu
  if (data.startsWith("ep_menu:")) {
    await handleEpMenuCallback(tg, env, callbackId, chatId, messageId, data);
    return;
  }

  // 14. Single Episode Pick
  if (data.startsWith("pick_ep:")) {
    await handlePickEpCallback(tg, storage, env, callbackId, chatId, messageId, data);
    return;
  }

  // 15. Subscribe Specific Cluster
  if (data.startsWith("sub_cls:")) {
    await handleSubClsCallback(tg, storage, subService, env, callbackId, chatId, data);
    return;
  }

  // 16. Back to Cluster Selection Card
  if (data.startsWith("back_cls:")) {
    await handleBackClsCallback(tg, env, callbackId, chatId, messageId, data);
    return;
  }

  // 17. Magnet Folder Browser Navigation
  if (data.startsWith("browse_mag_dir:")) {
    await handleBrowseMagDirCallback(tg, storage, callbackId, chatId, messageId, data);
    return;
  }

  // 18. Magnet Folder Selection
  if (data.startsWith("select_mag_dir:")) {
    await handleSelectMagDirCallback(tg, storage, env, callbackId, chatId, messageId, data, detectedHost);
    return;
  }

  // 19. Quick Create Magnet Directory
  if (data === "set_mag_quick") {
    await handleSetMagQuickCallback(tg, storage, env, callbackId, chatId, messageId, detectedHost);
    return;
  }

  // 20. Delete Offline Task
  if (data.startsWith("del_task:")) {
    await handleDelTaskCallback(tg, storage, callbackId, chatId, messageId, data);
    return;
  }

  // 21. Refresh/Check Magnet Task
  if (data.startsWith("check_mag:")) {
    const taskHash = data.replace("check_mag:", "").trim();
    await handleCheckMagnetTaskCallback(tg, storage, env, callbackId, chatId, messageId, taskHash, detectedHost);
    return;
  }
}
