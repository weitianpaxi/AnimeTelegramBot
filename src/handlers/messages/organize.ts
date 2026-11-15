import { UserConfig } from "../../types";
import { escapeHtml, TelegramService } from "../../services/telegram";
import { StorageService } from "../../services/storage";
import { SubscriptionService } from "../../services/subscription";
import { U115Client } from "../../services/u115";
import { renderFolderBrowser } from "../callbacks/browser";

export async function handleSetPathCommand(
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
    const currentCid = config.anime_root_cid || "0";
    const { text, inline_keyboard } = await renderFolderBrowser(client, currentCid);
    await tg.sendMessage(chatId, text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard },
    });
    return;
  }

  await tg.sendMessage(
    chatId,
    `🔄 正在解析并创建 115 路径：<code>${escapeHtml(rawPath)}</code>...`,
    { parse_mode: "HTML" }
  );
  try {
    const resolved = await client.resolvePathToCid(rawPath, "0");
    const updatedConfig: UserConfig = {
      ...config,
      anime_root_cid: resolved.cid,
      anime_root_path: resolved.path,
      updated_at: new Date().toISOString(),
    };

    await storage.saveUserConfig(updatedConfig);

    const sampleDir =
      resolved.path === "/" ? "/[作品名]/Season 1/" : `${resolved.path}/[作品名]/Season 1/`;

    await tg.sendMessage(
      chatId,
      `🎉 <b>动漫默认保存目录设置成功！</b>\n\n` +
        `📁 <b>保存路径</b>：<code>${escapeHtml(resolved.path)}</code>\n` +
        `🔢 <b>目录 CID</b>：<code>${escapeHtml(resolved.cid)}</code>\n\n` +
        `📺 以后所有动漫下载将自动保存在：\n<code>${escapeHtml(sampleDir)}</code>`,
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

export async function handleOrganizeCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string,
  name: string,
  season: number = 1
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 <code>/login</code> 完成 115 扫码登录！", {
      parse_mode: "HTML",
    });
    return;
  }

  await tg.sendMessage(
    chatId,
    `🔄 正在通过 Bangumi 校验并整理《<b>${escapeHtml(name)}</b>》的离线下载文件与目录...`,
    { parse_mode: "HTML" }
  );

  const client = new U115Client(config.cookie);
  const rootCid = config.anime_root_cid || "0";

  try {
    const res = await client.organizeSeasonDir(name, season, undefined, rootCid);
    const sampleText =
      res.sampleNames.length > 0
        ? `\n📌 <b>重命名示例</b>：\n` +
          res.sampleNames.map((s) => `• <code>${escapeHtml(s)}</code>`).join("\n")
        : "";

    await tg.sendMessage(
      chatId,
      `✨ <b>《${escapeHtml(res.officialTitle)}》Season ${res.season} 文件整理完成！</b>\n\n` +
        `📚 <b>官方译名</b>：${escapeHtml(res.officialTitle)}\n` +
        `🔢 <b>判定季度</b>：Season ${res.season}\n` +
        `📦 <b>提取移动文件数</b>：${res.moved} 个\n` +
        `🏷️ <b>规范重命名文件数</b>：${res.renamed} 个${sampleText}\n\n` +
        `📺 目录已保持扁平化规范，电视端挂载（Infuse / Emby / Kodi）即可秒级刮削海报墙！`,
      { parse_mode: "HTML" }
    );
  } catch (err: any) {
    await tg.sendMessage(
      chatId,
      `❌ 整理文件失败：${escapeHtml(err?.message || String(err))}`,
      { parse_mode: "HTML" }
    );
  }
}

export async function handleDeleteCommand(
  tg: TelegramService,
  storage: StorageService,
  subService: SubscriptionService,
  chatId: number | string,
  name: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 <code>/login</code> 完成 115 扫码登录！", {
      parse_mode: "HTML",
    });
    return;
  }

  await tg.sendMessage(
    chatId,
    `🗑️ 正在从 115 网盘中查找并清理《<b>${escapeHtml(name)}</b>》的目录与离线任务...`,
    { parse_mode: "HTML" }
  );

  const client = new U115Client(config.cookie);
  const rootCid = config.anime_root_cid || "0";

  try {
    const res = await client.deleteAnimeAndTasks(name, rootCid);
    await subService.removeSubscription(name);

    await tg.sendMessage(
      chatId,
      `🗑️ <b>《${escapeHtml(res.officialTitle)}》清理完成！</b>\n\n` +
        `📁 <b>网盘目录</b>：${res.deletedFolder ? "✅ 已删除并移至回收站" : "未找到对应文件夹"}\n` +
        `📥 <b>离线任务</b>：清理了 ${res.deletedTasksCount} 个离线任务\n` +
        `🔔 <b>追更订阅</b>：已同步移除\n\n` +
        `115 网盘空间已释放。`,
      { parse_mode: "HTML" }
    );
  } catch (err: any) {
    await tg.sendMessage(
      chatId,
      `❌ 删除失败：${escapeHtml(err?.message || String(err))}`,
      { parse_mode: "HTML" }
    );
  }
}
