import {
  Bookmark,
  KnowledgeIndexStatus,
  KnowledgeItemRecord,
  KnowledgeSourceRecord,
  Platform,
  RetrievalChunkRecord,
  RetrievalJobRecord,
  RetrievalSyncScope,
  RetrievalVectorRecord,
} from "../types";
import { buildChunkVector } from "./retrievalVectorIndex";

const DB_NAME = "omni-bookmark-store";
const STORE_NAME = "bookmarks";
const LEGACY_BOOKMARKS_KEY = "knowledge-base";
const KNOWLEDGE_ITEMS_KEY = "knowledge-items";
const KNOWLEDGE_SOURCES_KEY = "knowledge-sources";
const RETRIEVAL_JOBS_KEY = "retrieval-jobs";
const RETRIEVAL_CHUNKS_KEY = "retrieval-chunks";
const RETRIEVAL_VECTORS_KEY = "retrieval-vectors";

const openDb = async (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Failed to open bookmark database."));
  });

const withStore = async <T>(
  mode: IDBTransactionMode,
  handler: (store: IDBObjectStore, resolve: (value: T) => void, reject: (reason?: unknown) => void) => void
): Promise<T> => {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, mode);
    const store = tx.objectStore(STORE_NAME);
    handler(store, resolve, reject);
    tx.oncomplete = () => db.close();
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error("Bookmark transaction failed."));
    };
  });
};

const readValue = async <T>(key: string): Promise<T | null> =>
  withStore<T | null>("readonly", (store, resolve, reject) => {
    const request = store.get(key);
    request.onsuccess = () => resolve((request.result as T | undefined) ?? null);
    request.onerror = () => reject(request.error || new Error(`Failed to load ${key}.`));
  });

const writeValues = async (entries: Array<{ key: string; value: unknown }>): Promise<void> => {
  await withStore<void>("readwrite", (store, resolve, reject) => {
    let pending = entries.length;
    if (pending === 0) {
      resolve();
      return;
    }
    entries.forEach(({ key, value }) => {
      const request = store.put(value, key);
      request.onsuccess = () => {
        pending -= 1;
        if (pending === 0) resolve();
      };
      request.onerror = () => reject(request.error || new Error(`Failed to save ${key}.`));
    });
  });
};

