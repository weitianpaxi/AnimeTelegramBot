import {
  AnimeReleaseGroupCluster,
  AnimeSubscription,
  BangumiCandidate,
  Env,
  LangPreference,
  QualityPreference,
} from "../../types";
import { escapeHtml, TelegramService } from "../../services/telegram";
import { StorageService } from "../../services/storage";
import { computeWeekdayFromDate, SubscriptionService } from "../../services/subscription";
import { U115Client } from "../../services/u115";
import { BangumiService } from "../../services/bangumi";
import { SubscriptionScheduler } from "../../services/scheduler";
import { searchAnimeResources } from "../../services/aggregator";
import { ReleaseClusterService } from "../../services/cluster";
import { extractExplicitSeason } from "../../services/u115/organize";
import {
  diagnoseSubscriptions,
  getShanghaiDateParts,
  renderManualSummary,
} from "../../services/subscriptionDigest";
import { formatLangLabel } from "../../utils/parser";
import {
  ensureCompactSubscriptionKeyboard,
  formatCheckResultMessage,
  renderSubscriptionList,
  renderSubWizardCard,
  SubWizardSession,
  syncSubscriptionEpisodesOnAdd,
} from "../callbacks/subscription";

export async function handleSubCommand(
  tg: TelegramService,
  storage: StorageService,
  subService: SubscriptionService,
  chatId: number | string,
  name: string,
  subgroup?: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 <code>/login</code> 完成 115 扫码登录！", {
      parse_mode: "HTML",
    });
    return;
  }

  await tg.sendMessage(chatId, `🔍 正在检索《<b>${escapeHtml(name)}</b>》的元数据与目录...`, {
    parse_mode: "HTML",
  });

  let candidates: BangumiCandidate[] = [];
  try {
    candidates = await BangumiService.searchAnimeCandidates(name, storage.getKv(), 5);
  } catch {
    candidates = [];
  }

  if (candidates.length === 0) {
    try {
      const meta = await BangumiService.matchAnime(name, storage.getKv());
      if (meta) {
        candidates = [
          {
            subjectId: meta.subjectId,
            name: meta.name,
            nameCn: meta.nameCn,
            officialTitle: meta.officialTitle,
            season: meta.season,
            isMultiSeason: meta.isMultiSeason,
            airDate: meta.airDate || undefined,
            year: meta.year,
            totalEps: meta.totalEps,
            score: meta.score,
            platform: meta.platform,
          },
        ];
      }
    } catch {}
  }

  if (candidates.length === 0) {
    candidates = [
      {
        subjectId: 0,
        name: "",
        nameCn: "",
        officialTitle: name,
        season: extractExplicitSeason(name) ?? 1,
      },
    ];
  }

  const hasMultipleCandidates = candidates.length > 1 && extractExplicitSeason(name) === null;
  const primary = candidates[0];

  if (subgroup && !hasMultipleCandidates) {
    const officialTitle = primary.officialTitle || name;
    const japaneseName = primary.name || undefined;
    const season = primary.season || 1;
    const totalEps = primary.totalEps;
    const client = new U115Client(config.cookie);
    const rootCid = config.anime_root_cid || "0";
    const rootPath = config.anime_root_path || "";

    let targetCid: string;
    try {
      targetCid = await client.ensureAnimeDir(officialTitle, season, rootCid);
    } catch (err: any) {
      await tg.sendMessage(
        chatId,
        `❌ <b>创建 115 追更目录失败</b>：${escapeHtml(err?.message || String(err))}`,
        { parse_mode: "HTML" }
      );
      return;
    }

    const { downloadedEpisodes } = await syncSubscriptionEpisodesOnAdd(
      subService,
      client,
      officialTitle,
      season,
      targetCid,
      []
    );
    const airWeekday = computeWeekdayFromDate(primary.airDate);

    const targetPath = rootPath
      ? `${rootPath}/${officialTitle}/Season ${season}/`
      : `/${officialTitle}/Season ${season}/`;

    const saved = await subService.addSubscription({
      animeName: name,
      officialTitle,
      japaneseName,
      subgroup,
      season,
      targetCid,
      targetPath,
      downloadedEpisodes,
      totalEps,
      subjectId: primary.subjectId || undefined,
      airDate: primary.airDate,
      airWeekday,
      source: config.preferred_source || "auto",
      status: "active",
    });

    const epsTip = totalEps ? `• <b>总集数</b>：全 ${totalEps} 集\n` : "";
    const syncTip =
      downloadedEpisodes.length > 0
        ? `• <b>已同步进度</b>：检测到 ${downloadedEpisodes.length} 集\n`
        : "";
    const inline_keyboard = await ensureCompactSubscriptionKeyboard(
      [
        [
          { text: "🔍 查看详情", callback_data: `sd:${saved.id}` },
          { text: "🔄 立即巡检", callback_data: `sc:${saved.id}` },
        ],
      ],
      storage
    );

    await tg.sendMessage(
      chatId,
      `🎉 <b>《${escapeHtml(officialTitle)}》追更订阅成功！</b>\n\n` +
        `📺 <b>目标季度</b>：Season ${season}\n` +
        `• <b>字幕组</b>：${escapeHtml(subgroup)}\n` +
        `${epsTip}` +
        `${syncTip}` +
        `📁 <b>保存目录</b>：<code>${escapeHtml(targetPath)}</code>\n\n` +
        `⏰ 系统每 4 小时会自动在云端检测并下载最新发布的单集！`,
      {
        parse_mode: "HTML",
        reply_markup: { inline_keyboard },
      }
    );
    return;
  }

  // Smart Wizard flow (multiple candidates or no explicit subgroup)
  let clusters: AnimeReleaseGroupCluster[] = [];
  try {
    const searchRes = await searchAnimeResources({
      name: primary.officialTitle || name,
      japaneseName: primary.name || undefined,
      rawQuery: name,
      subgroup: subgroup || undefined,
      source: config.preferred_source || "auto",
    });
    clusters = ReleaseClusterService.clusterReleases(searchRes.releases);
  } catch {
    clusters = [];
  }

  const wizard: SubWizardSession = {
    query: name,
    subgroup: subgroup || undefined,
    candidates,
    selectedCandidateIdx: 0,
    clusters,
    createdAt: Date.now(),
  };
  const wizId = await storage.saveActionSession<SubWizardSession>(wizard, 900);
  const card = renderSubWizardCard(wizId, wizard);

  await tg.sendMessage(chatId, card.text, {
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: card.inline_keyboard },
  });
}

