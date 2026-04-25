import { AnalysisResult, BatchAnalysisInput, Platform } from "../types";

const API_URL = "/api/bigmodel/chat/completions";
const MODEL_VISION = "glm-4.6v";
const MODEL_TEXT = "glm-4.7-flash";
const BATCH_CHUNK_SIZE = 12;
const CHAT_MAX_RETRIES = 6;
const CHAT_RETRY_BASE_MS = 900;
const CHAT_RETRY_MAX_MS = 20000;
const RATE_LIMIT_STATUSES = new Set([429, 502, 503, 504]);

type ChatMessage = {
  role: "system" | "user" | "assistant";
  content:
    | string
    | Array<{
        type: "text" | "image_url" | "video_url";
        text?: string;
        image_url?: { url: string };
        video_url?: { url: string };
      }>;
};

type PlatformMeta = {
  title?: string;
  author?: string;
  cover?: string;
  description?: string;
  durationSec?: number;
  mainCategory?: string;
  subCategory?: string;
};

export type ModelUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

type ChatResult = {
  content: string;
  usage?: ModelUsage;
  model: string;
};

type SourcePlatform = "YouTube" | "B站" | "小红书" | "其他";
type PrimaryPath = "Snack" | "Inspire" | "Explore" | "Train" | "Study" | "Library" | "Pending";
type EffortLevel = "low" | "med" | "high";
type ReuseMode = "loop" | "schedule" | "reference";
type ReuseFrequency = "daily" | "weekly" | "adhoc";
type LanguageHint = "zh" | "ja" | "en" | "mixed";

type NormalizedAsset = {
  sourcePlatform: SourcePlatform;
  sourceUrl?: string;
  title: string;
  creator?: string;
  durationSec?: number;
  insightSummary: string;
  keyTakeaways: string[];
  topics: string[];
  skills: string[];
  noveltyLevel: 1 | 2 | 3 | 4 | 5;
  valueScore: 1 | 2 | 3 | 4 | 5;
  emotionTag?: string;
  contentType: string[];
  primaryPath: PrimaryPath;
  recommendedAction: string;
  actionItems: string[];
  nextActionDate?: string;
  effortLevel: EffortLevel;
  expectedOutput?: string;
  reuseMode?: ReuseMode;
  reuseFrequency?: ReuseFrequency;
  useScenario?: string;
  cueTrigger?: string;
  tags: string[];
  confidence: number;
  pathReason?: string;
};

type BatchClassifiedItem = {
  mainCategory: string;
  subCategory: string;
  tags: string[];
  contentType: string[];
  primaryPath: PrimaryPath;
  insightSummary: string;
  keyTakeaways: string[];
  topics: string[];
  skills: string[];
  valueScore: 1 | 2 | 3 | 4 | 5;
  noveltyLevel: 1 | 2 | 3 | 4 | 5;
  recommendedAction: string;
  actionItems: string[];
  expectedOutput?: string;
  effortLevel: EffortLevel;
};

const detectLanguageHint = (text: string): LanguageHint => {
  const value = String(text || "");
  if (!value.trim()) return "mixed";
  let zhCount = 0;
  let jaCount = 0;
  let enCount = 0;
  for (const ch of value) {
    const code = ch.codePointAt(0) || 0;
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)) zhCount += 1;
    else if ((code >= 0x3040 && code <= 0x309f) || (code >= 0x30a0 && code <= 0x30ff)) jaCount += 1;
    else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) enCount += 1;
  }
  const pairs = [
    { lang: "zh" as const, count: zhCount },
    { lang: "ja" as const, count: jaCount },
    { lang: "en" as const, count: enCount },
  ].sort((a, b) => b.count - a.count);
  if (pairs[0].count === 0) return "mixed";
  if (pairs[1].count > 0 && pairs[0].count / pairs[1].count < 1.8) return "mixed";
  return pairs[0].lang;
};

const getLanguageInstruction = (hint: LanguageHint): string => {
  if (hint === "zh") return "自然语言字段必须使用中文。";
  if (hint === "ja") return "自然言語フィールドは日本語で出力してください。";
  if (hint === "en") return "Natural-language fields must be written in English.";
  return "自然语言字段跟随内容主语言；多语言内容不要强行翻译成单一语言。";
};

export type BookmarkAnalysisResponse = {
  result: AnalysisResult;
  usage?: ModelUsage;
  model: string;
};

export type BatchTitlesAnalysisResponse = {
  items: BatchClassifiedItem[];
  usage?: ModelUsage;
  model: string;
  chunkCount: number;
};

export type BatchTitlesProgress = {
  currentChunk: number;
  totalChunks: number;
  chunkSize: number;
  model: string;
};

const CONTENT_TYPES = [
  "搞笑/娱乐",
  "触动/激励",
  "新领域/探索",
  "跟练/训练",
  "深度/学习",
  "书单/影单",
  "背景音/音乐",
  "影子练习素材",
] as const;

const PRIMARY_PATHS: PrimaryPath[] = ["Snack", "Inspire", "Explore", "Train", "Study", "Library", "Pending"];
const BANNED_TAGS = new Set(["干货", "必看", "高质量", "推荐"]);
const TAG_SYNONYM_MAP: Record<string, string> = {
  "人工智能": "AI",
  "大模型": "LLM",
  "机器学习": "ML",
  "健身训练": "健身",
  "自律提升": "习惯养成",
  "英语练习": "英语口语",
};

const emptyUsage = (): ModelUsage => ({ promptTokens: 0, completionTokens: 0, totalTokens: 0 });

const mergeUsage = (a?: ModelUsage, b?: ModelUsage): ModelUsage | undefined => {
  if (!a && !b) return undefined;
  const left = a || emptyUsage();
  const right = b || emptyUsage();
  return {
    promptTokens: left.promptTokens + right.promptTokens,
    completionTokens: left.completionTokens + right.completionTokens,
    totalTokens: left.totalTokens + right.totalTokens,
  };
};

const extractJSON = (text: string) => {
  if (!text) return null;
  const blockMatch = text.match(/```json\s*([\s\S]*?)\s*```/);
  let jsonStr = blockMatch ? blockMatch[1] : text;

  const firstBrace = jsonStr.indexOf("{");
  const firstBracket = jsonStr.indexOf("[");
  let start = -1;
  if (firstBrace !== -1 && firstBracket !== -1) start = Math.min(firstBrace, firstBracket);
  else if (firstBrace !== -1) start = firstBrace;
  else start = firstBracket;

  if (start === -1) return null;
  const lastBrace = jsonStr.lastIndexOf("}");
  const lastBracket = jsonStr.lastIndexOf("]");
  const end = Math.max(lastBrace, lastBracket);

  if (end === -1) return null;
  return jsonStr.substring(start, end + 1).trim();
};

