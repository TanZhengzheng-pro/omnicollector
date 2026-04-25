import { RetrievalChunkRecord, RetrievalVectorRecord } from "../types";

export const RETRIEVAL_VECTOR_DIMENSION = 512;

const LATIN_STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "content",
  "did",
  "do",
  "does",
  "for",
  "from",
  "how",
  "in",
  "into",
  "is",
  "it",
  "me",
  "of",
  "on",
  "or",
  "tell",
  "that",
  "the",
  "this",
  "to",
  "was",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
]);

export const normalizeRetrievalText = (value?: string): string =>
  (value || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

export const extractRetrievalTokens = (value?: string): string[] => {
  const source = normalizeRetrievalText(value);
  if (!source) return [];

  const latin = (source.match(/[\p{Script=Latin}\p{N}]{2,}/gu) || []).filter(
    (token) => !LATIN_STOPWORDS.has(token)
  );
  const cjkRuns = source.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu) || [];
  const cjkBigrams = cjkRuns.flatMap((run) => {
    const chars = Array.from(run);
    if (chars.length <= 2) return [run];
    const bigrams: string[] = [];
    for (let i = 0; i < chars.length - 1; i += 1) {
      bigrams.push(`${chars[i]}${chars[i + 1]}`);
    }
    return bigrams;
  });

  return Array.from(new Set([...latin, ...cjkBigrams]));
};

export const buildTokenSet = (value?: string): Set<string> => new Set(extractRetrievalTokens(value));

const hashToken = (token: string, dimension: number): number => {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash >>> 0) % dimension;
};

const buildWeightedBuckets = (tokens: string[], dimension: number): Map<number, number> => {
  const counts = new Map<string, number>();
  tokens.forEach((token) => counts.set(token, (counts.get(token) || 0) + 1));

  const buckets = new Map<number, number>();
  counts.forEach((count, token) => {
    const bucket = hashToken(token, dimension);
    const weight = 1 + Math.log(count);
    buckets.set(bucket, (buckets.get(bucket) || 0) + weight);
  });

  return buckets;
};

export const buildSparseRetrievalVector = (
  text: string,
  options?: { dimension?: number }
): Pick<RetrievalVectorRecord, "dimension" | "indices" | "values" | "norm"> => {
  const dimension = options?.dimension || RETRIEVAL_VECTOR_DIMENSION;
  const tokens = extractRetrievalTokens(text);
  const buckets = buildWeightedBuckets(tokens, dimension);
  const sorted = Array.from(buckets.entries()).sort((a, b) => a[0] - b[0]);
  const indices = sorted.map(([index]) => index);
  const values = sorted.map(([, value]) => value);
  const norm = Math.sqrt(values.reduce((acc, value) => acc + value * value, 0));
  return { dimension, indices, values, norm };
};

export const buildChunkVector = (
  chunk: RetrievalChunkRecord,
  options?: { dimension?: number }
): RetrievalVectorRecord => {
  const sparse = buildSparseRetrievalVector(chunk.chunkText || "", options);
  return {
    id: `${chunk.id}:vec`,
    chunkId: chunk.id,
    knowledgeItemId: chunk.knowledgeItemId,
    sourceId: chunk.sourceId,
    version: chunk.version,
    dimension: sparse.dimension,
    indices: sparse.indices,
    values: sparse.values,
    norm: sparse.norm,
    createdAt: Date.now(),
  };
};

export const cosineSparseSimilarity = (
  query: Pick<RetrievalVectorRecord, "indices" | "values" | "norm">,
  doc: Pick<RetrievalVectorRecord, "indices" | "values" | "norm">
): number => {
  if (!query.norm || !doc.norm || query.indices.length === 0 || doc.indices.length === 0) return 0;

  let dot = 0;
  let left = 0;
  let right = 0;
  while (left < query.indices.length && right < doc.indices.length) {
    const q = query.indices[left];
    const d = doc.indices[right];
    if (q === d) {
      dot += query.values[left] * doc.values[right];
      left += 1;
      right += 1;
      continue;
    }
    if (q < d) left += 1;
    else right += 1;
  }

  return dot / (query.norm * doc.norm);
};