export async function handleUnsubCommand(
  tg: TelegramService,
  subService: SubscriptionService,
  chatId: number | string,
  name: string
): Promise<void> {
  const success = await subService.removeSubscription(name);
  if (success) {
    await tg.sendMessage(
      chatId,
      `🗑️ 已成功取消《<b>${escapeHtml(name)}</b>》的自动追更订阅！`,
      { parse_mode: "HTML" }
    );
  } else {
    await tg.sendMessage(
      chatId,
      `⚠️ 未找到匹配《<b>${escapeHtml(name)}</b>》的活跃订阅。请发送 <code>/subs</code> 查看当前列表。`,
      { parse_mode: "HTML" }
    );
  }
}

export async function handleSubsCommand(
  tg: TelegramService,
  subService: SubscriptionService,
  chatId: number | string,
  storage?: StorageService
): Promise<void> {
  const subs = await subService.getAllSubscriptions();
  const rendered = renderSubscriptionList(subs);
  const inline_keyboard = await ensureCompactSubscriptionKeyboard(
    rendered.inline_keyboard,
    storage
  );
  await tg.sendMessage(chatId, rendered.text, {
    parse_mode: "HTML",
    reply_markup: inline_keyboard.length > 0 ? { inline_keyboard } : undefined,
  });
}

export async function handleCheckSubCommand(
  tg: TelegramService,
  env: Env,
  chatId: number | string
): Promise<void> {
  const storage = new StorageService(env.CONFIG_KV);
  const config = await storage.getUserConfig();
  if (!config?.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 <code>/login</code> 完成 115 扫码登录！", {
      parse_mode: "HTML",
    });
    return;
  }

  await tg.sendMessage(chatId, "🔄 正在巡检所有已订阅番剧的最新发布状态...", {
    parse_mode: "HTML",
  });
  const res = await SubscriptionScheduler.runCheck(env, chatId, {
    suppressSummaryMessage: true,
  });
  if (res.total === 0) {
    const subService = new SubscriptionService(env.CONFIG_KV);
    if ((await subService.getAllSubscriptions()).length > 0) {
      return; // runCheck aborted due to expired 115 cookie and already alerted
    }
  }
  await tg.sendMessage(chatId, formatCheckResultMessage(res), { parse_mode: "HTML" });
}

export async function handleSummaryCommand(
  tg: TelegramService,
  subService: SubscriptionService,
  storage: StorageService,
  chatId: number | string
): Promise<void> {
  const subs = await subService.getAllSubscriptions();
  const now = new Date();
  const diagnostics = await diagnoseSubscriptions(subs, storage.getKv(), now, {
    fetchBangumi: true,
    maxBangumiFetches: 6,
  });
  const recentEvents = await subService.getActivityEvents(getShanghaiDateParts(now).weekStartIso);
  const text = renderManualSummary({ now, subs, diagnostics, recentEvents });

  await tg.sendMessage(chatId, text, {
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [
          { text: "📋 追更列表", callback_data: "list_subs" },
          { text: "🔄 立即全量巡检", callback_data: "check_subs_now" },
        ],
      ],
    },
  });
}

