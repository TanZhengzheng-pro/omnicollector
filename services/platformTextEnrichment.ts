import type { BatchAnalysisInput, Platform } from "../types";

export type PlatformTextEvidence = {
  title?: string;
  author?: string;
  description?: string;
  rawText?: string;
  source: "bili-api" | "page-html" | "youtube-oembed" | "xhs-state" | "none";
};

type PageMeta = {
  title?: string;
  description?: string;
  author?: string;
};

const evidenceCache = new Map<string, Promise<PlatformTextEvidence | null>>();

const decodeHtmlEntities = (input: string): string =>
  input
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#x2F;/gi, "/")
    .replace(/&#47;/gi, "/");

const stripHtml = (input: string): string =>
  decodeHtmlEntities(input.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " "));

const normalizeWhitespace = (input?: string): string =>
  String(input || "")
    .replace(/\u0000/g, " ")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const truncate = (input: string, max = 1200): string => {
  const value = normalizeWhitespace(input);
  if (!value) return "";
  return value.length > max ? `${value.slice(0, max).trim()}…` : value;
};

const XHS_BOILERPLATE_PATTERNS: RegExp[] = [
  /app内打开/iu,
  /打开小红书\s*app/iu,
  /当前内容仅支持在小红书\s*app\s*内查看/iu,
  /当前内容仅支持在小红书内查看/iu,
  /下载小红书\s*app/iu,
  /扫码.*小红书/iu,
  /在小红书\s*app\s*内打开/iu,
  /小红书\s*app\s*内查看/iu,
  /前往小红书.*查看/iu,
];

const stripXhsBoilerplate = (input?: string): string => {
  let next = String(input || "");
  XHS_BOILERPLATE_PATTERNS.forEach((pattern) => {
    next = next.replace(pattern, " ");
  });
  return normalizeWhitespace(next);
};

export const looksLikeOpaqueIdentifier = (value?: string): boolean => {
  const text = normalizeWhitespace(value);
  if (!text) return false;
  if (/^[0-9a-f]{16,40}$/i.test(text)) return true;
  if (/^[A-Za-z0-9_-]{18,48}$/.test(text) && !/[aeiou]/i.test(text)) return true;
  return false;
};

