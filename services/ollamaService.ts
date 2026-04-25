import { AnalysisResult, BatchAnalysisInput, Platform } from "../types";
import type { ModelUsage } from "./geminiService";

const API_URLS = ["/api/ollama/api/chat", "http://127.0.0.1:11434/api/chat"] as const;
const TAGS_URLS = ["/api/ollama/api/tags", "http://127.0.0.1:11434/api/tags"] as const;
const MODEL_DEFAULT = "llama3.1:8b";
const MODEL_CANDIDATES = ["mistral-nemo:12b", "llama3.1:8b", "deepseek-r1:8b"] as const;
const BATCH_CHUNK_SIZE = 6;
const FAST_BATCH_CHUNK_SIZE = 10;

export type LocalAnalysisProfile = "balanced" | "fast";
export type LocalAnalysisModelStrategy = "best" | "primary";
export type LocalAnalysisProgress = {
  phase: "single" | "batch";
  stage: "chunk" | "model";
  model?: string;
  chunkIndex?: number;
  chunkCount?: number;
  itemCount?: number;
};

export type LocalAnalysisOptions = {
  profile?: LocalAnalysisProfile;
  modelStrategy?: LocalAnalysisModelStrategy;
  onProgress?: (progress: LocalAnalysisProgress) => void;
};

type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

type ChatResult = {
  content: string;
  model: string;
  usage?: ModelUsage;
};

type LanguageHint = "zh" | "ja" | "en" | "mixed";

type SourcePlatform = "YouTube" | "B站" | "小红书" | "其他";
type PrimaryPath = "Snack" | "Inspire" | "Explore" | "Train" | "Study" | "Library" | "Pending";
type EffortLevel = "low" | "med" | "high";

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

const splitIntoChunks = <T>(input: T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let i = 0; i < input.length; i += size) chunks.push(input.slice(i, i + size));
  return chunks;
};

type BatchTitleInput = BatchAnalysisInput | string;

const getBatchTitle = (input: BatchTitleInput): string =>
  typeof input === "string" ? input.trim() : String(input.title || "").trim();

const getBatchLanguageHint = (input: BatchTitleInput): LanguageHint => {
  if (typeof input !== "string" && input.languageHint) return input.languageHint;
  return detectLanguageHint(getBatchTitle(input));
};

const formatBatchInput = (input: BatchTitleInput, index: number): string => {
  const title = getBatchTitle(input) || "未知标题";
  const lang = getBatchLanguageHint(input);
  return `${index + 1}. [language_hint=${lang}] ${title}`;
};

let modelTagCache: { models: string[]; updatedAt: number } | null = null;

const uniq = <T>(items: T[]): T[] => Array.from(new Set(items));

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
  if (hint === "zh") return "输出字段中的自然语言内容默认使用中文。";
  if (hint === "ja") return "出力フィールドの自然言語部分は原則として日本語で記述してください。";
  if (hint === "en") return "Write natural-language output fields in English by default.";
  return "默认跟随输入内容的主语言；多语言输入允许混合输出，不强制翻译。";
};

const getBatchLanguageInstruction = (inputs: BatchTitleInput[]): string => {
  const hints = uniq(inputs.map((input) => getBatchLanguageHint(input)));
  if (hints.length === 1) return getLanguageInstruction(hints[0]);
  return "每条记录的自然语言字段必须跟随该条标题对应的 language_hint；不要整批统一成一种语言，不要翻译成界面语言。";
};

const scoreLanguageMatch = (text: string, expected: LanguageHint): number => {
  if (expected === "mixed") return 1;
  const actual = detectLanguageHint(text);
  if (actual === expected) return 2;
  if (actual === "mixed") return 1;
  return 0;
};

const resolveCandidateModel = (preferred: string, installed: string[]): string | null => {
  if (installed.includes(preferred)) return preferred;
  const base = preferred.split(":")[0];
  const latest = `${base}:latest`;
  if (installed.includes(latest)) return latest;
  const byBase = installed.find((m) => m.split(":")[0] === base);
  return byBase || null;
};

const listInstalledModels = async (signal?: AbortSignal): Promise<string[]> => {
  const now = Date.now();
  if (modelTagCache && now - modelTagCache.updatedAt < 30_000) {
    return modelTagCache.models;
  }
  for (const url of TAGS_URLS) {
    try {
      const resp = await fetch(url, { signal });
      if (!resp.ok) continue;
      const data = await resp.json().catch(() => null);
      const models = Array.isArray(data?.models)
        ? data.models
            .map((m: any) => (typeof m?.name === "string" ? m.name.trim() : ""))
            .filter(Boolean)
        : [];
      modelTagCache = { models, updatedAt: now };
      return models;
    } catch {
      // try next url
    }
  }
  return [];
};

