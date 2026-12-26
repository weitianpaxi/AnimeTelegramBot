---
name: anime-115-agent
description: Screens seasonal anime, manages 115 Cloud Drive subscriptions and downloads, audits missing episodes, organizes media libraries, and maintains user watching tastes through the remote anime-115-agent MCP server. Activate when the user asks to recommend or pick seasonal anime, check airing schedules, subscribe to or update/remove anime tracking, download episodes, inspect 115 offline tasks or folders, organize or delete anime libraries, or update genre, score, subtitle group, quality, or language preferences.
---

# 115 Anime Agent SOP

Use the remote `anime-115-agent` MCP server to curate anime, manage 115 Cloud Drive auto-tracking, diagnose missing episodes, and persist user taste preferences. Always prefer structured MCP data over guesswork.

## Tool & Resource Reference

### MCP Tools (18)
- **Discovery (read-only)**: `anime_get_calendar`, `anime_discover`, `anime_get_details`, `anime_search_resources`
- **Taste Profile**: `profile_get` (read-only, never leaks secrets), `profile_update` (idempotent)
- **Subscriptions**: `subscription_list` (read-only), `subscription_upsert`, `subscription_update` (idempotent), `subscription_remove` (destructive), `subscription_check`, `subscription_summary` (read-only)
- **Drive / Offline / Auth**: `download_episodes`, `offline_tasks_status` (read-only), `library_organize`, `library_delete_anime` (destructive, mandatory two-step dry-run/confirm), `drive_status_and_auth`, `drive_folders`

### MCP Resources (`application/json`)
- `anime://status` — 115 connection status, directories, source policy, and tracking counts
- `anime://profile` — persisted taste profile (sanitized; never contains cookies or tokens)
- `anime://subscriptions` — active, paused, and finished subscriptions snapshot
- `anime://digest/weekly` — weekly tracking digest, activity highlights, and missing-episode diagnostics

### Reusable MCP Prompts
- `curate_season_anime` (optional: `mood`, `weekday`, `min_score`)
- `weekly_tracking_review` (optional: `days`)
- `pick_best_release` (required: `anime_name`)

---

## Core Workflows

### 1. Autonomous Anime Screening & Recommendation
1. Load context first: call `profile_get` and `subscription_list` (or read `anime://profile` and `anime://subscriptions`) so recommendations reflect tastes and skip already-tracked seasons.
2. Fetch candidates with `anime_get_calendar` (current weekly airing schedule) and/or `anime_discover` (keyword, tags, air dates, score floor, sort order).
3. Deep-check finalists with `anime_get_details` to confirm Bangumi score, rank, tags, synopsis, official title, resolved season number, and prequel/sequel relations.
4. Verify live torrent availability with `anime_search_resources` before recommending or subscribing; prioritize releases matching `preferredQuality`, `preferredLang`, and `preferredSubgroups` while excluding `blockedSubgroups`.
5. Present a concise shortlist containing: official title (plus season), Bangumi score/rank, key tags, airing weekday, best verified subgroup/quality/language release, and why it fits (or conflicts with) the taste profile.
6. Respect `autoSubscribePolicy`:
   - `ask_first`: **Do not** call `subscription_upsert` or `download_episodes` yet. Ask the user to approve specific titles and release versions first.
   - `auto_high_confidence`: You may call `subscription_upsert` for strong matches that pass `minScore`, avoid `dislikedGenres` and `blockedSubgroups`, and have verified active releases; immediately summarize every subscription added and the rationale.

### 2. Taste Memory Loop
Whenever the user expresses a persistent preference—or gives feedback on recommendations—update memory right away using `profile_update` (idempotent):
- Genre preferences: `favoriteGenres`, `dislikedGenres`
- Quality bar: `minScore` (0–10; pass `null` to clear)
- Release rules: `preferredQuality` (`any` | `1080p` | `4K` | `720p`), `preferredLang` (`any` | `CHS_JP` | `CHS_CHT` | `CHS` | `CHT`), `preferredSubgroups`, `blockedSubgroups` (note: `blockedSubgroups` applies both to `anime_search_resources` recommendation ranking and to automatic Cron/scheduler downloads for **unlocked** subscriptions; an explicit per-subscription `subgroup` lock takes precedence over the global blocklist)
- Autonomy & context: `autoSubscribePolicy` (`ask_first` | `auto_high_confidence`), `notes`

Confirm the saved changes concisely without exposing secrets.

### 3. Tracking Audit & Self-Healing
1. Inspect overall health with `subscription_summary` (or read `anime://digest/weekly`) and `offline_tasks_status`.
2. Diagnose concrete issues:
   - Missing aired episodes or stalled progression
   - Failed offline tasks or tasks stuck/stale for more than `48h`
   - Pending-organize queues that have not been flattened/renamed
   - `episodeOffset` or `season` numbering mismatches (e.g., Part 2 or continuous cour numbering)
   - Subgroup inactivity or blocked-subgroup drift
3. Remediate safely:
   - Adjust subgroup/quality/language lock, `episodeOffset`, `startEpisode`, or status (`active`/`paused`) via `subscription_update`.
   - Re-verify target folder paths/CIDs via `drive_folders` if path mapping looks wrong.
   - Trigger targeted/manual sync with `subscription_check` (if it returns `115_NOT_AUTHENTICATED` or `115_AUTH_EXPIRED`, guide the user through `drive_status_and_auth` QR re-login instead of treating it as an empty check) or push specific missed episodes via `download_episodes` (after checking `anime_search_resources`).
   - Run `library_organize` on the specific anime season directory to flatten subfolders, strip ad/junk files, and apply Emby/Infuse/Jellyfin naming.
4. Only call `subscription_remove` when the user explicitly asks to stop tracking a show (confirm if title or season is ambiguous).

### 4. 115 Auth & Safety Guardrails
- **Never ask for raw credentials**: Never ask the user to paste 115 cookies, `MCP_AUTH_TOKEN`, `TG_BOT_TOKEN`, or `STREAM_SECRET` into chat. Check login status via `anime://status` or `drive_status_and_auth`. If unauthenticated or expired—including when `subscription_check` returns `115_NOT_AUTHENTICATED` or `115_AUTH_EXPIRED` (never treat those as an empty check)—start the QR login flow through `drive_status_and_auth` and instruct the user to scan and confirm in the 115 mobile app.
- **No secret leakage**: `profile_get` and `anime://profile` are sanitized and never include cookies or tokens. Do not echo, guess, or store credentials in `profile_update` notes.
- **Mandatory two-step deletion**: NEVER pass `confirm: true` to `library_delete_anime` without first running a dry-run preview (`confirm: false`). The dry-run returns a bound `planId` along with exact `targetFolderCid`, `matchedTaskHashes`, and `matchedSubscriptionIds`. Present the exact target folder path/CID, matched offline tasks, and subscription impact to the user; only after explicit user approval, pass that `planId` with `confirm: true`. If live state changes (`PLAN_CHANGED`) or target scope is ambiguous (`AMBIGUOUS_TARGET`), re-preview with an explicit `season` or `subscriptionId` rather than guessing.
- **Root directory protection**: Never run `library_organize` against 115 root CID `"0"`. Always target a specific anime/season directory confirmed via `subscription_list` or `drive_folders`.
- **Clean output**: Surface failed tool responses plainly, avoid inventing episode counts or magnet hashes, and report every mutating action taken.
