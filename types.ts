

export type Platform = 'bilibili' | 'youtube' | 'xiaohongshu' | 'generic';
export type KnowledgeIndexStatus = 'pending' | 'indexed' | 'stale' | 'failed';
export type RetrievalJobType = 'upsert' | 'delete';
export type RetrievalSyncScope = 'full' | 'content' | 'metadata';
export type RetrievalJobStatus = 'pending' | 'running' | 'done' | 'failed';

export type ColumnType = 'text' | 'number' | 'select' | 'multi-select' | 'date' | 'rating' | 'boolean';

export interface ColumnDefinition {
  id: string;
  name: string;
  type: ColumnType;
  options?: string[]; // 用于单选/多选
  isStandard?: boolean; // 标记是否为内置标准列
}

export interface PathConfig {
  pathName: string;
  columns: ColumnDefinition[];
  columnOrder: string[]; // 存储列 ID 的顺序
}

export interface Bookmark {
  id: string;
  sourceId?: string;
  url: string;
  title: string;
  platform: Platform;
  mainCategory: string;
  subCategory: string;
  tags: string[];
  summary: string;
  aiAnalysis?: string; // 新增：AI 深度分析总结
  addedAt: number;
  isBatch?: boolean;
  cover?: string;
  author?: string;
  duration?: string;
  stats?: string;
  collectorInfo?: string;
  diversionTags?: string[];
  sourcePlatform?: 'YouTube' | 'B站' | '小红书' | '其他';
  sourceUrl?: string;
  creator?: string;
  publisher?: string;
  durationSec?: number;
  insightSummary?: string;
  keyContentOverview?: string;
  keyTakeaways?: string[];
  topics?: string[];
  skills?: string[];
  noveltyLevel?: 1 | 2 | 3 | 4 | 5;
  valueScore?: 1 | 2 | 3 | 4 | 5;
  emotionTag?: string;
  contentType?: string[];
  primaryPath?: 'Snack' | 'Inspire' | 'Explore' | 'Train' | 'Study' | 'Library' | 'Pending';
  recommendedAction?: string;
  actionItems?: string[];
  nextActionDate?: string;
  effortLevel?: 'low' | 'med' | 'high';
  expectedOutput?: string;
  reuseMode?: 'loop' | 'schedule' | 'reference';
  reuseFrequency?: 'daily' | 'weekly' | 'adhoc';
  useScenario?: string;
  cueTrigger?: string;
  version?: number;
  updatedAt?: number;
  userEdited?: boolean;
  indexStatus?: KnowledgeIndexStatus;
  lastIndexedAt?: number | null;
  sourceFingerprint?: string;
  rawTextPath?: string;
  rawText?: string;
  retrievalText?: string;
  // 存储自定义列的数据：key 为 columnId，value 为对应的值
  customData?: Record<string, any>;
}

export interface KnowledgeSourceRecord {
  id: string;
  platform: Platform;
  sourceUrl: string;
  sourceUid?: string;
  titleRaw?: string;
  authorRaw?: string;
  publisherRaw?: string;
  rawTextPath?: string;
  rawText?: string;
  rawTextHash?: string;
  rawMeta?: Record<string, any>;
  importedAt: number;
  updatedAt: number;
  deletedAt?: number | null;
}

export interface KnowledgeItemRecord {
  id: string;
  sourceId: string;
  bookmark: Bookmark;
  version: number;
  userEdited: boolean;
  indexStatus: KnowledgeIndexStatus;
  lastIndexedAt?: number | null;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
}

export interface RetrievalJobRecord {
  id: string;
  knowledgeItemId: string;
  sourceId: string;
  targetVersion: number;
  jobType: RetrievalJobType;
  scope: RetrievalSyncScope;
  reason: 'create' | 'backfill' | 'content_changed' | 'metadata_changed' | 'deleted';
  status: RetrievalJobStatus;
  attemptCount: number;
  createdAt: number;
  updatedAt: number;
  finishedAt?: number | null;
  errorMessage?: string;
}

export interface RetrievalChunkRecord {
  id: string;
  knowledgeItemId: string;
  sourceId: string;
  version: number;
  chunkIndex: number;
  chunkText: string;
  textMode: 'raw' | 'derived';
  title: string;
  platform: Platform;
  sourceUrl: string;
  publisher?: string;
  tags?: string[];
  topics?: string[];
  primaryPath?: Bookmark['primaryPath'];
  createdAt: number;
}

export interface RetrievalVectorRecord {
  id: string;
  chunkId: string;
  knowledgeItemId: string;
  sourceId: string;
  version: number;
  dimension: number;
  indices: number[];
  values: number[];
  norm: number;
  createdAt: number;
}

export interface BatchAnalysisInput {
  title: string;
  contextText?: string;
  languageHint?: 'zh' | 'ja' | 'en' | 'mixed';
}

export interface AnalysisResult {
  mainCategory: string;
  subCategory: string;
  tags: string[];
  summary: string;
  aiAnalysis?: string; // 新增：AI 深度分析总结
  title: string;
  url?: string;
  author?: string;
  duration?: string;
  stats?: string;
  cover?: string;
  sourcePlatform?: 'YouTube' | 'B站' | '小红书' | '其他';
  sourceUrl?: string;
  creator?: string;
  publisher?: string;
  durationSec?: number;
  insightSummary?: string;
  keyContentOverview?: string;
  keyTakeaways?: string[];
  topics?: string[];
  skills?: string[];
  noveltyLevel?: 1 | 2 | 3 | 4 | 5;
  valueScore?: 1 | 2 | 3 | 4 | 5;
  emotionTag?: string;
  contentType?: string[];
  primaryPath?: 'Snack' | 'Inspire' | 'Explore' | 'Train' | 'Study' | 'Library' | 'Pending';
  recommendedAction?: string;
  actionItems?: string[];
  nextActionDate?: string;
  effortLevel?: 'low' | 'med' | 'high';
  expectedOutput?: string;
  reuseMode?: 'loop' | 'schedule' | 'reference';
  reuseFrequency?: 'daily' | 'weekly' | 'adhoc';
  useScenario?: string;
  cueTrigger?: string;
}

export interface CollectionAnalysisResponse {
  collectionTitle: string;
  items: AnalysisResult[];
}

export enum ViewMode {
  DASHBOARD = 'DASHBOARD',
  LIBRARY = 'LIBRARY',
  QA = 'QA',
  IMPORT = 'IMPORT',
  LOCAL = 'LOCAL'
}

export enum LayoutMode {
  GRID = 'GRID',
  TABLE = 'TABLE'
}
