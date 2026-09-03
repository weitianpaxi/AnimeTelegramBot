import { Env, SourceType, UserConfig } from "../../types";
import { TelegramService } from "../../services/telegram";
import { StorageService } from "../../services/storage";
import { SubscriptionService } from "../../services/subscription";
import { U115Client } from "../../services/u115";
import { renderSourceSelector } from "../callback";

export async function sendHelpMessage(tg: TelegramService, chatId: number | string): Promise<void> {
  const helpText =
    `🎬 *115 动漫自动归档下载机器人 (v1.5)*\n\n` +
    `📖 *支持的指令：*\n` +
    `• \`/search 作品名\` — 搜索动漫并交互式选择不同字幕组/画质/版本\n` +
    `• \`/dl 作品名 [字幕组]\` — 直接下载或智能弹出多版本交互选择卡片\n` +
    `• \`/sub 作品名 [字幕组]\` — 订阅新番，开启每 12 小时自动追更\n` +
    `• \`/unsub 作品名\` — 取消指定新番的自动追更订阅\n` +
    `• \`/subs\` — 查看当前所有追更列表及进度\n` +
    `• \`/checksub\` — 立即手动触发一次全量追更巡检\n` +
    `• \`/organize 作品名\` — 自动移动已完成离线文件并按 Bangumi 标准重命名\n` +
    `• \`/delete 作品名\` — 从 115 中删除指定番剧目录并移除离线任务\n` +
    `• \`/setpath [路径]\` — 设置动漫番剧保存根目录（支持按钮点选或输入路径）\n` +
    `• \`/setmagnet [路径]\` — 设置磁力直下专属保存目录（支持按钮点选或输入路径）\n` +
    `• \`/checkmag\` — 查看 115 离线下载任务进度与播放已就绪视频\n` +
    `• \`/setdomain [域名]\` — 设置 Worker 串流播放域名（如需绑定独立自定义域名）\n` +
    `• \`/setwebhook [url]\` — 将 Telegram Webhook 一键切换至统一入口 (默认 api.weitianshu.me)\n` +
    `• \`/webhookinfo\` — 查看当前 Webhook 运行状态与待处理 Update 数\n` +
    `• \`/source [auto|mikan|dmhy]\` — 配置动漫检索数据源\n` +
    `• \`/status\` — 检查 115 登录、域名、保存目录与订阅状态\n` +
    `• \`/login\` — 获取 115 登录二维码并扫码绑定\n` +
    `• 直接发送 \`magnet:?xt=urn:btih:...\` — 自动秒推至磁力专属保存目录并附带播放链接\n` +
    `• 直接发送 \`作品名 [字幕组]\` — 快速触发检索与下载\n\n` +
    `💡 *使用示例：*\n` +
    `• \`/search 葬送的芙莉莲\` (选字幕组/清晰度/选集)\n` +
    `• \`/dl 猫与龙 LoliHouse\`\n` +
    `• \`/sub 败犬女主太多了\`\n` +
    `• \`/setdomain bot.yourdomain.com\` (自定义串流域名)\n` +
    `• 直接粘贴磁链推送到 115 并一键拉起 IINA / nPlayer 播放\n\n` +
    `✨ *特性说明：*\n` +
    `支持磁力直下专属目录归档、多字幕组智能聚类、单集自选下载、IINA/nPlayer 串流直播、Bangumi 权威元数据与 12 小时云端定时自动追更！`;

  await tg.sendMessage(chatId, helpText);
}

