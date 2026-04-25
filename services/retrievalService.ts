import { Bookmark, Platform, RetrievalChunkRecord, RetrievalVectorRecord } from "../types";
import { loadRetrievalChunks, loadRetrievalVectors, loadStoredBookmarks } from "./bookmarkStore";
import {
  buildSparseRetrievalVector,
  buildTokenSet,
  cosineSparseSimilarity,
  extractRetrievalTokens,
  normalizeRetrievalText,
} from "./retrievalVectorIndex";

export type RetrievalSearchFilters = {
  platform?: Platform | Platform[];
  primaryPath?: Bookmark["primaryPath"] | Array<Bookmark["primaryPath"]>;
  tags?: string[];
  topics?: string[];
  limitItems?: number;
  limitChunksPerItem?: number;
};

export type RetrievalChunkHit = {
  chunk: RetrievalChunkRecord;
  bookmark?: Bookmark;
  score: number;
  lexicalScore: number;
  vectorScore: number;
  matchedTerms: string[];
  snippet: string;
};

export type RetrievalItemHit = {
  knowledgeItemId: string;
  bookmark?: Bookmark;
  score: number;
  matchedTerms: string[];
  chunks: RetrievalChunkHit[];
};

const toArray = <T,>(value?: T | T[]): T[] => {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
};

const buildSnippet = (text: string, query: string, maxLength = 220): string => {
  const normalizedQuery = query.trim();
  if (!text) return "";
  if (!normalizedQuery) return text.slice(0, maxLength);
  const lower = text.toLowerCase();
  const idx = lower.indexOf(normalizedQuery.toLowerCase());
  if (idx === -1) return text.slice(0, maxLength);
  const start = Math.max(0, idx - Math.floor(maxLength * 0.25));
  const end = Math.min(text.length, start + maxLength);
  return text.slice(start, end).trim();
};

const computeOverlapScore = (queryTokens: string[], targetTokens: Set<string>, weight: number): number =>
  queryTokens.reduce((acc, token) => (targetTokens.has(token) ? acc + weight : acc), 0);

const matchesFilters = (chunk: RetrievalChunkRecord, bookmark: Bookmark | undefined, filters?: RetrievalSearchFilters): boolean => {
  if (!filters) return true;

  const platformFilters = toArray(filters.platform).filter(Boolean);
  if (platformFilters.length > 0 && !platformFilters.includes(chunk.platform)) return false;

  const pathFilters = toArray(filters.primaryPath).filter(Boolean);
  if (pathFilters.length > 0) {
    const currentPath = bookmark?.primaryPath || chunk.primaryPath;
    if (!currentPath || !pathFilters.includes(currentPath)) return false;
  }

  if (filters.tags && filters.tags.length > 0) {
    const currentTags = new Set([...(bookmark?.tags || []), ...(chunk.tags || [])]);
    if (!filters.tags.some((tag) => currentTags.has(tag))) return false;
  }

  if (filters.topics && filters.topics.length > 0) {
    const currentTopics = new Set([...(bookmark?.topics || []), ...(chunk.topics || [])]);
    if (!filters.topics.some((topic) => currentTopics.has(topic))) return false;
  }

  return true;
};

const collectMatchedTerms = (queryTokens: string[], ...sets: Set<string>[]): string[] =>
  queryTokens.filter((token) => sets.some((set) => set.has(token)));

const computeLexicalScore = (
  query: string,
  queryTokens: string[],
  chunk: RetrievalChunkRecord,
  bookmark?: Bookmark
): { lexicalScore: number; matchedTerms: string[] } => {
  const chunkText = chunk.chunkText || "";
  const titleText = bookmark?.title || chunk.title || "";
  const publisherText = bookmark?.publisher || bookmark?.creator || bookmark?.author || chunk.publisher || "";
  const tagText = [...(bookmark?.tags || []), ...(chunk.tags || [])].join(" ");
  const topicText = [...(bookmark?.topics || []), ...(chunk.topics || [])].join(" ");

  const chunkTokens = buildTokenSet(chunkText);
  const titleTokens = buildTokenSet(titleText);
  const publisherTokens = buildTokenSet(publisherText);
  const tagTokens = buildTokenSet(tagText);
  const topicTokens = buildTokenSet(topicText);

  const contentWeight = chunk.textMode === "raw" ? 3 : 1.5;
  const contentScore =
    computeOverlapScore(queryTokens, titleTokens, 5) +
    computeOverlapScore(queryTokens, chunkTokens, contentWeight) +
    computeOverlapScore(queryTokens, publisherTokens, 0.75);
  const metadataBonus =
    contentScore > 0
      ? computeOverlapScore(queryTokens, topicTokens, 0.9) + computeOverlapScore(queryTokens, tagTokens, 0.45)
      : 0;
  let score = contentScore + metadataBonus;

  if (chunkText.toLowerCase().includes(query)) score += chunk.textMode === "raw" ? 8 : 2;
  if (titleText.toLowerCase().includes(query)) score += 6;

  return {
    lexicalScore: score,
    matchedTerms:
      contentScore > 0
        ? collectMatchedTerms(queryTokens, titleTokens, chunkTokens, publisherTokens, topicTokens, tagTokens)
        : collectMatchedTerms(queryTokens, titleTokens, chunkTokens, publisherTokens),
  };
};

