import { UserConfig } from "../../types";
import { StorageService } from "../../services/storage";
import { escapeHtml, TelegramService } from "../../services/telegram";
import { U115Client } from "../../services/u115";

export async function handleCheckLoginCallback(
  tg: TelegramService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  data: string
): Promise<void> {
  let uid = "";
  if (data.startsWith("chk_l:")) {
    const actionId = data.replace("chk_l:", "").trim();
    const sessionData = await storage.getActionSession<{ uid: string }>(actionId);
    uid = sessionData?.uid || "";
  } else {
    uid = data.replace("check_login:", "").trim();
  }

  const session = uid ? await storage.getLoginSession(uid) : null;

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
    const loginResult = await U115Client.loginWithQr(uid);
    if (loginResult && loginResult.cookie) {
      const existingConfig = await storage.getUserConfig();
      const userConfig: UserConfig = {
        ...(existingConfig || {}),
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
          `🎉 <b>115 登录成功！</b>\n` +
            `👤 账号：<b>${escapeHtml(userConfig.user_name || "115用户")}</b>\n` +
            `🔐 凭证已保存至 Cloudflare KV。\n\n` +
            `现在您可以随时发送 <code>/dl &lt;作品名&gt;</code> 或直接发送作品名下载动漫了！`,
          { parse_mode: "HTML" }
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
