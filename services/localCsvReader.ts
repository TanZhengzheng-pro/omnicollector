import { Bookmark, Platform } from "../types";
import { looksLikeOpaqueIdentifier, sanitizeEvidenceText } from "./platformTextEnrichment";

type CsvParseResult = { headers: string[]; data: string[][] };
type CsvBiliIndexes = {
  urlIdx: number;
  titleIdx: number;
  coverIdx: number;
  authorIdx: number;
  statsIdx: number;
  durationIdx: number;
  infoIdx: number;
};

export type LocalCsvLoadResult = {
  bookmarks: Bookmark[];
  fileCount: number;
  rowCount: number;
  errors: string[];
};

const cleanCsvCell = (value: string): string => value.replace(/^"|"$/g, "").trim();

const normalizeHeaderName = (value: string): string =>
  (value || "")
    .replace(/^\uFEFF/, "")
    .replace(/[\u200B-\u200D\u2060]/g, "")
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const parseCSV = (text: string): CsvParseResult => {
  const rows: string[][] = [];
  let row: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];

    if (char === '"') {
      if (inQuotes && next === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (char === "," && !inQuotes) {
      row.push(cleanCsvCell(current));
      current = "";
      continue;
    }

    if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && next === "\n") i += 1;
      row.push(cleanCsvCell(current));
      if (row.some((cell) => cell.trim())) {
        rows.push(row);
      }
      row = [];
      current = "";
      continue;
    }

    current += char;
  }

  if (current.length > 0 || row.length > 0) {
    row.push(cleanCsvCell(current));
    if (row.some((cell) => cell.trim())) {
      rows.push(row);
    }
  }

  if (rows.length < 2) return { headers: [], data: [] };
  const headers = rows[0].map(normalizeHeaderName);
  const data = rows.slice(1);
  return { headers, data };
};

const stripBiliTransformSuffix = (input: string): string => {
  const atIndex = input.indexOf("@");
  return atIndex > 0 ? input.substring(0, atIndex) : input;
};

const extractBvid = (input?: string): string | null => {
  if (!input) return null;
  const match = input.match(/(BV[0-9A-Za-z]+)/i);
  return match?.[1] ? match[1].toUpperCase() : null;
};

const findHeaderIdx = (headers: string[], possibleNames: string[]): number => {
  const normalized = possibleNames.map(normalizeHeaderName).filter(Boolean);
  return headers.findIndex((h) => normalized.some((name) => h === name || h.includes(name) || name.includes(h)));
};

const findHeaderIdxExcluding = (headers: string[], possibleNames: string[], exclude: string[]): number => {
  const normalized = possibleNames.map(normalizeHeaderName).filter(Boolean);
  const excluded = exclude.map(normalizeHeaderName).filter(Boolean);
  return headers.findIndex((h) => {
    if (excluded.some((x) => x && (h === x || h.includes(x) || x.includes(h)))) return false;
    return normalized.some((name) => h === name || h.includes(name) || name.includes(h));
  });
};

const detectPlatformFromInput = (raw: string, fallback: Platform): Platform => {
  const value = (raw || "").toLowerCase();
  if (value.includes("bilibili.com") || /^(bv)[a-z0-9]+$/i.test(raw.trim())) return "bilibili";
  if (value.includes("youtube.com") || value.includes("youtu.be") || value.includes("/watch")) return "youtube";
  if (value.includes("xiaohongshu.com") || value.includes("xhslink.com")) return "xiaohongshu";
  return fallback;
};

const normalizeImportedUrl = (url: string, selectedPlatform?: Platform): string => {
  const trimmed = (url || "").trim();
  if (!trimmed || trimmed === "#") return "#";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (selectedPlatform === "youtube" || trimmed.startsWith("/watch")) {
    return trimmed.startsWith("/watch")
      ? `https://www.youtube.com${trimmed}`
      : `https://${trimmed.replace(/^\/+/, "")}`;
  }
  if (selectedPlatform === "bilibili" || trimmed.startsWith("BV") || trimmed.startsWith("bv")) {
    return trimmed.startsWith("BV") || trimmed.startsWith("bv")
      ? `https://www.bilibili.com/video/${trimmed}`
      : `https://${trimmed.replace(/^\/+/, "")}`;
  }
  return `https://${trimmed.replace(/^\/+/, "")}`;
};

