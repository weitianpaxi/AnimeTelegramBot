import { Env, TelegramMessage, UserConfig } from "../types";
import { StorageService } from "../services/storage";
import { TelegramService } from "../services/telegram";
import { U115Client } from "../services/u115";
import { searchDMHY } from "../services/dmhy";

/**
 * Handles incoming text messages and commands from Telegram.
 */
export async function handleMessage(message: TelegramMessage, env: Env): Promise<void> {
  const tg = new TelegramService(env.TG_BOT_TOKEN);
  const storage = new StorageService(env.CONFIG_KV);
  const chatId = message.chat.id;
  const userId = message.from ? String(message.from.id) : "";
  const text = (message.text || message.caption || "").trim();

  // Access Control: check if user is the authorized admin
  if (env.TG_ADMIN_ID && env.TG_ADMIN_ID !== "YOUR_TELEGRAM_USER_ID" && userId !== String(env.TG_ADMIN_ID)) {
    await tg.sendMessage(chatId, "⛔ 抱歉，该机器人为私有专用。");
    return;
  }

  if (!text) return;

  // Command: /start or /help
  if (text === "/start" || text === "/help") {
    await sendHelpMessage(tg, chatId);
    return;
  }

  // Command: /login
  if (text === "/login") {
    await handleLoginCommand(tg, storage, chatId);
    return;
  }

  // Command: /status
  if (text === "/status") {
    await handleStatusCommand(tg, storage, chatId);
    return;
  }

  // Command: /dl <name> [group] or natural query <name> [group]
  if (text.startsWith("/dl ") || !text.startsWith("/")) {
    const raw = text.startsWith("/dl ") ? text.replace(/^\/dl\s+/, "").trim() : text;
    if (!raw) {
      await tg.sendMessage(chatId, "💡 请输入动漫名称，例如：`/dl 葬送的芙莉莲 喵萌奶茶屋`");
      return;
    }

    const parts = raw.split(/\s+/);
    const animeName = parts[0];
    const subgroup = parts.slice(1).join(" ");

    await handleDownloadCommand(tg, storage, chatId, animeName, subgroup);
    return;
  }
}

async function sendHelpMessage(tg: TelegramService, chatId: number | string): Promise<void> {
  const helpText =
    `🎬 *115 动漫自动归档下载机器人*\n\n` +
    `📖 *支持的指令：*\n` +
    `• \`/login\` — 获取 115 登录二维码并扫码绑定\n` +
    `• \`/status\` — 检查当前 115 登录凭证与账号状态\n` +
    `• \`/dl 作品名 [字幕组]\` — 搜索动漫并直接推送到 115 网盘对应目录\n` +
    `• 直接发送 \`作品名 [字幕组]\` — 快速触发检索与下载\n\n` +
    `💡 *使用示例：*\n` +
    `• \`/dl 葬送的芙莉莲 喵萌奶茶屋\`\n` +
    `• \`败犬女主太多了\`\n\n` +
    `✨ *特性说明：*\n` +
    `资源下载后将自动归档至 \`/[作品名]/Season 1/\`，电视端挂载（Infuse / Emby / Kodi）刷新后即可直接播放！`;

  await tg.sendMessage(chatId, helpText);
}

async function handleLoginCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string
): Promise<void> {
  await tg.sendMessage(chatId, "🔄 正在向 115 请求登录二维码...");

  const token = await U115Client.requestQrToken();
  if (!token) {
    await tg.sendMessage(chatId, "❌ 获取 115 登录二维码失败，请稍后重试。");
    return;
  }

  // Save session to KV with 300s TTL
  await storage.saveLoginSession(token, 300);

  const qrImageUrl = U115Client.getQrImageUrl(token.uid);

  await tg.sendPhoto(chatId, qrImageUrl, {
    caption:
      "📱 *请使用 115 手机 App 扫描上方二维码*\n" +
      "并在手机点击【确认登录】后，点击下方按钮：",
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: "✅ 我已在手机上确认登录",
            callback_data: `check_login:${token.uid}`,
          },
        ],
      ],
    },
  });
}