const normalizeUrl = (url: string): string => {
  if (!url || url === "#" || url === "") return "#";
  const cleanUrl = url.trim();
  if (cleanUrl.startsWith("BV") || cleanUrl.startsWith("bv")) return `https://www.bilibili.com/video/${cleanUrl}`;
  if (!/^https?:\/\//i.test(cleanUrl)) return `https://${cleanUrl}`;
  return cleanUrl;
};

const isLikelyUrlInput = (input: string): boolean =>
  /^https?:\/\//i.test(input.trim()) || /^(BV|bv)[A-Za-z0-9]+$/.test(input.trim());

const detectSourcePlatform = (urlOrInput: string, platformHint?: Platform): SourcePlatform => {
  const raw = String(urlOrInput || "").toLowerCase();
  if (raw.includes("youtube.com") || raw.includes("youtu.be") || platformHint === "youtube") return "YouTube";
  if (raw.includes("bilibili.com") || /^bv[0-9a-z]+$/i.test(urlOrInput.trim()) || platformHint === "bilibili") return "B站";
  if (raw.includes("xiaohongshu.com") || raw.includes("xhslink.com") || platformHint === "xiaohongshu") return "小红书";
  return "其他";
};

const hasAny = (text: string, keywords: string[]): boolean =>
  keywords.some((k) => text.includes(k));

const contentTypeRuleBoost = (baseTypes: string[], sourceText: string): string[] => {
  const text = (sourceText || "").toLowerCase();
  const set = new Set(baseTypes);

  if (hasAny(text, ["教程", "课程", "系统讲解", "代码实操", "tutorial", "course", "lesson", "code"])) set.add("深度/学习");
  if (hasAny(text, ["跟练", "训练", "康复", "运动", "workout", "rehab", "drill", "practice", "shadowing"])) set.add("跟练/训练");
  if (hasAny(text, ["书单", "影单", "watch later", "read later", "listen later", "playlist", "稍后看", "稍后读", "稍后听"])) set.add("书单/影单");
  if (hasAny(text, ["搞笑", "娱乐", "funny", "comedy", "meme"])) set.add("搞笑/娱乐");
  if (set.size > 1 && set.has("新领域/探索")) set.delete("新领域/探索");
  return Array.from(set).slice(0, 4);
};

const contentTypeByText = (text: string): string[] => {
  const s = (text || "").toLowerCase();
  if (/(搞笑|娱乐|爆笑|整活|funny|comedy|meme)/.test(s)) return ["搞笑/娱乐"];
  if (/(激励|励志|触动|motivat|inspire)/.test(s)) return ["触动/激励"];
  if (/(训练|跟练|练习|drill|workout|shadowing|口语)/.test(s)) return ["跟练/训练"];
  if (/(深度|学习|教程|课程|解析|study|learn|course|analysis)/.test(s)) return ["深度/学习"];
  if (/(书单|影单|list|reading|movie)/.test(s)) return ["书单/影单"];
  if (/(背景音|白噪音|音乐|bgm|music|lofi)/.test(s)) return ["背景音/音乐"];
  if (/(影子练习|shadowing|跟读)/.test(s)) return ["影子练习素材"];
  return ["新领域/探索"];
};

const toConfidence = (v: any, fallback = 0.5): number => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
};

const hasActionSignal = (recommendedAction?: string, actionItems?: string[], sourceText?: string): boolean => {
  const text = `${recommendedAction || ""} ${(actionItems || []).join(" ")}`.toLowerCase();
  return /(执行|安排|计划|练习|打卡|复盘|整理|输出|跟练|加入|完成|学习|行动|execute|practice|plan|schedule|drill)/.test(text);
};

const hasExplicitInspireSignal = (text?: string): boolean =>
  /(激励|触动|励志|启发|灵感|动力|鼓励|inspire|motivat|mindset|insight)/.test((text || "").toLowerCase());

const decidePrimaryPathBySignals = (input: {
  contentType: string[];
  noveltyLevel?: number;
  confidence?: number;
  recommendedAction?: string;
  actionItems?: string[];
  sourceText?: string;
}): PrimaryPath => {
  const types = new Set(input.contentType || []);
  const novelty = toIntRange(input.noveltyLevel, 1, 5, 3);
  const confidence = toConfidence(input.confidence, 0.5);
  const hasAction = hasActionSignal(input.recommendedAction, input.actionItems, input.sourceText);
  const text = (input.sourceText || "").toLowerCase();
  const actionText = `${input.recommendedAction || ""} ${(input.actionItems || []).join(" ")}`.toLowerCase();
  const hasExplicitInspire = hasExplicitInspireSignal(`${text} ${actionText}`);
  const hasTimeAnchor = /(今天|本周|明天|24小时|48小时|today|this week|tomorrow|within 24 hours|within 48 hours)/.test(actionText);
  const isActionableInspire = hasExplicitInspire && hasAction && (hasTimeAnchor || (input.actionItems || []).length > 0);

  if (types.has("跟练/训练") || types.has("影子练习素材")) return "Train";
  if (types.has("书单/影单") || types.has("背景音/音乐")) return "Library";
  if (types.has("搞笑/娱乐")) return "Snack";
  if (types.has("触动/激励")) return "Inspire";
  if (types.has("深度/学习")) return "Study";

  if (types.has("新领域/探索")) {
    const explicitExplore = /(新领域|探索|初识|入门|first touch|explore)/.test(text);
    if (confidence < 0.45) return "Pending";
    if (explicitExplore && novelty >= 4) return isActionableInspire ? "Inspire" : "Explore";
    if (isActionableInspire && novelty >= 4 && confidence >= 0.6) return "Inspire";
    return "Pending";
  }

  if (isActionableInspire && confidence >= 0.6) return "Inspire";
  return "Pending";
};

const toIntRange = (v: any, min: number, max: number, fallback: number) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
};

const toStringList = (arr: any, max = 5): string[] => {
  if (!Array.isArray(arr)) return [];
  return arr.filter((x) => typeof x === "string").map((x) => x.trim()).filter(Boolean).slice(0, max);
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
    return fallback;
  }
};

const toUsage = (data: any): ModelUsage | undefined => {
  const promptTokens = Number(data?.prompt_eval_count ?? 0);
  const completionTokens = Number(data?.eval_count ?? 0);
  if (!Number.isFinite(promptTokens) || !Number.isFinite(completionTokens)) return undefined;
  return {
    promptTokens: Math.max(0, Math.floor(promptTokens)),
    completionTokens: Math.max(0, Math.floor(completionTokens)),
    totalTokens: Math.max(0, Math.floor(promptTokens + completionTokens)),
  };
};