const safeJsonParse = (text: string, fallback: any) => {
  try {
    return JSON.parse(text);
  } catch {
    const cleaned = text.replace(/\u0000/g, "").replace(/[\r\n\t]/g, " ");
    try {
      return JSON.parse(cleaned);
    } catch {
      return fallback;
    }
  }
};

const normalizeUrl = (url: string): string => {
  if (!url || url === "#" || url === "") return "#";
  const cleanUrl = url.trim();

  if (cleanUrl.startsWith("BV") || cleanUrl.startsWith("bv")) {
    return `https://www.bilibili.com/video/${cleanUrl}`;
  }
  if (!/^https?:\/\//i.test(cleanUrl)) {
    return `https://${cleanUrl}`;
  }
  return cleanUrl;
};

const isLikelyImageUrl = (url?: string): boolean => {
  if (!url) return false;
  const clean = url.split("?")[0].toLowerCase();
  const base = clean.split("@")[0];
  return (clean.startsWith("http://") || clean.startsWith("https://")) &&
    (base.endsWith(".jpg") ||
      base.endsWith(".jpeg") ||
      base.endsWith(".png") ||
      base.endsWith(".webp") ||
      base.endsWith(".gif") ||
      base.endsWith(".avif") ||
      clean.includes("hdslb.com"));
};

const parseUsage = (rawUsage: any): ModelUsage | undefined => {
  if (!rawUsage || typeof rawUsage !== "object") return undefined;
  const promptTokens = Number(rawUsage.prompt_tokens ?? rawUsage.promptTokens ?? 0);
  const completionTokens = Number(rawUsage.completion_tokens ?? rawUsage.completionTokens ?? 0);
  const totalTokens = Number(rawUsage.total_tokens ?? rawUsage.totalTokens ?? promptTokens + completionTokens);
  if (!Number.isFinite(promptTokens) || !Number.isFinite(completionTokens) || !Number.isFinite(totalTokens)) {
    return undefined;
  }
  return {
    promptTokens: Math.max(0, Math.floor(promptTokens)),
    completionTokens: Math.max(0, Math.floor(completionTokens)),
    totalTokens: Math.max(0, Math.floor(totalTokens)),
  };
};

const callChat = async (
  messages: ChatMessage[],
  signal?: AbortSignal,
  timeoutMs = 30000,
  model = MODEL_TEXT
): Promise<ChatResult> => {
  const apiKey = import.meta.env.VITE_BIGMODEL_API_KEY || "";
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const waitWithAbort = async (ms: number, abortSignal?: AbortSignal) => {
    if (ms <= 0) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      if (!abortSignal) return;
      const onAbort = () => {
        clearTimeout(timer);
        reject(new Error("请求已取消。"));
      };
      if (abortSignal.aborted) {
        onAbort();
        return;
      }
      abortSignal.addEventListener("abort", onAbort, { once: true });
    });
  };

  const getRetryDelay = (attempt: number, retryAfter?: string | null) => {
    if (retryAfter) {
      const seconds = Number(retryAfter);
      if (Number.isFinite(seconds) && seconds > 0) {
        return Math.min(CHAT_RETRY_MAX_MS, seconds * 1000);
      }
    }
    const backoff = CHAT_RETRY_BASE_MS * Math.pow(2, attempt);
    const jitter = Math.floor(Math.random() * 400);
    return Math.min(CHAT_RETRY_MAX_MS, backoff + jitter);
  };

  try {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < CHAT_MAX_RETRIES; attempt++) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      const onAbort = () => controller.abort();
      if (signal) {
        if (signal.aborted) {
          clearTimeout(timeoutId);
          throw new Error("请求已取消。");
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }
      let response: Response;
      try {
        response = await fetch(API_URL, {
          method: "POST",
          headers,
          signal: controller.signal,
          body: JSON.stringify({
            model,
            messages,
            thinking: { type: "disabled" },
            stream: false,
          }),
        });
      } catch (error: any) {
        clearTimeout(timeoutId);
        if (signal) signal.removeEventListener("abort", onAbort);
        if (controller.signal.aborted) {
          throw new Error(signal?.aborted ? "请求已取消。" : "请求超时，请稍后重试。");
        }
        throw error;
      }

      const rawText = await response.text();
      let data: any = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        data = null;
      }

      if (!response.ok) {
        const errorMessage = data?.error?.message || data?.msg || rawText || "请求失败，请检查 API Key 或服务状态。";
        const retryAfter = response.headers.get("retry-after");
        const looksRateLimit =
          RATE_LIMIT_STATUSES.has(response.status) ||
          /rate\s*limit|too\s*many|quota|exceeded|throttle/i.test(errorMessage);
        if (looksRateLimit && attempt < CHAT_MAX_RETRIES - 1) {
          const delayMs = getRetryDelay(attempt, retryAfter);
          clearTimeout(timeoutId);
          if (signal) signal.removeEventListener("abort", onAbort);
          await waitWithAbort(delayMs, signal);
          continue;
        }
        lastError = new Error(errorMessage);
        clearTimeout(timeoutId);
        if (signal) signal.removeEventListener("abort", onAbort);
        break;
      }

      const content = data?.choices?.[0]?.message?.content ?? "";
      const normalizedContent =
        typeof content === "string"
          ? content
          : Array.isArray(content)
          ? content
              .map((part: any) =>
                typeof part?.text === "string" ? part.text : typeof part?.content === "string" ? part.content : ""
              )
              .join("\n")
          : "";

      if (!normalizedContent) {
        throw new Error("AI 引擎没有返回可解析的内容。");
      }

      clearTimeout(timeoutId);
      if (signal) signal.removeEventListener("abort", onAbort);
      return {
        content: normalizedContent,
        usage: parseUsage(data?.usage),
        model,
      };
    }
    throw lastError || new Error("请求失败，请稍后再试。");
  } finally {
    // cleanup handled per-attempt
  }
};

const isLikelyUrlInput = (input: string): boolean =>
  /^https?:\/\//i.test(input.trim()) || /^(BV|bv)[A-Za-z0-9]+$/.test(input.trim());

const inferTitleFromUrl = (input: string): string => {
  const raw = input.trim();
  const bv = raw.match(/(BV[0-9A-Za-z]+)/i);
  if (bv?.[1]) return `Bilibili 视频 ${bv[1].toUpperCase()}`;
  const yt = raw.match(/[?&]v=([A-Za-z0-9_-]{6,})/);
  if (yt?.[1]) return `YouTube 视频 ${yt[1]}`;
  try {
    const u = new URL(normalizeUrl(raw));
    return `${u.hostname}${u.pathname}`;
  } catch {
    return raw.slice(0, 60);
  }
};

