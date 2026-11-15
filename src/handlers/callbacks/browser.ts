import { Env, InlineKeyboardButton, UserConfig } from "../../types";
import { StorageService } from "../../services/storage";
import { escapeHtml, TelegramService } from "../../services/telegram";
import { U115Client } from "../../services/u115";
import { executeMagnetOfflinePush } from "../magnetShared";
import { pollMagnetTaskUntilComplete } from "../messages/magnet";

export async function renderFolderBrowser(
  client: U115Client,
  cid: string = "0",
  targetType: "anime" | "magnet" = "anime"
): Promise<{ text: string; inline_keyboard: InlineKeyboardButton[][] }> {
  const { folders, currentPath, parentCid } = await client.listSubFolders(cid);
  const browsePrefix = targetType === "magnet" ? "browse_mag_dir" : "browse_dir";
  const selectPrefix = targetType === "magnet" ? "select_mag_dir" : "select_dir";
  const titleLabel =
    targetType === "magnet"
      ? "🧲 <b>选择磁链直下默认保存目录</b>"
      : "📁 <b>选择动漫默认保存目录</b>";

  const text =
    `${titleLabel}\n\n` +
    `📍 <b>当前路径</b>：<code>${escapeHtml(currentPath)}</code>\n` +
    `🔢 <b>当前 CID</b>：<code>${escapeHtml(cid)}</code>\n\n` +
    `请在下方点击子文件夹进入，或直接设为保存目录：`;

  const keyboard: InlineKeyboardButton[][] = [];

  for (const f of folders.slice(0, 15)) {
    const displayName = f.name.length > 25 ? f.name.slice(0, 23) + "..." : f.name;
    keyboard.push([
      {
        text: `📁 ${displayName}`,
        callback_data: `${browsePrefix}:${f.cid}`,
      },
    ]);
  }

  const controlRow: InlineKeyboardButton[] = [];
  if (cid !== "0") {
    controlRow.push({
      text: "🔙 返回上一级",
      callback_data: `${browsePrefix}:${parentCid}`,
    });
  }
  controlRow.push({
    text: "🔄 刷新",
    callback_data: `${browsePrefix}:${cid}`,
  });
  keyboard.push(controlRow);

  keyboard.push([
    {
      text: targetType === "magnet" ? `✅ 将当前路径设为磁力下载目录` : `✅ 将当前路径设为动漫默认目录`,
      callback_data: `${selectPrefix}:${cid}`,
    },
  ]);

  return { text, inline_keyboard: keyboard };
}

export async function handleBrowseDirCallback(
  tg: TelegramService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const cid = data.replace("browse_dir:", "").trim() || "0";
  const config = await storage.getUserConfig();

  if (!config || !config.cookie) {
    await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
    return;
  }

  const client = new U115Client(config.cookie);
  const { text, inline_keyboard } = await renderFolderBrowser(client, cid, "anime");

  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard },
    });
  }
  await tg.answerCallbackQuery(callbackId);
}

export async function handleSelectDirCallback(
  tg: TelegramService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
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
      `🎉 <b>动漫默认保存目录设置成功！</b>\n\n` +
        `📁 <b>保存路径</b>：<code>${escapeHtml(currentPath)}</code>\n` +
        `🔢 <b>目录 CID</b>：<code>${escapeHtml(cid)}</code>\n\n` +
        `📺 以后所有动漫下载将自动保存在：\n<code>${escapeHtml(sampleDir)}</code>`,
      { parse_mode: "HTML" }
    );
  }
}

export async function handleBrowseMagDirCallback(
  tg: TelegramService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const cid = data.replace("browse_mag_dir:", "").trim() || "0";
  const config = await storage.getUserConfig();

  if (!config || !config.cookie) {
    await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
    return;
  }

  const client = new U115Client(config.cookie);
  const { text, inline_keyboard } = await renderFolderBrowser(client, cid, "magnet");

  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard },
    });
  }
  await tg.answerCallbackQuery(callbackId);
}