const readOllamaModelFromEnv = (): string | undefined => {
  const m = (import.meta.env.VITE_OLLAMA_MODEL || "").trim();
  return m || undefined;
};

const selectAnalysisModels = async (
  signal?: AbortSignal,
  strategy: LocalAnalysisModelStrategy = "best"
): Promise<string[]> => {
  const installed = await listInstalledModels(signal);
  const preferred = uniq(
    MODEL_CANDIDATES.map((candidate) => resolveCandidateModel(candidate, installed)).filter(
      (m): m is string => Boolean(m)
    )
  );
  if (preferred.length > 0) return strategy === "primary" ? [preferred[0]] : preferred;

  const fromEnv = readOllamaModelFromEnv();
  if (fromEnv) return [fromEnv];
  if (installed.length > 0) return [installed[0]];
  return [MODEL_DEFAULT];
};

const callChatWithModel = async (
  model: string,
  messages: ChatMessage[],
  signal?: AbortSignal,
  options?: { profile?: LocalAnalysisProfile }
): Promise<ChatResult> => {
  const profile = options?.profile || "balanced";
  const numCtx = profile === "fast" ? 3072 : 4096;
  const temperature = profile === "fast" ? 0.15 : 0.2;
  let resp: Response | null = null;
  let rawText = "";
  for (const url of API_URLS) {
    try {
      const current = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          model,
          messages,
          stream: false,
          options: { temperature, num_ctx: numCtx },
        }),
      });
      const text = await current.text();
      resp = current;
      rawText = text;
      if (current.ok) break;
    } catch {
      // try next url
    }
  }
  if (!resp) {
    throw new Error("本地模型请求失败。请确认 Ollama 已启动（默认 http://127.0.0.1:11434）且模型已拉取。");
  }
  let data: any = null;
  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch {
    data = null;
  }

  if (!resp.ok) {
    const message = data?.error || rawText || "本地模型请求失败。";
    throw new Error(
      `本地模型请求失败：${message}。请确认 Ollama 已启动（默认 http://127.0.0.1:11434）且模型已拉取。`
    );
  }
  const content = data?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("本地模型未返回可解析内容。");
  }
  return {
    content,
    model: typeof data?.model === "string" ? data.model : model,
    usage: toUsage(data),
  };
};

const getFallbackCopy = (lang: LanguageHint, primaryPath: PrimaryPath) => {
  if (lang === "ja") {
    return {
      summary: `ローカルモデルで基本分類を実行しました。推奨パス: ${primaryPath}。`,
      aiAnalysis: `Primary Path: ${primaryPath}`,
      keyTakeaway: "まず目的を明確にし、次に実行できるアクションを1つ設定する。",
      action: "この内容に30分の実行時間を割り当てる。",
      actionItem: "要点を3つ抽出し、1つ実行する。",
      batchAction: "実行可能な次の一歩を1つ決める。",
    };
  }
  if (lang === "en") {
    return {
      summary: `Local fallback classification completed. Suggested path: ${primaryPath}.`,
      aiAnalysis: `Primary Path: ${primaryPath}`,
      keyTakeaway: "Clarify the goal first, then schedule one executable action.",
      action: "Schedule a 30-minute execution slot for this content.",
      actionItem: "Extract 3 key points and execute 1 of them.",
      batchAction: "Define one executable next step.",
    };
  }
  return {
    summary: `已使用本地模型完成基础分类，建议走 ${primaryPath} 路径。`,
    aiAnalysis: `Primary Path: ${primaryPath}`,
    keyTakeaway: "先明确该内容的目标，再安排一个可执行动作。",
    action: "给该内容安排一个 30 分钟执行时段。",
    actionItem: "提炼 3 条要点并执行 1 条。",
    batchAction: "安排一次可执行动作。",
  };
};

const toFallbackResult = (input: string, platformHint?: Platform, langHint?: LanguageHint): AnalysisResult => {
  const isUrl = isLikelyUrlInput(input);
  const url = normalizeUrl(input);
  const sourcePlatform = detectSourcePlatform(isUrl ? url : input, platformHint);
  const contentType = contentTypeByText(input);
  const outputLang = langHint || detectLanguageHint(input);
  const primaryPath = decidePrimaryPathBySignals({
    contentType,
    noveltyLevel: 3,
    confidence: 0.35,
    sourceText: input,
  });
  const copy = getFallbackCopy(outputLang, primaryPath);
  const tags = Array.from(new Set([contentType[0], primaryPath, sourcePlatform])).filter(Boolean).slice(0, 5);
  return {
    title: isUrl ? input : input.slice(0, 60),
    url,
    mainCategory: contentType[0],
    subCategory: primaryPath,
    tags,
    summary: copy.summary,
    aiAnalysis: copy.aiAnalysis,
    sourcePlatform,
    sourceUrl: isUrl ? url : undefined,
    insightSummary: copy.summary,
    keyContentOverview: copy.summary,
    keyTakeaways: [copy.keyTakeaway],
    topics: [contentType[0]],
    skills: [],
    noveltyLevel: 3,
    valueScore: 3,
    contentType,
    primaryPath,
    recommendedAction: copy.action,
    actionItems: [copy.actionItem],
    effortLevel: "med",
  };
};

