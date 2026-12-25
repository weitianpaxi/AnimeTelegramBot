import { Env, SourceType, UserConfig } from "../../types";
import { StorageService } from "../../services/storage";
import { SubscriptionService } from "../../services/subscription";
import { escapeHtml, TelegramService } from "../../services/telegram";
import { U115Client } from "../../services/u115";
import { renderSourceSelector } from "../callbacks/settings";
import { getUtf8ByteLength, TELEGRAM_MAX_CALLBACK_BYTES } from "../magnetShared";
import { getPlayDomain } from "../stream";

export async function sendHelpMessage(tg: TelegramService, chatId: number | string): Promise<void> {
  const helpText =
    `🎬 <b>115 动漫自动归档下载机器人 (v1.5)</b>\n\n` +
    `📖 <b>支持的指令：</b>\n` +
    `• <code>/search &lt;作品名&gt;</code> — 搜索动漫并交互式选择不同字幕组/画质/版本\n` +
    `• <code>/dl &lt;作品名&gt; [字幕组]</code> — 直接下载或智能弹出多版本交互选择卡片\n` +
    `• <code>/sub &lt;作品名&gt; [字幕组]</code> — 智能选番向导订阅新番，每 4 小时自动追更\n` +
    `• <code>/subedit &lt;作品名&gt; key=value...</code> — 修改订阅偏好（字幕组/画质/语言/偏移/起始集）\n` +
    `• <code>/unsub &lt;作品名&gt;</code> — 取消指定新番的自动追更订阅\n` +
    `• <code>/subs</code> (或 <code>/sublist</code>) — 分页筛选追更列表、查看详情与手动整理\n` +
    `• <code>/summary</code> (或 <code>/report</code>) — 查看追更总览、缺集诊断与近 7 天动态\n` +
    `• <code>/checksub</code> — 立即手动触发一次全量追更巡检\n` +
    `• <code>/organize &lt;作品名&gt; [季数]</code> — 自动移动已完成离线文件并按 Bangumi 标准重命名\n` +
    `• <code>/delete &lt;作品名&gt;</code> — 从 115 中删除指定番剧目录并移除离线任务\n` +
    `• <code>/setpath [路径]</code> — 设置动漫番剧保存根目录（支持按钮点选或输入路径）\n` +
    `• <code>/setmagnet [路径]</code> — 设置磁力直下专属保存目录（支持按钮点选或输入路径）\n` +
    `• <code>/checkmag</code> — 查看 115 离线下载任务进度与播放已就绪视频\n` +
    `• <code>/setdomain [域名]</code> — 设置 Worker 串流播放域名（如需绑定独立自定义域名）\n` +
    `• <code>/setwebhook [url]</code> — 设置 Telegram Webhook 地址（默认使用当前 Worker 域名）\n` +
    `• <code>/webhookinfo</code> — 查看当前 Webhook 运行状态与待处理 Update 数\n` +
    `• <code>/source [auto|mikan|dmhy]</code> — 配置动漫检索数据源\n` +
    `• <code>/status</code> — 检查 115 登录、域名、保存目录与订阅状态\n` +
    `• <code>/login</code> — 获取 115 登录二维码并扫码绑定\n` +
    `• 直接发送 <code>magnet:?xt=urn:btih:...</code> — 自动秒推至磁力专属保存目录并附带播放链接\n` +
    `• 直接发送 <code>作品名</code> (含多词标题如 <code>SPY x FAMILY</code>) — 快速触发检索与下载\n\n` +
    `💡 <b>多词标题与字幕组示例：</b>\n` +
    `• <code>/search SPY x FAMILY</code>\n` +
    `• <code>/dl "SPY x FAMILY" LoliHouse</code> 或 <code>/dl SPY x FAMILY | LoliHouse</code>\n` +
    `• <code>/sub 「葬送的芙莉莲 第二季」 喵萌奶茶屋</code>\n` +
    `• <code>/subedit 葬送的芙莉莲 group=auto quality=1080p lang=CHS_JP offset=0</code>\n` +
    `• <code>/setdomain bot.yourdomain.com</code> (自定义串流域名)\n\n` +
    `✨ <b>特性说明：</b>\n` +
    `支持磁力直下专属目录归档、多字幕组智能聚类、单集自选下载、IINA/nPlayer 串流播放、Bangumi 元数据、每 4 小时云端自动追更与每日/每周 20:00 日报周报！`;

  await tg.sendMessage(chatId, helpText, { parse_mode: "HTML" });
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

  const currentDomain =
    getPlayDomain(env, config, detectedHost) || detectedHost || "未配置 (随请求自动识别)";

  if (!rawDomain) {
    await tg.sendMessage(
      chatId,
      `🌐 <b>Worker 串流播放域名设置</b>\n\n` +
        `📍 <b>当前有效域名</b>：<code>${escapeHtml(currentDomain)}</code>\n\n` +
        `💡 <b>说明与用法</b>：\n` +
        `• 可在 Cloudflare Worker 控制台绑定您自己的自定义域名（如 <code>bot.yourdomain.com</code>）。\n` +
        `• 绑定自定义域名后，发送指令即可生效：\n  <code>/setdomain bot.yourdomain.com</code>\n\n` +
        `• 若要恢复为随请求自动检测域名，发送：\n  <code>/setdomain auto</code> 或 <code>/setdomain reset</code>`,
      { parse_mode: "HTML" }
    );
    return;
  }

  if (rawDomain.toLowerCase() === "auto" || rawDomain.toLowerCase() === "reset") {
    const updatedConfig: UserConfig = {
      ...config,
      worker_domain: undefined,
      updated_at: new Date().toISOString(),
    };
    await storage.saveUserConfig(updatedConfig);
    await tg.sendMessage(
      chatId,
      `🎉 <b>已恢复自动识别域名策略！</b>\n\n当前识别到的域名为：<code>${escapeHtml(detectedHost || "随请求动态获取")}</code>`,
      { parse_mode: "HTML" }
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
    `🎉 <b>Worker 串流域名设置成功！</b>\n\n` +
      `🌐 <b>自定义域名</b>：<code>${escapeHtml(cleanDomain)}</code>\n\n` +
      `后续生成的 IINA、nPlayer 及网页播放直链将统一使用该域名：\n<code>https://${escapeHtml(cleanDomain)}/play?...</code>`,
    { parse_mode: "HTML" }
  );
}

export async function handleLoginCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string
): Promise<void> {
  await tg.sendMessage(chatId, "🔄 正在向 115 请求登录二维码...", { parse_mode: "HTML" });

  const token = await U115Client.requestQrToken();
  if (!token) {
    await tg.sendMessage(chatId, "❌ 获取 115 登录二维码失败，请稍后重试。", {
      parse_mode: "HTML",
    });
    return;
  }

  // Save session to KV with 300s TTL
  await storage.saveLoginSession(token, 300);

  const qrImageUrl = U115Client.getQrImageUrl(token.uid);
  const directCallback = `check_login:${token.uid}`;
  const callbackData =
    getUtf8ByteLength(directCallback) <= TELEGRAM_MAX_CALLBACK_BYTES
      ? directCallback
      : `chk_l:${await storage.saveActionSession<{ uid: string }>({ uid: token.uid }, 300)}`;

  await tg.sendPhoto(chatId, qrImageUrl, {
    caption:
      "📱 <b>请使用 115 手机 App 扫描上方二维码</b>\n" +
      "并在手机点击【确认登录】后，点击下方按钮：",
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: "✅ 我已在手机上确认登录",
            callback_data: callbackData,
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
    await tg.sendMessage(chatId, "❌ 尚未登录 115，请发送 <code>/login</code> 扫码登录。", {
      parse_mode: "HTML",
    });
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
    const currentMagnetPath =
      config.magnet_root_path || "未独立配置 (默认动漫目录下「磁力下载」)";
    const currentMagnetCid = config.magnet_root_cid || currentAnimeCid;
    const currentSource: SourceType = (config.preferred_source as SourceType) || "auto";

    const displayDetectedHost = detectedHost || "未检测到 (随请求获取)";
    const displayConfiguredDomain = config.worker_domain || "未设置 (随请求自动识别)";
    const displayPlayDomain = getPlayDomain(env, config, detectedHost) || "随请求自动识别";

    const sourceMap: Record<SourceType, string> = {
      auto: "🤖 智能多源聚合 (Mikan + DMHY)",
      mikan: "🍊 仅蜜柑计划 (Mikan)",
      dmhy: "🌸 仅动漫花园 (DMHY)",
    };

    const subs = await subService.getAllSubscriptions();
    const activeSubsCount = subs.filter((s) => s.status === "active").length;

    await tg.sendMessage(
      chatId,
      `✅ <b>115 状态正常</b>\n` +
        `👤 账号: <b>${escapeHtml(info.user_name)}</b>\n` +
        `🕒 授权更新时间: ${escapeHtml(updatedDate)}\n` +
        `📁 动漫默认保存目录: <code>${escapeHtml(currentAnimePath)}</code> (CID: <code>${escapeHtml(currentAnimeCid)}</code>)\n` +
        `🧲 磁力直下保存目录: <code>${escapeHtml(currentMagnetPath)}</code> (CID: <code>${escapeHtml(config.magnet_root_cid || "自动")}</code>)\n` +
        `🌐 当前请求域名 (Host): <code>${escapeHtml(displayDetectedHost)}</code>\n` +
        `⚙️ KV 自定义域名: <code>${escapeHtml(displayConfiguredDomain)}</code>\n` +
        `🎬 流媒体播放域名: <code>${escapeHtml(displayPlayDomain)}</code>\n` +
        `📡 数据源策略: <b>${escapeHtml(sourceMap[currentSource])}</b>\n` +
        `🔔 活跃追更订阅: <b>${activeSubsCount}</b> 部 (总订阅: ${subs.length} 部)\n` +
        `⏰ 自动巡检策略: <b>每 4 小时（20:00 发送日报/周报）</b>\n\n` +
        `💡 如需管理，请点击下方快捷按钮：`,
      {
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "📋 查看追更列表",
                callback_data: "list_subs",
              },
              {
                text: "📊 追番总结",
                callback_data: "sub_sum",
              },
            ],
            [
              {
                text: "📁 修改动漫保存目录",
                callback_data: `browse_dir:${currentAnimeCid === "0" ? "0" : currentAnimeCid}`,
              },
              {
                text: "🧲 修改磁力保存目录",
                callback_data: `browse_mag_dir:${currentMagnetCid === "0" ? "0" : currentMagnetCid}`,
              },
            ],
            [
              {
                text: "🌐 配置数据源",
                callback_data: "menu_source",
              },
            ],
          ],
        },
      }
    );
  } else {
    await tg.sendMessage(chatId, "⚠️ 115 登录凭证已失效，请重新发送 <code>/login</code> 扫码。", {
      parse_mode: "HTML",
    });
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
    const current = (config.preferred_source as SourceType) || "auto";
    const { text, inline_keyboard } = renderSourceSelector(current);
    await tg.sendMessage(chatId, text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard },
    });
    return;
  }

  if (arg !== "auto" && arg !== "mikan" && arg !== "dmhy") {
    await tg.sendMessage(
      chatId,
      "💡 无效的数据源参数。支持：<code>/source auto</code>、<code>/source mikan</code> 或 <code>/source dmhy</code>",
      { parse_mode: "HTML" }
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
    `✅ 检索数据源已更新为：<b>${escapeHtml(sourceNameMap[arg as SourceType])}</b>`,
    { parse_mode: "HTML" }
  );
}