const computeVectorScore = (
  queryVector: Pick<RetrievalVectorRecord, "indices" | "values" | "norm">,
  chunk: RetrievalChunkRecord,
  chunkVector?: RetrievalVectorRecord
): number => {
  if (!chunkVector) return 0;
  const cosine = cosineSparseSimilarity(queryVector, chunkVector);
  if (!Number.isFinite(cosine) || cosine <= 0) return 0;
  return cosine * (chunk.textMode === "raw" ? 14 : 6);
};

export const searchRetrievalIndex = async (
  query: string | string[],
  filters?: RetrievalSearchFilters
): Promise<RetrievalItemHit[]> => {
  const normalizedQueries = Array.from(
    new Set(
      (Array.isArray(query) ? query : [query])
        .map((item) => normalizeRetrievalText(item))
        .filter(Boolean)
    )
  );
  if (normalizedQueries.length === 0) return [];

  const [chunks, vectors, bookmarks] = await Promise.all([
    loadRetrievalChunks(),
    loadRetrievalVectors(),
    loadStoredBookmarks(),
  ]);
  if (chunks.length === 0) return [];

  const bookmarkMap = new Map((bookmarks || []).map((bookmark) => [bookmark.id, bookmark]));
  const vectorMap = new Map(vectors.map((vector) => [vector.chunkId, vector]));
  const queryPayloads = normalizedQueries
    .map((normalizedQuery) => ({
      normalizedQuery,
      queryTokens: extractRetrievalTokens(normalizedQuery),
      queryVector: buildSparseRetrievalVector(normalizedQuery),
    }))
    .filter((payload) => payload.queryTokens.length > 0);
  if (queryPayloads.length === 0) return [];

  const scoredHits: RetrievalChunkHit[] = [];

  for (const chunk of chunks) {
    const bookmark = bookmarkMap.get(chunk.knowledgeItemId);
    if (!matchesFilters(chunk, bookmark, filters)) continue;

    const chunkVector = vectorMap.get(chunk.id);
    let bestScore = 0;
    let bestLexicalScore = 0;
    let bestVectorScore = 0;
    let bestMatchedTerms: string[] = [];
    let bestQuery = normalizedQueries[0];
    let matchedVariantCount = 0;

    for (const payload of queryPayloads) {
      const lexical = computeLexicalScore(payload.normalizedQuery, payload.queryTokens, chunk, bookmark);
      const vectorScore = computeVectorScore(payload.queryVector, chunk, chunkVector);
      const score = lexical.lexicalScore + vectorScore;
      if (score > 0) matchedVariantCount += 1;
      if (score <= bestScore) continue;
      bestScore = score;
      bestLexicalScore = lexical.lexicalScore;
      bestVectorScore = vectorScore;
      bestMatchedTerms = lexical.matchedTerms;
      bestQuery = payload.normalizedQuery;
    }

    if (bestScore <= 0) continue;
    const score = bestScore + Math.max(0, matchedVariantCount - 1) * 0.5;

    scoredHits.push({
      chunk,
      bookmark,
      score,
      lexicalScore: bestLexicalScore,
      vectorScore: bestVectorScore,
      matchedTerms: bestMatchedTerms,
      snippet: buildSnippet(chunk.chunkText || "", bestQuery),
    });
  }

  const grouped = new Map<string, RetrievalChunkHit[]>();
  scoredHits
    .sort((a, b) => b.score - a.score)
    .forEach((hit) => {
      const bucket = grouped.get(hit.chunk.knowledgeItemId) || [];
      bucket.push(hit);
      grouped.set(hit.chunk.knowledgeItemId, bucket);
    });

  const limitChunksPerItem = Math.max(1, filters?.limitChunksPerItem || 3);
  const itemHits: RetrievalItemHit[] = Array.from(grouped.entries()).map(([knowledgeItemId, hits]) => {
    const topChunks = hits.slice(0, limitChunksPerItem);
    const bookmark = topChunks[0]?.bookmark;
    return {
      knowledgeItemId,
      bookmark,
      score: topChunks.reduce((acc, hit) => acc + hit.score, 0),
      matchedTerms: Array.from(new Set(topChunks.flatMap((hit) => hit.matchedTerms))),
      chunks: topChunks,
    };
  });

  const limitItems = Math.max(1, filters?.limitItems || 8);
  const rankedItems = itemHits.sort((a, b) => b.score - a.score);
  const topScore = rankedItems[0]?.score || 0;
  const scoreFloor = Math.max(1.5, topScore * 0.22);
  return rankedItems.filter((item) => item.score >= scoreFloor).slice(0, limitItems);
};

export const buildRetrievalContext = async (
  query: string | string[],
  filters?: RetrievalSearchFilters
): Promise<{ hits: RetrievalItemHit[]; context: string }> => {
  const hits = await searchRetrievalIndex(query, filters);
  const context = hits
    .flatMap((item, itemIndex) =>
      item.chunks.map((hit, chunkIndex) => {
        const title = item.bookmark?.title || hit.chunk.title;
        const source = item.bookmark?.sourceUrl || hit.chunk.sourceUrl;
        return [
          `[Source ${itemIndex + 1}.${chunkIndex + 1}] ${title}`,
          source ? `URL: ${source}` : "",
          hit.snippet || hit.chunk.chunkText,
        ]
          .filter(Boolean)
          .join("\n");
      })
    )
    .join("\n\n");

  return { hits, context };
};