const normalizeTextKey = (value?: string): string =>
  (value || "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

const detectPlatform = (bookmark: Bookmark): Platform => {
  if (bookmark.platform && bookmark.platform !== "generic") return bookmark.platform;
  const url = String(bookmark.sourceUrl || bookmark.url || "").toLowerCase();
  if (url.includes("bilibili.com") || /\/bv[0-9a-z]+/i.test(url)) return "bilibili";
  if (url.includes("youtube.com") || url.includes("youtu.be")) return "youtube";
  if (url.includes("xiaohongshu.com") || url.includes("xhslink.com")) return "xiaohongshu";
  return "generic";
};

const buildSourceFingerprint = (bookmark: Pick<Bookmark, "url" | "platform" | "title" | "publisher" | "author" | "creator">): string => {
  const normalizedUrl = (bookmark.url || "").trim().toLowerCase();
  if (normalizedUrl && normalizedUrl !== "#" && normalizedUrl !== "local-video") {
    return `url:${normalizedUrl}`;
  }
  const platformKey = String(bookmark.platform || "generic").toLowerCase();
  const titleKey = normalizeTextKey(bookmark.title);
  const creatorKey = normalizeTextKey(bookmark.publisher || bookmark.author || bookmark.creator);
  return `meta:${platformKey}|${titleKey}|${creatorKey}`;
};

const extractSourceUid = (bookmark: Bookmark): string | undefined => {
  const url = String(bookmark.sourceUrl || bookmark.url || "").trim();
  if (!url) return undefined;
  const bili = url.match(/\/video\/(BV[0-9A-Za-z]+)/i);
  if (bili?.[1]) return bili[1];
  const yt = url.match(/[?&]v=([^&]+)/i) || url.match(/youtu\.be\/([^?&/]+)/i);
  if (yt?.[1]) return yt[1];
  const xhs = url.match(/\/explore\/([0-9a-z]+)/i);
  if (xhs?.[1]) return xhs[1];
  return undefined;
};

const normalizeIndexStatus = (status?: KnowledgeIndexStatus): KnowledgeIndexStatus =>
  status === "indexed" || status === "stale" || status === "failed" ? status : "pending";

const hasOwn = <K extends string>(value: unknown, key: K): value is Record<K, unknown> =>
  Boolean(value) && Object.prototype.hasOwnProperty.call(value, key);

const normalizeArray = (value?: string[]): string[] => (Array.isArray(value) ? value.filter(Boolean) : []);

const sameTextArray = (left?: string[], right?: string[]): boolean => {
  const a = normalizeArray(left);
  const b = normalizeArray(right);
  return a.length === b.length && a.every((item, index) => item === b[index]);
};

const sameJsonValue = (left: unknown, right: unknown): boolean => JSON.stringify(left ?? null) === JSON.stringify(right ?? null);

const hasContentChange = (previous: Bookmark, next: Bookmark): boolean => {
  if ((previous.title || "") !== (next.title || "")) return true;
  if ((previous.summary || "") !== (next.summary || "")) return true;
  if ((previous.insightSummary || "") !== (next.insightSummary || "")) return true;
  if ((previous.keyContentOverview || "") !== (next.keyContentOverview || "")) return true;
  if ((previous.rawText || "") !== (next.rawText || "")) return true;
  if ((previous.retrievalText || "") !== (next.retrievalText || "")) return true;
  if (!sameTextArray(previous.keyTakeaways, next.keyTakeaways)) return true;
  if ((previous.url || "") !== (next.url || "")) return true;
  if ((previous.sourceUrl || "") !== (next.sourceUrl || "")) return true;
  if ((previous.author || "") !== (next.author || "")) return true;
  if ((previous.publisher || "") !== (next.publisher || "")) return true;
  if ((previous.creator || "") !== (next.creator || "")) return true;
  if ((previous.rawTextPath || "") !== (next.rawTextPath || "")) return true;
  return false;
};

const hasMetadataChange = (previous: Bookmark, next: Bookmark): boolean => {
  if ((previous.mainCategory || "") !== (next.mainCategory || "")) return true;
  if ((previous.subCategory || "") !== (next.subCategory || "")) return true;
  if (!sameTextArray(previous.tags, next.tags)) return true;
  if (!sameTextArray(previous.topics, next.topics)) return true;
  if (!sameTextArray(previous.skills, next.skills)) return true;
  if ((previous.primaryPath || "") !== (next.primaryPath || "")) return true;
  if ((previous.recommendedAction || "") !== (next.recommendedAction || "")) return true;
  if (!sameTextArray(previous.actionItems, next.actionItems)) return true;
  if ((previous.valueScore ?? null) !== (next.valueScore ?? null)) return true;
  if ((previous.noveltyLevel ?? null) !== (next.noveltyLevel ?? null)) return true;
  if ((previous.effortLevel || "") !== (next.effortLevel || "")) return true;
  if (!sameTextArray(previous.diversionTags, next.diversionTags)) return true;
  if (!sameJsonValue(previous.customData, next.customData)) return true;
  return false;
};

const buildRetrievalJobId = (
  knowledgeItemId: string,
  targetVersion: number,
  scope: RetrievalSyncScope,
  reason: RetrievalJobRecord["reason"]
): string => `${knowledgeItemId}:${targetVersion}:${scope}:${reason}`;

const buildRetrievalJob = (input: {
  knowledgeItemId: string;
  sourceId: string;
  targetVersion: number;
  jobType: RetrievalJobRecord["jobType"];
  scope: RetrievalSyncScope;
  reason: RetrievalJobRecord["reason"];
}): RetrievalJobRecord => {
  const now = Date.now();
  return {
    id: buildRetrievalJobId(input.knowledgeItemId, input.targetVersion, input.scope, input.reason),
    knowledgeItemId: input.knowledgeItemId,
    sourceId: input.sourceId,
    targetVersion: input.targetVersion,
    jobType: input.jobType,
    scope: input.scope,
    reason: input.reason,
    status: "pending",
    attemptCount: 0,
    createdAt: now,
    updatedAt: now,
    finishedAt: null,
  };
};

const preserveIndexedState = (
  bookmark: Bookmark,
  existing?: KnowledgeItemRecord,
  nextVersion?: number
): Pick<Bookmark, "indexStatus" | "lastIndexedAt"> | null => {
  if (!existing) return null;
  const currentVersion = existing.version || existing.bookmark.version || 1;
  const incomingVersion = nextVersion || bookmark.version || currentVersion;
  const existingStatus = normalizeIndexStatus(existing.indexStatus || existing.bookmark.indexStatus);
  const incomingStatus = normalizeIndexStatus(bookmark.indexStatus);
  if (currentVersion !== incomingVersion) return null;
  if (existingStatus !== "indexed") return null;
  if (incomingStatus === "failed") return null;
  if (incomingStatus === "stale" || incomingStatus === "pending") {
    return {
      indexStatus: "indexed",
      lastIndexedAt: existing.lastIndexedAt ?? existing.bookmark.lastIndexedAt ?? null,
    };
  }
  return null;
};

const buildRetrievalSourceText = (
  bookmark: Bookmark
): { text: string; textMode: RetrievalChunkRecord["textMode"] } => {
  const rawText = String(bookmark.retrievalText || bookmark.rawText || "").trim();
  const trustedContext = [
    bookmark.title ? `Title: ${bookmark.title}` : "",
    bookmark.publisher || bookmark.creator || bookmark.author
      ? `Publisher: ${bookmark.publisher || bookmark.creator || bookmark.author}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  if (rawText) {
    return {
      text: [trustedContext, rawText].filter(Boolean).join("\n\n").trim(),
      textMode: "raw",
    };
  }

  const sections = [
    bookmark.title ? `Title: ${bookmark.title}` : "",
    bookmark.publisher || bookmark.creator || bookmark.author
      ? `Publisher: ${bookmark.publisher || bookmark.creator || bookmark.author}`
      : "",
    bookmark.keyContentOverview ? `Overview: ${bookmark.keyContentOverview}` : "",
    bookmark.summary ? `Summary: ${bookmark.summary}` : "",
    bookmark.insightSummary ? `Insight: ${bookmark.insightSummary}` : "",
  ]
    .filter(Boolean)
    .join("\n\n")
    .trim();

  return {
    text: sections || bookmark.title || bookmark.summary || "",
    textMode: "derived",
  };
};

const splitTextIntoChunks = (text: string, size = 700, overlap = 120): string[] => {
  const cleaned = text.replace(/\r/g, "").trim();
  if (!cleaned) return [];
  if (cleaned.length <= size) return [cleaned];
  const chunks: string[] = [];
  let start = 0;
  while (start < cleaned.length) {
    const end = Math.min(cleaned.length, start + size);
    const slice = cleaned.slice(start, end).trim();
    if (slice) chunks.push(slice);
    if (end >= cleaned.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
};

const buildRetrievalChunks = (record: KnowledgeItemRecord): RetrievalChunkRecord[] => {
  const source = buildRetrievalSourceText(record.bookmark);
  const slices = splitTextIntoChunks(source.text);
  const now = Date.now();
  return slices.map((chunkText, index) => ({
    id: `${record.id}:${record.version}:${index}`,
    knowledgeItemId: record.id,
    sourceId: record.sourceId,
    version: record.version,
    chunkIndex: index,
    chunkText,
    textMode: source.textMode,
    title: record.bookmark.title,
    platform: detectPlatform(record.bookmark),
    sourceUrl: record.bookmark.sourceUrl || record.bookmark.url,
    publisher: record.bookmark.publisher || record.bookmark.creator || record.bookmark.author,
    tags: record.bookmark.tags,
    topics: record.bookmark.topics,
    primaryPath: record.bookmark.primaryPath,
    createdAt: now,
  }));
};

const normalizeBookmark = (bookmark: Bookmark, existing?: KnowledgeItemRecord, sourceId?: string): Bookmark => {
  const now = Date.now();
  const resolvedSourceId = sourceId || bookmark.sourceId || existing?.sourceId || buildSourceFingerprint(bookmark);
  const previous = existing?.bookmark;
  const resolvedVersion = typeof bookmark.version === "number" ? bookmark.version : existing?.version || previous?.version || 1;
  const preservedIndexState = preserveIndexedState(bookmark, existing, resolvedVersion);
  const nextRawText = hasOwn(bookmark, "rawText") ? bookmark.rawText : previous?.rawText;
  const nextRetrievalText = hasOwn(bookmark, "retrievalText")
    ? bookmark.retrievalText
    : hasOwn(bookmark, "rawText")
    ? bookmark.rawText
    : previous?.retrievalText ?? previous?.rawText;
  return {
    ...previous,
    ...bookmark,
    sourceId: resolvedSourceId,
    sourceFingerprint: bookmark.sourceFingerprint || previous?.sourceFingerprint || buildSourceFingerprint(bookmark),
    version: resolvedVersion,
    updatedAt: bookmark.updatedAt || existing?.updatedAt || previous?.updatedAt || bookmark.addedAt || now,
    userEdited: Boolean(bookmark.userEdited ?? existing?.userEdited ?? previous?.userEdited ?? false),
    indexStatus: preservedIndexState?.indexStatus || normalizeIndexStatus(bookmark.indexStatus || existing?.indexStatus || previous?.indexStatus),
    lastIndexedAt: preservedIndexState?.lastIndexedAt ?? bookmark.lastIndexedAt ?? existing?.lastIndexedAt ?? previous?.lastIndexedAt ?? null,
    rawTextPath: hasOwn(bookmark, "rawTextPath") ? bookmark.rawTextPath : previous?.rawTextPath,
    rawText: nextRawText,
    retrievalText: nextRetrievalText,
  };
};

const buildSourceRecord = (bookmark: Bookmark, existing?: KnowledgeSourceRecord): KnowledgeSourceRecord => {
  const now = Date.now();
  const platform = detectPlatform(bookmark);
  return {
    id: existing?.id || bookmark.sourceId || bookmark.sourceFingerprint || buildSourceFingerprint(bookmark),
    platform,
    sourceUrl: bookmark.sourceUrl || bookmark.url,
    sourceUid: extractSourceUid(bookmark) || existing?.sourceUid,
    titleRaw: bookmark.title || existing?.titleRaw,
    authorRaw: bookmark.author || bookmark.creator || existing?.authorRaw,
    publisherRaw: bookmark.publisher || bookmark.creator || bookmark.author || existing?.publisherRaw,
    rawTextPath: hasOwn(bookmark, "rawTextPath") ? bookmark.rawTextPath : existing?.rawTextPath,
    rawText: hasOwn(bookmark, "rawText") ? bookmark.rawText : existing?.rawText,
    rawTextHash: existing?.rawTextHash,
    rawMeta: {
      ...(existing?.rawMeta || {}),
      stats: bookmark.stats || existing?.rawMeta?.stats,
      duration: bookmark.duration || existing?.rawMeta?.duration,
      cover: bookmark.cover || existing?.rawMeta?.cover,
    },
    importedAt: existing?.importedAt || bookmark.addedAt || now,
    updatedAt: bookmark.updatedAt || existing?.updatedAt || now,
    deletedAt: existing?.deletedAt ?? null,
  };
};

const buildKnowledgeItemRecord = (bookmark: Bookmark, existing?: KnowledgeItemRecord): KnowledgeItemRecord => {
  const now = Date.now();
  const sourceId = bookmark.sourceId || existing?.sourceId || buildSourceFingerprint(bookmark);
  const normalizedBookmark = normalizeBookmark(bookmark, existing, sourceId);
  return {
    id: bookmark.id,
    sourceId,
    bookmark: normalizedBookmark,
    version: normalizedBookmark.version || 1,
    userEdited: Boolean(normalizedBookmark.userEdited),
    indexStatus: normalizeIndexStatus(normalizedBookmark.indexStatus),
    lastIndexedAt: normalizedBookmark.lastIndexedAt ?? null,
    createdAt: existing?.createdAt || bookmark.addedAt || now,
    updatedAt: normalizedBookmark.updatedAt || now,
    deletedAt: existing?.deletedAt ?? null,
  };
};

const hydrateBookmarksFromRecords = (records: KnowledgeItemRecord[] | null): Bookmark[] | null => {
  if (!Array.isArray(records)) return null;
  return records.map((record) => normalizeBookmark(record.bookmark, record, record.sourceId));
};

export const loadStoredBookmarks = async (): Promise<Bookmark[] | null> => {
  const records = await readValue<KnowledgeItemRecord[]>(KNOWLEDGE_ITEMS_KEY);
  const hydrated = hydrateBookmarksFromRecords(records);
  if (hydrated && hydrated.length > 0) return hydrated;

  const legacy = await readValue<Bookmark[]>(LEGACY_BOOKMARKS_KEY);
  if (!Array.isArray(legacy)) return null;
  return legacy.map((bookmark) => normalizeBookmark(bookmark));
};

export const loadRetrievalJobs = async (): Promise<RetrievalJobRecord[]> => {
  const jobs = await readValue<RetrievalJobRecord[]>(RETRIEVAL_JOBS_KEY);
  return Array.isArray(jobs) ? jobs : [];
};

export const loadRetrievalChunks = async (): Promise<RetrievalChunkRecord[]> => {
  const chunks = await readValue<RetrievalChunkRecord[]>(RETRIEVAL_CHUNKS_KEY);
  return Array.isArray(chunks) ? chunks : [];
};

export const loadRetrievalVectors = async (): Promise<RetrievalVectorRecord[]> => {
  const vectors = await readValue<RetrievalVectorRecord[]>(RETRIEVAL_VECTORS_KEY);
  return Array.isArray(vectors) ? vectors : [];
};

export const ensureRetrievalIndexSeeded = async (): Promise<{
  createdJobs: number;
  missingItems: number;
  hasPending: boolean;
}> => {
  const [items, jobs, chunks, vectors] = await Promise.all([
    readValue<KnowledgeItemRecord[]>(KNOWLEDGE_ITEMS_KEY),
    readValue<RetrievalJobRecord[]>(RETRIEVAL_JOBS_KEY),
    readValue<RetrievalChunkRecord[]>(RETRIEVAL_CHUNKS_KEY),
    readValue<RetrievalVectorRecord[]>(RETRIEVAL_VECTORS_KEY),
  ]);

  const itemList = Array.isArray(items) ? items.map((item) => ({ ...item, bookmark: { ...item.bookmark } })) : [];
  const jobList = Array.isArray(jobs) ? jobs.map((job) => ({ ...job })) : [];
  const chunkList = Array.isArray(chunks) ? chunks : [];
  const vectorList = Array.isArray(vectors) ? vectors : [];

  if (itemList.length === 0) {
    return { createdJobs: 0, missingItems: 0, hasPending: false };
  }

  const chunkVersionMap = new Map<string, Set<number>>();
  const chunkSchemaMap = new Map<string, boolean>();
  chunkList.forEach((chunk) => {
    const versions = chunkVersionMap.get(chunk.knowledgeItemId) || new Set<number>();
    versions.add(chunk.version);
    chunkVersionMap.set(chunk.knowledgeItemId, versions);
    const versionKey = `${chunk.knowledgeItemId}:${chunk.version}`;
    const hasSchema = chunk.textMode === "raw" || chunk.textMode === "derived";
    chunkSchemaMap.set(versionKey, (chunkSchemaMap.get(versionKey) ?? true) && hasSchema);
  });

  const vectorVersionMap = new Map<string, Set<number>>();
  vectorList.forEach((vector) => {
    const versions = vectorVersionMap.get(vector.knowledgeItemId) || new Set<number>();
    versions.add(vector.version);
    vectorVersionMap.set(vector.knowledgeItemId, versions);
  });

  const liveJobKeySet = new Set(
    jobList
      .filter((job) => job.status === "pending" || job.status === "running" || job.status === "done")
      .map((job) => `${job.knowledgeItemId}:${job.targetVersion}:${job.jobType}`)
  );

  let createdJobs = 0;
  let missingItems = 0;
  for (const item of itemList) {
    if (item.deletedAt) continue;
    const hasCurrentChunks = chunkVersionMap.get(item.id)?.has(item.version) || false;
    const hasCurrentChunkSchema = chunkSchemaMap.get(`${item.id}:${item.version}`) || false;
    const hasCurrentVectors = vectorVersionMap.get(item.id)?.has(item.version) || false;
    if (hasCurrentChunks && hasCurrentChunkSchema && hasCurrentVectors) continue;
    missingItems += 1;

    const liveKey = `${item.id}:${item.version}:upsert`;
    if (!liveJobKeySet.has(liveKey)) {
      const backfillJob = buildRetrievalJob({
        knowledgeItemId: item.id,
        sourceId: item.sourceId,
        targetVersion: item.version,
        jobType: "upsert",
        scope: "full",
        reason: "backfill",
      });
      jobList.push(backfillJob);
      liveJobKeySet.add(liveKey);
      createdJobs += 1;
    }

    item.indexStatus = "pending";
    item.bookmark.indexStatus = "pending";
  }

  if (createdJobs > 0) {
    await writeValues([
      { key: KNOWLEDGE_ITEMS_KEY, value: itemList },
      { key: RETRIEVAL_JOBS_KEY, value: jobList.sort((a, b) => a.createdAt - b.createdAt) },
      { key: LEGACY_BOOKMARKS_KEY, value: itemList.map((item) => item.bookmark) },
    ]);
  }

  return {
    createdJobs,
    missingItems,
    hasPending: jobList.some((job) => job.status === "pending" || job.status === "running"),
  };
};

export const saveStoredBookmarks = async (bookmarks: Bookmark[]): Promise<void> => {
  const existingRecords = (await readValue<KnowledgeItemRecord[]>(KNOWLEDGE_ITEMS_KEY)) || [];
  const existingSources = (await readValue<KnowledgeSourceRecord[]>(KNOWLEDGE_SOURCES_KEY)) || [];
  const existingJobs = (await readValue<RetrievalJobRecord[]>(RETRIEVAL_JOBS_KEY)) || [];
  const recordMap = new Map(existingRecords.map((record) => [record.id, record]));
  const sourceMap = new Map(existingSources.map((record) => [record.id, record]));
  const nextJobMap = new Map(existingJobs.map((job) => [job.id, job]));

  const nextRecords: KnowledgeItemRecord[] = [];
  const nextSources: KnowledgeSourceRecord[] = [];
  const nextRecordIds = new Set<string>();
  const seenSourceIds = new Set<string>();

  bookmarks.forEach((bookmark) => {
    const existingRecord = recordMap.get(bookmark.id);
    const record = buildKnowledgeItemRecord(bookmark, existingRecord);
    nextRecords.push(record);
    nextRecordIds.add(record.id);

    const existingSource = sourceMap.get(record.sourceId);
    const source = buildSourceRecord(record.bookmark, existingSource);
    if (!seenSourceIds.has(source.id)) {
      nextSources.push(source);
      seenSourceIds.add(source.id);
    }

    if (!existingRecord) {
      const createJob = buildRetrievalJob({
        knowledgeItemId: record.id,
        sourceId: record.sourceId,
        targetVersion: record.version,
        jobType: "upsert",
        scope: "full",
        reason: "create",
      });
      nextJobMap.set(createJob.id, createJob);
      return;
    }

    const previousBookmark = normalizeBookmark(existingRecord.bookmark, existingRecord, existingRecord.sourceId);
    const nextBookmark = record.bookmark;
    const contentChanged = hasContentChange(previousBookmark, nextBookmark);
    const metadataChanged = !contentChanged && hasMetadataChange(previousBookmark, nextBookmark);

    if (contentChanged) {
      const contentJob = buildRetrievalJob({
        knowledgeItemId: record.id,
        sourceId: record.sourceId,
        targetVersion: record.version,
        jobType: "upsert",
        scope: "content",
        reason: "content_changed",
      });
      nextJobMap.set(contentJob.id, contentJob);
    } else if (metadataChanged) {
      const metadataJob = buildRetrievalJob({
        knowledgeItemId: record.id,
        sourceId: record.sourceId,
        targetVersion: record.version,
        jobType: "upsert",
        scope: "metadata",
        reason: "metadata_changed",
      });
      nextJobMap.set(metadataJob.id, metadataJob);
    }
  });

  existingRecords
    .filter((record) => !nextRecordIds.has(record.id))
    .forEach((record) => {
      const deletedSource = buildSourceRecord(record.bookmark, sourceMap.get(record.sourceId));
      if (!seenSourceIds.has(deletedSource.id)) {
        nextSources.push({
          ...deletedSource,
          deletedAt: Date.now(),
          updatedAt: Date.now(),
        });
        seenSourceIds.add(deletedSource.id);
      }
      const deleteJob = buildRetrievalJob({
        knowledgeItemId: record.id,
        sourceId: record.sourceId,
        targetVersion: (record.version || 1) + 1,
        jobType: "delete",
        scope: "full",
        reason: "deleted",
      });
      nextJobMap.set(deleteJob.id, deleteJob);
    });

  await writeValues([
    { key: KNOWLEDGE_ITEMS_KEY, value: nextRecords },
    { key: KNOWLEDGE_SOURCES_KEY, value: nextSources },
    {
      key: RETRIEVAL_JOBS_KEY,
      value: Array.from(nextJobMap.values()).sort((a, b) => a.createdAt - b.createdAt),
    },
    { key: LEGACY_BOOKMARKS_KEY, value: bookmarks.map((bookmark) => normalizeBookmark(bookmark, recordMap.get(bookmark.id))) },
  ]);
};

export const syncPendingRetrievalJobs = async (
  maxJobs = 50
): Promise<{ processed: number; hasMore: boolean; indexedItemIds: string[] }> => {
  const [items, jobs, existingChunks, existingVectors] = await Promise.all([
    readValue<KnowledgeItemRecord[]>(KNOWLEDGE_ITEMS_KEY),
    readValue<RetrievalJobRecord[]>(RETRIEVAL_JOBS_KEY),
    readValue<RetrievalChunkRecord[]>(RETRIEVAL_CHUNKS_KEY),
    readValue<RetrievalVectorRecord[]>(RETRIEVAL_VECTORS_KEY),
  ]);

  const itemList = Array.isArray(items) ? items : [];
  const jobList = Array.isArray(jobs) ? jobs : [];
  const chunkList = Array.isArray(existingChunks) ? existingChunks : [];
  const vectorList = Array.isArray(existingVectors) ? existingVectors : [];
  const pendingJobs = jobList
    .filter((job) => job.status === "pending")
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(0, maxJobs);

  if (pendingJobs.length === 0) {
    return { processed: 0, hasMore: false, indexedItemIds: [] };
  }

  const itemMap = new Map(itemList.map((item) => [item.id, item]));
  let nextChunks = [...chunkList];
  let nextVectors = [...vectorList];
  const updatedJobs = jobList.map((job) => ({ ...job }));
  const updatedItems = itemList.map((item) => ({ ...item, bookmark: { ...item.bookmark } }));
  const updatedItemMap = new Map(updatedItems.map((item) => [item.id, item]));
  const indexedItemIds: string[] = [];
  const now = Date.now();

  pendingJobs.forEach((job) => {
    const jobRef = updatedJobs.find((entry) => entry.id === job.id);
    if (!jobRef) return;
    jobRef.status = "running";
    jobRef.updatedAt = now;

    try {
      if (job.jobType === "delete") {
        nextChunks = nextChunks.filter((chunk) => chunk.knowledgeItemId !== job.knowledgeItemId);
        nextVectors = nextVectors.filter((vector) => vector.knowledgeItemId !== job.knowledgeItemId);
        jobRef.status = "done";
        jobRef.finishedAt = now;
        jobRef.updatedAt = now;
        return;
      }

      const item = updatedItemMap.get(job.knowledgeItemId) || itemMap.get(job.knowledgeItemId);
      if (!item) {
        jobRef.status = "failed";
        jobRef.errorMessage = "Knowledge item not found";
        jobRef.updatedAt = now;
        return;
      }

      if (item.version !== job.targetVersion) {
        jobRef.status = "done";
        jobRef.finishedAt = now;
        jobRef.updatedAt = now;
        return;
      }

      nextChunks = nextChunks.filter((chunk) => chunk.knowledgeItemId !== item.id);
      nextVectors = nextVectors.filter((vector) => vector.knowledgeItemId !== item.id);
      const derivedChunks = buildRetrievalChunks(item);
      const derivedVectors = derivedChunks.map((chunk) => buildChunkVector(chunk));
      nextChunks.push(...derivedChunks);
      nextVectors.push(...derivedVectors);

      item.indexStatus = "indexed";
      item.lastIndexedAt = now;
      item.updatedAt = Math.max(item.updatedAt, now);
      item.bookmark.indexStatus = "indexed";
      item.bookmark.lastIndexedAt = now;
      indexedItemIds.push(item.id);

      jobRef.status = "done";
      jobRef.finishedAt = now;
      jobRef.updatedAt = now;
      jobRef.errorMessage = undefined;
    } catch (error) {
      jobRef.status = "failed";
      jobRef.updatedAt = now;
      jobRef.attemptCount += 1;
      jobRef.errorMessage = error instanceof Error ? error.message : String(error || "Unknown retrieval sync error");
      const item = updatedItemMap.get(job.knowledgeItemId);
      if (item) {
        item.indexStatus = "failed";
        item.bookmark.indexStatus = "failed";
      }
    }
  });

  await writeValues([
    { key: KNOWLEDGE_ITEMS_KEY, value: updatedItems },
    { key: RETRIEVAL_JOBS_KEY, value: updatedJobs },
    { key: RETRIEVAL_CHUNKS_KEY, value: nextChunks.sort((a, b) => a.createdAt - b.createdAt) },
    { key: RETRIEVAL_VECTORS_KEY, value: nextVectors.sort((a, b) => a.createdAt - b.createdAt) },
    { key: LEGACY_BOOKMARKS_KEY, value: updatedItems.map((item) => item.bookmark) },
  ]);

  const hasMore = updatedJobs.some((job) => job.status === "pending");
  return {
    processed: pendingJobs.length,
    hasMore,
    indexedItemIds: Array.from(new Set(indexedItemIds)),
  };
};