const extractBvid = (input: string): string | null => {
  const match = input.match(/(BV[0-9A-Za-z]+)/i);
  return match ? match[1].toUpperCase() : null;
};

const extractYouTubeVideoId = (input: string): string | null => {
  const text = input.trim();
  const queryMatch = text.match(/[?&]v=([A-Za-z0-9_-]{6,})/);
  if (queryMatch?.[1]) return queryMatch[1];
  const shortMatch = text.match(/youtu\.be\/([A-Za-z0-9_-]{6,})/i);
  if (shortMatch?.[1]) return shortMatch[1];
  return null;
};

const detectSourcePlatform = (urlOrInput: string, platformHint?: Platform): SourcePlatform => {
  const raw = String(urlOrInput || "").toLowerCase();
  if (raw.includes("youtube.com") || raw.includes("youtu.be") || platformHint === "youtube") return "YouTube";
  if (raw.includes("bilibili.com") || /^bv[0-9a-z]+$/i.test(urlOrInput.trim()) || platformHint === "bilibili") return "B站";
  if (raw.includes("xiaohongshu.com") || raw.includes("xhslink.com") || platformHint === "xiaohongshu") return "小红书";
  return "其他";
};

const platformTagFromSource = (source: SourcePlatform): string => {
  if (source === "YouTube") return "YouTube";
  if (source === "B站") return "B站";
  if (source === "小红书") return "小红书";
  return "其他平台";
};

const toIntRange = (v: any, min: number, max: number, fallback: number) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
};

const toConfidence = (v: any, fallback: number) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
};

const normalizeDateString = (v?: string): string | undefined => {
  if (!v || typeof v !== "string") return undefined;
  const t = Date.parse(v);
  if (Number.isNaN(t)) return undefined;
  return new Date(t).toISOString().slice(0, 10);
};

const normalizeStringList = (arr: any, max = 5): string[] => {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((x) => typeof x === "string")
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, max);
};

const normalizeContentTypes = (arr: any): string[] =>
  normalizeStringList(arr, 4).filter((x) => (CONTENT_TYPES as readonly string[]).includes(x));

const inferContentTypesFromText = (text: string): string[] => {
  const s = (text || "").toLowerCase();
  const found: string[] = [];
  const push = (v: string) => {
    if (!found.includes(v)) found.push(v);
  };

  if (/(搞笑|娱乐|爆笑|整活|meme|funny|comedy|entertain)/.test(s)) push("搞笑/娱乐");
  if (/(激励|触动|励志|动力|inspire|motivat)/.test(s)) push("触动/激励");
  if (/(跟练|训练|练习|workout|drill|practice|shadowing|口语)/.test(s)) push("跟练/训练");
  if (/(深度|学习|教程|课程|解析|analysis|learn|study|course)/.test(s)) push("深度/学习");
  if (/(书单|影单|推荐书|片单|book list|movie list|reading list|watch later|read later|listen later|playlist)/.test(s)) push("书单/影单");
  if (/(背景音|白噪音|音乐|bgm|music|lofi)/.test(s)) push("背景音/音乐");
  if (/(影子练习|shadowing|跟读)/.test(s)) push("影子练习素材");
  if (found.length === 0) push("新领域/探索");

  return found.slice(0, 3);
};

const hasAnyKeyword = (text: string, keywords: string[]): boolean =>
  keywords.some((k) => text.includes(k));

const enforceContentTypeBySignals = (input: {
  title: string;
  summary?: string;
  actionItems: string[];
  recommendedAction: string;
  current: string[];
}): string[] => {
  const text = `${input.title} ${input.summary || ""} ${input.actionItems.join(" ")} ${input.recommendedAction}`.toLowerCase();
  const found = new Set<string>(input.current);

  const studyKeywords = ["教程", "课程", "系统讲解", "代码实操", "深度讲解", "tutorial", "course", "lesson", "code"];
  const trainKeywords = ["跟练", "训练", "运动", "康复", "复健", "workout", "rehab", "drill", "practice"];
  const libraryKeywords = ["书单", "影单", "片单", "watch later", "read later", "listen later", "playlist", "稍后看", "稍后读", "稍后听"];
  const snackKeywords = ["搞笑", "娱乐", "整活", "解压", "funny", "comedy", "entertain"];

  if (hasAnyKeyword(text, studyKeywords)) found.add("深度/学习");
  if (hasAnyKeyword(text, trainKeywords)) found.add("跟练/训练");
  if (hasAnyKeyword(text, libraryKeywords)) found.add("书单/影单");
  if (hasAnyKeyword(text, snackKeywords)) found.add("搞笑/娱乐");

  // Avoid defaulting to "新领域/探索" when stronger signals exist.
  if (found.size > 1 && found.has("新领域/探索")) found.delete("新领域/探索");

  if (found.size === 0) return ["新领域/探索"];
  return Array.from(found).slice(0, 4);
};

const normalizePrimaryPath = (v: any): PrimaryPath => {
  const text = typeof v === "string" ? v.trim() : "";
  return (PRIMARY_PATHS as string[]).includes(text) ? (text as PrimaryPath) : "Pending";
};

const normalizeEffortLevel = (v: any): EffortLevel => {
  const text = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (text === "low" || text === "med" || text === "high") return text;
  return "med";
};

const normalizeReuseMode = (v: any): ReuseMode | undefined => {
  const text = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (text === "loop" || text === "schedule" || text === "reference") return text;
  return undefined;
};

const normalizeReuseFrequency = (v: any): ReuseFrequency | undefined => {
  const text = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (text === "daily" || text === "weekly" || text === "adhoc") return text;
  return undefined;
};

const normalizeTag = (tag: string): string => {
  const raw = tag.trim();
  if (!raw) return "";
  if (TAG_SYNONYM_MAP[raw]) return TAG_SYNONYM_MAP[raw];
  return raw;
};

const ensureTagsByRule = (
  tagsFromModel: string[],
  topics: string[],
  skills: string[],
  sourcePlatform: SourcePlatform,
  contentType: string[],
  primaryPath: PrimaryPath
): string[] => {
  const rawPool = [...tagsFromModel, ...topics, ...skills, ...contentType, primaryPath];
  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const item of rawPool) {
    const normalized = normalizeTag(item);
    if (!normalized || BANNED_TAGS.has(normalized) || seen.has(normalized)) continue;
    seen.add(normalized);
    cleaned.push(normalized);
  }

  const platformTag = platformTagFromSource(sourcePlatform);
  if (!seen.has(platformTag)) {
    cleaned.push(platformTag);
    seen.add(platformTag);
  }

  const topicTag = topics[0] || contentType[0] || "主题待定";
  const normalizedTopic = normalizeTag(topicTag);
  if (normalizedTopic && !seen.has(normalizedTopic) && !BANNED_TAGS.has(normalizedTopic)) {
    cleaned.unshift(normalizedTopic);
    seen.add(normalizedTopic);
  }

  const finalTags = cleaned.slice(0, 5);
  while (finalTags.length < 3) {
    const fill = [contentType[0], platformTag, primaryPath].find((x) => x && !finalTags.includes(x));
    if (!fill) break;
    finalTags.push(fill);
  }
  return finalTags.slice(0, 5);
};