const toBatchFallbackItem = (title: string, platformHint?: Platform, langHint?: LanguageHint): BatchClassifiedItem => {
  const result = toFallbackResult(title, platformHint, langHint);
  const copy = getFallbackCopy(langHint || detectLanguageHint(title), result.primaryPath || "Pending");
  return {
    mainCategory: result.mainCategory,
    subCategory: result.subCategory,
    tags: result.tags,
    contentType: result.contentType || ["新领域/探索"],
    primaryPath: result.primaryPath || "Pending",
    insightSummary: result.insightSummary || result.summary,
    keyTakeaways: result.keyTakeaways || [copy.keyTakeaway],
    topics: result.topics || [],
    skills: result.skills || [],
    valueScore: (result.valueScore || 3) as 1 | 2 | 3 | 4 | 5,
    noveltyLevel: (result.noveltyLevel || 3) as 1 | 2 | 3 | 4 | 5,
    recommendedAction: result.recommendedAction || copy.batchAction,
    actionItems: result.actionItems || [copy.actionItem],
    expectedOutput: result.expectedOutput,
    effortLevel: result.effortLevel || "med",
  };
};

export const isLocalFallbackLikeText = (text: string): boolean =>
  /(已使用本地模型完成基础分类|Local fallback classification completed|ローカルモデルで基本分類を実行しました|Primary Path:\s*|建议走\s+\w+\s*路径|Suggested path:|推奨パス:|安排一次可执行动作|Schedule a 30-minute execution slot|この内容に30分の実行時間を割り当てる|先明确《?.{0,120}》?的目标与应用场景|clarify\s+the\s+goal\s+and\s+(application|use)\s+scenario|目的と活用シーンを先に明確にする)/i.test(
    text || ""
  );

const isLocalFallbackLikeResult = (result: Pick<AnalysisResult, "summary" | "aiAnalysis" | "recommendedAction" | "actionItems">): boolean => {
  const combined = [
    result.summary || "",
    result.aiAnalysis || "",
    result.recommendedAction || "",
    ...(result.actionItems || []),
  ].join(" ");
  return isLocalFallbackLikeText(combined);
};

const isLocalFallbackLikeBatchItem = (
  item: Pick<BatchClassifiedItem, "insightSummary" | "recommendedAction" | "actionItems" | "keyTakeaways">
): boolean => {
  const combined = [
    item.insightSummary || "",
    item.recommendedAction || "",
    ...(item.actionItems || []),
    ...(item.keyTakeaways || []),
  ].join(" ");
  return isLocalFallbackLikeText(combined);
};

const buildBookmarkResultFromParsed = (
  input: string,
  parsed: any,
  fallback: AnalysisResult,
  profile: LocalAnalysisProfile
): AnalysisResult => {
  const combinedText = `${input} ${parsed?.summary || ""} ${parsed?.recommendedAction || ""}`;
  const baseTypes =
    toStringList(parsed?.contentType, 4).length > 0
      ? toStringList(parsed?.contentType, 4)
      : fallback.contentType || ["新领域/探索"];
  const contentType = contentTypeRuleBoost(baseTypes, combinedText);
  const confidence = toConfidence(parsed?.confidence, profile === "fast" ? 0.45 : 0.55);
  const primaryPath = decidePrimaryPathBySignals({
    contentType,
    noveltyLevel: toIntRange(parsed?.noveltyLevel, 1, 5, 3),
    confidence,
    recommendedAction: typeof parsed?.recommendedAction === "string" ? parsed.recommendedAction : "",
    actionItems: toStringList(parsed?.actionItems, 5),
    sourceText: combinedText,
  });
  return {
    ...fallback,
    title: typeof parsed?.title === "string" && parsed.title.trim() ? parsed.title : fallback.title,
    mainCategory:
      typeof parsed?.mainCategory === "string" && parsed.mainCategory.trim()
        ? parsed.mainCategory
        : fallback.mainCategory,
    tags: toStringList(parsed?.tags, 5).length > 0 ? toStringList(parsed?.tags, 5) : fallback.tags,
    summary: typeof parsed?.summary === "string" && parsed.summary.trim() ? parsed.summary : fallback.summary,
    aiAnalysis:
      typeof parsed?.aiAnalysis === "string" && parsed.aiAnalysis.trim() ? parsed.aiAnalysis : fallback.aiAnalysis,
    topics: toStringList(parsed?.topics, 8),
    skills: toStringList(parsed?.skills, 8),
    noveltyLevel: toIntRange(parsed?.noveltyLevel, 1, 5, 3) as 1 | 2 | 3 | 4 | 5,
    valueScore: toIntRange(parsed?.valueScore, 1, 5, 3) as 1 | 2 | 3 | 4 | 5,
    contentType,
    primaryPath,
    recommendedAction:
      typeof parsed?.recommendedAction === "string" && parsed.recommendedAction.trim()
        ? parsed.recommendedAction
        : fallback.recommendedAction,
    actionItems:
      toStringList(parsed?.actionItems, 5).length > 0 ? toStringList(parsed?.actionItems, 5) : fallback.actionItems,
    effortLevel:
      parsed?.effortLevel === "low" || parsed?.effortLevel === "med" || parsed?.effortLevel === "high"
        ? parsed.effortLevel
        : "med",
    subCategory: primaryPath,
    sourcePlatform: fallback.sourcePlatform,
    sourceUrl: fallback.sourceUrl,
    url: fallback.url,
    insightSummary: typeof parsed?.summary === "string" && parsed.summary.trim() ? parsed.summary : fallback.summary,
    keyContentOverview:
      typeof parsed?.summary === "string" && parsed.summary.trim() ? parsed.summary : fallback.summary,
  };
};