export async function handleSetDomainCommand(
  tg: TelegramService,
  storage: StorageService,
  env: Env,
  chatId: number | string,
  rawDomain: string,
  detectedHost?: string
): Promise<void> {
  const config = (await storage.getUserConfig()) || {
    cookie: "",
    updated_at: new Date().toISOString(),
  };

  const currentDomain = env.WORKER_DOMAIN || config.worker_domain || detectedHost || "未配置 (随请求自动识别)";

  if (!rawDomain) {
    await tg.sendMessage(
      chatId,
      `🌐 *Worker 串流播放域名设置*\n\n` +
        `📍 *当前有效域名*：\`${currentDomain}\`\n\n` +
        `💡 *说明与用法*：\n` +
        `• 针对国内直连 \`workers.dev\` 可能会被网络阻断（ERR_CONNECTION_CLOSED）的情况，可在 Cloudflare Worker 控制台绑定您自己的自定义域名（如 \`bot.yourdomain.com\`）。\n` +
        `• 绑定自定义域名后，发送指令即可生效：\n  \`/setdomain bot.yourdomain.com\`\n\n` +
        `• 若要恢复为随请求自动检测域名，发送：\n  \`/setdomain auto\` 或 \`/setdomain reset\``,
      { parse_mode: "Markdown" }
    );
    return;
  }

  if (rawDomain.toLowerCase() === "auto" || rawDomain.toLowerCase() === "reset") {
    const updatedConfig: UserConfig = {
      ...config,
      worker_domain: detectedHost,
      updated_at: new Date().toISOString(),
    };
    await storage.saveUserConfig(updatedConfig);
    await tg.sendMessage(
      chatId,
      `🎉 *已恢复自动识别域名策略！*\n\n当前识别到的域名为：\`${detectedHost || "随请求动态获取"}\``,
      { parse_mode: "Markdown" }
    );
    return;
  }

  const cleanDomain = rawDomain.replace(/^https?:\/\//i, "").replace(/\/+$/, "").trim();
  const updatedConfig: UserConfig = {
    ...config,
    worker_domain: cleanDomain,
    updated_at: new Date().toISOString(),
  };

  await storage.saveUserConfig(updatedConfig);

  await tg.sendMessage(
    chatId,
    `🎉 *Worker 串流域名设置成功！*\n\n` +
      `🌐 *自定义域名*：\`${cleanDomain}\`\n\n` +
      `后续生成的 IINA、nPlayer 及网页播放直链将统一使用该域名：\n\`https://${cleanDomain}/play?...\``,
    { parse_mode: "Markdown" }
  );
}

export async function handleLoginCommand(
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

export async function handleStatusCommand(
  tg: TelegramService,
  storage: StorageService,
  subService: SubscriptionService,
  chatId: number | string,
  env?: Env,
  detectedHost?: string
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
    const currentAnimePath = config.anime_root_path || "/";
    const currentAnimeCid = config.anime_root_cid || "0";
    const currentMagnetPath = config.magnet_root_path || "未独立配置 (默认动漫目录下「磁力下载」)";
    const currentMagnetCid = config.magnet_root_cid || currentAnimeCid;
    const currentSource: SourceType = (config.preferred_source as SourceType) || "auto";
    const currentDomain = env?.WORKER_DOMAIN || config.worker_domain || detectedHost || "随请求自动识别";

    const sourceMap: Record<SourceType, string> = {
      auto: "🤖 智能多源聚合 (Mikan + DMHY)",
      mikan: "🍊 仅蜜柑计划 (Mikan)",
      dmhy: "🌸 仅动漫花园 (DMHY)",
    };

    const subs = await subService.getAllSubscriptions();
    const activeSubsCount = subs.filter((s) => s.status === "active").length;

    await tg.sendMessage(
      chatId,
      `✅ *115 状态正常*\n` +
        `👤 账号: *${info.user_name}*\n` +
        `🕒 授权更新时间: ${updatedDate}\n` +
        `📁 动漫默认保存目录: \`${currentAnimePath}\` (CID: \`${currentAnimeCid}\`)\n` +
        `🧲 磁力直下保存目录: \`${currentMagnetPath}\` (CID: \`${config.magnet_root_cid || "自动"}\`)\n` +
        `🔗 统一 API 入口: \`https://api.weitianshu.me\`\n` +
        `🎬 流媒体直链入口: \`https://play.weitianshu.me\`\n` +
        `🌐 活跃解析域名: \`${currentDomain}\`\n` +
        `🌐 数据源策略: *${sourceMap[currentSource]}*\n` +
        `🔔 活跃追更订阅: *${activeSubsCount}* 部 (总订阅: ${subs.length} 部)\n` +
        `⏰ 自动巡检策略: *每天 2 次（每 12 小时）*\n\n` +
        `💡 如需管理，请点击下方快捷按钮：`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "📋 查看追更列表",
                callback_data: "check_subs_now",
              },
              {
                text: "📁 修改动漫保存目录",
                callback_data: `browse_dir:${currentAnimeCid === "0" ? "0" : currentAnimeCid}`,
              },
            ],
            [
              {
                text: "🧲 修改磁力保存目录",
                callback_data: `browse_mag_dir:${currentMagnetCid === "0" ? "0" : currentMagnetCid}`,
              },
              {
                text: "🌐 配置数据源",
                callback_data: "set_source:auto",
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

export async function handleSourceCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string,
  arg: string
): Promise<void> {
  const config = (await storage.getUserConfig()) || {
    cookie: "",
    updated_at: new Date().toISOString(),
  };

  if (!arg) {
    const current = config.preferred_source || "auto";
    const { text, inline_keyboard } = renderSourceSelector(current);
    await tg.sendMessage(chatId, text, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard },
    });
    return;
  }

  if (arg !== "auto" && arg !== "mikan" && arg !== "dmhy") {
    await tg.sendMessage(
      chatId,
      "💡 无效的数据源参数。支持：`/source auto`、`/source mikan` 或 `/source dmhy`"
    );
    return;
  }

  const updatedConfig: UserConfig = {
    ...config,
    preferred_source: arg,
    updated_at: new Date().toISOString(),
  };

  await storage.saveUserConfig(updatedConfig);

  const sourceNameMap: Record<SourceType, string> = {
    auto: "🤖 智能多源聚合 (Mikan + DMHY)",
    mikan: "🍊 仅蜜柑计划 (Mikan)",
    dmhy: "🌸 仅动漫花园 (DMHY)",
  };

  await tg.sendMessage(
    chatId,
    `✅ 检索数据源已更新为：*${sourceNameMap[arg as SourceType]}*`
  );
}