async function handleStatusCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 尚未登录 115，请发送 `/login` 扫码登录。");
    return;
  }

  const client = new U115Client(config.cookie);
  const info = await client.getUserInfo();

  if (info) {
    const updatedDate = config.updated_at
      ? new Date(config.updated_at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })
      : "未知";
    await tg.sendMessage(
      chatId,
      `✅ *115 状态正常*\n` +
        `👤 账号: *${info.user_name}*\n` +
        `🕒 授权更新时间: ${updatedDate}\n` +
        `📁 默认归档根目录 CID: \`${config.anime_root_cid || "0"}\``
    );
  } else {
    await tg.sendMessage(chatId, "⚠️ 115 登录凭证已失效，请重新发送 `/login` 扫码。");
  }
}

async function handleDownloadCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string,
  name: string,
  group: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 `/login` 完成 115 扫码登录！");
    return;
  }

  const groupTip = group ? ` (字幕组: *${group}*)` : "";
  await tg.sendMessage(chatId, `🔍 正在 DMHY 检索《*${name}*》${groupTip}...`);

  const results = await searchDMHY(name, group);
  if (results.length === 0) {
    await tg.sendMessage(
      chatId,
      `❌ 未在 DMHY 找到匹配《*${name}*》${group ? ` (字幕组: ${group})` : ""} 的资源，请尝试缩短或更换关键词。`
    );
    return;
  }

  await tg.sendMessage(
    chatId,
    `📦 找到 *${results.length}* 个有效资源，正在 115 网盘中创建目录并提交离线任务...`
  );

  const client = new U115Client(config.cookie);
  const rootCid = config.anime_root_cid || "0";
  const targetCid = await client.ensureAnimeDir(name, 1, rootCid);

  const magnets = results.map((r) => r.magnet);
  const pushRes = await client.addOfflineTasks(magnets, targetCid);

  if (pushRes.state) {
    const isBatch = results.some((r) => r.isBatch);
    const summaryType = isBatch ? "合集打包" : "单集列表";
    
    // Check individual task results if available
    let detailedResultText = "";
    if (Array.isArray(pushRes.result)) {
      const successCount = pushRes.result.filter((r: any) => r.state).length;
      const failCount = pushRes.result.length - successCount;
      if (failCount > 0) {
        detailedResultText = `\n⚠️ *注意*：成功 ${successCount} 个，失败 ${failCount} 个`;
      }
    }

    // Display sample episodes/title
    const sampleTitle = results[0].rawTitle;
    const shortTitle = sampleTitle.length > 50 ? sampleTitle.slice(0, 48) + "..." : sampleTitle;

    await tg.sendMessage(
      chatId,
      `✅ *全部任务已推送到 115 网盘！*\n\n` +
        `🎬 *作品*：《${name}》\n` +
        `📁 *保存目录*：\`/${name}/Season 1/\`\n` +
        `📥 *资源模式*：${summaryType}\n` +
        `🔢 *推送数量*：${magnets.length} 个任务${detailedResultText}\n` +
        `📌 *示例发布*：\`${shortTitle}\`\n\n` +
        `📺 电视端挂载（Infuse / Emby / Kodi）刷新后即可直接播放！`
    );
  } else {
    const errorDetail = pushRes.error_msg || JSON.stringify(pushRes);
    const sampleMagnet = magnets[0] || "无";
    await tg.sendMessage(
      chatId,
      `❌ *推送离线任务失败*\n\n` +
        `⚠️ *错误原因*：${errorDetail}\n` +
        `📁 *目标目录 CID*：\`${targetCid}\`\n` +
        `🔗 *示例磁链*：\`${sampleMagnet}\`\n\n` +
        `💡 提示：如果提示链接错误，请检查 115 账号空间是否充足或 Cookie 是否已过期。`
    );
  }
}