const scoreBookmarkCandidate = (result: AnalysisResult, parsed: any, langHint: LanguageHint): number => {
  const tags = (result.tags || []).length;
  const actionItems = (result.actionItems || []).length;
  const topicsSkills = (result.topics || []).length + (result.skills || []).length;
  const summaryLen = String(result.summary || "").trim().length;
  const actionLen = String(result.recommendedAction || "").trim().length;
  const parseSignals = [
    parsed?.title,
    parsed?.mainCategory,
    parsed?.summary,
    parsed?.recommendedAction,
    parsed?.tags,
    parsed?.contentType,
    parsed?.primaryPath,
  ].filter((x) => (Array.isArray(x) ? x.length > 0 : Boolean(String(x || "").trim()))).length;

  let score = 0;
  if (summaryLen >= 28) score += 2;
  else if (summaryLen >= 12) score += 1;
  if (actionLen >= 12) score += 2;
  else if (actionLen >= 6) score += 1;
  if (tags >= 3) score += 2;
  else if (tags > 0) score += 1;
  if (actionItems > 0) score += 1;
  if (topicsSkills > 0) score += 1;
  if (result.primaryPath && result.primaryPath !== "Pending") score += 1;
  score += Math.min(2, parseSignals * 0.3);
  score += scoreLanguageMatch(`${result.title || ""} ${result.summary || ""} ${result.recommendedAction || ""}`, langHint);
  if (isLocalFallbackLikeResult(result)) score -= 6;
  return score;
};

const mergeBookmarkResults = (left: AnalysisResult, right: AnalysisResult): AnalysisResult => {
  const mergedPrimaryPath =
    left.primaryPath === right.primaryPath
      ? left.primaryPath
      : left.primaryPath === "Pending"
      ? right.primaryPath
      : left.primaryPath;
  const mergedSummary =
    String(right.summary || "").length > String(left.summary || "").length ? right.summary : left.summary;
  const mergedAction =
    String(right.recommendedAction || "").length > String(left.recommendedAction || "").length
      ? right.recommendedAction
      : left.recommendedAction;
  return {
    ...left,
    title: String(left.title || "").length >= String(right.title || "").length ? left.title : right.title,
    mainCategory: left.mainCategory || right.mainCategory,
    subCategory: mergedPrimaryPath || left.subCategory || right.subCategory,
    tags: uniq([...(left.tags || []), ...(right.tags || [])]).slice(0, 5),
    summary: mergedSummary || left.summary || right.summary,
    aiAnalysis:
      String(right.aiAnalysis || "").length > String(left.aiAnalysis || "").length ? right.aiAnalysis : left.aiAnalysis,
    topics: uniq([...(left.topics || []), ...(right.topics || [])]).slice(0, 8),
    skills: uniq([...(left.skills || []), ...(right.skills || [])]).slice(0, 8),
    noveltyLevel: toIntRange(((left.noveltyLevel || 3) + (right.noveltyLevel || 3)) / 2, 1, 5, left.noveltyLevel || 3) as
      | 1
      | 2
      | 3
      | 4
      | 5,
    valueScore: toIntRange(((left.valueScore || 3) + (right.valueScore || 3)) / 2, 1, 5, left.valueScore || 3) as
      | 1
      | 2
      | 3
      | 4
      | 5,
    contentType: uniq([...(left.contentType || []), ...(right.contentType || [])]).slice(0, 4),
    primaryPath: mergedPrimaryPath,
    recommendedAction: mergedAction || left.recommendedAction || right.recommendedAction,
    actionItems: uniq([...(left.actionItems || []), ...(right.actionItems || [])]).slice(0, 5),
    insightSummary: mergedSummary || left.insightSummary || right.insightSummary,
    keyContentOverview: mergedSummary || left.keyContentOverview || right.keyContentOverview,
  };
};

const scoreBatchItemRichness = (item: BatchClassifiedItem): number => {
  if (isLocalFallbackLikeBatchItem(item)) return -3;
  let score = 0;
  if ((item.tags || []).length >= 3) score += 2;
  else if ((item.tags || []).length > 0) score += 1;
  if ((item.keyTakeaways || []).length > 0) score += 1;
  if ((item.topics || []).length + (item.skills || []).length > 0) score += 1;
  if (String(item.recommendedAction || "").trim().length >= 10) score += 2;
  else if (String(item.recommendedAction || "").trim().length >= 5) score += 1;
  if (item.primaryPath && item.primaryPath !== "Pending") score += 1;
  return score;
};

const mergeBatchItem = (left: BatchClassifiedItem, right: BatchClassifiedItem): BatchClassifiedItem => {
  const leftScore = scoreBatchItemRichness(left);
  const rightScore = scoreBatchItemRichness(right);
  const primaryPath =
    left.primaryPath === right.primaryPath
      ? left.primaryPath
      : left.primaryPath === "Pending"
      ? right.primaryPath
      : left.primaryPath;
  const better = rightScore > leftScore ? right : left;
  const other = better === left ? right : left;
  return {
    ...better,
    primaryPath,
    subCategory: primaryPath,
    tags: uniq([...(left.tags || []), ...(right.tags || [])]).slice(0, 5),
    keyTakeaways: uniq([...(left.keyTakeaways || []), ...(right.keyTakeaways || [])]).slice(0, 5),
    topics: uniq([...(left.topics || []), ...(right.topics || [])]).slice(0, 6),
    skills: uniq([...(left.skills || []), ...(right.skills || [])]).slice(0, 6),
    actionItems: uniq([...(left.actionItems || []), ...(right.actionItems || [])]).slice(0, 5),
    insightSummary:
      String(other.insightSummary || "").length > String(better.insightSummary || "").length
        ? other.insightSummary
        : better.insightSummary,
    recommendedAction:
      String(other.recommendedAction || "").length > String(better.recommendedAction || "").length
        ? other.recommendedAction
        : better.recommendedAction,
  };
};

