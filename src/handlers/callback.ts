import { Env, TelegramCallbackQuery, UserConfig } from "../types";
import { StorageService } from "../services/storage";
import { TelegramService } from "../services/telegram";
import { U115Client } from "../services/u115";

/**
 * Handles incoming inline keyboard callback queries from Telegram.
 */
export async function handleCallback(
  callbackQuery: TelegramCallbackQuery,
  env: Env
): Promise<void> {
  const tg = new TelegramService(env.TG_BOT_TOKEN);
  const storage = new StorageService(env.CONFIG_KV);
  const callbackId = callbackQuery.id;
  const chatId = callbackQuery.message?.chat.id;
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

  // Handle 115 QR Login Check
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
  }
}
