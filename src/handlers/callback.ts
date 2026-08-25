import { Env, InlineKeyboardButton, SourceType, TelegramCallbackQuery, UserConfig } from "../types";
import { StorageService } from "../services/storage";
import { TelegramService } from "../services/telegram";
import { U115Client } from "../services/u115";

/**
 * Renders data source selector text and inline keyboard.
 */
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

/**
 * Renders directory browser text and inline keyboard for Telegram.
 */
export async function renderFolderBrowser(
  client: U115Client,
  cid: string = "0"
): Promise<{ text: string; inline_keyboard: InlineKeyboardButton[][] }> {
  const { folders, currentPath, parentCid } = await client.listSubFolders(cid);

  const text =
    `📁 *选择动漫默认保存目录*\n\n` +
    `📍 *当前路径*：\`${currentPath}\`\n` +
    `🔢 *当前 CID*：\`${cid}\`\n\n` +
    `请在下方点击子文件夹进入，或直接设为默认保存目录：`;

  const keyboard: InlineKeyboardButton[][] = [];

  // Folder navigation buttons (up to 15 folders, 1 per row for long names)
  for (const f of folders.slice(0, 15)) {
    const displayName = f.name.length > 25 ? f.name.slice(0, 23) + "..." : f.name;
    keyboard.push([
      {
        text: `📁 ${displayName}`,
        callback_data: `browse_dir:${f.cid}`,
      },
    ]);
  }

  // Control row
  const controlRow: InlineKeyboardButton[] = [];
  if (cid !== "0") {
    controlRow.push({
      text: "🔙 返回上一级",
      callback_data: `browse_dir:${parentCid}`,
    });
  }
  controlRow.push({
    text: "🔄 刷新",
    callback_data: `browse_dir:${cid}`,
  });
  keyboard.push(controlRow);

  // Confirm selection button
  keyboard.push([
    {
      text: `✅ 将当前路径设为默认目录`,
      callback_data: `select_dir:${cid}`,
    },
  ]);

  return { text, inline_keyboard: keyboard };
}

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

  // 1. Handle 115 QR Login Check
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
    return;
  }

  // 2. Handle Folder Browser Navigation: browse_dir:<cid>
  if (data.startsWith("browse_dir:")) {
    const cid = data.replace("browse_dir:", "").trim() || "0";
    const config = await storage.getUserConfig();

    if (!config || !config.cookie) {
      await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
      return;
    }

    const client = new U115Client(config.cookie);
    const { text, inline_keyboard } = await renderFolderBrowser(client, cid);

    if (chatId && messageId) {
      await tg.editMessageText(chatId, messageId, text, {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard },
      });
    }
    await tg.answerCallbackQuery(callbackId);
    return;
  }

  // 3. Handle Folder Selection: select_dir:<cid>
  if (data.startsWith("select_dir:")) {
    const cid = data.replace("select_dir:", "").trim() || "0";
    const config = await storage.getUserConfig();

    if (!config || !config.cookie) {
      await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
      return;
    }

    const client = new U115Client(config.cookie);
    const { currentPath } = await client.listSubFolders(cid);

    const updatedConfig: UserConfig = {
      ...config,
      anime_root_cid: cid,
      anime_root_path: currentPath,
      updated_at: new Date().toISOString(),
    };

    await storage.saveUserConfig(updatedConfig);
    await tg.answerCallbackQuery(callbackId, "🎉 默认目录保存成功！");

    const sampleDir = currentPath === "/" ? "/[作品名]/Season 1/" : `${currentPath}/[作品名]/Season 1/`;

    if (chatId && messageId) {
      await tg.editMessageText(
        chatId,
        messageId,
        `🎉 *动漫默认保存目录设置成功！*\n\n` +
          `📁 *保存路径*：\`${currentPath}\`\n` +
          `🔢 *目录 CID*：\`${cid}\`\n\n` +
          `📺 以后所有动漫下载将自动保存在：\n\`${sampleDir}\``,
        { parse_mode: "Markdown" }
      );
    }
    return;
  }

  // 4. Handle Source Preference Selection: set_source:<type>
  if (data.startsWith("set_source:")) {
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
    return;
  }

  // 5. Handle Ask Delete Confirmation: ask_delete:<cid>:<name>
  if (data.startsWith("ask_delete:")) {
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
    return;
  }

  // 6. Handle Confirm Delete: confirm_delete:<cid>:<name>
  if (data.startsWith("confirm_delete:")) {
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
    return;
  }

  // 7. Handle Cancel Delete: cancel_delete
  if (data.startsWith("cancel_delete")) {
    await tg.answerCallbackQuery(callbackId, "已取消删除操作。");
    if (chatId && messageId) {
      await tg.editMessageText(chatId, messageId, "👌 操作已取消，文件与任务已保留。");
    }
    return;
  }
}