export const analyzeBookmark = async (
  input: string,
  signal?: AbortSignal,
  options?: LocalAnalysisOptions
): Promise<BookmarkAnalysisResponse> => {
  const profile = options?.profile || "balanced";
  const modelStrategy = options?.modelStrategy || "best";
  const langHint = detectLanguageHint(input);
  const languageInstruction = getLanguageInstruction(langHint);
  const fallback = toFallbackResult(input, undefined, langHint);
  const isUrl = isLikelyUrlInput(input);
  const normalizedUrl = normalizeUrl(input);
  const sourcePlatform = detectSourcePlatform(isUrl ? normalizedUrl : input);

  const prompt = profile === "fast" ? `
你是内容分流助手。请输出 JSON 对象，字段：
title, mainCategory, subCategory, tags, summary, aiAnalysis,
topics, skills, noveltyLevel, valueScore, contentType, primaryPath,
recommendedAction, actionItems, effortLevel, confidence

约束：
1) 强制规则：教程/课程/系统讲解/代码实操=>深度/学习；跟练/运动/康复跟练=>跟练/训练；watch/read/listen later 或 书单影单=>书单/影单；纯娱乐且低复用/无行动价值=>搞笑/娱乐
2) primaryPath 取值：Snack, Inspire, Explore, Train, Study, Library, Pending
3) Explore 仅用于首次接触新领域；若有行动项优先 Inspire
4) valueScore/noveltyLevel 为 1-5 整数，confidence 为 0-1；低置信度优先 Pending
5) ${languageInstruction}
6) 仅输出 JSON

输入内容：${input}
平台提示：${sourcePlatform}
` : `
你是内容资产分流助手。输出必须是 JSON 对象，字段：
title, mainCategory, subCategory, tags, summary, aiAnalysis,
topics, skills, noveltyLevel, valueScore, contentType, primaryPath,
recommendedAction, actionItems, effortLevel

规则：
1) contentType 使用中文：搞笑/娱乐, 触动/激励, 新领域/探索, 跟练/训练, 深度/学习, 书单/影单, 背景音/音乐, 影子练习素材
2) primaryPath 使用：Snack, Inspire, Explore, Train, Study, Library, Pending
3) 强制规则：教程/课程/系统讲解/代码实操=>Study；跟练/运动/康复跟练=>Train；watch/read/listen later 或 书单影单=>Library；纯娱乐且低复用/无行动价值=>Snack
4) Explore 仅用于首次接触新领域；若有行动项优先 Inspire；低置信度优先 Pending
5) valueScore 与 noveltyLevel 必须是 1-5 整数
6) tags 返回 3-5 个
7) ${languageInstruction}
8) 仅输出 JSON

输入内容：${input}
平台提示：${sourcePlatform}
  `;

  try {
    const models = await selectAnalysisModels(signal, modelStrategy);
    const runs: Array<{ model: string; usage?: ModelUsage; score: number; result: AnalysisResult }> = [];
    let totalUsage: ModelUsage | undefined;
    for (const model of models) {
      try {
        options?.onProgress?.({ phase: "single", stage: "model", model, chunkIndex: 1, chunkCount: 1, itemCount: 1 });
        const { content, usage } = await callChatWithModel(model, [{ role: "user", content: prompt }], signal, {
          profile,
        });
        totalUsage = mergeUsage(totalUsage, usage);
        const parsed = safeJsonParse(extractJSON(content) || "{}", {});
        const result = buildBookmarkResultFromParsed(input, parsed, fallback, profile);
        runs.push({ model, usage, score: scoreBookmarkCandidate(result, parsed, langHint), result });
      } catch {
        // try next model
      }
    }
    if (runs.length === 0) {
      throw new Error("no local model output");
    }
    runs.sort((a, b) => b.score - a.score);
    let bestResult = runs[0].result;
    let bestModel = runs[0].model;
    if (runs.length >= 2 && runs[0].score - runs[1].score <= 1.0) {
      bestResult = mergeBookmarkResults(runs[0].result, runs[1].result);
      bestModel = `ensemble:${runs[0].model}+${runs[1].model}`;
    }
    return { result: bestResult, usage: totalUsage, model: bestModel };
  } catch {
    return { result: fallback, usage: undefined, model: "ollama-fallback" };
  }
};