export const sanitizeEvidenceText = (value?: string, max = 1200): string | undefined => {
  const text = truncate(String(value || "").replace(/\\u002f/gi, "/").replace(/\\u003a/gi, ":").replace(/\\u0026/gi, "&").replace(/\\\//g, "/"), max);
  if (!text) return undefined;
  if (looksLikeOpaqueIdentifier(text)) return undefined;
  if (/^https?:\/\//i.test(text)) return undefined;
  return text;
};

export const isLowSignalXhsEvidence = (value?: string): boolean => {
  const text = normalizeWhitespace(value);
  if (!text) return true;
  const hitCount = XHS_BOILERPLATE_PATTERNS.filter((pattern) => pattern.test(text)).length;
  if (hitCount === 0) return false;
  const stripped = stripXhsBoilerplate(text);
  if (!stripped || stripped.length < 24) return true;
  return stripped.length * 1.8 < text.length;
};

export const sanitizeXhsEvidenceText = (value?: string, max = 1200): string | undefined => {
  const text = sanitizeEvidenceText(stripXhsBoilerplate(value), max);
  if (!text) return undefined;
  if (isLowSignalXhsEvidence(text)) return undefined;
  return text;
};

const normalizeUrl = (url?: string): string => {
  const value = String(url || "").trim();
  if (!value || value === "#") return "";
  if (/^https?:\/\//i.test(value)) return value;
  return `https://${value.replace(/^\/+/, "")}`;
};

export const extractBvid = (input?: string): string | null => {
  const match = String(input || "").match(/(BV[0-9A-Za-z]+)/i);
  return match?.[1] ? match[1].toUpperCase() : null;
};

export const extractYouTubeVideoId = (input?: string): string | null => {
  const raw = String(input || "").trim();
  if (!raw) return null;
  const shortMatch = raw.match(/youtu\.be\/([A-Za-z0-9_-]{6,})/i);
  if (shortMatch?.[1]) return shortMatch[1];
  const shortsMatch = raw.match(/youtube\.com\/shorts\/([A-Za-z0-9_-]{6,})/i);
  if (shortsMatch?.[1]) return shortsMatch[1];
  const watchMatch = raw.match(/[?&]v=([A-Za-z0-9_-]{6,})/i);
  if (watchMatch?.[1]) return watchMatch[1];
  const embedMatch = raw.match(/youtube\.com\/embed\/([A-Za-z0-9_-]{6,})/i);
  if (embedMatch?.[1]) return embedMatch[1];
  return null;
};

export const extractXhsNoteId = (input?: string): string | null => {
  const raw = String(input || "").trim();
  if (!raw) return null;
  const direct = raw.match(/xiaohongshu\.com\/explore\/([0-9a-f]+)/i);
  if (direct?.[1]) return direct[1];
  return /^[0-9a-f]{16,32}$/i.test(raw) ? raw : null;
};

const extractMetaContent = (html: string, kind: "name" | "property", key: string): string | undefined => {
  const pattern = new RegExp(`<meta[^>]+${kind}=["']${key}["'][^>]+content=["']([^"']+)["']`, "i");
  const match = html.match(pattern);
  return match?.[1] ? decodeHtmlEntities(match[1]) : undefined;
};

const parseEscapedJsonString = (raw?: string): string | undefined => {
  if (!raw) return undefined;
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return decodeHtmlEntities(
      raw
        .replace(/\\u003c/gi, "<")
        .replace(/\\u003e/gi, ">")
        .replace(/\\u0026/gi, "&")
        .replace(/\\u002f/gi, "/")
        .replace(/\\\//g, "/")
    );
  }
};

const collectJsonStringValues = (html: string, keys: string[]): string[] => {
  const results: string[] = [];
  keys.forEach((key) => {
    const pattern = new RegExp(`"${key}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`, "gi");
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(html))) {
      const decoded = normalizeWhitespace(parseEscapedJsonString(match[1]));
      if (!decoded) continue;
      results.push(decoded);
    }
  });
  return results;
};

const collectXhsNoteIds = (html: string): string[] => {
  const results: string[] = [];
  const pattern = /"(?:noteId|noteid|note_id|id)"\s*:\s*"([0-9a-f]{16,32})"/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html))) {
    const noteId = extractXhsNoteId(match[1]);
    if (noteId) results.push(noteId);
  }
  return results;
};

const chooseBestEvidenceText = (values: Array<string | undefined>, max = 1800): string | undefined => {
  const normalized = Array.from(
    new Set(
      values
        .map((value) => sanitizeEvidenceText(value, max))
        .filter((value): value is string => Boolean(value))
    )
  );
  if (normalized.length === 0) return undefined;
  return normalized.sort((a, b) => b.length - a.length)[0];
};

const extractLargestContentBlock = (html: string): string | undefined => {
  const segments = [
    html.match(/<article\b[\s\S]*?<\/article>/i)?.[0],
    html.match(/<main\b[\s\S]*?<\/main>/i)?.[0],
    html.match(/<body\b[\s\S]*?<\/body>/i)?.[0],
  ]
    .map((segment) => sanitizeEvidenceText(stripHtml(segment || ""), 2400))
    .filter((segment): segment is string => Boolean(segment));
  if (segments.length === 0) return undefined;
  return segments.sort((a, b) => b.length - a.length)[0];
};

export const extractXhsEvidenceFromHtml = (
  html: string,
  pageUrl?: string
): { title?: string; author?: string; description?: string; noteId?: string } => {
  const titleCandidates = collectJsonStringValues(html, ["title", "noteTitle", "displayTitle"]);
  const descriptionCandidates = collectJsonStringValues(html, [
    "desc",
    "description",
    "noteDesc",
    "content",
    "postDesc",
  ]);
  const authorCandidates = collectJsonStringValues(html, [
    "nickname",
    "authorName",
    "userName",
    "name",
  ]);
  const title = chooseBestEvidenceText(titleCandidates, 240);
  const description = chooseBestEvidenceText(
    [
      ...descriptionCandidates.map((value) => sanitizeXhsEvidenceText(value, 2200)),
      sanitizeXhsEvidenceText(extractLargestContentBlock(html), 2200),
      sanitizeXhsEvidenceText(extractMetaContent(html, "name", "description"), 2200),
      sanitizeXhsEvidenceText(extractMetaContent(html, "property", "og:description"), 2200),
    ],
    2200
  );
  const author = chooseBestEvidenceText(
    [...authorCandidates, extractMetaContent(html, "name", "author"), extractMetaContent(html, "property", "og:site_name")],
    120
  );
  const noteId = collectXhsNoteIds(html).find(Boolean) || extractXhsNoteId(pageUrl || "") || undefined;
  return { title, author, description, noteId };
};

