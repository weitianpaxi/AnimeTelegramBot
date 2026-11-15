import { Env, UserConfig } from "../../types";
import { escapeHtml, TelegramService } from "../../services/telegram";
import { StorageService } from "../../services/storage";
import { U115Client } from "../../services/u115";
import { cleanMagnet, extractMagnetDn } from "../../utils/parser";
import { renderFolderBrowser } from "../callbacks/browser";
import {
  buildMagnetCompletedCard,
  createCheckMagnetCallbackData,
  executeMagnetOfflinePush,
} from "../magnetShared";

const DEFAULT_POLL_ATTEMPTS = 4;
const DEFAULT_POLL_INTERVAL_MS = 5000;

export async function handleDirectMagnetDownload(
  tg: TelegramService,
  storage: StorageService,
  env: Env,
  chatId: number | string,
  rawMagnets: string[],
  detectedHost?: string,
  ctx?: ExecutionContext
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 <code>/login</code> 完成 115 扫码登录！", {
      parse_mode: "HTML",
    });
    return;
  }

  // Extract dn BEFORE cleanMagnet normalizes/strips query params, and reject invalid hashes
  const cleanMagnets: string[] = [];
  const magnetNames: (string | undefined)[] = [];
  let invalidCount = 0;

  for (const raw of rawMagnets) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const dn = extractMagnetDn(trimmed);
    const cleaned = cleanMagnet(trimmed);
    if (!cleaned) {
      invalidCount += 1;
      continue;
    }
    cleanMagnets.push(cleaned);
    magnetNames.push(dn);
  }

  if (cleanMagnets.length === 0) {
    await tg.sendMessage(
      chatId,
      "❌ <b>未能识别到有效的磁力链接</b>\n\n请确认磁链包含合法的 40 位 Hex 或 32 位 Base32 BT InfoHash（<code>xt=urn:btih:...</code>）。",
      { parse_mode: "HTML" }
    );
    return;
  }

  // Check if user has configured magnet_root_cid
  if (!config.magnet_root_cid) {
    await storage.savePendingMagnets(chatId, cleanMagnets, magnetNames);

    const invalidNote =
      invalidCount > 0 ? `\n⚠️ <b>提示</b>：已自动忽略 ${invalidCount} 条无效哈希磁力链接\n` : "";

    await tg.sendMessage(
      chatId,
      `🧲 <b>检测到 ${cleanMagnets.length} 个有效磁力下载链接！</b>${invalidNote}\n\n` +
        `由于您是首次使用磁力直下功能，请选择默认保存的专属文件夹：\n\n` +
        `💡 <b>选项说明</b>：\n` +
        `1️⃣ <b>快速创建</b>：在当前动漫根目录下自动新建并绑定「磁力下载」子文件夹\n` +
        `2️⃣ <b>自定义浏览</b>：在 115 网盘目录树中点选已有文件夹`,
      {
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "⚡ 在动漫目录下新建「磁力下载」并开始",
                callback_data: "set_mag_quick",
              },
            ],
            [
              {
                text: "📂 浏览网盘选择指定文件夹",
                callback_data: "browse_mag_dir:0",
              },
            ],
          ],
        },
      }
    );
    return;
  }

  // Config exists: push immediately to magnet_root_cid
  const client = new U115Client(config.cookie);
  const targetCid = config.magnet_root_cid;
  const targetPath = config.magnet_root_path || "/磁力下载";

  await tg.sendMessage(
    chatId,
    `🧲 正在向 115 提交 <b>${cleanMagnets.length}</b> 个磁链离线任务并执行杂鱼广告自动清理...`,
    { parse_mode: "HTML" }
  );

  const pushResult = await executeMagnetOfflinePush({
    client,
    storage,
    env,
    config,
    cleanMagnets,
    magnetNames,
    targetCid,
    targetPath,
    detectedHost,
    successTitlePrefix: "✅ <b>已成功提交 115 磁力离线下载并完成杂鱼清理！</b>",
    existsTitlePrefix: "✅ <b>115 离线任务已同步并完成杂鱼清理！</b>",
    invalidCount,
  });

  if (pushResult.ok) {
    const msgId = await tg.sendMessageGetId(chatId, pushResult.text, {
      parse_mode: "HTML",
      reply_markup: pushResult.inline_keyboard
        ? { inline_keyboard: pushResult.inline_keyboard }
        : undefined,
    });

    // Background polling bounded within Worker waitUntil budget (<= 22s total sleep)
    if (
      ctx &&
      msgId &&
      cleanMagnets.length === 1 &&
      pushResult.hashes[0] &&
      pushResult.singleTaskInfo?.status === "downloading"
    ) {
      ctx.waitUntil(
        pollMagnetTaskUntilComplete(
          tg,
          client,
          chatId,
          msgId,
          pushResult.hashes[0],
          targetCid,
          targetPath,
          magnetNames[0],
          env,
          detectedHost,
          config,
          storage
        )
      );
    }
  } else {
    await tg.sendMessage(chatId, pushResult.text, { parse_mode: "HTML" });
  }
}