const extractFirstUrlFromRow = (row: string[]): string | undefined => {
  for (const cell of row) {
    const raw = String(cell || "")
      .trim()
      .replace(/\\u002f/gi, "/")
      .replace(/\\u003a/gi, ":")
      .replace(/\\u0026/gi, "&")
      .replace(/\\\//g, "/");
    if (!raw) continue;
    const httpMatch = raw.match(/https?:\/\/[^\s"'<>]+/i);
    if (httpMatch?.[0]) return httpMatch[0];
    const wwwMatch = raw.match(/\bwww\.[^\s"'<>]+/i);
    if (wwwMatch?.[0]) return `https://${wwwMatch[0]}`;
  }
  return undefined;
};

const normalizeCoverUrl = (rawValue?: string): string | undefined => {
  if (!rawValue) return undefined;
  let value = rawValue.trim();
  if (!value) return undefined;

  value = value
    .replace(/\\u002f/gi, "/")
    .replace(/\\u003a/gi, ":")
    .replace(/\\u0026/gi, "&")
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'")
    .replace(/\\\//g, "/")
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/^["'`]+|["'`]+$/g, "");

  if (value.includes(",")) {
    const firstPart = value.split(",")[0]?.trim() || value;
    const firstToken = firstPart.split(/\s+/)[0]?.trim();
    if (firstToken) value = firstToken;
  }

  const cssUrl = value.match(/url\(([^)]+)\)/i);
  if (cssUrl?.[1]) {
    value = cssUrl[1].trim().replace(/^["'`]+|["'`]+$/g, "");
  }

  const embeddedHttp = value.match(/https?:\/\/[^\s"'<>),]+/i);
  if (embeddedHttp) value = embeddedHttp[0];
  if (value.startsWith("//")) value = `https:${value}`;
  if (!/^https?:\/\//i.test(value)) return undefined;

  if (/hdslb\.com/i.test(value)) {
    return stripBiliTransformSuffix(value);
  }
  return value;
};

const BILI_URL_HEADERS = ["bili-cover-card href", "url", "link"];
const BILI_TITLE_HEADERS = ["bili-video-card__title", "title", "视频标题"];
const BILI_COVER_HEADERS = [
  "b-img__inner src",
  "b img inner src",
  "bili cover card img",
  "cover image",
  "封面图",
  "封面链接",
  "封面地址",
  "thumbnail",
  "image",
  "img",
];
const BILI_STATS_HEADERS = ["bili-cover-card__stat", "views", "播放量"];
const BILI_DURATION_HEADERS = ["bili-cover-card__stat 3", "duration", "时长"];
const BILI_INFO_HEADERS = ["bili-video-card__text", "author", "up主"];

const resolveBiliIndexes = (headers: string[]): CsvBiliIndexes => {
  const urlIdx = findHeaderIdx(headers, BILI_URL_HEADERS);
  const titleIdx = findHeaderIdx(headers, BILI_TITLE_HEADERS);
  let coverIdx = findHeaderIdx(headers, BILI_COVER_HEADERS);
  if (coverIdx === -1 || coverIdx === urlIdx) {
    coverIdx = findHeaderIdxExcluding(
      headers,
      ["cover", "封面", "thumbnail", "image", "img", "封面图", "封面链接", "封面地址"],
      ["href", "link", "url", "链接"]
    );
  }
  const statsIdx = findHeaderIdx(headers, BILI_STATS_HEADERS);
  const durationIdx = findHeaderIdx(headers, BILI_DURATION_HEADERS);
  const infoIdx = findHeaderIdx(headers, BILI_INFO_HEADERS);
  const authorIdx = findHeaderIdx(headers, ["author", "up主", "publisher"]);
  return { urlIdx, titleIdx, coverIdx, authorIdx, statsIdx, durationIdx, infoIdx };
};

const isBiliCsv = (headers: string[]): boolean =>
  headers.some((h) => h.includes("bili")) || findHeaderIdx(headers, BILI_URL_HEADERS) !== -1;

const splitPipeList = (value?: string): string[] =>
  (value || "")
    .split("|")
    .map((v) => v.trim())
    .filter(Boolean);

const looksLikeStatsText = (value?: string): boolean => {
  const v = String(value || "").trim();
  if (!v) return false;
  if (/^[0-9]{1,2}:[0-9]{2}(:[0-9]{2})?$/.test(v)) return false;
  if (/[万亿]/.test(v)) return true;
  if (/views?|播放|观看/i.test(v)) return true;
  if (/[0-9]{1,3}(,[0-9]{3})+/.test(v)) return true;
  if (/\b[0-9]+(\.[0-9]+)?\s*[kmb]\b/i.test(v)) return true;
  return /^[0-9]+(\.[0-9]+)?$/.test(v);
};

const pickFallbackRichText = (row: string[], excludeIndices: number[] = []): string | undefined => {
  const exclude = new Set(excludeIndices.filter((idx) => idx >= 0));
  const values = row
    .map((cell, idx) => ({ idx, text: String(cell || "").trim() }))
    .filter(({ idx, text }) => {
      if (!text || exclude.has(idx)) return false;
      if (/^https?:\/\//i.test(text)) return false;
      if (/^[0-9]{1,2}:[0-9]{2}(:[0-9]{2})?$/.test(text)) return false;
      if (looksLikeStatsText(text)) return false;
      if (looksLikeOpaqueIdentifier(text)) return false;
      return text.length >= 16;
    })
    .map(({ text }) => sanitizeEvidenceText(text, 1600))
    .filter((text): text is string => Boolean(text))
    .filter((text, idx, items) => items.indexOf(text) === idx);
  if (values.length === 0) return undefined;
  return values.join("\n\n").slice(0, 4000).trim() || undefined;
};

const pickRichTextCell = (headers: string[], row: string[]): string | undefined => {
  const value = pickCell(headers, row, [
    "raw text",
    "raw_text",
    "retrieval text",
    "retrieval_text",
    "content",
    "body",
    "description",
    "notes",
    "text",
    "transcript",
    "caption",
    "正文",
    "内容",
    "描述",
    "笔记内容",
    "帖子正文",
    "全文",
  ]);
  const normalized = String(value || "").trim();
  return normalized || undefined;
};

const toPlatform = (raw?: string): Platform => {
  const v = (raw || "").toLowerCase();
  if (!v) return "generic";
  if (v.includes("小红书") || v.includes("xiaohongshu") || v.includes("xhs")) return "xiaohongshu";
  if (v.includes("b站") || v.includes("bilibili") || v.includes("bili")) return "bilibili";
  if (v.includes("youtube") || v.includes("yt")) return "youtube";
  return "generic";
};

const toSourcePlatform = (platform: Platform): Bookmark["sourcePlatform"] => {
  if (platform === "bilibili") return "B站";
  if (platform === "youtube") return "YouTube";
  if (platform === "xiaohongshu") return "小红书";
  return "其他";
};

const PRIMARY_PATHS = new Set([
  "Snack",
  "Inspire",
  "Explore",
  "Train",
  "Study",
  "Library",
  "Pending"
]);

const toPrimaryPath = (value?: string): Bookmark["primaryPath"] | undefined => {
  const v = (value || "").trim();
  if (PRIMARY_PATHS.has(v)) return v as Bookmark["primaryPath"];
  return undefined;
};

const toScore = (value?: string): 1 | 2 | 3 | 4 | 5 | undefined => {
  const n = Number(String(value || "").trim());
  if (!Number.isNaN(n) && n >= 1 && n <= 5) return n as 1 | 2 | 3 | 4 | 5;
  return undefined;
};

const biliCoverCache = new Map<string, string | null>();

const fetchBiliCoverFromVideoUrl = async (url?: string): Promise<string | undefined> => {
  const bvid = extractBvid(url);
  if (!bvid) return undefined;
  if (biliCoverCache.has(bvid)) {
    const cached = biliCoverCache.get(bvid);
    return cached || undefined;
  }

  try {
    const resp = await fetch(`/api/bili/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`);
    if (!resp.ok) throw new Error(`status ${resp.status}`);
    const json = await resp.json().catch(() => null);
    const pic = json?.data?.pic;
    const normalized = typeof pic === "string" ? normalizeCoverUrl(pic) : undefined;
    if (normalized) {
      biliCoverCache.set(bvid, normalized);
      return normalized;
    }
  } catch {
    // continue to fallback parser
  }

  try {
    const pageResp = await fetch(`/api/bili-page/video/${encodeURIComponent(bvid)}`);
    if (!pageResp.ok) throw new Error(`status ${pageResp.status}`);
    const html = await pageResp.text();
    const match = html.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i);
    const fallback = normalizeCoverUrl(match?.[1]);
    if (fallback) {
      biliCoverCache.set(bvid, fallback);
      return fallback;
    }
  } catch {
    // ignore
  }

  biliCoverCache.set(bvid, null);
  return undefined;
};

const pickCell = (headers: string[], row: string[], names: string[]): string => {
  const headerMap = new Map(headers.map((h, idx) => [h, idx]));
  for (const name of names) {
    const key = normalizeHeaderName(name);
    const idx = headerMap.get(key);
    if (idx != null) return String(row[idx] ?? "").trim();
  }
  return "";
};

const looksLikeOpaqueId = (value?: string): boolean => /^[a-z0-9_-]{8,}$/i.test(String(value || "").trim());

const pickBestTitleCell = (headers: string[], row: string[], excludeIdx: number[] = []): string => {
  const blocked = new Set(excludeIdx);
  const explicitIdx = findHeaderIdx(headers, [
    "title",
    "video title",
    "标题",
    "视频标题",
    "bili-video-card__title",
  ]);
  if (explicitIdx !== -1) {
    const explicit = String(row[explicitIdx] || "").trim();
    if (explicit && !looksLikeOpaqueId(explicit)) return explicit;
  }

  for (let idx = 0; idx < row.length; idx += 1) {
    if (blocked.has(idx)) continue;
    const header = headers[idx] || "";
    if (/(^id$|publisher|author|creator|views|stats|duration|cover|image|img|thumbnail)/.test(header)) continue;
    const value = String(row[idx] || "").trim();
    if (!value) continue;
    if (/^https?:\/\//i.test(value)) continue;
    if (looksLikeOpaqueId(value)) continue;
    return value;
  }

  return "";
};

const buildBookmarkFromRow = (
  headers: string[],
  row: string[],
  fileName: string,
  rowIndex: number
): Bookmark => {
  const id =
    pickCell(headers, row, ["id", "笔记id", "note id"]) ||
    `local-${fileName.replace(/\W+/g, "-").slice(0, 32)}-${rowIndex}`;
  const url = pickCell(headers, row, ["url", "link", "source url", "链接", "视频链接", "网址", "bili-cover-card href"]) || "#";
  const publisher = pickCell(headers, row, ["publisher", "author", "creator", "作者", "up主"]);
  const title =
    pickCell(headers, row, ["title", "video title", "标题", "视频标题", "bili-video-card__title"]) ||
    pickBestTitleCell(headers, row, [
      findHeaderIdx(headers, ["publisher", "author", "creator", "作者", "up主"]),
      findHeaderIdx(headers, ["url", "link", "source url", "链接", "视频链接", "网址", "bili-cover-card href"]),
      findHeaderIdx(headers, ["id", "笔记id", "note id"]),
    ]) ||
    "Untitled";
  const platformRaw = pickCell(headers, row, ["platform", "source platform"]);
  const platform = platformRaw ? toPlatform(platformRaw) : detectPlatformFromInput(url || title, "generic");
  const duration = pickCell(headers, row, ["duration", "length", "时长", "bili-cover-card__stat 3"]);
  const views = pickCell(headers, row, ["views", "view count", "stats", "播放量", "点赞数", "bili-cover-card__stat"]);
  const cover = normalizeCoverUrl(
    pickCell(headers, row, [
      "cover",
      "thumbnail",
      "thumbnail url",
      "thumbnail_url",
      "image",
      "img",
      "封面图",
      "封面链接",
      "封面地址",
      "b-img__inner src",
      "封面图",
    ])
  );
  const topics = splitPipeList(pickCell(headers, row, ["topics", "topic"]));
  const skills = splitPipeList(pickCell(headers, row, ["skills", "skill"]));
  const keyContentOverview = pickCell(headers, row, ["key content overview", "summary", "overview", "内容概览", "摘要"]);
  const keyTakeaways = splitPipeList(pickCell(headers, row, ["key takeaways", "takeaways"]));
  const recommendedAction = pickCell(headers, row, ["recommended action", "action", "推荐行动"]);
  const rawText =
    pickRichTextCell(headers, row) ||
    pickFallbackRichText(row, [
      findHeaderIdx(headers, ["url", "link", "source url", "链接", "视频链接", "网址", "bili-cover-card href"]),
      findHeaderIdx(headers, ["title", "video title", "标题", "视频标题", "bili-video-card__title"]),
      findHeaderIdx(headers, ["publisher", "author", "creator", "作者", "up主"]),
      findHeaderIdx(headers, ["duration", "length", "时长", "bili-cover-card__stat 3"]),
      findHeaderIdx(headers, ["views", "view count", "stats", "播放量", "点赞数", "bili-cover-card__stat"]),
      findHeaderIdx(headers, [
        "cover",
        "thumbnail",
        "thumbnail url",
        "thumbnail_url",
        "image",
        "img",
        "封面图",
        "封面链接",
        "封面地址",
        "b-img__inner src",
      ]),
    ]);
  const primaryPath = toPrimaryPath(pickCell(headers, row, ["primary path", "primary_path"]));
  const diversionTags = splitPipeList(pickCell(headers, row, ["diversion tags", "diversion_tags"]));
  const mainCategory = pickCell(headers, row, ["main category", "main_category"]) || "Pending";
  const subCategory = pickCell(headers, row, ["sub category", "sub_category"]) || "Pending";
  const tags = splitPipeList(pickCell(headers, row, ["tags", "tag"]));
  const valueScore = toScore(pickCell(headers, row, ["value score", "value_score"]));
  const noveltyLevel = toScore(pickCell(headers, row, ["novelty level", "novelty_level"]));
  const addedAtRaw = pickCell(headers, row, ["added at", "added_at"]);
  const addedAt = Number.isNaN(Date.parse(addedAtRaw)) ? Date.now() : Date.parse(addedAtRaw);

  return {
    id,
    title,
    url,
    platform,
    mainCategory,
    subCategory,
    tags,
    summary: keyContentOverview || title,
    aiAnalysis: recommendedAction || "",
    addedAt,
    publisher: publisher || undefined,
    author: publisher || undefined,
    creator: publisher || undefined,
    cover: cover || undefined,
    duration: duration || undefined,
    stats: views || undefined,
    sourcePlatform: toSourcePlatform(platform),
    sourceUrl: url || undefined,
    insightSummary: keyContentOverview || undefined,
    keyContentOverview: keyContentOverview || undefined,
    keyTakeaways: keyTakeaways.length ? keyTakeaways : undefined,
    topics: topics.length ? topics : undefined,
    skills: skills.length ? skills : undefined,
    valueScore,
    noveltyLevel,
    primaryPath,
    recommendedAction: recommendedAction || undefined,
    diversionTags: diversionTags.length ? diversionTags : undefined,
    rawText,
    retrievalText: rawText,
  };
};

const buildBookmarkFromBiliRow = async (
  row: string[],
  indexes: CsvBiliIndexes,
  fileName: string,
  rowIndex: number
): Promise<Bookmark> => {
  const rawUrlCandidate = indexes.urlIdx !== -1 ? String(row[indexes.urlIdx] || "").trim() : "";
  const titleCandidate = indexes.titleIdx !== -1 ? String(row[indexes.titleIdx] || "").trim() : "";
  const fallbackUrl = extractFirstUrlFromRow(row) || "";
  const rawUrl = rawUrlCandidate || fallbackUrl || (titleCandidate.startsWith("http") ? titleCandidate : "#");
  const platform = detectPlatformFromInput(rawUrl || titleCandidate, "bilibili");
  const url = normalizeImportedUrl(rawUrl || "#", platform);
  const title = titleCandidate || (url && url !== "#" ? url : "Untitled");

  const preferredCoverRaw = indexes.coverIdx !== -1 ? String(row[indexes.coverIdx] || "").trim() : "";
  const directCover = normalizeCoverUrl(preferredCoverRaw);
  const coverFromApi = directCover ? undefined : await fetchBiliCoverFromVideoUrl(url);
  const cover = directCover || coverFromApi;

  const rawInfo = indexes.infoIdx !== -1 ? String(row[indexes.infoIdx] || "").trim() : "";
  const authorFromInfo = rawInfo.split("·")[0]?.trim() || "";
  const author =
    indexes.authorIdx !== -1
      ? String(row[indexes.authorIdx] || "").trim() || authorFromInfo
      : authorFromInfo;
  const stats = indexes.statsIdx !== -1 ? String(row[indexes.statsIdx] || "").trim() : "";
  const duration = indexes.durationIdx !== -1 ? String(row[indexes.durationIdx] || "").trim() : "";
  const id = `local-${fileName.replace(/\W+/g, "-").slice(0, 32)}-${rowIndex}`;
  const rawText = pickFallbackRichText(row, [
    indexes.urlIdx,
    indexes.titleIdx,
    indexes.coverIdx,
    indexes.authorIdx,
    indexes.statsIdx,
    indexes.durationIdx,
    indexes.infoIdx,
  ]);

  return {
    id,
    title,
    url,
    platform,
    mainCategory: "Pending",
    subCategory: "Pending",
    tags: [],
    summary: title,
    aiAnalysis: "",
    addedAt: Date.now(),
    cover: cover || undefined,
    author: author || undefined,
    creator: author || undefined,
    publisher: author || undefined,
    duration: duration || undefined,
    stats: stats || undefined,
    sourcePlatform: toSourcePlatform(platform),
    sourceUrl: url || undefined,
    keyContentOverview: title,
    insightSummary: title,
    rawText,
    retrievalText: rawText,
  };
};

export const loadBookmarksFromCsvFiles = async (files: File[]): Promise<LocalCsvLoadResult> => {
  const csvFiles = files.filter((file) => file.name.toLowerCase().endsWith(".csv"));
  const errors: string[] = [];
  const bookmarks: Bookmark[] = [];
  let rowCount = 0;

  for (const file of csvFiles) {
    try {
      const text = await file.text();
      const { headers, data } = parseCSV(text);
      if (headers.length === 0 || data.length === 0) {
        errors.push(`${file.name}: empty or invalid CSV`);
        continue;
      }
      const biliFile = isBiliCsv(headers);
      const biliIndexes = biliFile ? resolveBiliIndexes(headers) : null;
      for (let idx = 0; idx < data.length; idx += 1) {
        const row = data[idx];
        if (row.every((cell) => !String(cell || "").trim())) continue;
        if (biliFile && biliIndexes && biliIndexes.urlIdx !== -1) {
          const bookmark = await buildBookmarkFromBiliRow(row, biliIndexes, file.name, idx);
          bookmarks.push(bookmark);
        } else {
          bookmarks.push(buildBookmarkFromRow(headers, row, file.name, idx));
        }
        rowCount += 1;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || "Unknown error");
      errors.push(`${file.name}: ${msg}`);
    }
  }

  return {
    bookmarks,
    fileCount: csvFiles.length,
    rowCount,
    errors,
  };
};
