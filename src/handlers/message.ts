import { Env, TelegramMessage, UserConfig } from "../types";
import { StorageService } from "../services/storage";
import { TelegramService } from "../services/telegram";
import { U115Client } from "../services/u115";
import { searchDMHY } from "../services/dmhy";
import { renderFolderBrowser } from "./callback";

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

  // Command: /setpath or /folder
  if (text === "/setpath" || text === "/folder" || text.startsWith("/setpath ") || text.startsWith("/folder ")) {
    const rawPath = text.replace(/^\/(setpath|folder)\s*/, "").trim();
    await handleSetPathCommand(tg, storage, chatId, rawPath);
    return;
  }

  // Command: /organize or /rename or /clean <name> [season]
  if (
    text.startsWith("/organize") ||
    text.startsWith("/rename") ||
    text.startsWith("/clean")
  ) {
    const raw = text.replace(/^\/(organize|rename|clean)\s*/, "").trim();
    if (!raw) {
      await tg.sendMessage(chatId, "💡 请输入要整理规整的动漫名称，例如：`/organize 猫与龙`");
      return;
    }
    const [name, seasonStr] = raw.split(/\s+/);
    const season = seasonStr ? parseInt(seasonStr, 10) || 1 : 1;
    await handleOrganizeCommand(tg, storage, chatId, name, season);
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
    `• \`/status\` — 检查 115 登录凭证与当前保存目录状态\n` +
    `• \`/setpath [路径]\` — 设置默认保存目录（支持按钮点选或输入路径）\n` +
    `• \`/dl 作品名 [字幕组]\` — 搜索动漫并直接推送到 115 网盘对应目录\n` +
    `• \`/organize 作品名\` — 自动移动已完成离线文件并重命名为标准刮削格式\n` +
    `• 直接发送 \`作品名 [字幕组]\` — 快速触发检索与下载\n\n` +
    `💡 *使用示例：*\n` +
    `• \`/setpath\` 或 \`/setpath /影视/动漫\`\n` +
    `• \`/dl 葬送的芙莉莲 喵萌奶茶屋\`\n` +
    `• \`/organize 猫与龙\`\n` +
    `• \`败犬女主太多了\`\n\n` +
    `✨ *特性说明：*\n` +
    `资源下载后将自动归档至设定的目标目录（如 \`/动漫/[作品名]/Season 1/\`），电视端挂载（Infuse / Emby / Kodi）刷新后即可直接播放！`;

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
    const currentPath = config.anime_root_path || "/";
    const currentCid = config.anime_root_cid || "0";

    await tg.sendMessage(
      chatId,
      `✅ *115 状态正常*\n` +
        `👤 账号: *${info.user_name}*\n` +
        `🕒 授权更新时间: ${updatedDate}\n` +
        `📁 动漫默认保存目录: \`${currentPath}\` (CID: \`${currentCid}\`)\n\n` +
        `💡 如需修改存储位置，请点击下方按钮或发送 \`/setpath\``,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "⚙️ 修改默认保存目录",
                callback_data: `browse_dir:${currentCid === "0" ? "0" : currentCid}`,
              },
            ],
          ],
        },
      }
    );
  } else {
    await tg.sendMessage(chatId, "⚠️ 115 登录凭证已失效，请重新发送 `/login` 扫码。");
  }
}

async function handleSetPathCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string,
  rawPath: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 `/login` 完成 115 扫码登录！");
    return;
  }

  const client = new U115Client(config.cookie);

  if (!rawPath) {
    // Interactive button directory browser
    const currentCid = config.anime_root_cid || "0";
    const { text, inline_keyboard } = await renderFolderBrowser(client, currentCid);
    await tg.sendMessage(chatId, text, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard },
    });
    return;
  }

  // Direct text path resolution (e.g. /影视/动漫)
  await tg.sendMessage(chatId, `🔄 正在解析并创建 115 路径：\`${rawPath}\`...`);
  try {
    const resolved = await client.resolvePathToCid(rawPath, "0");
    const updatedConfig: UserConfig = {
      ...config,
      anime_root_cid: resolved.cid,
      anime_root_path: resolved.path,
      updated_at: new Date().toISOString(),
    };

    await storage.saveUserConfig(updatedConfig);

    const sampleDir = resolved.path === "/" ? "/[作品名]/Season 1/" : `${resolved.path}/[作品名]/Season 1/`;

    await tg.sendMessage(
      chatId,
      `🎉 *动漫默认保存目录设置成功！*\n\n` +
        `📁 *保存路径*：\`${resolved.path}\`\n` +
        `🔢 *目录 CID*：\`${resolved.cid}\`\n\n` +
        `📺 以后所有动漫下载将自动保存在：\n\`${sampleDir}\``
    );
  } catch (err: any) {
    await tg.sendMessage(chatId, `❌ 设置目录失败：${err.message || String(err)}`);
  }
}

async function handleOrganizeCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string,
  name: string,
  season: number = 1
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 `/login` 完成 115 扫码登录！");
    return;
  }

  await tg.sendMessage(
    chatId,
    `🔄 正在扫描并整理《*${name}*》Season ${season} 的离线下载文件与目录层级...`
  );

  const client = new U115Client(config.cookie);
  const rootCid = config.anime_root_cid || "0";

  try {
    const res = await client.organizeSeasonDir(name, season, undefined, rootCid);
    const sampleText =
      res.sampleNames.length > 0
        ? `\n📌 *重命名示例*：\n` + res.sampleNames.map((s) => `• \`${s}\``).join("\n")
        : "";

    await tg.sendMessage(
      chatId,
      `✨ *《${name}》Season ${season} 文件整理完成！*\n\n` +
        `📦 *提取移动文件数*：${res.moved} 个\n` +
        `🏷️ *规范重命名文件数*：${res.renamed} 个${sampleText}\n\n` +
        `📺 目录已保持扁平化规范，电视端挂载（Infuse / Emby / Kodi）即可秒识别！`
    );
  } catch (err: any) {
    await tg.sendMessage(chatId, `❌ 整理文件失败：${err.message || String(err)}`);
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
  const rootPath = config.anime_root_path || "";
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
    const savePathDisplay = rootPath ? `${rootPath}/${name}/Season 1/` : `/${name}/Season 1/`;

    await tg.sendMessage(
      chatId,
      `✅ *全部任务已推送到 115 网盘！*\n\n` +
        `🎬 *作品*：《${name}》\n` +
        `📁 *保存目录*：\`${savePathDisplay}\`\n` +
        `📥 *资源模式*：${summaryType}\n` +
        `🔢 *推送数量*：${magnets.length} 个任务${detailedResultText}\n` +
        `📌 *示例发布*：\`${shortTitle}\`\n\n` +
        `💡 *提示*：下载完成后若需提取子文件夹并批量重命名为刮削格式，可随时发送：\n\`/organize ${name}\`\n\n` +
        `📺 电视端挂载（Infuse / Emby / Kodi）刷新后即可直接播放！`
    );

    // Auto-attempt organizing completed cloud cache downloads in the background
    try {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      await client.organizeSeasonDir(name, 1, targetCid, rootCid);
    } catch {
      // Background auto-organize failure is non-blocking
    }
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
