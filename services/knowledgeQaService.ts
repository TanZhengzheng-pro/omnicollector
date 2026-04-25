import { Platform } from "../types";
import {
  buildRetrievalContext,
  RetrievalItemHit,
  RetrievalSearchFilters,
} from "./retrievalService";

const API_URLS = ["/api/ollama/api/chat", "http://127.0.0.1:11434/api/chat"] as const;
const TAGS_URLS = ["/api/ollama/api/tags", "http://127.0.0.1:11434/api/tags"] as const;
const MODEL_DEFAULT = "llama3.1:8b";
const MODEL_CANDIDATES = ["mistral-nemo:12b", "llama3.1:8b", "deepseek-r1:8b"] as const;

export type KnowledgeQaProgress = {
  stage: "expand" | "retrieval" | "model";
  model?: string;
  hitCount?: number;
};

export type KnowledgeQaOptions = {
  filters?: RetrievalSearchFilters;
  maxSources?: number;
  maxChunksPerItem?: number;
  preferredModel?: string;
  onProgress?: (progress: KnowledgeQaProgress) => void;
};

export type KnowledgeQaPreparation = {
  question: string;
  queryVariants: string[];
  hits: RetrievalItemHit[];
  context: string;
  prompt: string;
};

export type KnowledgeQaResult = {
  status: "answered" | "no_hits" | "model_unavailable";
  answer: string;
  citations: string[];
  hits: RetrievalItemHit[];
  context: string;
  prompt: string;
  model: string;
};

type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

let modelTagCache: { models: string[]; updatedAt: number } | null = null;
let queryExpansionCache: Map<string, { variants: string[]; updatedAt: number }> = new Map();

const uniq = <T,>(items: T[]): T[] => Array.from(new Set(items));

const normalizeText = (value?: string): string =>
  (value || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

const detectLanguageHint = (text: string): "zh" | "ja" | "en" | "mixed" => {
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

const getLanguageInstruction = (hint: "zh" | "ja" | "en" | "mixed"): string => {
  if (hint === "zh") return "Answer in Chinese.";
  if (hint === "ja") return "Answer in Japanese.";
  if (hint === "en") return "Answer in English.";
  return "Answer in the dominant language of the question.";
};

const resolveCandidateModel = (preferred: string, installed: string[]): string | null => {
  if (installed.includes(preferred)) return preferred;
  const base = preferred.split(":")[0];
  const latest = `${base}:latest`;
  if (installed.includes(latest)) return latest;
  const matched = installed.find((item) => item.split(":")[0] === base);
  return matched || null;
};

const listInstalledModels = async (signal?: AbortSignal): Promise<string[]> => {
  const now = Date.now();
  if (modelTagCache && now - modelTagCache.updatedAt < 30_000) {
    return modelTagCache.models;
  }

  for (const url of TAGS_URLS) {
    try {
      const response = await fetch(url, { signal });
      if (!response.ok) continue;
      const data = await response.json().catch(() => null);
      const models = Array.isArray(data?.models)
        ? data.models
            .map((item: any) => (typeof item?.name === "string" ? item.name.trim() : ""))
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

const selectQaModel = async (preferredModel?: string, signal?: AbortSignal): Promise<string> => {
  const installed = await listInstalledModels(signal);
  if (preferredModel) {
    const resolved = resolveCandidateModel(preferredModel, installed);
    if (resolved) return resolved;
  }

  for (const candidate of MODEL_CANDIDATES) {
    const resolved = resolveCandidateModel(candidate, installed);
    if (resolved) return resolved;
  }

  const fromEnv = (import.meta.env.VITE_OLLAMA_MODEL || "").trim();
  if (fromEnv) return fromEnv;
  if (installed.length > 0) return installed[0];
  return MODEL_DEFAULT;
};

const callChatWithModel = async (
  model: string,
  messages: ChatMessage[],
  signal?: AbortSignal
): Promise<string> => {
  let response: Response | null = null;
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
          options: { temperature: 0.15, num_ctx: 4096 },
        }),
      });
      response = current;
      rawText = await current.text();
      if (current.ok) break;
    } catch {
      // try next url
    }
  }

  if (!response) {
    throw new Error("Local QA model request failed.");
  }

  const data = rawText ? JSON.parse(rawText) : null;
  if (!response.ok) {
    const message = data?.error || rawText || "Local QA model request failed.";
    throw new Error(message);
  }

  const content = data?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("Local QA model returned empty content.");
  }

  return content;
};