export const extractPageMeta = (html: string): PageMeta => {
  const cleanedHtml = String(html || "");
  const title =
    extractMetaContent(cleanedHtml, "property", "og:title") ||
    extractMetaContent(cleanedHtml, "name", "twitter:title") ||
    cleanedHtml.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1];
  const description =
    extractMetaContent(cleanedHtml, "name", "description") ||
    extractMetaContent(cleanedHtml, "property", "og:description") ||
    extractMetaContent(cleanedHtml, "name", "twitter:description") ||
    cleanedHtml.match(/"description"\s*:\s*"([^"]{24,})"/i)?.[1] ||
    cleanedHtml.match(/"desc"\s*:\s*"([^"]{24,})"/i)?.[1] ||
    cleanedHtml.match(/"noteDesc"\s*:\s*"([^"]{24,})"/i)?.[1];
  const author =
    extractMetaContent(cleanedHtml, "name", "author") ||
    extractMetaContent(cleanedHtml, "property", "og:site_name") ||
    cleanedHtml.match(/"author"\s*:\s*"([^"]{2,80})"/i)?.[1];
  return {
    title: sanitizeEvidenceText(stripHtml(title || ""), 180),
    description: sanitizeEvidenceText(stripHtml(description || ""), 1600),
    author: sanitizeEvidenceText(stripHtml(author || ""), 120),
  };
};

const fetchPageHtml = async (url: string, signal?: AbortSignal): Promise<string | null> => {
  const endpoint = `/api/page-html?url=${encodeURIComponent(url)}`;
  const resp = await fetch(endpoint, { signal });
  if (!resp.ok) return null;
  return resp.text().catch(() => null);
};