export async function handleSelectMagDirCallback(
  tg: TelegramService,
  storage: StorageService,
  env: Env,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string,
  detectedHost?: string,
  ctx?: ExecutionContext
): Promise<void> {
  const cid = data.replace("select_mag_dir:", "").trim() || "0";
  const config = await storage.getUserConfig();

  if (!config || !config.cookie) {
    await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
    return;
  }

  const client = new U115Client(config.cookie);
  const { currentPath } = await client.listSubFolders(cid);

  const updatedConfig: UserConfig = {
    ...config,
    magnet_root_cid: cid,
    magnet_root_path: currentPath,
    updated_at: new Date().toISOString(),
  };

  await storage.saveUserConfig(updatedConfig);
  await tg.answerCallbackQuery(callbackId, "🎉 磁力直下目录设置成功！");

  const pending = chatId ? await storage.getPendingMagnetsDetailed(chatId) : null;
  if (pending && pending.magnets.length > 0 && chatId) {
    await storage.deletePendingMagnets(chatId);

    const pushResult = await executeMagnetOfflinePush({
      client,
      storage,
      env,
      config: updatedConfig,
      cleanMagnets: pending.magnets,
      magnetNames: pending.names,
      targetCid: cid,
      targetPath: currentPath,
      detectedHost,
      successTitlePrefix: "🎉 <b>磁力保存目录已设置，并已自动推送到 115 并完成清理！</b>",
      existsTitlePrefix: "🎉 <b>磁力保存目录已设置，115 离线任务已同步并完成清理！</b>",
    });

    if (pushResult.ok) {
      if (messageId) {
        await tg.editMessageText(chatId, messageId, pushResult.text, {
          parse_mode: "HTML",
          reply_markup: pushResult.inline_keyboard
            ? { inline_keyboard: pushResult.inline_keyboard }
            : undefined,
        });
      } else {
        await tg.sendMessage(chatId, pushResult.text, {
          parse_mode: "HTML",
          reply_markup: pushResult.inline_keyboard
            ? { inline_keyboard: pushResult.inline_keyboard }
            : undefined,
        });
      }

      if (
        ctx &&
        messageId &&
        pending.magnets.length === 1 &&
        pushResult.hashes[0] &&
        pushResult.singleTaskInfo?.status === "downloading"
      ) {
        ctx.waitUntil(
          pollMagnetTaskUntilComplete(
            tg,
            client,
            chatId,
            messageId,
            pushResult.hashes[0],
            cid,
            currentPath,
            pending.names[0],
            env,
            detectedHost,
            updatedConfig,
            storage
          )
        );
      }
    } else if (messageId) {
      await tg.editMessageText(
        chatId,
        messageId,
        `🎉 <b>磁力保存目录已设置</b>：<code>${escapeHtml(currentPath)}</code>\n\n` +
          `${pushResult.text}\n请重新发送磁链重试。`,
        { parse_mode: "HTML" }
      );
    } else {
      await tg.sendMessage(
        chatId,
        `🎉 <b>磁力保存目录已设置</b>：<code>${escapeHtml(currentPath)}</code>\n\n` +
          `${pushResult.text}\n请重新发送磁链重试。`,
        { parse_mode: "HTML" }
      );
    }
  } else if (chatId && messageId) {
    await tg.editMessageText(
      chatId,
      messageId,
      `🎉 <b>磁力直下默认保存目录设置成功！</b>\n\n` +
        `📁 <b>保存路径</b>：<code>${escapeHtml(currentPath)}</code>\n` +
        `🔢 <b>目录 CID</b>：<code>${escapeHtml(cid)}</code>\n\n` +
        `以后所有直接发送的磁力链接将自动下载到该目录。`,
      { parse_mode: "HTML" }
    );
  }
}