const actionVerbRegex = /(执行|安排|计划|练习|打卡|复盘|整理|输出|跟练|加入|完成|学习)/;
const inspireSignalRegex = /(激励|触动|励志|启发|灵感|动力|鼓励|inspire|motivat|mindset|insight)/;
const timeAnchorRegex = /(今天|本周|明天|24小时|48小时|today|this week|tomorrow|within 24 hours|within 48 hours)/;

const decidePrimaryPathByRules = (asset: {
  contentType: string[];
  actionItems: string[];
  recommendedAction: string;
  valueScore: number;
  noveltyLevel: number;
  confidence: number;
  reuseMode?: ReuseMode;
}): PrimaryPath => {
  const hasActionNeed = asset.actionItems.length > 0 || actionVerbRegex.test(asset.recommendedAction);
  const types = new Set(asset.contentType);
  const isLowConfidence = asset.confidence < 0.45;
  const text = `${asset.recommendedAction} ${asset.actionItems.join(" ")}`.toLowerCase();
  const isFirstTouchNewDomain = types.has("新领域/探索") && /(新领域|探索|初识|入门|first touch|explore)/.test(text);
  const hasExplicitInspire = inspireSignalRegex.test(text);
  const isActionableInspire = hasExplicitInspire && hasActionNeed && (asset.actionItems.length > 0 || timeAnchorRegex.test(text));
  const lowReuseOrNoAction = !hasActionNeed || asset.valueScore <= 2;

  if (isLowConfidence) return "Pending";

  if (types.has("跟练/训练") || types.has("影子练习素材")) return "Train";
  if (types.has("深度/学习")) return "Study";
  if (types.has("书单/影单") || types.has("背景音/音乐") || asset.reuseMode) return "Library";
  if (types.has("搞笑/娱乐") && lowReuseOrNoAction) return "Snack";
  if (types.has("新领域/探索")) return isFirstTouchNewDomain ? (isActionableInspire && asset.valueScore >= 4 ? "Inspire" : "Explore") : "Pending";
  if (isActionableInspire && asset.valueScore >= 3) return "Inspire";
  if (asset.valueScore <= 1) return "Snack";
  return "Pending";
};

const pathReasonByRules = (asset: {
  contentType: string[];
  actionItems: string[];
  recommendedAction: string;
  valueScore: number;
  noveltyLevel: number;
  confidence: number;
  reuseMode?: ReuseMode;
}): string => {
  const hasActionNeed = asset.actionItems.length > 0 || actionVerbRegex.test(asset.recommendedAction);
  const types = new Set(asset.contentType);
  const text = `${asset.recommendedAction} ${asset.actionItems.join(" ")}`.toLowerCase();
  const isFirstTouchNewDomain = /(新领域|探索|初识|入门|first touch|explore)/.test(text);
  const hasExplicitInspire = inspireSignalRegex.test(text);
  const isActionableInspire = hasExplicitInspire && hasActionNeed && (asset.actionItems.length > 0 || timeAnchorRegex.test(text));
  const lowReuseOrNoAction = !hasActionNeed || asset.valueScore <= 2;
  if (asset.confidence < 0.45) return "low-confidence->Pending";
  if (types.has("跟练/训练") || types.has("影子练习素材")) return "train-signal";
  if (types.has("深度/学习")) return "study-signal";
  if (types.has("书单/影单") || types.has("背景音/音乐") || asset.reuseMode) return "library-signal";
  if (types.has("搞笑/娱乐") && lowReuseOrNoAction) return "snack-low-reuse-or-no-action->Snack";
  if (types.has("新领域/探索")) return isFirstTouchNewDomain ? (isActionableInspire && asset.valueScore >= 4 ? "first-touch-new-domain-with-explicit-inspire->Inspire" : "first-touch-new-domain->Explore") : "not-first-touch-new-domain->Pending";
  if (isActionableInspire && asset.valueScore >= 3) return "explicit-inspire-with-action->Inspire";
  if (asset.valueScore <= 1) return "low-value->Snack";
  return "fallback->Pending";
};

const shortTitle = (title: string, max = 28): string => {
  const clean = (title || "").trim();
  if (!clean) return "该内容";
  return clean.length > max ? `${clean.slice(0, max)}...` : clean;
};

const inLang = (lang: LanguageHint, copy: { zh: string; ja: string; en: string }): string =>
  lang === "ja" ? copy.ja : lang === "en" ? copy.en : copy.zh;

const fallbackRecommendedActionByPath = (path: PrimaryPath, title: string, lang: LanguageHint): string => {
  const t = shortTitle(title);
  switch (path) {
    case "Train":
      return inLang(lang, {
        zh: `将《${t}》加入本周训练计划并设定完成时间。`,
        ja: `「${t}」を今週の練習計画に入れ、完了時刻を決める。`,
        en: `Add "${t}" to this week's practice plan and set a completion time.`,
      });
    case "Study":
      return inLang(lang, {
        zh: `对《${t}》输出一页结构化笔记并安排复习。`,
        ja: `「${t}」について1ページの構造化ノートを作り、復習を予定する。`,
        en: `Create a one-page structured note for "${t}" and schedule a review.`,
      });
    case "Inspire":
      return inLang(lang, {
        zh: `从《${t}》提炼一句洞察，并在24小时内执行一个小动作。`,
        ja: `「${t}」から洞察を1つ抽出し、24時間以内に小さな行動を1つ実行する。`,
        en: `Extract one insight from "${t}" and complete one small action within 24 hours.`,
      });
    case "Library":
      return inLang(lang, {
        zh: `将《${t}》加入稍后看/读/听清单，并设置回看触发条件。`,
        ja: `「${t}」をあとで見る・読む・聞くリストに入れ、見直しのきっかけを設定する。`,
        en: `Add "${t}" to a watch/read/listen-later list and set a revisit trigger.`,
      });
    case "Pending":
      return inLang(lang, {
        zh: `将《${t}》标记为待定，补充信息后再分流。`,
        ja: `「${t}」を保留にし、情報を補ってから再分類する。`,
        en: `Mark "${t}" as pending and reclassify it after adding more information.`,
      });
    case "Snack":
      return inLang(lang, {
        zh: `《${t}》先随缘观看，若有价值再升级处理。`,
        ja: `「${t}」はまず軽く見て、価値があれば後で格上げする。`,
        en: `Consume "${t}" casually first and upgrade it later only if it proves useful.`,
      });
    default:
      return inLang(lang, {
        zh: `将《${t}》标记为待定并设置下次评估时间。`,
        ja: `「${t}」を保留にし、次の見直し時刻を決める。`,
        en: `Mark "${t}" as pending and schedule the next review time.`,
      });
  }
};