const fetchBilibiliEvidence = async (url: string, signal?: AbortSignal): Promise<PlatformTextEvidence | null> => {
  const bvid = extractBvid(url);
  if (!bvid) return null;
  let apiTitle: string | undefined;
  let apiAuthor: string | undefined;
  let apiRawText: string | undefined;
  try {
    const resp = await fetch(`/api/bili/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, { signal });
    if (resp.ok) {
      const json = await resp.json().catch(() => null);
      const data = json?.data;
      apiTitle = sanitizeEvidenceText(data?.title, 180);
      apiAuthor = sanitizeEvidenceText(data?.owner?.name, 120);
      apiRawText = sanitizeEvidenceText(data?.desc, 1600);
      if (apiRawText) {
        return {
          title: apiTitle,
          author: apiAuthor,
          description: apiRawText,
          rawText: apiRawText,
          source: "bili-api",
        };
      }
    }
  } catch {
    // fallback to page parse
  }
  const html = await fetchPageHtml(`https://www.bilibili.com/video/${bvid}`, signal);
  if (!html) {
    if (!apiTitle && !apiAuthor) return null;
    return {
      title: apiTitle,
      author: apiAuthor,
      description: apiRawText,
      rawText: apiRawText,
      source: "bili-api",
    };
  }
  const meta = extractPageMeta(html);
  return {
    title: apiTitle || meta.title,
    author: apiAuthor || meta.author,
    description: meta.description || apiRawText,
    rawText: meta.description || apiRawText,
    source: "page-html",
  };
};

const fetchYouTubeEvidence = async (url: string, signal?: AbortSignal): Promise<PlatformTextEvidence | null> => {
  const videoId = extractYouTubeVideoId(url);
  const normalized = videoId ? `https://www.youtube.com/watch?v=${videoId}` : normalizeUrl(url);
  if (!normalized) return null;
  let title: string | undefined;
  let author: string | undefined;
  try {
    const oembedResp = await fetch(`/api/youtube-oembed?url=${encodeURIComponent(normalized)}&format=json`, { signal });
    if (oembedResp.ok) {
      const data = await oembedResp.json().catch(() => null);
      title = sanitizeEvidenceText(data?.title, 180);
      author = sanitizeEvidenceText(data?.author_name, 120);
    }
  } catch {
    // ignore
  }
  const html = await fetchPageHtml(normalized, signal);
  if (!html && !title && !author) return null;
  const meta = html ? extractPageMeta(html) : {};
  const description = meta.description;
  return {
    title: title || meta.title,
    author: author || meta.author,
    description,
    rawText: description,
    source: description ? "page-html" : title || author ? "youtube-oembed" : "none",
  };
};

const fetchXhsEvidence = async (url: string, signal?: AbortSignal): Promise<PlatformTextEvidence | null> => {
  const normalized = normalizeUrl(url);
  if (!normalized) return null;
  const html = await fetchPageHtml(normalized, signal);
  if (!html) return null;
  const meta = extractPageMeta(html);
  const state = extractXhsEvidenceFromHtml(html, normalized);
  const rawText = chooseBestEvidenceText([
    state.description,
    sanitizeXhsEvidenceText(meta.description, 2200),
    sanitizeXhsEvidenceText(extractLargestContentBlock(html), 2200),
  ], 2200);
  return {
    title: state.title || meta.title,
    author: state.author || meta.author,
    description: rawText,
    rawText,
    source: state.description ? "xhs-state" : "page-html",
  };
};

export const fetchPlatformTextEvidence = async (
  url: string,
  platform?: Platform,
  signal?: AbortSignal
): Promise<PlatformTextEvidence | null> => {
  const normalized = normalizeUrl(url);
  if (!normalized) return null;
  const cacheKey = `${platform || "generic"}|${normalized}`;
  if (!evidenceCache.has(cacheKey)) {
    const task = (async () => {
        try {
          if (platform === "bilibili" || /bilibili\.com/i.test(normalized) || extractBvid(normalized)) {
            return await fetchBilibiliEvidence(normalized, signal);
          }
          if (platform === "youtube" || /youtube\.com|youtu\.be/i.test(normalized) || extractYouTubeVideoId(normalized)) {
            return await fetchYouTubeEvidence(normalized, signal);
          }
          if (platform === "xiaohongshu" || /xiaohongshu\.com|xhslink\.com/i.test(normalized) || extractXhsNoteId(normalized)) {
            return await fetchXhsEvidence(normalized, signal);
          }
          return null;
        } catch {
          return null;
        }
      })();
    evidenceCache.set(cacheKey, task);
  }
  const result = await (evidenceCache.get(cacheKey) || Promise.resolve(null));
  if (!result || result.source === "none") {
    evidenceCache.delete(cacheKey);
  } else {
    evidenceCache.set(cacheKey, Promise.resolve(result));
  }
  return result;
};

const dedupeLines = (values: Array<string | undefined>): string[] => {
  const unique: string[] = [];
  values.forEach((value) => {
    const normalized = sanitizeEvidenceText(value, 1200);
    if (!normalized) return;
    if (unique.includes(normalized)) return;
    unique.push(normalized);
  });
  return unique;
};

export const composeBatchAnalysisContext = (input: {
  title: string;
  publisher?: string;
  duration?: string;
  stats?: string;
  url?: string;
  rawText?: string;
  enrichedTitle?: string;
  enrichedAuthor?: string;
}): BatchAnalysisInput => {
  const lines = dedupeLines([
    input.enrichedTitle && input.enrichedTitle !== input.title ? `补充标题: ${input.enrichedTitle}` : undefined,
    input.publisher ? `作者: ${input.publisher}` : undefined,
    input.enrichedAuthor && input.enrichedAuthor !== input.publisher ? `补充作者: ${input.enrichedAuthor}` : undefined,
    input.duration ? `时长: ${input.duration}` : undefined,
    input.stats ? `热度: ${input.stats}` : undefined,
    input.url ? `链接: ${input.url}` : undefined,
  ]);
  return {
    title: sanitizeEvidenceText(input.title, 240) || input.title,
    contextText: lines.length > 0 ? lines.join("\n") : undefined,
  };
};
