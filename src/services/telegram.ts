import { API_ENDPOINTS } from "../config/constants";
import { SendMessageOptions, SendPhotoOptions } from "../types/telegram";

/**
 * Escapes HTML special characters for Telegram HTML parse_mode.
 */
export function escapeHtml(text: string): string {
  if (!text) return "";
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export class TelegramService {
  private botToken: string;
  private apiBase: string;

  constructor(botToken: string) {
    this.botToken = botToken;
    this.apiBase = `${API_ENDPOINTS.TELEGRAM_API_BASE}${botToken}`;
  }

  private isEntityParseError(status: number, errorBody: string): boolean {
    if (status !== 400) return false;
    const lower = errorBody.toLowerCase();
    return (
      lower.includes("can't parse entities") ||
      lower.includes("parse entities") ||
      lower.includes("can't find end of")
    );
  }

  private async postTelegramMethod(
    method: string,
    payload: Record<string, any>
  ): Promise<Response | null> {
    const url = `${this.apiBase}/${method}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (res.ok) {
      return res;
    }

    const errText = await res.text();
    if (payload.parse_mode && this.isEntityParseError(res.status, errText)) {
      console.warn(
        `[Telegram] ${method} entity parse error, retrying without parse_mode:`,
        errText
      );
      const { parse_mode: _ignored, ...plainPayload } = payload;
      const retryRes = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(plainPayload),
      });
      if (retryRes.ok) {
        return retryRes;
      }
      console.error(`Failed to ${method} (retry without parse_mode):`, await retryRes.text());
      return null;
    }

    console.error(`Failed to ${method}:`, errText);
    return null;
  }

  /**
   * Sends a text message to the specified Telegram chat.
   */
  async sendMessage(
    chatId: number | string,
    text: string,
    options: SendMessageOptions = { parse_mode: "Markdown" }
  ): Promise<boolean> {
    try {
      const res = await this.postTelegramMethod("sendMessage", {
        chat_id: chatId,
        text,
        parse_mode: options.parse_mode,
        reply_markup: options.reply_markup,
        disable_web_page_preview: options.disable_web_page_preview,
      });
      return res !== null;
    } catch (err) {
      console.error("Error in sendMessage:", err);
      return false;
    }
  }

  /**
   * Sends a message and returns the sent message's message_id if successful.
   */
  async sendMessageGetId(
    chatId: number | string,
    text: string,
    options: SendMessageOptions = { parse_mode: "Markdown" }
  ): Promise<number | null> {
    try {
      const res = await this.postTelegramMethod("sendMessage", {
        chat_id: chatId,
        text,
        parse_mode: options.parse_mode,
        reply_markup: options.reply_markup,
        disable_web_page_preview: options.disable_web_page_preview,
      });
      if (!res) {
        return null;
      }
      const data: any = await res.json();
      return data?.result?.message_id || null;
    } catch (err) {
      console.error("Error in sendMessageGetId:", err);
      return null;
    }
  }

  /**
   * Sends a photo (e.g. 115 login QR code) to the specified Telegram chat.
   */
  async sendPhoto(
    chatId: number | string,
    photoUrl: string,
    options: SendPhotoOptions = {}
  ): Promise<boolean> {
    try {
      const res = await this.postTelegramMethod("sendPhoto", {
        chat_id: chatId,
        photo: photoUrl,
        caption: options.caption,
        parse_mode: options.parse_mode ?? "Markdown",
        reply_markup: options.reply_markup,
      });
      return res !== null;
    } catch (err) {
      console.error("Error in sendPhoto:", err);
      return false;
    }
  }

  /**
   * Edits the text of an existing message in Telegram.
   */
  async editMessageText(
    chatId: number | string,
    messageId: number,
    text: string,
    options: SendMessageOptions = { parse_mode: "Markdown" }
  ): Promise<boolean> {
    try {
      const res = await this.postTelegramMethod("editMessageText", {
        chat_id: chatId,
        message_id: messageId,
        text,
        parse_mode: options.parse_mode,
        reply_markup: options.reply_markup,
        disable_web_page_preview: options.disable_web_page_preview,
      });
      return res !== null;
    } catch (err) {
      console.error("Error in editMessageText:", err);
      return false;
    }
  }

  /**
   * Responds to an inline callback query.
   */
  async answerCallbackQuery(
    callbackQueryId: string,
    text?: string,
    showAlert: boolean = false
  ): Promise<boolean> {
    try {
      const res = await fetch(`${this.apiBase}/answerCallbackQuery`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          callback_query_id: callbackQueryId,
          text,
          show_alert: showAlert,
        }),
      });

      if (!res.ok) {
        console.error("Failed to answerCallbackQuery:", await res.text());
        return false;
      }
      return true;
    } catch (err) {
      console.error("Error in answerCallbackQuery:", err);
      return false;
    }
  }

  /**
   * Sets or updates the Telegram Bot Webhook URL.
   */
  async setWebhook(webhookUrl: string, secretToken?: string): Promise<{ ok: boolean; description?: string }> {
    try {
      const body: Record<string, any> = { url: webhookUrl };
      if (secretToken) body.secret_token = secretToken;
      const res = await fetch(`${this.apiBase}/setWebhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return (await res.json()) as any;
    } catch (err: any) {
      return { ok: false, description: err?.message || String(err) };
    }
  }

  /**
   * Gets the current Telegram Bot Webhook info.
   */
  async getWebhookInfo(): Promise<any> {
    try {
      const res = await fetch(`${this.apiBase}/getWebhookInfo`);
      return (await res.json()) as any;
    } catch (err: any) {
      return { ok: false, description: err?.message || String(err) };
    }
  }
}