const fallbackActionItemByPath = (path: PrimaryPath, title: string, lang: LanguageHint): string => {
  const t = shortTitle(title);
  switch (path) {
    case "Train":
      return inLang(lang, {
        zh: `为《${t}》创建一次可执行训练任务（30-45分钟）。`,
        ja: `「${t}」のために30〜45分の実行可能な練習枠を1回作る。`,
        en: `Create one executable 30-45 minute practice block for "${t}".`,
      });
    case "Study":
      return inLang(lang, {
        zh: `为《${t}》记录3个关键点并写1个可执行结论。`,
        ja: `「${t}」について要点を3つ記録し、実行できる結論を1つ書く。`,
        en: `Record three key points from "${t}" and write one executable conclusion.`,
      });
    case "Inspire":
      return inLang(lang, {
        zh: `基于《${t}》写下“今天就做”的下一步动作。`,
        ja: `「${t}」をもとに「今日やる」次の一手を書く。`,
        en: `Write the next action you can do today based on "${t}".`,
      });
    case "Library":
      return inLang(lang, {
        zh: `把《${t}》放入稍后看/读/听列表并补充回看提醒。`,
        ja: `「${t}」をあとで見る・読む・聞くリストに入れ、見直しリマインドを足す。`,
        en: `Put "${t}" into a later list and add a revisit reminder.`,
      });
    case "Pending":
      return inLang(lang, {
        zh: `为《${t}》补充信息来源，再决定分流路径。`,
        ja: `「${t}」の情報源を補い、その後に分流パスを決める。`,
        en: `Add more source information for "${t}" before deciding the path.`,
      });
    case "Snack":
      return inLang(lang, {
        zh: `本周末复查《${t}》是否值得继续保留。`,
        ja: `週末に「${t}」を見直し、保持する価値があるか確認する。`,
        en: `Review "${t}" this weekend and decide whether it is worth keeping.`,
      });
    default:
      return inLang(lang, {
        zh: `给《${t}》设置7天后的待定复查提醒。`,
        ja: `「${t}」の7日後の保留見直しリマインドを設定する。`,
        en: `Set a pending review reminder for "${t}" in 7 days.`,
      });
  }
};

const normalizeAsset = (raw: any, input: {
  sourcePlatform: SourcePlatform;
  sourceUrl?: string;
  titleFallback: string;
  creatorFallback?: string;
  durationSecFallback?: number;
  isUrlInput: boolean;
}): NormalizedAsset => {
  const outputLang = detectLanguageHint(
    `${typeof raw?.title === "string" ? raw.title : ""} ${input.titleFallback}`
  );
  const parsedContentType = normalizeContentTypes(raw?.content_type ?? raw?.contentType);
  const inferredContentType = inferContentTypesFromText(
    `${input.titleFallback} ${typeof raw?.title === "string" ? raw.title : ""}`
  );
  const rawContentType = parsedContentType.length > 0 ? parsedContentType : inferredContentType;
  const topics = normalizeStringList(raw?.topics, 8);
  const skills = normalizeStringList(raw?.skills, 8);
  const actionItems = normalizeStringList(raw?.action_items ?? raw?.actionItems, 5);
  const keyTakeaways = normalizeStringList(raw?.key_takeaways ?? raw?.keyTakeaways, 5);
  const rawRecommendedAction =
    (typeof raw?.recommended_action === "string" && raw.recommended_action.trim()) ||
    (typeof raw?.recommendedAction === "string" && raw.recommendedAction.trim()) ||
    "";
  const rawInsightSummary =
    (typeof raw?.insight_summary === "string" && raw.insight_summary.trim()) ||
    (typeof raw?.summary === "string" && raw.summary.trim()) ||
    "";

  const noveltyLevel = toIntRange(raw?.novelty_level ?? raw?.noveltyLevel, 1, 5, 3) as 1 | 2 | 3 | 4 | 5;
  const valueScore = toIntRange(raw?.value_score ?? raw?.valueScore, 1, 5, 3) as 1 | 2 | 3 | 4 | 5;
  const confidence = toConfidence(raw?.confidence, input.isUrlInput ? 0.6 : 0.5);
  const contentType = enforceContentTypeBySignals({
    title: `${input.titleFallback} ${typeof raw?.title === "string" ? raw.title : ""}`,
    summary: rawInsightSummary,
    actionItems,
    recommendedAction: rawRecommendedAction,
    current: rawContentType,
  });

  const rulePrimaryPath = decidePrimaryPathByRules({
    contentType,
    actionItems,
    recommendedAction: rawRecommendedAction,
    valueScore,
    noveltyLevel,
    confidence,
    reuseMode: normalizeReuseMode(raw?.reuse_mode ?? raw?.reuseMode),
  });
  const pathReason = pathReasonByRules({
    contentType,
    actionItems,
    recommendedAction: rawRecommendedAction,
    valueScore,
    noveltyLevel,
    confidence,
    reuseMode: normalizeReuseMode(raw?.reuse_mode ?? raw?.reuseMode),
  });

  const primaryPath = rulePrimaryPath;
  const effortLevel = normalizeEffortLevel(raw?.effort_level ?? raw?.effortLevel);

  const tags = ensureTagsByRule(
    normalizeStringList(raw?.tags, 8),
    topics,
    skills,
    input.sourcePlatform,
    contentType,
    primaryPath
  );

  const finalContentType = contentType;
  const finalPrimaryPath: PrimaryPath = primaryPath;
  const recommendedAction =
    rawRecommendedAction.length > 0
      ? rawRecommendedAction
      : fallbackRecommendedActionByPath(finalPrimaryPath, input.titleFallback, outputLang);
  const insightSummary =
    rawInsightSummary.length > 0
      ? rawInsightSummary
      : inLang(outputLang, {
          zh: `《${shortTitle(input.titleFallback, 42)}》已入库，建议按 ${finalPrimaryPath} 路径处理。`,
          ja: `「${shortTitle(input.titleFallback, 42)}」を保存しました。推奨パスは ${finalPrimaryPath} です。`,
          en: `"${shortTitle(input.titleFallback, 42)}" has been saved. Suggested path: ${finalPrimaryPath}.`,
        });

  return {
    sourcePlatform: input.sourcePlatform,
    sourceUrl: input.sourceUrl,
    title:
      (typeof raw?.title === "string" && raw.title.trim()) ||
      input.titleFallback,
    creator:
      (typeof raw?.creator === "string" && raw.creator.trim()) ||
      (typeof raw?.author === "string" && raw.author.trim()) ||
      input.creatorFallback,
    durationSec:
      toIntRange(raw?.duration_sec ?? raw?.durationSec, 0, 60 * 60 * 24, input.durationSecFallback || 0) ||
      input.durationSecFallback,
    insightSummary,
    keyTakeaways:
      keyTakeaways.length > 0
        ? keyTakeaways
        : [
            inLang(outputLang, {
              zh: `先明确《${shortTitle(input.titleFallback)}》的目标与应用场景。`,
              ja: `まず「${shortTitle(input.titleFallback)}」の目的と活用場面を明確にする。`,
              en: `Clarify the goal and usage scenario of "${shortTitle(input.titleFallback)}" first.`,
            }),
          ],
    topics,
    skills,
    noveltyLevel,
    valueScore,
    emotionTag: typeof raw?.emotion_tag === "string" ? raw.emotion_tag : typeof raw?.emotionTag === "string" ? raw.emotionTag : undefined,
    contentType: finalContentType,
    primaryPath: finalPrimaryPath,
    recommendedAction,
    actionItems:
      actionItems.length > 0 ? actionItems : [fallbackActionItemByPath(finalPrimaryPath, input.titleFallback, outputLang)],
    nextActionDate: normalizeDateString(raw?.next_action_date ?? raw?.nextActionDate),
    effortLevel,
    expectedOutput: typeof raw?.expected_output === "string" ? raw.expected_output : typeof raw?.expectedOutput === "string" ? raw.expectedOutput : undefined,
    reuseMode: normalizeReuseMode(raw?.reuse_mode ?? raw?.reuseMode),
    reuseFrequency: normalizeReuseFrequency(raw?.reuse_frequency ?? raw?.reuseFrequency),
    useScenario: typeof raw?.use_scenario === "string" ? raw.use_scenario : typeof raw?.useScenario === "string" ? raw.useScenario : undefined,
    cueTrigger: typeof raw?.cue_trigger === "string" ? raw.cue_trigger : typeof raw?.cueTrigger === "string" ? raw.cueTrigger : undefined,
    tags,
    confidence,
    pathReason,
  };
};

