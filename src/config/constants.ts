export const API_ENDPOINTS = {
  // 115 QR Login APIs
  U115_QR_TOKEN: "https://qrcodeapi.115.com/api/1.0/web/1.0/token/",
  U115_QR_IMAGE: "https://qrcodeapi.115.com/api/1.0/mac/1.0/qrcode",
  U115_QR_STATUS: "https://qrcodeapi.115.com/get/status/",
  U115_QR_LOGIN: "https://passportapi.115.com/app/1.0/web/1.0/login/qrcode/",

  // 115 Drive APIs
  U115_NAV: "https://my.115.com/?ct=ajax&ac=nav",
  U115_FILES: "https://webapi.115.com/files",
  U115_FILES_DOWNLOAD: "https://webapi.115.com/files/download",
  U115_CHROME_DOWNURL: "https://proapi.115.com/app/chrome/downurl",
  U115_VIDEO_M3U8: "https://115.com/api/video/m3u8",
  U115_FILES_ADD: "https://webapi.115.com/files/add",
  U115_FILES_MOVE: "https://webapi.115.com/files/move",
  U115_FILES_EDIT: "https://webapi.115.com/files/edit",
  U115_FILES_DELETE: "https://webapi.115.com/rb/delete",
  U115_OFFLINE_ADD: "https://115.com/web/lixian/?ct=lixian&ac=add_task_urls",
  U115_OFFLINE_DEL: "https://115.com/web/lixian/?ct=lixian&ac=task_del",
  U115_OFFLINE_TASKS: "https://115.com/web/lixian/?ct=lixian&ac=task_lists",

  // Mikan Project (蜜柑计划) RSS APIs
  MIKAN_SEARCH_RSS: "https://mikanani.me/RSS/Search",
  MIKAN_BANGUMI_RSS: "https://mikanani.me/RSS/Bangumi",
  MIKAN_CLASSIC_RSS: "https://mikanani.me/RSS/Classic",

  // DMHY RSS API
  DMHY_RSS: "https://share.dmhy.org/topics/rss/rss.xml",

  // Bangumi (bgm.tv) APIs
  BANGUMI_API_BASE: "https://api.bgm.tv/v0",
  BANGUMI_SEARCH: "https://api.bgm.tv/v0/search/subjects",
  BANGUMI_SUBJECTS: "https://api.bgm.tv/v0/subjects",
  BANGUMI_EPISODES: "https://api.bgm.tv/v0/episodes",
  BANGUMI_CALENDAR: "https://api.bgm.tv/calendar",

  // Telegram Bot API base
  TELEGRAM_API_BASE: "https://api.telegram.org/bot",
} as const;

export const KV_KEYS = {
  CONFIG: "config",
  SUBSCRIPTIONS: "anime_subscriptions",
  SUB_ACTIVITY_LOG: "sub_activity_log",
  SUB_DIGEST_STATE: "sub_digest_state",
  AGENT_PROFILE: "agent_taste_profile",
  BGM_CALENDAR_CACHE: "bgm_calendar_v1",
  BGM_SUBJECT_PREFIX: "bgm_subj:",
  BGM_EPISODES_PREFIX: "bgm_eps:",
  SUB_WIZARD_PREFIX: "sub_wiz:",
  LOGIN_SESSION_PREFIX: "login_session:",
  PENDING_MAGNET_PREFIX: "pending_mag:",
  DELETE_PLAN_PREFIX: "del_plan:",
  DELETE_PLAN_LATEST_PREFIX: "del_plan_latest:",
  DEFAULT_SESSION_TTL: 300, // 5 minutes
} as const;

export const DEFAULT_DIRECT_DOWNLOAD_DIR = "磁力下载";

export const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