export async function handleSetMagQuickCallback(
  tg: TelegramService,
  storage: StorageService,
  env: Env,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  detectedHost?: string,
  ctx?: ExecutionContext
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
    return;
  }

  const client = new U115Client(config.cookie);
  const baseCid = config.anime_root_cid || "0";
  const basePath = config.anime_root_path || "";

  let targetCid: string;
  try {
    const dirRes = await client.ensureDirectDownloadDir(baseCid, "磁力下载");
    targetCid = dirRes.cid;
  } catch (err: any) {
    const errMsg = err?.message || String(err);
    await tg.answerCallbackQuery(callbackId, "❌ 创建磁力下载目录失败", true);
    if (chatId && messageId) {
      await tg.editMessageText(
        chatId,
        messageId,
        `❌ <b>创建「磁力下载」目录失败</b>：${escapeHtml(errMsg)}`,
        { parse_mode: "HTML" }
      );
    } else if (chatId) {
      await tg.sendMessage(
        chatId,
        `❌ <b>创建「磁力下载」目录失败</b>：${escapeHtml(errMsg)}`,
        { parse_mode: "HTML" }
      );
    }
    return;
  }

  const targetPath = basePath === "/" || !basePath ? "/磁力下载" : `${basePath}/磁力下载`;

  const updatedConfig: UserConfig = {
    ...config,
    magnet_root_cid: targetCid,
    magnet_root_path: targetPath,
    updated_at: new Date().toISOString(),
  };

  await storage.saveUserConfig(updatedConfig);
  await tg.answerCallbackQuery(callbackId, "🎉 已创建「磁力下载」专属目录！");

  const pending = chatId ? await storage.getPendingMagnetsDetailed(chatId) : null;
  if (pending && pending.magnets.length > 0 && chatId) {
    await storage.deletePendingMagnets(chatId);

    const pushResult = await executeMagnetOfflinePush({
      client,
      storage,
      env,
      config: updatedConfig,
      cleanMagnets: pending.magnets,
      magnetNames: pending.names,
      targetCid,
      targetPath,
      detectedHost,
      successTitlePrefix: "🎉 <b>专属目录已创建，并已自动推送到 115 并完成清理！</b>",
      existsTitlePrefix: "🎉 <b>专属目录已创建，115 离线任务已同步并完成清理！</b>",
    });

    if (pushResult.ok) {
      if (messageId) {
        await tg.editMessageText(chatId, messageId, pushResult.text, {
          parse_mode: "HTML",
          reply_markup: pushResult.inline_keyboard
            ? { inline_keyboard: pushResult.inline_keyboard }
            : undefined,
        });
      } else {
        await tg.sendMessage(chatId, pushResult.text, {
          parse_mode: "HTML",
          reply_markup: pushResult.inline_keyboard
            ? { inline_keyboard: pushResult.inline_keyboard }
            : undefined,
        });
      }

      if (
        ctx &&
        messageId &&
        pending.magnets.length === 1 &&
        pushResult.hashes[0] &&
        pushResult.singleTaskInfo?.status === "downloading"
      ) {
        ctx.waitUntil(
          pollMagnetTaskUntilComplete(
            tg,
            client,
            chatId,
            messageId,
            pushResult.hashes[0],
            targetCid,
            targetPath,
            pending.names[0],
            env,
            detectedHost,
            updatedConfig,
            storage
          )
        );
      }
    } else {
      const failText =
        `🎉 <b>「磁力下载」目录已创建</b>：<code>${escapeHtml(targetPath)}</code>\n\n` +
        `${pushResult.text}\n请重新发送磁链重试。`;
      if (messageId) {
        await tg.editMessageText(chatId, messageId, failText, { parse_mode: "HTML" });
      } else {
        await tg.sendMessage(chatId, failText, { parse_mode: "HTML" });
      }
    }
  } else if (chatId && messageId) {
    await tg.editMessageText(
      chatId,
      messageId,
      `🎉 <b>「磁力下载」专属目录已创建并绑定！</b>\n\n` +
        `📁 <b>保存路径</b>：<code>${escapeHtml(targetPath)}</code>\n` +
        `🔢 <b>目录 CID</b>：<code>${escapeHtml(targetCid)}</code>`,
      { parse_mode: "HTML" }
    );
  }
}
