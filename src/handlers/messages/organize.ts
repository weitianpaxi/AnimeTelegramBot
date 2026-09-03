import { UserConfig } from "../../types";
import { TelegramService } from "../../services/telegram";
import { StorageService } from "../../services/storage";
import { SubscriptionService } from "../../services/subscription";
import { U115Client } from "../../services/u115";
import { renderFolderBrowser } from "../callback";

export async function handleSetPathCommand(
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
    const currentCid = config.anime_root_cid || "0";
    const { text, inline_keyboard } = await renderFolderBrowser(client, currentCid);
    await tg.sendMessage(chatId, text, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard },
    });
    return;
  }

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

export async function handleOrganizeCommand(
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
    `🔄 正在通过 Bangumi 校验并整理《*${name}*》的离线下载文件与目录...`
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
      `✨ *《${res.officialTitle}》Season ${res.season} 文件整理完成！*\n\n` +
        `📚 *官方译名*：${res.officialTitle}\n` +
        `🔢 *判定季度*：Season ${res.season}\n` +
        `📦 *提取移动文件数*：${res.moved} 个\n` +
        `🏷️ *规范重命名文件数*：${res.renamed} 个${sampleText}\n\n` +
        `📺 目录已保持扁平化规范，电视端挂载（Infuse / Emby / Kodi）即可秒级刮削海报墙！`
    );
  } catch (err: any) {
    await tg.sendMessage(chatId, `❌ 整理文件失败：${err.message || String(err)}`);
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
    await tg.sendMessage(chatId, "❌ 请先发送 `/login` 完成 115 扫码登录！");
    return;
  }

  await tg.sendMessage(chatId, `🗑️ 正在从 115 网盘中查找并清理《*${name}*》的目录与离线任务...`);

  const client = new U115Client(config.cookie);
  const rootCid = config.anime_root_cid || "0";

  try {
    const res = await client.deleteAnimeAndTasks(name, rootCid);
    await subService.removeSubscription(name);

    await tg.sendMessage(
      chatId,
      `🗑️ *《${res.officialTitle}》清理完成！*\n\n` +
        `📁 *网盘目录*：${res.deletedFolder ? "✅ 已删除并移至回收站" : "未找到对应文件夹"}\n` +
        `📥 *离线任务*：清理了 ${res.deletedTasksCount} 个离线任务\n` +
        `🔔 *追更订阅*：已同步移除\n\n` +
        `115 网盘空间已释放。`
    );
  } catch (err: any) {
    await tg.sendMessage(chatId, `❌ 删除失败：${err.message || String(err)}`);
  }
}