const toAnalysisResult = (asset: NormalizedAsset, extra: {
  url: string;
  cover?: string;
  author?: string;
}): AnalysisResult => {
  const aiAnalysis = [
    `Primary Path: ${asset.primaryPath}`,
    ...(asset.pathReason ? [`Path Reason: ${asset.pathReason}`] : []),
    `Recommended Action: ${asset.recommendedAction}`,
    ...asset.keyTakeaways.map((k) => `- ${k}`),
  ].join("\n");

  return {
    title: asset.title,
    mainCategory: asset.contentType[0] || "未分类",
    subCategory: asset.primaryPath || "通用",
    tags: asset.tags,
    summary: asset.insightSummary,
    aiAnalysis,
    cover: extra.cover,
    author: extra.author || asset.creator,
    url: extra.url,
    sourcePlatform: asset.sourcePlatform,
    sourceUrl: asset.sourceUrl,
    creator: asset.creator,
    publisher: asset.creator,
    durationSec: asset.durationSec,
    insightSummary: asset.insightSummary,
    keyContentOverview: asset.insightSummary,
    keyTakeaways: asset.keyTakeaways,
    topics: asset.topics,
    skills: asset.skills,
    noveltyLevel: asset.noveltyLevel,
    valueScore: asset.valueScore,
    emotionTag: asset.emotionTag,
    contentType: asset.contentType,
    primaryPath: asset.primaryPath,
    recommendedAction: asset.recommendedAction,
    actionItems: asset.actionItems,
    nextActionDate: asset.nextActionDate,
    effortLevel: asset.effortLevel,
    expectedOutput: asset.expectedOutput,
    reuseMode: asset.reuseMode,
    reuseFrequency: asset.reuseFrequency,
    useScenario: asset.useScenario,
    cueTrigger: asset.cueTrigger,
  };
};

