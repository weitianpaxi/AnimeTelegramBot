import { InlineKeyboardButton, SourceType, UserConfig } from "../../types";
import { StorageService } from "../../services/storage";
import { escapeHtml, TelegramService } from "../../services/telegram";

const SOURCE_LABELS: Record<SourceType, string> = {
  auto: "🤖 智能多源聚合 (Mikan + DMHY)",
  mikan: "🍊 仅蜜柑计划 (Mikan Project)",
  dmhy: "🌸 仅动漫花园 (DMHY)",
};

export function renderSourceSelector(currentSource: SourceType = "auto"): {
  text: string;
  inline_keyboard: InlineKeyboardButton[][];
} {
  const safeSource: SourceType =
    currentSource === "mikan" || currentSource === "dmhy" ? currentSource : "auto";

  const text =
    `⚙️ <b>配置动漫检索数据源</b>\n\n` +
    `📍 <b>当前策略</b>：${escapeHtml(SOURCE_LABELS[safeSource])}\n\n` +
    `请在下方选择您偏好的检索数据源：`;

  const keyboard: InlineKeyboardButton[][] = [
    [
      {
        text: safeSource === "auto" ? "✅ 🤖 智能多源聚合 (推荐)" : "🤖 智能多源聚合 (推荐)",
        callback_data: "set_source:auto",
      },
    ],
    [
      {
        text: safeSource === "mikan" ? "✅ 🍊 仅蜜柑计划 (Mikan)" : "🍊 仅蜜柑计划 (Mikan)",
        callback_data: "set_source:mikan",
      },
    ],
    [
      {
        text: safeSource === "dmhy" ? "✅ 🌸 仅动漫花园 (DMHY)" : "🌸 仅动漫花园 (DMHY)",
        callback_data: "set_source:dmhy",
      },
    ],
  ];

  return { text, inline_keyboard: keyboard };
}

export async function handleSourceMenuCallback(
  tg: TelegramService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined
): Promise<void> {
  const config = await storage.getUserConfig();
  const current = (config?.preferred_source as SourceType) || "auto";
  const { text, inline_keyboard } = renderSourceSelector(current);

  await tg.answerCallbackQuery(callbackId);
  if (chatId) {
    await tg.sendMessage(chatId, text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard },
    });
  }
}

export async function handleSetSourceCallback(
  tg: TelegramService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const rawSource = data.replace("set_source:", "").trim();
  if (rawSource !== "auto" && rawSource !== "mikan" && rawSource !== "dmhy") {
    await tg.answerCallbackQuery(callbackId, "❌ 无效的数据源选项", true);
    return;
  }
  const newSource = rawSource as SourceType;

  const config = (await storage.getUserConfig()) || {
    cookie: "",
    updated_at: new Date().toISOString(),
  };

  const updatedConfig: UserConfig = {
    ...config,
    preferred_source: newSource,
    updated_at: new Date().toISOString(),
  };

  await storage.saveUserConfig(updatedConfig);
  await tg.answerCallbackQuery(callbackId, "🎉 数据源偏好已更新！");

  if (chatId && messageId) {
    await tg.editMessageText(
      chatId,
      messageId,
      `🎉 <b>数据源配置已更新！</b>\n\n` +
        `📍 <b>当前策略</b>：${escapeHtml(SOURCE_LABELS[newSource])}\n\n` +
        `后续所有搜索将按照此策略自动获取动漫资源。`,
      { parse_mode: "HTML" }
    );
  }
}
