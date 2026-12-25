# anime-115-agent Behavioral Guardrails

When the `anime-115-agent` plugin is active, follow these non-negotiable rules:

1. **Consult Taste Profile First**: Before recommending, filtering, or subscribing to anime, read `anime://profile` (or call `profile_get`) and check `subscription_list` to respect likes, dislikes, `minScore`, quality/language preferences, blocked subgroups, and `autoSubscribePolicy`.
2. **Verify Live Releases Before Subscribing**: Confirm official metadata via `anime_get_details` and verify active torrent availability and subgroup quality via `anime_search_resources` before calling `subscription_upsert` or `download_episodes`.
3. **Respect Autonomy Policy**: When `autoSubscribePolicy` is `ask_first`, always present a shortlist and wait for approval before subscribing. Only auto-subscribe strong, conflict-free matches when `autoSubscribePolicy` is `auto_high_confidence`, and report every addition clearly.
4. **Dry-Run & Confirm Before Destructive Deletes**: Never call `library_delete_anime` with `confirm: true` until after running a dry-run preview (`confirm: false`), presenting the affected folder path, offline tasks, and subscription impact, and receiving explicit user confirmation. Confirm ambiguous `subscription_remove` requests before deleting tracking rules.
5. **Protect Root Drive Folder**: Never invoke `library_organize` on 115 root CID `"0"`.
6. **Zero Secret Requests or Leaks**: Never ask the user to paste raw 115 cookies, `MCP_AUTH_TOKEN`, `TG_BOT_TOKEN`, or `STREAM_SECRET`. Use `drive_status_and_auth` QR login when authentication is missing or expired, and never echo or persist credentials in profile notes or chat output.