function stripOuterQuotes(value: string): string {
  const s = value.trim();
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("“") && s.endsWith("”")) ||
    (s.startsWith("「") && s.endsWith("」")) ||
    (s.startsWith("『") && s.endsWith("』")) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function parseSubEditArgs(args: string): { animeName: string; kvPart: string } {
  const trimmed = args.trim();
  if (!trimmed) return { animeName: "", kvPart: "" };

  const pipeIdx = trimmed.indexOf("|");
  if (pipeIdx !== -1) {
    return {
      animeName: stripOuterQuotes(trimmed.slice(0, pipeIdx)),
      kvPart: trimmed.slice(pipeIdx + 1).trim(),
    };
  }

  const quoteMatch =
    trimmed.match(/^"([^"]+)"(?:\s+([\s\S]*))?$/) ||
    trimmed.match(/^“([^”]+)”(?:\s+([\s\S]*))?$/) ||
    trimmed.match(/^「([^」]+)」(?:\s+([\s\S]*))?$/) ||
    trimmed.match(/^『([^』]+)』(?:\s+([\s\S]*))?$/) ||
    trimmed.match(/^'([^']+)'(?:\s+([\s\S]*))?$/);
  if (quoteMatch) {
    return {
      animeName: quoteMatch[1].trim(),
      kvPart: (quoteMatch[2] || "").trim(),
    };
  }

  const firstKvMatch = trimmed.match(/\s+[a-zA-Z]+=/);
  if (firstKvMatch && firstKvMatch.index !== undefined) {
    return {
      animeName: trimmed.slice(0, firstKvMatch.index).trim(),
      kvPart: trimmed.slice(firstKvMatch.index).trim(),
    };
  }

  return { animeName: trimmed, kvPart: "" };
}

function parseQualityInput(raw: string): QualityPreference | null {
  const lower = raw.trim().toLowerCase();
  if (lower === "any" || lower === "auto" || lower === "不限") return "any";
  if (lower === "1080p" || lower === "1080") return "1080p";
  if (lower === "4k" || lower === "2160p" || lower === "2160") return "4K";
  if (lower === "720p" || lower === "720") return "720p";
  return null;
}

function parseLangInput(raw: string): LangPreference | null {
  const lower = raw.trim().toLowerCase();
  if (lower === "any" || lower === "auto" || lower === "不限") return "any";
  if (lower === "chs_jp" || lower === "简日" || lower === "简日双语") return "CHS_JP";
  if (lower === "chs_cht" || lower === "简繁" || lower === "简繁内封") return "CHS_CHT";
  if (lower === "chs" || lower === "简" || lower === "简体") return "CHS";
  if (lower === "cht" || lower === "繁" || lower === "繁体") return "CHT";
  return null;
}