const analyzeBatchChunk = async (
  inputs: BatchTitleInput[],
  signal?: AbortSignal,
  platformHint?: Platform,
  options?: LocalAnalysisOptions,
  chunkMeta?: { chunkIndex: number; chunkCount: number }
): Promise<{ items: BatchClassifiedItem[]; usage?: ModelUsage; model: string }> => {
  const profile = options?.profile || "balanced";
  const modelStrategy = options?.modelStrategy || "best";
  const languageInstruction = getBatchLanguageInstruction(inputs);
  const numbered = inputs.map((input, idx) => formatBatchInput(input, idx)).join("\n\n");
  const sourcePlatform = detectSourcePlatform(getBatchTitle(inputs[0] || ""), platformHint);
  const prompt = profile === "fast" ? `
请对每条标题输出 JSON 数组，字段：
index, tags, contentType, primaryPath, insightSummary, topics, skills, valueScore, noveltyLevel, recommendedAction, actionItems, effortLevel, confidence

规则：
1) index 与输入序号一致
2) 若标题包含 教程/课程/系统讲解/代码实操 -> 深度/学习；跟练/运动/康复跟练 -> 跟练/训练；watch/read/listen later 或 书单影单 -> 书单/影单；纯娱乐且低复用/无行动价值 -> 搞笑/娱乐
3) primaryPath 取值：Snack, Inspire, Explore, Train, Study, Library, Pending
4) Explore 仅用于首次接触新领域；若有行动项优先 Inspire；低置信度优先 Pending
5) ${languageInstruction}
6) 仅输出 JSON

平台提示：${sourcePlatform}
输入：
${numbered}
` : `
请对每条标题输出 JSON 数组，字段：
index, mainCategory, subCategory, tags, contentType, primaryPath, insightSummary, keyTakeaways, topics, skills, valueScore, noveltyLevel, recommendedAction, actionItems, effortLevel

规则：
1) index 与输入序号一致
2) valueScore 与 noveltyLevel 为 1-5 整数
3) effortLevel 只能 low/med/high
4) Explore 仅用于首次接触新领域；若有行动项优先 Inspire；低置信度优先 Pending
5) ${languageInstruction}
6) 仅输出 JSON

平台提示：${sourcePlatform}
输入：
${numbered}
`;
  const models = await selectAnalysisModels(signal, modelStrategy);
  const candidates: Array<{ model: string; items: BatchClassifiedItem[]; score: number; coverage: number }> = [];
  let totalUsage: ModelUsage | undefined;

  for (const model of models) {
    try {
      options?.onProgress?.({
        phase: "batch",
        stage: "model",
        model,
        chunkIndex: chunkMeta?.chunkIndex,
        chunkCount: chunkMeta?.chunkCount,
        itemCount: inputs.length,
      });
      const { content, usage } = await callChatWithModel(model, [{ role: "user", content: prompt }], signal, {
        profile,
      });
      totalUsage = mergeUsage(totalUsage, usage);
      const parsed = safeJsonParse(extractJSON(content) || "[]", []);
      const result = inputs.map((input) =>
        toBatchFallbackItem(getBatchTitle(input), platformHint, getBatchLanguageHint(input))
      );

      let assignedCount = 0;
      if (Array.isArray(parsed)) {
        const occupied = new Set<number>();
        let cursor = 0;
        for (const row of parsed) {
          let idx = Number(row?.index);
          if (Number.isInteger(idx) && idx >= 1 && idx <= inputs.length && occupied.has(idx - 1)) {
            idx = NaN;
          }
          if (!Number.isInteger(idx) || idx < 1 || idx > inputs.length) {
            while (cursor < inputs.length && occupied.has(cursor)) cursor += 1;
            idx = cursor < inputs.length ? cursor + 1 : NaN;
          }
          if (!Number.isInteger(idx) || idx < 1 || idx > inputs.length) continue;
          const fallback = toBatchFallbackItem(
            getBatchTitle(inputs[idx - 1]),
            platformHint,
            getBatchLanguageHint(inputs[idx - 1])
          );
          const sourceText = `${getBatchTitle(inputs[idx - 1])} ${row?.insightSummary || ""} ${row?.recommendedAction || ""}`;
          const boostedTypes = contentTypeRuleBoost(
            toStringList(row?.contentType, 4).length > 0 ? toStringList(row?.contentType, 4) : fallback.contentType,
            sourceText
          );
          const confidence = toConfidence(row?.confidence, profile === "fast" ? 0.4 : 0.5);
          const rulePath = decidePrimaryPathBySignals({
            contentType: boostedTypes,
            noveltyLevel: toIntRange(row?.noveltyLevel, 1, 5, fallback.noveltyLevel),
            confidence,
            recommendedAction: typeof row?.recommendedAction === "string" ? row.recommendedAction : "",
            actionItems: toStringList(row?.actionItems, 5),
            sourceText,
          });
          result[idx - 1] = {
            ...fallback,
            mainCategory:
              typeof row?.mainCategory === "string" && row.mainCategory.trim() ? row.mainCategory : fallback.mainCategory,
            subCategory:
              typeof row?.subCategory === "string" && row.subCategory.trim() ? row.subCategory : fallback.subCategory,
            tags: toStringList(row?.tags, 5).length > 0 ? toStringList(row?.tags, 5) : fallback.tags,
            contentType: boostedTypes,
            primaryPath: rulePath,
            insightSummary:
              typeof row?.insightSummary === "string" && row.insightSummary.trim()
                ? row.insightSummary
                : fallback.insightSummary,
            keyTakeaways:
              toStringList(row?.keyTakeaways, 5).length > 0 ? toStringList(row?.keyTakeaways, 5) : fallback.keyTakeaways,
            topics: toStringList(row?.topics, 6),
            skills: toStringList(row?.skills, 6),
            valueScore: toIntRange(row?.valueScore, 1, 5, fallback.valueScore) as 1 | 2 | 3 | 4 | 5,
            noveltyLevel: toIntRange(row?.noveltyLevel, 1, 5, fallback.noveltyLevel) as 1 | 2 | 3 | 4 | 5,
            recommendedAction:
              typeof row?.recommendedAction === "string" && row.recommendedAction.trim()
                ? row.recommendedAction
                : fallback.recommendedAction,
            actionItems:
              toStringList(row?.actionItems, 5).length > 0 ? toStringList(row?.actionItems, 5) : fallback.actionItems,
            effortLevel: row?.effortLevel === "low" || row?.effortLevel === "med" || row?.effortLevel === "high"
              ? row.effortLevel
              : fallback.effortLevel,
          };
          occupied.add(idx - 1);
          assignedCount += 1;
        }
      }

      const coverage = inputs.length > 0 ? assignedCount / inputs.length : 1;
      if (inputs.length >= 6 && coverage < 0.6) {
        continue;
      }
      if (result.length >= 12) {
        const exploreRatio = result.filter((x) => x.primaryPath === "Explore").length / result.length;
        if (exploreRatio > 0.5) {
          for (const item of result) {
            if (item.primaryPath !== "Explore") continue;
            const sourceText = `${item.insightSummary || ""} ${item.recommendedAction || ""} ${item.tags.join(" ")} ${item.contentType.join(" ")}`;
            const hasAction = hasActionSignal(item.recommendedAction, item.actionItems, sourceText);
            if (item.noveltyLevel <= 3) {
              item.primaryPath = hasAction ? "Inspire" : "Pending";
              item.subCategory = item.primaryPath;
            }
          }
        }
      }

      const nonPendingRatio =
        result.length > 0 ? result.filter((x) => x.primaryPath && x.primaryPath !== "Pending").length / result.length : 0;
      const avgRichness =
        result.length > 0 ? result.reduce((acc, item) => acc + scoreBatchItemRichness(item), 0) / result.length : 0;
      const languageScore =
        result.length > 0
          ? result.reduce((acc, item, idx) => {
              const expected = getBatchLanguageHint(inputs[idx]);
              return acc + scoreLanguageMatch(`${item.insightSummary || ""} ${item.recommendedAction || ""}`, expected);
            }, 0) / result.length
          : 1;
      const score = coverage * 10 + nonPendingRatio * 2 + avgRichness * 0.35 + languageScore;
      candidates.push({ model, items: result, score, coverage });
    } catch {
      // try next model
    }
  }

  if (candidates.length === 0) {
    throw new Error("批量结果覆盖率过低，触发自动拆分重试。");
  }

  candidates.sort((a, b) => b.score - a.score);
  let pickedItems = candidates[0].items;
  let pickedModel = candidates[0].model;
  if (candidates.length >= 2 && candidates[0].score - candidates[1].score <= 1.0) {
    pickedItems = pickedItems.map((item, idx) => mergeBatchItem(item, candidates[1].items[idx] || item));
    pickedModel = `ensemble:${candidates[0].model}+${candidates[1].model}`;
  }

  return { items: pickedItems, usage: totalUsage, model: pickedModel };
};