const fetchBilibiliMeta = async (url: string, signal?: AbortSignal): Promise<PlatformMeta | null> => {
  const bvid = extractBvid(url);
  if (!bvid) return null;

  try {
    const resp = await fetch(`/api/bili/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, { signal });
    if (resp.ok) {
      const json = await resp.json().catch(() => null);
      const data = json?.data;
      if (data) {
        return {
          title: typeof data.title === "string" ? data.title : undefined,
          author: typeof data?.owner?.name === "string" ? data.owner.name : undefined,
          cover: typeof data.pic === "string" ? data.pic : undefined,
          description: typeof data.desc === "string" ? data.desc : undefined,
          durationSec: Number.isFinite(Number(data.duration)) ? Number(data.duration) : undefined,
          mainCategory: "深度/学习",
          subCategory: "Study",
        };
      }
    }
  } catch {
    // ignore and fallback to page parse
  }

  try {
    const pageResp = await fetch(`/api/bili-page/video/${encodeURIComponent(bvid)}`, { signal });
    if (!pageResp.ok) return null;
    const html = await pageResp.text();
    const titleMatch = html.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i);
    const coverMatch = html.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i);
    const authorMatch = html.match(/<meta\s+name="author"\s+content="([^"]+)"/i);
    const descMatch = html.match(/<meta\s+name="description"\s+content="([^"]+)"/i);
    return {
      title: titleMatch?.[1],
      author: authorMatch?.[1],
      cover: coverMatch?.[1],
      description: descMatch?.[1],
      mainCategory: "新领域/探索",
      subCategory: "Pending",
    };
  } catch {
    return null;
  }
};

const fetchYouTubeMeta = async (url: string, signal?: AbortSignal): Promise<PlatformMeta | null> => {
  const videoId = extractYouTubeVideoId(url);
  const normalized = videoId ? `https://www.youtube.com/watch?v=${videoId}` : normalizeUrl(url);
  const endpoint = `/api/youtube-oembed?url=${encodeURIComponent(normalized)}&format=json`;
  const resp = await fetch(endpoint, { signal });
  if (!resp.ok) return null;
  const data = await resp.json().catch(() => null);
  if (!data) return null;
  return {
    title: typeof data.title === "string" ? data.title : undefined,
    author: typeof data.author_name === "string" ? data.author_name : undefined,
    cover: typeof data.thumbnail_url === "string" ? data.thumbnail_url : undefined,
    mainCategory: "新领域/探索",
    subCategory: "Pending",
  };
};

const fetchPlatformMeta = async (url: string, signal?: AbortSignal): Promise<PlatformMeta | null> => {
  try {
    if (/bilibili\.com/i.test(url) || extractBvid(url)) return await fetchBilibiliMeta(url, signal);
    if (/youtube\.com|youtu\.be/i.test(url) || extractYouTubeVideoId(url)) return await fetchYouTubeMeta(url, signal);
  } catch {
    return null;
  }
  return null;
};

const splitIntoChunks = <T>(input: T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let i = 0; i < input.length; i += size) {
    chunks.push(input.slice(i, i + size));
  }
  return chunks;
};

type BatchTitleInput = BatchAnalysisInput | string;

const getBatchTitle = (input: BatchTitleInput): string =>
  typeof input === "string" ? input.trim() : String(input.title || "").trim();

const formatBatchInput = (input: BatchTitleInput, index: number): string => {
  const title = getBatchTitle(input) || "未知标题";
  const langHint =
    typeof input === "string" ? detectLanguageHint(title) : input.languageHint || detectLanguageHint(title);
  return `${index + 1}. 标题: ${title}\n语言提示: ${langHint}`;
};

export const analyzeBookmark = async (
  input: string,
  signal?: AbortSignal
): Promise<BookmarkAnalysisResponse> => {
  const urlInput = isLikelyUrlInput(input);
  const normalizedInputUrl = normalizeUrl(input);
  const sourcePlatform = detectSourcePlatform(normalizedInputUrl);
  const platformMeta = urlInput ? await fetchPlatformMeta(normalizedInputUrl, signal) : null;
  const langHint = detectLanguageHint(`${platformMeta?.title || ""} ${input}`);
  const languageInstruction = getLanguageInstruction(langHint);

  const systemInstruction = `
你是“内容资产分流引擎”，目标是把内容变成可执行资产。

输出必须是 JSON 对象，字段如下：
- title, insight_summary, key_takeaways(3-5), topics(多选), skills(多选)
- novelty_level(1-5), value_score(1-5), emotion_tag
- content_type(多选，枚举: 搞笑/娱乐, 触动/激励, 新领域/探索, 跟练/训练, 深度/学习, 书单/影单, 背景音/音乐, 影子练习素材)
- primary_path(单选，枚举: Snack, Inspire, Explore, Train, Study, Library, Pending)
- recommended_action, action_items, next_action_date, effort_level(low/med/high), expected_output
- reuse_mode(loop/schedule/reference), reuse_frequency(daily/weekly/adhoc), use_scenario, cue_trigger
- tags(3-5)，且必须至少包含1个主题标签和1个平台标签
- confidence(0-1)

规则：
1) 分类服务于行动，每条必须有下一步。
2) 强制规则：教程/课程/系统讲解/代码实操 => Study；跟练/运动/康复跟练 => Train；watch/read/listen later 或 书单/影单 => Library；纯娱乐且低复用/无行动价值 => Snack。
3) Explore 仅用于“首次接触新领域”；若内容有行动项则优先 Inspire；信息不足或低置信度，primary_path = Pending。
4) 禁用标签：干货, 必看, 高质量, 推荐。
5) 标签同义词规范：人工智能->AI, 大模型->LLM, 机器学习->ML, 健身训练->健身, 自律提升->习惯养成, 英语练习->英语口语。
6) 低置信度时输出保守结果。
7) 仅输出 JSON，不要 Markdown。
8) ${languageInstruction}
  `;

  const metadataContext = platformMeta
    ? `可用平台元数据: ${JSON.stringify({
        source_platform: sourcePlatform,
        title: platformMeta.title || "",
        creator: platformMeta.author || "",
        description: platformMeta.description || "",
        duration_sec: platformMeta.durationSec || null,
      })}`
    : `可用平台元数据: ${JSON.stringify({ source_platform: sourcePlatform })}`;

  try {
    const { content, usage, model } = await callChat(
      [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `${systemInstruction}\n\n${metadataContext}\n\n待分析输入：${input}`,
            },
          ],
        },
      ],
      signal,
      90000,
      MODEL_TEXT
    );

    const data = safeJsonParse(extractJSON(content) || "{}", {});
    const fallbackTitle = urlInput ? inferTitleFromUrl(input) : input.slice(0, 50);

    const normalized = normalizeAsset(data, {
      sourcePlatform,
      sourceUrl: urlInput ? normalizedInputUrl : undefined,
      titleFallback: platformMeta?.title || fallbackTitle,
      creatorFallback: platformMeta?.author,
      durationSecFallback: platformMeta?.durationSec,
      isUrlInput: urlInput,
    });

    const safeTitle = urlInput ? platformMeta?.title || normalized.title : normalized.title;
    const result = toAnalysisResult(
      { ...normalized, title: safeTitle },
      {
        url: normalizedInputUrl,
        cover: isLikelyImageUrl(platformMeta?.cover) ? platformMeta?.cover : undefined,
        author: platformMeta?.author || normalized.creator,
      }
    );

    return { result, usage, model };
  } catch (error: any) {
    const message = String(error?.message || "");
    if (message.includes("取消")) throw new Error("已取消分析。");
    if (message.includes("1001") || message.includes("Authorization")) {
      throw new Error("未收到 Authorization。请确认 .env.local 中的 VITE_BIGMODEL_API_KEY 并重启 dev server。");
    }
    if (message.includes("429")) {
      const fallbackAsset = normalizeAsset({}, {
        sourcePlatform,
        sourceUrl: urlInput ? normalizedInputUrl : undefined,
        titleFallback: platformMeta?.title || inferTitleFromUrl(input),
        creatorFallback: platformMeta?.author,
        durationSecFallback: platformMeta?.durationSec,
        isUrlInput: urlInput,
      });
      const result = toAnalysisResult(
        {
          ...fallbackAsset,
          contentType: [platformMeta?.mainCategory || "新领域/探索"],
          primaryPath: "Pending",
          tags: ensureTagsByRule([], [], [], sourcePlatform, [platformMeta?.mainCategory || "新领域/探索"], "Pending"),
          insightSummary: platformMeta?.title
            ? `链接已导入：${platformMeta.title}${platformMeta.author ? `（作者：${platformMeta.author}）` : ""}`
            : "AI 限流，已先导入基础信息。",
          recommendedAction: "稍后重试分析并确认分流路径",
        },
        {
          url: normalizedInputUrl,
          cover: isLikelyImageUrl(platformMeta?.cover) ? platformMeta?.cover : undefined,
          author: platformMeta?.author,
        }
      );
      return { result, usage: undefined, model: MODEL_TEXT };
    }
    throw new Error(message || "分析失败，请稍后再试。");
  }
};