export async function handleSubEditCommand(
  tg: TelegramService,
  subService: SubscriptionService,
  storage: StorageService,
  chatId: number | string,
  args: string
): Promise<void> {
  const usage =
    `💡 用法：<code>/subedit 作品名 key=value ...</code>\n` +
    `支持参数：\n` +
    `• <code>group=字幕组</code>（解锁用 <code>group=auto</code> / <code>none</code> / <code>不限</code>）\n` +
    `• <code>quality=any|1080p|4K|720p</code>\n` +
    `• <code>lang=any|CHS_JP|CHS_CHT|CHS|CHT</code>（亦支持 <code>简日/简繁/简/繁/不限</code>）\n` +
    `• <code>offset=0</code>（非负整数）· <code>start=1</code>（&gt;=1）· <code>season=2</code>（用于消歧）\n\n` +
    `示例：<code>/subedit "SPY x FAMILY" group=auto quality=1080p lang=简日 offset=0</code>`;

  const { animeName, kvPart } = parseSubEditArgs(args);
  if (!animeName || !kvPart) {
    await tg.sendMessage(chatId, usage, { parse_mode: "HTML" });
    return;
  }

  const kvRegex = /([a-zA-Z]+)=("([^"]*)"|'([^']*)'|(\S+))/g;
  const matches = Array.from(kvPart.matchAll(kvRegex));
  if (matches.length === 0) {
    await tg.sendMessage(chatId, `❌ 未识别到有效参数。\n\n${usage}`, { parse_mode: "HTML" });
    return;
  }

  const patch: Partial<AnimeSubscription> = {};
  const changedLines: string[] = [];
  let seasonFilter: number | undefined;
  let hasPatchField = false;

  for (const m of matches) {
    const key = m[1].toLowerCase();
    const rawVal = (m[3] ?? m[4] ?? m[5] ?? "").trim();

    if (key === "group" || key === "subgroup") {
      hasPatchField = true;
      const lower = rawVal.toLowerCase();
      if (lower === "auto" || lower === "none" || lower === "any" || rawVal === "不限") {
        patch.subgroup = undefined;
        changedLines.push("• <b>字幕组</b>：已解锁（多源自动）");
      } else {
        patch.subgroup = rawVal;
        changedLines.push(`• <b>字幕组</b>：锁定 ${escapeHtml(rawVal)}`);
      }
    } else if (key === "quality") {
      const q = parseQualityInput(rawVal);
      if (!q) {
        await tg.sendMessage(
          chatId,
          `❌ 无效的画质参数 <code>${escapeHtml(rawVal)}</code>，支持：<code>any|1080p|4K|720p</code>`,
          { parse_mode: "HTML" }
        );
        return;
      }
      hasPatchField = true;
      patch.preferredQuality = q;
      changedLines.push(`• <b>画质偏好</b>：${q === "any" ? "不限" : q}`);
    } else if (key === "lang") {
      const l = parseLangInput(rawVal);
      if (!l) {
        await tg.sendMessage(
          chatId,
          `❌ 无效的语言参数 <code>${escapeHtml(rawVal)}</code>，支持：<code>any|CHS_JP|CHS_CHT|CHS|CHT</code> 或 <code>简日/简繁/简/繁/不限</code>`,
          { parse_mode: "HTML" }
        );
        return;
      }
      hasPatchField = true;
      patch.preferredLang = l;
      changedLines.push(`• <b>语言偏好</b>：${escapeHtml(formatLangLabel(l) || "不限")}`);
    } else if (key === "offset") {
      if (!/^-?\d+$/.test(rawVal)) {
        await tg.sendMessage(
          chatId,
          `❌ 偏移值必须为非负整数，收到：<code>${escapeHtml(rawVal)}</code>`,
          { parse_mode: "HTML" }
        );
        return;
      }
      const num = parseInt(rawVal, 10);
      if (num < 0) {
        await tg.sendMessage(chatId, `❌ <code>offset</code> 必须大于等于 0。`, {
          parse_mode: "HTML",
        });
        return;
      }
      hasPatchField = true;
      patch.episodeOffset = num;
      changedLines.push(`• <b>集数偏移</b>：${num}`);
    } else if (key === "start") {
      if (!/^-?\d+$/.test(rawVal)) {
        await tg.sendMessage(
          chatId,
          `❌ 起始集必须为正整数，收到：<code>${escapeHtml(rawVal)}</code>`,
          { parse_mode: "HTML" }
        );
        return;
      }
      const num = parseInt(rawVal, 10);
      if (num < 1) {
        await tg.sendMessage(chatId, `❌ <code>start</code> 必须大于等于 1。`, {
          parse_mode: "HTML",
        });
        return;
      }
      hasPatchField = true;
      patch.startEpisode = num;
      changedLines.push(`• <b>起始集数</b>：第 ${num} 集`);
    } else if (key === "season") {
      if (!/^-?\d+$/.test(rawVal)) {
        await tg.sendMessage(
          chatId,
          `❌ 季度参数必须为正整数，收到：<code>${escapeHtml(rawVal)}</code>`,
          { parse_mode: "HTML" }
        );
        return;
      }
      const num = parseInt(rawVal, 10);
      if (num < 1) {
        await tg.sendMessage(chatId, `❌ <code>season</code> 必须大于等于 1。`, {
          parse_mode: "HTML",
        });
        return;
      }
      seasonFilter = num;
    } else {
      await tg.sendMessage(
        chatId,
        `❌ 未知参数 <code>${escapeHtml(key)}</code>。\n\n${usage}`,
        { parse_mode: "HTML" }
      );
      return;
    }
  }

  if (!hasPatchField) {
    await tg.sendMessage(chatId, `❌ 请至少指定一个可修改参数。\n\n${usage}`, {
      parse_mode: "HTML",
    });
    return;
  }

  const sub = await subService.getSubscription(animeName, seasonFilter);
  if (!sub) {
    const seasonHint = seasonFilter ? ` (Season ${seasonFilter})` : "";
    await tg.sendMessage(
      chatId,
      `⚠️ 未找到匹配《<b>${escapeHtml(animeName)}</b>》${seasonHint} 的订阅，请发送 <code>/subs</code> 查看列表。`,
      { parse_mode: "HTML" }
    );
    return;
  }

  await subService.updateSubscriptionProgress(sub.id, patch);
  const inline_keyboard = await ensureCompactSubscriptionKeyboard(
    [[{ text: "🔍 查看详情", callback_data: `sd:${sub.id}` }]],
    storage
  );

  await tg.sendMessage(
    chatId,
    `✅ <b>已更新《${escapeHtml(sub.officialTitle)}》 (Season ${sub.season}) 偏好设置</b>\n\n` +
      changedLines.join("\n"),
    {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard },
    }
  );
}