const extractJSON = (text: string): string | null => {
  if (!text) return null;
  const blockMatch = text.match(/```json\s*([\s\S]*?)\s*```/);
  let value = blockMatch ? blockMatch[1] : text;
  const firstBrace = value.indexOf("{");
  const lastBrace = value.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace < firstBrace) return null;
  return value.slice(firstBrace, lastBrace + 1).trim();
};

const toCitationLabels = (hits: RetrievalItemHit[]): string[] =>
  hits.flatMap((item, itemIndex) => item.chunks.map((_, chunkIndex) => `Source ${itemIndex + 1}.${chunkIndex + 1}`));

const getNoHitMessage = (lang: "zh" | "ja" | "en" | "mixed"): string => {
  if (lang === "ja") return "現在の知識庫には、この質問に十分関連する内容が見つかりませんでした。";
  if (lang === "en") return "The current knowledge base does not contain enough relevant material for this question.";
  return "当前知识库里没有找到与这个问题足够相关的内容。";
};

const getModelUnavailableMessage = (lang: "zh" | "ja" | "en" | "mixed"): string => {
  if (lang === "ja") return "関連する内容は取得できましたが、ローカル QA モデルが現在利用できません。";
  if (lang === "en") return "Relevant sources were retrieved, but the local QA model is currently unavailable.";
  return "已召回相关内容，但本地 QA 模型当前不可用。";
};

const parseQaResult = (
  raw: string,
  fallbackCitations: string[]
): { answer: string; citations: string[] } => {
  const parsed = (() => {
    try {
      const jsonText = extractJSON(raw);
      return jsonText ? JSON.parse(jsonText) : null;
    } catch {
      return null;
    }
  })();

  if (parsed && typeof parsed.answer === "string") {
    const citations = Array.isArray(parsed.citations)
      ? parsed.citations.filter((item: unknown) => typeof item === "string" && item.trim())
      : [];
    return {
      answer: parsed.answer.trim(),
      citations: citations.length > 0 ? citations : fallbackCitations,
    };
  }

  const inlineCitations = uniq(
    (raw.match(/\[Source\s+\d+\.\d+\]/g) || []).map((item) => item.replace(/[\[\]]/g, ""))
  );
  return {
    answer: raw.trim(),
    citations: inlineCitations.length > 0 ? inlineCitations : fallbackCitations,
  };
};

const buildQaPrompt = (question: string, context: string, languageHint: "zh" | "ja" | "en" | "mixed"): string => `
You are answering questions against a personal knowledge base.

Rules:
1. Use only the provided sources.
2. If the sources are insufficient, say so explicitly.
3. ${getLanguageInstruction(languageHint)}
4. Keep the answer concise but concrete.
5. Sources may be in any language. You may use Chinese, English, or Japanese sources as evidence even when the question language is different.
6. Do not restrict evidence to the same language as the question.
7. Cite sources inline as [Source x.y].
8. Return JSON only:
{
  "answer": "string",
  "citations": ["Source 1.1", "Source 2.1"]
}

Question:
${question}

Sources:
${context}
`.trim();

const normalizeQueryVariants = (question: string, variants?: string[]): string[] => {
  const raw = [question, ...(variants || [])]
    .map((item) => String(item || "").trim())
    .filter(Boolean);
  return Array.from(new Set(raw)).slice(0, 6);
};

