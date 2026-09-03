import { InlineKeyboardButton, SourceType, UserConfig } from "../../types";
import { StorageService } from "../../services/storage";
import { TelegramService } from "../../services/telegram";

export function renderSourceSelector(currentSource: SourceType = "auto"): {
  text: string;
  inline_keyboard: InlineKeyboardButton[][];
} {
  const sourceNameMap: Record<SourceType, string> = {
    auto: "🤖 智能多源聚合 (优先蜜柑，无果回退动漫花园)",
    mikan: "🍊 仅蜜柑计划 (Mikan Project)",
    dmhy: "🌸 仅动漫花园 (DMHY)",
  };

  const text =
    `⚙️ *配置动漫检索数据源*\n\n` +
    `📍 *当前策略*：${sourceNameMap[currentSource]}\n\n` +
    `请在下方选择您偏好的检索数据源：`;

  const keyboard: InlineKeyboardButton[][] = [
    [
      {
        text: currentSource === "auto" ? "✅ 🤖 智能多源聚合 (推荐)" : "🤖 智能多源聚合 (推荐)",
        callback_data: "set_source:auto",
      },
    ],
    [
      {
        text: currentSource === "mikan" ? "✅ 🍊 仅蜜柑计划 (Mikan)" : "🍊 仅蜜柑计划 (Mikan)",
        callback_data: "set_source:mikan",
      },
    ],
    [
      {
        text: currentSource === "dmhy" ? "✅ 🌸 仅动漫花园 (DMHY)" : "🌸 仅动漫花园 (DMHY)",
        callback_data: "set_source:dmhy",
      },
    ],
  ];

  return { text, inline_keyboard: keyboard };
}

export async function handleSetSourceCallback(
  tg: TelegramService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const newSource = data.replace("set_source:", "").trim() as SourceType;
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

  const sourceNameMap: Record<SourceType, string> = {
    auto: "🤖 智能多源聚合 (优先蜜柑，无果回退动漫花园)",
    mikan: "🍊 仅蜜柑计划 (Mikan Project)",
    dmhy: "🌸 仅动漫花园 (DMHY)",
  };

  if (chatId && messageId) {
    await tg.editMessageText(
      chatId,
      messageId,
      `🎉 *数据源配置已更新！*\n\n` +
        `📍 *当前策略*：${sourceNameMap[newSource]}\n\n` +
        `后续所有搜索将按照此策略自动获取动漫资源。`,
      { parse_mode: "Markdown" }
    );
  }
}