export async function pollMagnetTaskUntilComplete(
  tg: TelegramService,
  client: U115Client,
  chatId: number | string,
  messageId: number,
  taskHash: string,
  targetCid: string,
  targetPath: string,
  magnetDn?: string,
  env?: Env,
  detectedHost?: string,
  config?: UserConfig | null,
  storage?: StorageService,
  options?: { maxAttempts?: number; intervalMs?: number }
): Promise<void> {
  const maxAttempts = options?.maxAttempts ?? DEFAULT_POLL_ATTEMPTS;
  const intervalMs = options?.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const effectiveStorage = storage ?? (env?.CONFIG_KV ? new StorageService(env.CONFIG_KV) : undefined);

  for (let i = 0; i < maxAttempts; i++) {
    await new Promise((r) => setTimeout(r, intervalMs));
    try {
      const taskInfo = await client.findTaskVideoFile(taskHash, targetCid, magnetDn);
      if (taskInfo.status === "completed" && taskInfo.video && taskInfo.video.pickcode) {
        const cleanStats = await client.cleanJunkAndEmptyFolders(taskInfo.taskFolderCid || targetCid);
        const effectiveConfig =
          config !== undefined
            ? config
            : effectiveStorage
            ? await effectiveStorage.getUserConfig()
            : null;

        const effectiveEnv =
          env ||
          ({
            CONFIG_KV: undefined as unknown as KVNamespace,
            TG_BOT_TOKEN: "",
            TG_ADMIN_ID: "",
          } as Env);

        const card = await buildMagnetCompletedCard({
          heading: "🎉 <b>115 磁力离线下载已完成并已完成杂鱼清理！</b>",
          targetPath,
          targetCid,
          video: taskInfo.video,
          cleanStats,
          env: effectiveEnv,
          config: effectiveConfig,
          detectedHost,
          storage: effectiveStorage,
          hashes: [taskHash],
        });

        await tg.editMessageText(chatId, messageId, card.text, {
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: card.inline_keyboard },
        });
        break;
      }

      if (taskInfo.status === "failed") {
        break;
      }
    } catch (err) {
      console.error("[pollMagnetTaskUntilComplete] Poller exception:", err);
    }
  }
}

export async function handleCheckMagCommand(
  tg: TelegramService,
  storage: StorageService,
  _env: Env,
  chatId: number | string,
  _detectedHost?: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 尚未登录 115，请发送 <code>/login</code> 扫码登录。", {
      parse_mode: "HTML",
    });
    return;
  }

  const client = new U115Client(config.cookie);
  const tasks = await client.getOfflineTasks();

  if (!tasks || tasks.length === 0) {
    await tg.sendMessage(chatId, "📭 当前 115 中没有活跃的离线下载任务。", {
      parse_mode: "HTML",
    });
    return;
  }

  let text = `📋 <b>115 离线任务列表 (共 ${tasks.length} 个)</b>：\n\n`;
  const keyboard = [];

  for (const t of tasks.slice(0, 8)) {
    const rawName = String(t.name || t.info_hash || "未知任务");
    const displayName = rawName.length > 35 ? rawName.slice(0, 35) + "..." : rawName;
    const percent = typeof t.percentDone === "number" ? t.percentDone : 0;
    const isDone = t.status === 2 || percent === 100;
    const isFailed = t.status === -1;
    const statusText = isDone ? "✅ 已完成" : isFailed ? "❌ 失败" : `⏳ 下载中 (${percent}%)`;
    const taskHash = String(t.info_hash || "").trim().toLowerCase();

    text += `• <b>${escapeHtml(displayName)}</b>\n  状态: ${statusText}\n\n`;

    if (taskHash) {
      const cbData = await createCheckMagnetCallbackData(storage, taskHash);
      keyboard.push([
        {
          text: isDone ? `🍿 播放: ${rawName.slice(0, 18)}` : `🔄 刷新: ${rawName.slice(0, 18)}`,
          callback_data: cbData,
        },
      ]);
    }
  }

  await tg.sendMessage(chatId, text, {
    parse_mode: "HTML",
    reply_markup: keyboard.length > 0 ? { inline_keyboard: keyboard } : undefined,
  });
}

export async function handleSetMagnetCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string,
  rawPath: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 <code>/login</code> 完成 115 扫码登录！", {
      parse_mode: "HTML",
    });
    return;
  }

  const client = new U115Client(config.cookie);

  if (!rawPath) {
    const currentCid = config.magnet_root_cid || config.anime_root_cid || "0";
    const { text, inline_keyboard } = await renderFolderBrowser(client, currentCid, "magnet");
    await tg.sendMessage(chatId, text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard },
    });
    return;
  }

  await tg.sendMessage(
    chatId,
    `🔄 正在解析并创建 115 磁力目录：<code>${escapeHtml(rawPath)}</code>...`,
    { parse_mode: "HTML" }
  );
  try {
    const resolved = await client.resolvePathToCid(rawPath, "0");
    const updatedConfig: UserConfig = {
      ...config,
      magnet_root_cid: resolved.cid,
      magnet_root_path: resolved.path,
      updated_at: new Date().toISOString(),
    };

    await storage.saveUserConfig(updatedConfig);

    await tg.sendMessage(
      chatId,
      `🎉 <b>磁力直下默认保存目录设置成功！</b>\n\n` +
        `📁 <b>保存路径</b>：<code>${escapeHtml(resolved.path)}</code>\n` +
        `🔢 <b>目录 CID</b>：<code>${escapeHtml(resolved.cid)}</code>\n\n` +
        `以后所有直接发送的磁力链接将自动下载到该目录。`,
      { parse_mode: "HTML" }
    );
  } catch (err: any) {
    await tg.sendMessage(
      chatId,
      `❌ 设置目录失败：${escapeHtml(err?.message || String(err))}`,
      { parse_mode: "HTML" }
    );
  }
}