const expandKnowledgeQaQueries = async (
  question: string,
  signal?: AbortSignal,
  preferredModel?: string
): Promise<string[]> => {
  const cacheKey = normalizeText(question);
  const cached = queryExpansionCache.get(cacheKey);
  if (cached && Date.now() - cached.updatedAt < 30 * 60 * 1000) {
    return cached.variants;
  }

  const model = await selectQaModel(preferredModel, signal);
  const raw = await callChatWithModel(
    model,
    [
      {
        role: "system",
        content:
          "You expand search queries for multilingual retrieval. Do not answer the question. Return JSON only.",
      },
      {
        role: "user",
        content: `
Return JSON only:
{
  "queries": ["original query", "english search query", "japanese or chinese search query"]
}

Rules:
1. Keep the original question wording as the first query.
2. Add short search-oriented variants in Chinese, English, and Japanese when helpful.
3. Preserve technical terms and product names.
4. Do not explain anything.
5. At most 5 queries.

Question:
${question}
        `.trim(),
      },
    ],
    signal
  );

  const parsed = (() => {
    try {
      const jsonText = extractJSON(raw);
      return jsonText ? JSON.parse(jsonText) : null;
    } catch {
      return null;
    }
  })();

  const variants = normalizeQueryVariants(
    question,
    Array.isArray(parsed?.queries) ? parsed.queries.filter((item: unknown) => typeof item === "string") : []
  );
  queryExpansionCache.set(cacheKey, { variants, updatedAt: Date.now() });
  return variants;
};

export const prepareKnowledgeQa = async (
  question: string,
  signal?: AbortSignal,
  options?: KnowledgeQaOptions
): Promise<KnowledgeQaPreparation> => {
  options?.onProgress?.({ stage: "expand" });
  const queryVariants = await expandKnowledgeQaQueries(question, signal, options?.preferredModel).catch(() => [question]);
  const maxSources = Math.max(1, options?.maxSources || 6);
  const maxChunksPerItem = Math.max(1, options?.maxChunksPerItem || 2);
  options?.onProgress?.({ stage: "retrieval" });
  const { hits, context } = await buildRetrievalContext(queryVariants, {
    ...(options?.filters || {}),
    limitItems: maxSources,
    limitChunksPerItem: maxChunksPerItem,
  });
  const prompt = buildQaPrompt(question, context, detectLanguageHint(question));
  return { question, queryVariants, hits, context, prompt };
};

export const answerKnowledgeQuestionLocal = async (
  question: string,
  signal?: AbortSignal,
  options?: KnowledgeQaOptions
): Promise<KnowledgeQaResult> => {
  const prepared = await prepareKnowledgeQa(question, signal, options);
  const languageHint = detectLanguageHint(question);

  if (prepared.hits.length === 0 || !normalizeText(prepared.context)) {
    return {
      status: "no_hits",
      answer: getNoHitMessage(languageHint),
      citations: [],
      hits: prepared.hits,
      context: prepared.context,
      prompt: prepared.prompt,
      model: "none",
    };
  }

  try {
    const model = await selectQaModel(options?.preferredModel, signal);
    options?.onProgress?.({ stage: "model", model, hitCount: prepared.hits.length });
    const raw = await callChatWithModel(
      model,
      [
        {
          role: "system",
          content:
            "Answer only from the supplied knowledge base context. Do not invent facts or sources.",
        },
        { role: "user", content: prepared.prompt },
      ],
      signal
    );
    const fallbackCitations = toCitationLabels(prepared.hits);
    const parsed = parseQaResult(raw, fallbackCitations);
    return {
      status: "answered",
      answer: parsed.answer,
      citations: parsed.citations,
      hits: prepared.hits,
      context: prepared.context,
      prompt: prepared.prompt,
      model,
    };
  } catch {
    return {
      status: "model_unavailable",
      answer: getModelUnavailableMessage(languageHint),
      citations: toCitationLabels(prepared.hits),
      hits: prepared.hits,
      context: prepared.context,
      prompt: prepared.prompt,
      model: "unavailable",
    };
  }
};

export const buildKnowledgeQaSourceSummary = (hits: RetrievalItemHit[]): string[] =>
  hits.flatMap((item, itemIndex) =>
    item.chunks.map((chunkHit, chunkIndex) => {
      const title = item.bookmark?.title || chunkHit.chunk.title;
      const sourceUrl = item.bookmark?.sourceUrl || chunkHit.chunk.sourceUrl;
      return `[Source ${itemIndex + 1}.${chunkIndex + 1}] ${title}${sourceUrl ? ` | ${sourceUrl}` : ""}`;
    })
  );

export const filterKnowledgeHitsByPlatform = (
  hits: RetrievalItemHit[],
  platform: Platform
): RetrievalItemHit[] => hits.filter((item) => (item.bookmark?.platform || item.chunks[0]?.chunk.platform) === platform);
