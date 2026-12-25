import type { McpPromptDefinition } from "../types";

export const MCP_PROMPTS: McpPromptDefinition[] = [
  {
    name: "curate_season_anime",
    description:
      "Curate airing or seasonal anime tailored to the user's taste profile, verify live subgroup/release availability, and recommend or subscribe according to autoSubscribePolicy.",
    arguments: [
      {
        name: "mood",
        description: "Optional mood, tone, or theme preference (e.g. healing, thriller, comedy).",
        required: false,
      },
      {
        name: "weekday",
        description: "Optional airing weekday filter (1=Mon..7=Sun or weekday name).",
        required: false,
      },
      {
        name: "min_score",
        description: "Optional minimum Bangumi score override (0-10).",
        required: false,
      },
    ],
  },
  {
    name: "weekly_tracking_review",
    description:
      "Review weekly tracking health, offline tasks, missing/failed/stale episodes, and potential episodeOffset mismatches, then propose or apply fixes.",
    arguments: [
      {
        name: "days",
        description: "Optional lookback window in days (default: 7).",
        required: false,
      },
    ],
  },
  {
    name: "pick_best_release",
    description:
      "Select the optimal subgroup, quality, and subtitle language cluster for a specific anime based on the user's taste profile and Bangumi details.",
    arguments: [
      {
        name: "anime_name",
        description: "Target anime title to evaluate releases for.",
        required: true,
      },
    ],
  },
];

export function getMcpPrompt(
  name: string,
  args: Record<string, string> = {}
): {
  description: string;
  messages: Array<{ role: "user"; content: { type: "text"; text: string } }>;
} | null {
  if (name === "curate_season_anime") {
    const filters: string[] = [];
    if (args.mood?.trim()) filters.push(`mood/theme: "${args.mood.trim()}"`);
    if (args.weekday?.trim()) filters.push(`weekday: ${args.weekday.trim()}`);
    if (args.min_score?.trim()) filters.push(`minimum score override: ${args.min_score.trim()}`);
    const filterLine =
      filters.length > 0
        ? `Apply these additional user constraints: ${filters.join("; ")}.`
        : "Use the user's default profile filters without extra constraints.";

    return {
      description: MCP_PROMPTS[0].description,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              "Curate seasonal/airing anime recommendations using the 115 Anime MCP tools.",
              filterLine,
              "Follow this workflow strictly:",
              "1. Call `profile_get` to load the user's taste profile, disliked genres, quality/language preferences, subgroup preferences/blocklist, and `autoSubscribePolicy`.",
              "2. Call `subscription_list` to avoid recommending shows that are already tracked or finished.",
              "3. Call `anime_get_calendar` and `anime_discover` to gather candidate shows matching the profile and constraints.",
              "4. For top candidates, call `anime_search_resources` to verify active release availability, episode coverage, and subgroup health (excluding blocked subgroups).",
              "5. Present a ranked recommendation list explaining fit score, matched/avoided tags, Bangumi score, airing day, and best verified subgroup/quality/language cluster.",
              "6. Respect `autoSubscribePolicy`: if `ask_first`, ask for confirmation before calling `subscription_upsert`; if `auto_high_confidence`, only auto-subscribe high-confidence `strong_match` candidates with healthy verified releases, and clearly report every action taken.",
            ].join("\n"),
          },
        },
      ],
    };
  }

  if (name === "weekly_tracking_review") {
    const days = args.days?.trim() || "7";
    return {
      description: MCP_PROMPTS[1].description,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Perform a tracking health review covering the past ${days} day(s) using the 115 Anime MCP tools.`,
              "Follow this workflow strictly:",
              "1. Call `subscription_summary` (and optionally read `anime://digest/weekly`) to inspect recent updates, organized episodes, finished shows, and diagnostics.",
              "2. Call `offline_tasks_status` to check active, stuck, or failed 115 offline download tasks.",
              "3. Identify missing aired episodes, repeated `consecutiveFailures`, failed or stale (>48h) `pendingOrganize` entries, paused shows that may need attention, and possible `episodeOffset` mismatches (e.g., cour 2 / split-season absolute numbering).",
              "4. Clearly summarize healthy vs. unhealthy subscriptions and list specific root causes.",
              "5. Propose concrete remediation actions (such as `subscription_update` to adjust `group`/`quality`/`lang`/`episodeOffset`, `subscription_check` for targeted re-checks, or `library_organize` for pending files). Confirm before running destructive operations like `library_delete_anime` (always dry-run first).",
            ].join("\n"),
          },
        },
      ],
    };
  }

  if (name === "pick_best_release") {
    const animeName = args.anime_name?.trim() || "(unspecified)";
    return {
      description: MCP_PROMPTS[2].description,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Find and evaluate the best release cluster for "${animeName}" using the 115 Anime MCP tools.`,
              "Follow this workflow strictly:",
              "1. Call `profile_get` to load preferred quality, subtitle language, preferred/blocked subgroups, and `autoSubscribePolicy`.",
              "2. Call `anime_get_details` to confirm official title, season number, Bangumi score, airing status, total episodes, and related sequels/prequels.",
              "3. Call `anime_search_resources` to retrieve and rank available release clusters (subgroup, resolution, subtitle language, batch availability, episode coverage).",
              "4. Compare the top non-blocked candidates and explain why the #1 pick is optimal (covering quality, subtitle language, subgroup reliability, completeness, and any season/offset caveats).",
              "5. Ask for explicit confirmation before calling `download_episodes` or `subscription_upsert`, summarizing the exact anime, season, subgroup, quality, language, and episodes to be queued.",
            ].join("\n"),
          },
        },
      ],
    };
  }

  return null;
}
