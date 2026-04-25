import { Bookmark } from "../types";

const NOTION_SYNC_CONFIG_KEY = "omni-notion-sync-config-v1";

export interface NotionSyncConfig {
  targetInput: string;
  databaseId?: string;
  databaseUrl?: string;
  databaseTitle: string;
}

export interface NotionSyncStatus {
  configured: boolean;
  message?: string;
}

export interface NotionSyncItem {
  id: string;
  title: string;
  url: string;
  platform: "YouTube" | "B站" | "小红书" | "其他";
  publisher: string;
  duration: string;
  stats: string;
  topics: string[];
  skills: string[];
  overview: string;
  takeaways: string[];
  recommendedAction: string;
  primaryPath: string;
  diversionTags: string[];
  mainCategory: string;
  subCategory: string;
  tags: string[];
  valueScore: number | null;
  noveltyLevel: number | null;
  addedAt: string | null;
}

export interface NotionSyncResponse {
  ok: boolean;
  configured: boolean;
  processed: number;
  created: number;
  updated: number;
  skipped: number;
  databaseId?: string;
  databaseUrl?: string;
  databaseTitle?: string;
  message?: string;
}

const DEFAULT_CONFIG: NotionSyncConfig = {
  targetInput: "",
  databaseTitle: "OmniCollector 知识库",
};

const safeJsonParse = <T>(raw: string | null, fallback: T): T => {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

const formatDuration = (bookmark: Bookmark): string => {
  if (typeof bookmark.durationSec === "number" && bookmark.durationSec > 0) {
    const h = Math.floor(bookmark.durationSec / 3600);
    const m = Math.floor((bookmark.durationSec % 3600) / 60);
    const s = bookmark.durationSec % 60;
    return h > 0
      ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
      : `${m}:${String(s).padStart(2, "0")}`;
  }
  return bookmark.duration || "";
};

const toPlatformLabel = (bookmark: Bookmark): NotionSyncItem["platform"] => {
  if (bookmark.sourcePlatform === "YouTube" || bookmark.sourcePlatform === "B站" || bookmark.sourcePlatform === "小红书") {
    return bookmark.sourcePlatform;
  }
  if (bookmark.platform === "youtube") return "YouTube";
  if (bookmark.platform === "bilibili") return "B站";
  if (bookmark.platform === "xiaohongshu") return "小红书";
  return "其他";
};

const readJson = async <T>(response: Response): Promise<T> => {
  const text = await response.text();
  if (!text) return {} as T;
  return JSON.parse(text) as T;
};

export const loadNotionSyncConfig = (): NotionSyncConfig => {
  if (typeof window === "undefined") return DEFAULT_CONFIG;
  const parsed = safeJsonParse<Partial<NotionSyncConfig>>(window.localStorage.getItem(NOTION_SYNC_CONFIG_KEY), {});
  return {
    ...DEFAULT_CONFIG,
    ...parsed,
  };
};

export const saveNotionSyncConfig = (config: NotionSyncConfig): void => {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(NOTION_SYNC_CONFIG_KEY, JSON.stringify(config));
};

export const clearNotionSyncDatabaseBinding = (config: NotionSyncConfig): NotionSyncConfig => ({
  ...config,
  databaseId: undefined,
  databaseUrl: undefined,
});

export const buildNotionSyncItems = (items: Bookmark[]): NotionSyncItem[] =>
  items.map((bookmark) => ({
    id: bookmark.id,
    title: bookmark.title || "",
    url: (bookmark.sourceUrl || bookmark.url || "").trim(),
    platform: toPlatformLabel(bookmark),
    publisher: bookmark.publisher || bookmark.creator || bookmark.author || "",
    duration: formatDuration(bookmark),
    stats: bookmark.stats || "",
    topics: bookmark.topics || [],
    skills: bookmark.skills || [],
    overview: bookmark.keyContentOverview || bookmark.insightSummary || bookmark.summary || "",
    takeaways: bookmark.keyTakeaways || [],
    recommendedAction: bookmark.recommendedAction || "",
    primaryPath: bookmark.primaryPath || "",
    diversionTags: bookmark.diversionTags || [],
    mainCategory: bookmark.mainCategory || "",
    subCategory: bookmark.subCategory || "",
    tags: bookmark.tags || [],
    valueScore: typeof bookmark.valueScore === "number" ? bookmark.valueScore : null,
    noveltyLevel: typeof bookmark.noveltyLevel === "number" ? bookmark.noveltyLevel : null,
    addedAt: Number.isFinite(bookmark.addedAt) ? new Date(bookmark.addedAt).toISOString() : null,
  }));

export const fetchNotionSyncStatus = async (): Promise<NotionSyncStatus> => {
  const response = await fetch("/api/notion/status");
  const payload = await readJson<NotionSyncStatus>(response);
  if (!response.ok) {
    throw new Error(payload.message || "Failed to check Notion sync status.");
  }
  return payload;
};

export const syncBookmarksToNotion = async (
  config: NotionSyncConfig,
  items: NotionSyncItem[]
): Promise<NotionSyncResponse> => {
  const response = await fetch("/api/notion/sync", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      targetInput: config.targetInput,
      databaseId: config.databaseId,
      databaseTitle: config.databaseTitle,
      items,
    }),
  });
  const payload = await readJson<NotionSyncResponse>(response);
  if (!response.ok) {
    throw new Error(payload.message || "Notion sync failed.");
  }
  return payload;
};