const normalizeBatchItem = (raw: any, title: string, platformHint?: Platform): BatchClassifiedItem => {
  const sourcePlatform = detectSourcePlatform(title, platformHint);
  const asset = normalizeAsset(raw, {
    sourcePlatform,
    titleFallback: title || "未知标题",
    isUrlInput: false,
  });

  return {
    mainCategory: asset.contentType[0] || "未分类",
    subCategory: asset.primaryPath || "通用",
    tags: asset.tags,
    contentType: asset.contentType,
    primaryPath: asset.primaryPath,
    insightSummary: asset.insightSummary,
    keyTakeaways: asset.keyTakeaways,
    topics: asset.topics,
    skills: asset.skills,
    valueScore: asset.valueScore,
    noveltyLevel: asset.noveltyLevel,
    recommendedAction: asset.recommendedAction,
    actionItems: asset.actionItems,
    expectedOutput: asset.expectedOutput,
    effortLevel: asset.effortLevel,
  };
};

const analyzeBatchChunk = async (
  inputs: BatchTitleInput[],
  signal?: AbortSignal,
  platformHint?: Platform
): Promise<{ items: BatchClassifiedItem[]; usage?: ModelUsage }> => {
  const numbered = inputs.map((input, idx) => formatBatchInput(input, idx)).join("\n\n");
  const sourcePlatform = detectSourcePlatform(getBatchTitle(inputs[0] || ""), platformHint);

  const instruction = `
你是内容资产分流助手。请对每条标题输出 JSON 数组，字段必须包含：
index, topics, skills, key_takeaways, value_score, novelty_level, content_type, primary_path, tags, insight_summary, recommended_action, action_items, expected_output, effort_level, confidence

约束：
1. index 从1开始并与输入序号一致。
2. content_type 取值限定为: 搞笑/娱乐, 触动/激励, 新领域/探索, 跟练/训练, 深度/学习, 书单/影单, 背景音/音乐, 影子练习素材。
3. primary_path 取值限定为: Snack, Inspire, Explore, Train, Study, Library, Pending。
4. 强制规则：教程/课程/系统讲解/代码实操 => Study；跟练/运动/康复跟练 => Train；watch/read/listen later 或 书单/影单 => Library；纯娱乐且低复用/无行动价值 => Snack。
5. Explore 仅用于首次接触新领域；若有行动项优先 Inspire。
6. 低置信度或信息不足时，primary_path = Pending。
7. tags 3-5个，必须包含平台标签(${sourcePlatform})和至少1个主题标签。
8. 禁用标签：干货, 必看, 高质量, 推荐。
9. value_score 和 novelty_level 必须是 1-5 的整数。
10. 每条记录中的自然语言字段必须跟随该条“语言提示”；不要整批统一成一种语言。
11. 仅输出 JSON。
  `;

  const { content, usage } = await callChat(
    [
      {
        role: "user",
        content: [{ type: "text", text: `${instruction}\n\n输入标题：\n${numbered}` }],
      },
    ],
    signal,
    120000,
    MODEL_TEXT
  );

  const parsed = safeJsonParse(extractJSON(content) || "[]", []);
  if (!Array.isArray(parsed)) throw new Error("批量分析返回格式异常");

    const result = Array.from({ length: inputs.length }, (_, idx) =>
    normalizeBatchItem({}, getBatchTitle(inputs[idx]), platformHint)
  );
  const occupied = new Set<number>();
  let cursor = 0;

  for (const row of parsed) {
    let index = Number(row?.index);
    if (Number.isInteger(index) && index >= 1 && index <= inputs.length && occupied.has(index - 1)) {
      index = NaN;
    }
    if (!Number.isInteger(index) || index < 1 || index > inputs.length) {
      // Some model responses omit `index`; map sequentially to avoid dropping valid rows.
      while (cursor < inputs.length && occupied.has(cursor)) cursor += 1;
      index = cursor < inputs.length ? cursor + 1 : NaN;
    }
    if (!Number.isInteger(index) || index < 1 || index > inputs.length) continue;
    result[index - 1] = normalizeBatchItem(row, getBatchTitle(inputs[index - 1]), platformHint);
    occupied.add(index - 1);
  }

  return { items: result, usage };
};

const analyzeBatchChunkWithFallback = async (
  inputs: BatchTitleInput[],
  signal?: AbortSignal,
  platformHint?: Platform
): Promise<{ items: BatchClassifiedItem[]; usage?: ModelUsage; chunkCount: number }> => {
  if (inputs.length <= 0) return { items: [], usage: undefined, chunkCount: 0 };
  try {
    const response = await analyzeBatchChunk(inputs, signal, platformHint);
    return { items: response.items, usage: response.usage, chunkCount: 1 };
  } catch (error) {
    if (inputs.length <= 8) {
      console.error("BigModel Batch Chunk Error:", error);
      return {
        items: inputs.map((input) => normalizeBatchItem({}, getBatchTitle(input), platformHint)),
        usage: undefined,
        chunkCount: 1,
      };
    }
    const mid = Math.ceil(inputs.length / 2);
    const left = await analyzeBatchChunkWithFallback(inputs.slice(0, mid), signal, platformHint);
    const right = await analyzeBatchChunkWithFallback(inputs.slice(mid), signal, platformHint);
    return {
      items: [...left.items, ...right.items],
      usage: mergeUsage(left.usage, right.usage),
      chunkCount: left.chunkCount + right.chunkCount,
    };
  }
};

export const analyzeBatchTitles = async (
  inputs: BatchTitleInput[],
  signal?: AbortSignal,
  platformHint?: Platform,
  onProgress?: (progress: BatchTitlesProgress) => void
): Promise<BatchTitlesAnalysisResponse> => {
  if (inputs.length === 0) {
    return { items: [], usage: undefined, model: MODEL_TEXT, chunkCount: 0 };
  }

  const chunks = splitIntoChunks(inputs, BATCH_CHUNK_SIZE);
  const allItems: BatchClassifiedItem[] = [];
  let totalUsage: ModelUsage | undefined;
  let chunkCount = 0;

  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    onProgress?.({
      currentChunk: index + 1,
      totalChunks: chunks.length,
      chunkSize: chunk.length,
      model: MODEL_TEXT,
    });
    const response = await analyzeBatchChunkWithFallback(chunk, signal, platformHint);
    allItems.push(...response.items);
    totalUsage = mergeUsage(totalUsage, response.usage);
    chunkCount += response.chunkCount;
  }

  return {
    items: allItems,
    usage: totalUsage,
    model: MODEL_TEXT,
    chunkCount,
  };
};

export const analyzeVideo = async (
  _base64Data: string,
  _mimeType: string,
  _signal?: AbortSignal
): Promise<AnalysisResult> => {
  throw new Error(
    `GLM-4.6V 的视频输入需要 \`video_url\`（公网可访问）。本地视频请先上传到可访问链接后再分析。`
  );
};