const analyzeBatchChunkWithFallback = async (
  inputs: BatchTitleInput[],
  signal?: AbortSignal,
  platformHint?: Platform,
  options?: LocalAnalysisOptions,
  chunkMeta?: { chunkIndex: number; chunkCount: number }
): Promise<{ items: BatchClassifiedItem[]; usage?: ModelUsage; model: string; chunkCount: number }> => {
  if (inputs.length <= 0) {
    return { items: [], usage: undefined, model: "ollama", chunkCount: 0 };
  }
  try {
    const response = await analyzeBatchChunk(inputs, signal, platformHint, options, chunkMeta);
    return { items: response.items, usage: response.usage, model: response.model, chunkCount: 1 };
  } catch {
    if (inputs.length <= 4) {
      return {
        items: inputs.map((input) =>
          toBatchFallbackItem(getBatchTitle(input), platformHint, getBatchLanguageHint(input))
        ),
        usage: undefined,
        model: "ollama-fallback",
        chunkCount: 1,
      };
    }
    const mid = Math.ceil(inputs.length / 2);
    const left = await analyzeBatchChunkWithFallback(inputs.slice(0, mid), signal, platformHint, options, chunkMeta);
    const right = await analyzeBatchChunkWithFallback(inputs.slice(mid), signal, platformHint, options, chunkMeta);
    return {
      items: [...left.items, ...right.items],
      usage: mergeUsage(left.usage, right.usage),
      model: left.model !== "ollama-fallback" ? left.model : right.model,
      chunkCount: left.chunkCount + right.chunkCount,
    };
  }
};

export const analyzeBatchTitles = async (
  inputs: BatchTitleInput[],
  signal?: AbortSignal,
  platformHint?: Platform,
  options?: LocalAnalysisOptions
): Promise<BatchTitlesAnalysisResponse> => {
  if (inputs.length === 0) {
    return { items: [], usage: undefined, model: "ollama", chunkCount: 0 };
  }
  const profile = options?.profile || "balanced";
  const chunks = splitIntoChunks(inputs, profile === "fast" ? FAST_BATCH_CHUNK_SIZE : BATCH_CHUNK_SIZE);
  const allItems: BatchClassifiedItem[] = [];
  let totalUsage: ModelUsage | undefined;
  let model = "ollama";
  let chunkCount = 0;

  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    options?.onProgress?.({
      phase: "batch",
      stage: "chunk",
      chunkIndex: index + 1,
      chunkCount: chunks.length,
      itemCount: chunk.length,
    });
    const res = await analyzeBatchChunkWithFallback(
      chunk,
      signal,
      platformHint,
      options,
      { chunkIndex: index + 1, chunkCount: chunks.length }
    );
    allItems.push(...res.items);
    totalUsage = mergeUsage(totalUsage, res.usage);
    model = res.model || model;
    chunkCount += res.chunkCount;
  }

  return {
    items: allItems,
    usage: totalUsage,
    model,
    chunkCount,
  };
};

export const analyzeVideo = async (
  _base64Data: string,
  _mimeType: string,
  _signal?: AbortSignal
): Promise<AnalysisResult> => {
  throw new Error("本地模型暂不支持直接分析本地视频文件。请使用链接文本分析，或切换到云端 GLM 引擎。");
};
