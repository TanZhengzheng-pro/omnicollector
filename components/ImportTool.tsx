

import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  analyzeBookmark as analyzeBookmarkCloud,
  analyzeBatchTitles as analyzeBatchTitlesCloud,
  BatchTitlesProgress,
  ModelUsage
} from '../services/geminiService';
import {
  analyzeBookmark as analyzeBookmarkLocal,
  analyzeBatchTitles as analyzeBatchTitlesLocal,
  LocalAnalysisProfile
} from '../services/ollamaService';
import { Bookmark, Platform } from '../types';
import {
  calibrateByPreferences,
  DEFAULT_USER_PREFERENCES,
  normalizeActionTierRatios,
  UserPreferenceProfile,
  recommendPathByPreferences
} from '../services/preferenceCalibrator';
import { playNotificationTone } from '../services/audioSignals';
import { useI18n } from '../i18n';
import {
  clearAutoImportDirectoryHandle,
  loadAutoImportDirectoryHandle,
  saveAutoImportDirectoryHandle,
} from '../services/autoImportStore';
import {
  extractXhsNoteId,
  looksLikeOpaqueIdentifier,
  sanitizeEvidenceText,
} from '../services/platformTextEnrichment';

interface ImportToolProps {
  bookmarks: Bookmark[];
  onAdd: (bookmark: Bookmark) => void;
  onAddBatch: (bookmarks: Bookmark[]) => void;
  onQueueBackgroundRefine?: (bookmarks: Bookmark[]) => void;
  onAutomatedBatchComplete?: (
    bookmarks: Bookmark[],
    options: { autoReanalyze: boolean; autoSnapshot: boolean }
  ) => Promise<void> | void;
  backgroundRefineState?: {
    active: boolean;
    done: number;
    total: number;
    status: string;
    completed: number;
  };
}

type UsageSource = 'single' | 'csv';
type AnalysisEngine = 'cloud' | 'local';
type EngineHealth = 'checking' | 'online' | 'offline';

type TokenUsageLog = {
  id: string;
  timestamp: number;
  source: UsageSource;
  model: string;
  batchId?: string;
  usage: ModelUsage;
};

type CsvProcessResult = {
  items: Bookmark[];
  usage?: ModelUsage;
  model: string;
  chunkCount: number;
  failedRows: FailedCsvRow[];
};

type CsvRowAnalysisContext = {
  rawText?: string;
  enrichedTitle?: string;
  enrichedAuthor?: string;
  evidenceMode?: 'title' | 'content';
  evidenceSource?: 'row' | 'platform' | 'xhs-capture' | 'title';
};

type FailedCsvRow = {
  sourceFile: string;
  error: string;
  rowIndex: number;
  headers: string;
  rowData: string;
};

type PersistedCsvFileTask = {
  id: string;
  name: string;
  content: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  error?: string;
  itemCount?: number;
  chunkCount?: number;
};

type PersistedCsvJob = {
  id: string;
  createdAt: number;
  updatedAt: number;
  engine: AnalysisEngine;
  localProfile: LocalAnalysisProfile;
  files: PersistedCsvFileTask[];
  usage: ModelUsage;
  processedItems: number;
  completedFiles: number;
  failedFiles: number;
  thermal?: ThermalRuntimeState;
};

type ThermalGuardConfig = {
  enabled: boolean;
  requestsPerMinute: number;
  maxContinuousRunMinutes: number;
  cooldownSeconds: number;
  autoResume: boolean;
};

type ThermalRuntimeState = ThermalGuardConfig & {
  windowStartedAt: number;
  lastRequestStartedAt: number;
  coolingUntil: number;
};

type AutoWorkflowConfig = {
  enabled: boolean;
  autoReanalyze: boolean;
  autoSnapshot: boolean;
  pollSeconds: number;
};

type AutoWorkflowKind = 'csv' | 'xhs';
type CsvRunOrigin = 'manual' | 'automation';

type CsvJobRunResult = {
  importedItems: Bookmark[];
  completedFiles: string[];
  failedFiles: string[];
  cancelled?: boolean;
};

const TOKEN_LOG_STORAGE_KEY = 'omni-token-usage-logs';
const PREFERENCE_STORAGE_KEY = 'omni-user-preferences';
const ANALYSIS_ENGINE_STORAGE_KEY = 'omni-analysis-engine';
const LOCAL_ANALYSIS_PROFILE_STORAGE_KEY = 'omni-local-analysis-profile';
const LOCAL_ANALYSIS_CACHE_KEY = 'omni-local-analysis-cache-v3-language-sync';
const LOCAL_ANALYSIS_CACHE_MAX = 2000;
const LOCAL_ANALYSIS_CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 30;
const CSV_JOB_STORAGE_KEY = 'omni-csv-job-v1';
const THERMAL_GUARD_STORAGE_KEY = 'omni-thermal-guard-v1';
const AUTO_WORKFLOW_CONFIG_KEY = 'omni-auto-workflow-v1';
const XHS_AUTO_WORKFLOW_CONFIG_KEY = 'omni-auto-workflow-xhs-v1';
const AUTO_WORKFLOW_SEEN_KEY = 'omni-auto-workflow-seen-v1';
const XHS_AUTO_WORKFLOW_SEEN_KEY = 'omni-auto-workflow-xhs-seen-v1';
const AUTO_DIRECTORY_STORE_KEY = 'watch-directory';
const XHS_AUTO_DIRECTORY_STORE_KEY = 'watch-directory-xhs';
const CSV_STALL_TIMEOUT_MS = {
  cloud: 1000 * 60 * 4,
  local: 1000 * 60 * 12,
} as const;
const IMPORT_UI_FLUSH_SIZE = 300;

const emptyUsage = (): ModelUsage => ({ promptTokens: 0, completionTokens: 0, totalTokens: 0 });
const usageHasValue = (usage?: ModelUsage): usage is ModelUsage => !!usage && usage.totalTokens > 0;
const addUsage = (a?: ModelUsage, b?: ModelUsage): ModelUsage => ({
  promptTokens: (a?.promptTokens || 0) + (b?.promptTokens || 0),
  completionTokens: (a?.completionTokens || 0) + (b?.completionTokens || 0),
  totalTokens: (a?.totalTokens || 0) + (b?.totalTokens || 0),
});

const DEFAULT_AUTO_WORKFLOW_CONFIG: AutoWorkflowConfig = {
  enabled: false,
  autoReanalyze: true,
  autoSnapshot: true,
  pollSeconds: 60,
};

type LocalSingleCacheEntry = {
  kind: 'single';
  input: string;
  value: Awaited<ReturnType<typeof analyzeBookmarkLocal>>;
  model: string;
  updatedAt: number;
};

type LocalBatchCacheEntry = {
  kind: 'batch-title';
  input: string;
  value: Awaited<ReturnType<typeof analyzeBatchTitlesLocal>>['items'][number];
  model: string;
  updatedAt: number;
};

type LocalCacheMap = Record<string, LocalSingleCacheEntry | LocalBatchCacheEntry>;

const hashText = (text: string): string => {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
  }
  return (hash >>> 0).toString(16);
};

const isAbortLikeError = (error: unknown): boolean => {
  const message = String((error as any)?.message || error || '').toLowerCase();
  return (
    message.includes('abort') ||
    message.includes('aborted') ||
    message.includes('cancel') ||
    message.includes('请求已取消') ||
    message.includes('已取消')
  );
};

const escapeCsvCell = (value: unknown): string => {
  const text = value == null ? '' : String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
};

const mapWithConcurrency = async <T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> => {
  const output: R[] = new Array(items.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const current = cursor;
      cursor += 1;
      output[current] = await mapper(items[current], current);
    }
  };
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length || 1)) }, () => worker());
  await Promise.all(workers);
  return output;
};

const ImportTool: React.FC<ImportToolProps> = ({
  bookmarks,
  onAdd,
  onAddBatch,
  onQueueBackgroundRefine,
  onAutomatedBatchComplete,
  backgroundRefineState,
}) => {
  const { t } = useI18n();
  const [input, setInput] = useState('');
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzingStep, setAnalyzingStep] = useState('');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const cancelRequestedRef = useRef(false);
  const [importMode, setImportMode] = useState<'link' | 'csv' | 'xhs'>('link'); // 新增 csv/xhs 模式
  const [analysisEngine, setAnalysisEngine] = useState<AnalysisEngine>(() => {
    const saved = localStorage.getItem(ANALYSIS_ENGINE_STORAGE_KEY);
    return saved === 'local' ? 'local' : 'cloud';
  });
  const [localAnalysisProfile, setLocalAnalysisProfile] = useState<LocalAnalysisProfile>(() => {
    const saved = localStorage.getItem(LOCAL_ANALYSIS_PROFILE_STORAGE_KEY);
    return saved === 'fast' ? 'fast' : 'balanced';
  });
  const [localEngineHealth, setLocalEngineHealth] = useState<EngineHealth>('checking');
  const [localModelName, setLocalModelName] = useState<string>(() => (import.meta.env.VITE_OLLAMA_MODEL || '').trim());
  const [platform, setPlatform] = useState<Platform>('bilibili'); // 仅用于链接模式
  const [previewItems, setPreviewItems] = useState<Bookmark[]>([]);
  const [pendingBatchItems, setPendingBatchItems] = useState<Bookmark[]>([]);
  const [lastImportedItem, setLastImportedItem] = useState<Bookmark | null>(null);
  const [collectionTitle, setCollectionTitle] = useState(''); // 用于批量导入
  const [error, setError] = useState<string | null>(null);
  const [lastUsage, setLastUsage] = useState<{ usage: ModelUsage; source: UsageSource; model: string } | null>(null);
  const [todayUsage, setTodayUsage] = useState<ModelUsage>(emptyUsage());
  const [batchUsage, setBatchUsage] = useState<ModelUsage | null>(null);
  const [batchChunkCount, setBatchChunkCount] = useState(0);
  const [pendingCsvJob, setPendingCsvJob] = useState<PersistedCsvJob | null>(null);
  const [thermalGuard, setThermalGuard] = useState<ThermalGuardConfig>(() => {
    const fallback: ThermalGuardConfig = {
      enabled: true,
      requestsPerMinute: 10,
      maxContinuousRunMinutes: 8,
      cooldownSeconds: 120,
      autoResume: true,
    };
    const raw = localStorage.getItem(THERMAL_GUARD_STORAGE_KEY);
    if (!raw) return fallback;
    try {
      const parsed = JSON.parse(raw);
      return {
        enabled: Boolean(parsed?.enabled ?? fallback.enabled),
        requestsPerMinute: Math.max(1, Math.min(60, Number(parsed?.requestsPerMinute ?? fallback.requestsPerMinute))),
        maxContinuousRunMinutes: Math.max(1, Math.min(120, Number(parsed?.maxContinuousRunMinutes ?? fallback.maxContinuousRunMinutes))),
        cooldownSeconds: Math.max(10, Math.min(3600, Number(parsed?.cooldownSeconds ?? fallback.cooldownSeconds))),
        autoResume: Boolean(parsed?.autoResume ?? fallback.autoResume),
      };
    } catch {
      return fallback;
    }
  });
  const [showPreferencePanel, setShowPreferencePanel] = useState(false);
  const [newPathKey, setNewPathKey] = useState('');
  const [autoWorkflow, setAutoWorkflow] = useState<AutoWorkflowConfig>(() => {
    const raw = localStorage.getItem(AUTO_WORKFLOW_CONFIG_KEY);
    if (!raw) return DEFAULT_AUTO_WORKFLOW_CONFIG;
    try {
      const parsed = JSON.parse(raw);
      return {
        enabled: Boolean(parsed?.enabled ?? DEFAULT_AUTO_WORKFLOW_CONFIG.enabled),
        autoReanalyze: Boolean(parsed?.autoReanalyze ?? DEFAULT_AUTO_WORKFLOW_CONFIG.autoReanalyze),
        autoSnapshot: Boolean(parsed?.autoSnapshot ?? DEFAULT_AUTO_WORKFLOW_CONFIG.autoSnapshot),
        pollSeconds: Math.max(15, Math.min(3600, Number(parsed?.pollSeconds ?? DEFAULT_AUTO_WORKFLOW_CONFIG.pollSeconds))),
      };
    } catch {
      return DEFAULT_AUTO_WORKFLOW_CONFIG;
    }
  });
  const [xhsAutoWorkflow, setXhsAutoWorkflow] = useState<AutoWorkflowConfig>(() => {
    const raw = localStorage.getItem(XHS_AUTO_WORKFLOW_CONFIG_KEY);
    if (!raw) return DEFAULT_AUTO_WORKFLOW_CONFIG;
    try {
      const parsed = JSON.parse(raw);
      return {
        enabled: Boolean(parsed?.enabled ?? DEFAULT_AUTO_WORKFLOW_CONFIG.enabled),
        autoReanalyze: Boolean(parsed?.autoReanalyze ?? DEFAULT_AUTO_WORKFLOW_CONFIG.autoReanalyze),
        autoSnapshot: Boolean(parsed?.autoSnapshot ?? DEFAULT_AUTO_WORKFLOW_CONFIG.autoSnapshot),
        pollSeconds: Math.max(15, Math.min(3600, Number(parsed?.pollSeconds ?? DEFAULT_AUTO_WORKFLOW_CONFIG.pollSeconds))),
      };
    } catch {
      return DEFAULT_AUTO_WORKFLOW_CONFIG;
    }
  });
  const [autoDirectoryHandle, setAutoDirectoryHandle] = useState<any | null>(null);
  const [autoDirectoryName, setAutoDirectoryName] = useState('');
  const [autoWorkflowStatus, setAutoWorkflowStatus] = useState('未配置自动化目录');
  const [xhsAutoDirectoryHandle, setXhsAutoDirectoryHandle] = useState<any | null>(null);
  const [xhsAutoDirectoryName, setXhsAutoDirectoryName] = useState('');
  const [xhsAutoWorkflowStatus, setXhsAutoWorkflowStatus] = useState('未配置小红书自动化目录');
  const [preferences, setPreferences] = useState<UserPreferenceProfile>(() => {
    const raw = localStorage.getItem(PREFERENCE_STORAGE_KEY);
    if (!raw) return DEFAULT_USER_PREFERENCES;
    try {
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_USER_PREFERENCES,
        ...parsed,
        pathWeights: { ...DEFAULT_USER_PREFERENCES.pathWeights, ...(parsed?.pathWeights || {}) },
        actionTierRatios: normalizeActionTierRatios(parsed?.actionTierRatios),
      };
    } catch {
      return DEFAULT_USER_PREFERENCES;
    }
  });
  const pathWeightInitializedRef = useRef(false);
  const autoWorkflowRunLockRef = useRef<AutoWorkflowKind | null>(null);

  const [history, setHistory] = useState<string[]>(() => {
    const saved = localStorage.getItem('omni-import-history');
    return saved ? JSON.parse(saved) : [];
  });
  const [showHistory, setShowHistory] = useState(false);
  const inputContainerRef = useRef<HTMLDivElement>(null);
  const biliCoverCacheRef = useRef<Record<string, string | null>>({});

  const requestCancelCurrentRun = () => {
    cancelRequestedRef.current = true;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setIsAnalyzing(false);
    setAnalyzingStep('');
    setError(t('cancelled'));
  };


  const getLocalDayKey = (timestamp: number): string => {
    const d = new Date(timestamp);
    const yyyy = d.getFullYear();
    const mm = `${d.getMonth() + 1}`.padStart(2, '0');
    const dd = `${d.getDate()}`.padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  };

  const readUsageLogs = (): TokenUsageLog[] => {
    const raw = localStorage.getItem(TOKEN_LOG_STORAGE_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };

  const refreshTodayUsage = () => {
    const todayKey = getLocalDayKey(Date.now());
    const today = readUsageLogs()
      .filter(item => getLocalDayKey(item.timestamp) === todayKey)
      .reduce((acc, item) => addUsage(acc, item.usage), emptyUsage());
    setTodayUsage(today);
  };

  const appendUsageLog = (usage: ModelUsage, source: UsageSource, model: string, batchId?: string) => {
    if (!usageHasValue(usage)) return;
    const logs = readUsageLogs();
    logs.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: Date.now(),
      source,
      model,
      batchId,
      usage,
    });
    localStorage.setItem(TOKEN_LOG_STORAGE_KEY, JSON.stringify(logs.slice(-500)));
    refreshTodayUsage();
  };

  const addToHistory = (term: string) => {
    if (!term.trim()) return;
    const newHistory = [term, ...history.filter(h => h !== term)].slice(0, 10);
    setHistory(newHistory);
    localStorage.setItem('omni-import-history', JSON.stringify(newHistory));
  };

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (inputContainerRef.current && !inputContainerRef.current.contains(event.target as Node)) {
        setShowHistory(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (!isAnalyzing) {
      setElapsedSeconds(0);
      return;
    }
    const timer = window.setInterval(() => setElapsedSeconds(prev => prev + 1), 1000);
    return () => window.clearInterval(timer);
  }, [isAnalyzing]);

  useEffect(() => {
    refreshTodayUsage();
  }, []);

  useEffect(() => {
    localStorage.setItem(PREFERENCE_STORAGE_KEY, JSON.stringify(preferences));
  }, [preferences]);

  useEffect(() => {
    localStorage.setItem(ANALYSIS_ENGINE_STORAGE_KEY, analysisEngine);
  }, [analysisEngine]);

  useEffect(() => {
    localStorage.setItem(LOCAL_ANALYSIS_PROFILE_STORAGE_KEY, localAnalysisProfile);
  }, [localAnalysisProfile]);

  useEffect(() => {
    localStorage.setItem(THERMAL_GUARD_STORAGE_KEY, JSON.stringify(thermalGuard));
  }, [thermalGuard]);

  useEffect(() => {
    localStorage.setItem(AUTO_WORKFLOW_CONFIG_KEY, JSON.stringify(autoWorkflow));
  }, [autoWorkflow]);

  useEffect(() => {
    localStorage.setItem(XHS_AUTO_WORKFLOW_CONFIG_KEY, JSON.stringify(xhsAutoWorkflow));
  }, [xhsAutoWorkflow]);

  useEffect(() => {
    loadAutoImportDirectoryHandle(AUTO_DIRECTORY_STORE_KEY)
      .then((handle) => {
        setAutoDirectoryHandle(handle);
        setAutoDirectoryName(handle?.name || '');
        setAutoWorkflowStatus(handle ? '自动化目录已连接' : '未配置自动化目录');
      })
      .catch(() => {
        setAutoDirectoryHandle(null);
        setAutoDirectoryName('');
        setAutoWorkflowStatus('未配置自动化目录');
      });
  }, []);

  useEffect(() => {
    loadAutoImportDirectoryHandle(XHS_AUTO_DIRECTORY_STORE_KEY)
      .then((handle) => {
        setXhsAutoDirectoryHandle(handle);
        setXhsAutoDirectoryName(handle?.name || '');
        setXhsAutoWorkflowStatus(handle ? '小红书自动化目录已连接' : '未配置小红书自动化目录');
      })
      .catch(() => {
        setXhsAutoDirectoryHandle(null);
        setXhsAutoDirectoryName('');
        setXhsAutoWorkflowStatus('未配置小红书自动化目录');
      });
  }, []);

  useEffect(() => {
    if (analysisEngine !== 'local') return;
    const controller = new AbortController();
    const configuredModel = (import.meta.env.VITE_OLLAMA_MODEL || '').trim();
    setLocalEngineHealth('checking');
    if (configuredModel) setLocalModelName(configuredModel);

    const probe = async () => {
      const probeUrls = ['/api/ollama/api/tags', 'http://127.0.0.1:11434/api/tags'];
      try {
        let data: any = null;
        let ok = false;
        for (const url of probeUrls) {
          try {
            const resp = await fetch(url, { signal: controller.signal });
            if (!resp.ok) continue;
            data = await resp.json().catch(() => null);
            ok = true;
            break;
          } catch {
            // try next endpoint
          }
        }
        if (!ok) throw new Error('offline');
        const firstModel = Array.isArray(data?.models) ? data.models[0] : null;
        const detectedModel = typeof firstModel?.name === 'string' ? firstModel.name.trim() : '';
        setLocalEngineHealth('online');
        if (detectedModel) {
          setLocalModelName(detectedModel);
        } else if (!configuredModel) {
          setLocalModelName('N/A');
        }
      } catch {
        setLocalEngineHealth('offline');
        if (!configuredModel) setLocalModelName('N/A');
      }
    };

    probe();
    return () => controller.abort();
  }, [analysisEngine]);

  useEffect(() => {
    const job = readPersistedCsvJob();
    if (!job) return;
    const hasPending = job.files.some(f => f.status === 'pending' || f.status === 'processing');
    if (hasPending) setPendingCsvJob(job);
  }, []);

  const generatedPathKeys = useMemo(() => {
    const defaults = ['Snack', 'Inspire', 'Explore', 'Train', 'Study', 'Library', 'Pending'];
    const fromBookmarks = new Set<string>();
    bookmarks.forEach((b) => {
      if (b.primaryPath) fromBookmarks.add(b.primaryPath);
      (b.diversionTags || []).forEach(tag => {
        if (tag && tag.trim()) fromBookmarks.add(tag.trim());
      });
    });
    return Array.from(new Set([...defaults, ...Array.from(fromBookmarks)]));
  }, [bookmarks]);

  useEffect(() => {
    if (pathWeightInitializedRef.current) return;
    pathWeightInitializedRef.current = true;
    setPreferences(prev => {
      const merged: Record<string, number> = { ...prev.pathWeights };
      let changed = false;
      generatedPathKeys.forEach((key) => {
        if (!(key in merged)) {
          merged[key] = 3;
          changed = true;
        }
      });
      return changed ? { ...prev, pathWeights: merged } : prev;
    });
  }, [generatedPathKeys]);

  const parseCommaList = (text: string): string[] =>
    text
      .split(',')
      .map(v => v.trim())
      .filter(Boolean);

  const addPathWeightKey = () => {
    const key = newPathKey.trim();
    if (!key) return;
    setPreferences(prev => {
      if (prev.pathWeights[key] != null) return prev;
      return {
        ...prev,
        pathWeights: {
          ...prev.pathWeights,
          [key]: 3,
        },
      };
    });
    setNewPathKey('');
  };

  const removePathWeightKey = (key: string) => {
    setPreferences(prev => {
      const next = { ...prev.pathWeights };
      delete next[key];
      return { ...prev, pathWeights: next };
    });
  };

  const HintLabel: React.FC<{ text: string; hint: string }> = ({ text, hint }) => (
    <span className="inline-flex items-center gap-1">
      <span>{text}</span>
      <span className="relative group inline-flex items-center justify-center w-4 h-4 rounded-full border border-[#C9C1AE] text-[10px] text-[#17171B] cursor-help">
        i
        <span className="pointer-events-none absolute left-1/2 -translate-x-1/2 bottom-[115%] hidden group-hover:block w-56 p-2 rounded-lg bg-slate-800 text-white text-[10px] leading-4 shadow-xl z-[150]">
          {hint}
        </span>
      </span>
    </span>
  );

  const normalizeImportedUrl = (url: string, selectedPlatform?: Platform): string => {
    const trimmed = (url || '').trim();
    if (!trimmed || trimmed === '#') return '#';
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (selectedPlatform === 'youtube' || trimmed.startsWith('/watch')) {
      return trimmed.startsWith('/watch') ? `https://www.youtube.com${trimmed}` : `https://${trimmed.replace(/^\/+/, '')}`;
    }
    if (selectedPlatform === 'bilibili' || trimmed.startsWith('BV') || trimmed.startsWith('bv')) {
      return trimmed.startsWith('BV') || trimmed.startsWith('bv')
        ? `https://www.bilibili.com/video/${trimmed}`
        : `https://${trimmed.replace(/^\/+/, '')}`;
    }
    return `https://${trimmed.replace(/^\/+/, '')}`;
  };

  const normalizeTextKey = (value?: string): string =>
    (value || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

  const buildDedupKey = (item: Pick<Bookmark, 'url' | 'platform' | 'title' | 'publisher' | 'author' | 'creator'>): string => {
    const normalizedUrl = (item.url || '').trim().toLowerCase();
    if (normalizedUrl && normalizedUrl !== '#' && normalizedUrl !== 'local-video') {
      return `url:${normalizedUrl}`;
    }
    const platformKey = String(item.platform || 'generic').toLowerCase();
    const titleKey = normalizeTextKey(item.title);
    const creatorKey = normalizeTextKey(item.publisher || item.author || item.creator);
    return `meta:${platformKey}|${titleKey}|${creatorKey}`;
  };

  const dedupeImportItems = (incoming: Bookmark[]) => {
    const seen = new Set<string>();
    const unique: Bookmark[] = [];
    let merged = 0;
    incoming.forEach((item) => {
      const key = buildDedupKey(item);
      if (seen.has(key)) {
        const idx = unique.findIndex((u) => buildDedupKey(u) === key);
        if (idx >= 0) unique[idx] = item;
        merged += 1;
        return;
      }
      seen.add(key);
      unique.push(item);
    });
    return { unique, merged };
  };

  const ALLOWED_PATHS = new Set(['Snack', 'Inspire', 'Explore', 'Train', 'Study', 'Library', 'Pending']);
  const PATH_KEYWORDS: Array<{ path: string; keywords: string[] }> = [
    { path: 'Train', keywords: ['跟练', '训练', 'train', 'shadowing', '口语练习', '健身'] },
    { path: 'Study', keywords: ['深度', '学习', 'study', '解析', '课程'] },
    { path: 'Inspire', keywords: ['激励', '触动', 'inspire', '动力'] },
    { path: 'Library', keywords: ['背景音', '音乐', '素材', 'library', 'watch later', 'read later', 'listen later', '书单', '影单'] },
    { path: 'Snack', keywords: ['搞笑', '娱乐', '解压', 'snack'] },
    { path: 'Pending', keywords: ['待定', 'pending', '信息不足', '低置信度'] },
  ];

  const inferDiversionTags = (input: {
    primaryPath?: string;
    contentType?: string[];
    tags?: string[];
    title?: string;
    summary?: string;
  }): string[] => {
    const direct = (input.primaryPath || '').trim();
    if (ALLOWED_PATHS.has(direct)) return [direct];

    const text = [
      ...(input.contentType || []),
      ...(input.tags || []),
      input.title || '',
      input.summary || '',
    ]
      .join(' ')
      .toLowerCase();

    for (const item of PATH_KEYWORDS) {
      if (item.keywords.some(k => text.includes(k.toLowerCase()))) {
        return [item.path];
      }
    }
    return ['Pending'];
  };

  const hasActionSignal = (recommendedAction?: string, actionItems?: string[], sourceText?: string): boolean => {
    const text = `${recommendedAction || ''} ${(actionItems || []).join(' ')} ${sourceText || ''}`.toLowerCase();
    return /(执行|安排|计划|练习|打卡|复盘|整理|输出|跟练|加入|完成|学习|行动|execute|practice|plan|schedule|drill)/.test(text);
  };

  const isGenericLocalFallbackItem = (item?: {
    insightSummary?: string;
    recommendedAction?: string;
    actionItems?: string[];
    keyTakeaways?: string[];
  }): boolean => {
    if (!item) return false;
    const text = [
      item.insightSummary || '',
      item.recommendedAction || '',
      ...(item.actionItems || []),
      ...(item.keyTakeaways || []),
    ].join(' ');
    return /(已使用本地模型完成基础分类|Local fallback classification completed|ローカルモデルで基本分類を実行しました|Primary Path:\s*|建议走\s+\w+\s*路径|Suggested path:|推奨パス:|安排一次可执行动作|Schedule a 30-minute execution slot|この内容に30分の実行時間を割り当てる)/i.test(text);
  };

  const stabilizePrimaryPathDistribution = <
    T extends {
      primaryPath?: 'Snack' | 'Inspire' | 'Explore' | 'Train' | 'Study' | 'Library' | 'Pending';
      subCategory?: string;
      contentType?: string[];
      noveltyLevel?: 1 | 2 | 3 | 4 | 5;
      recommendedAction?: string;
      actionItems?: string[];
      insightSummary?: string;
      tags?: string[];
    }
  >(items: T[]): T[] => {
    if (items.length < 12) return items;
    const exploreCount = items.filter((x) => x.primaryPath === 'Explore').length;
    const exploreRatio = exploreCount / items.length;
    if (exploreRatio <= 0.5) return items;

    return items.map((item) => {
      if (item.primaryPath !== 'Explore') return item;
      const sourceText = `${item.insightSummary || ''} ${(item.tags || []).join(' ')} ${(item.contentType || []).join(' ')}`;
      const hasAction = hasActionSignal(item.recommendedAction, item.actionItems, sourceText);
      if ((item.noveltyLevel || 3) <= 3) {
        const nextPath: 'Inspire' | 'Pending' = hasAction ? 'Inspire' : 'Pending';
        return {
          ...item,
          primaryPath: nextPath,
          subCategory: nextPath,
        };
      }
      return item;
    });
  };

  const detectPlatformFromInput = (raw: string, fallback: Platform): Platform => {
    const v = (raw || '').toLowerCase();
    if (v.includes('bilibili.com') || /^(bv)[a-z0-9]+$/i.test(raw.trim())) return 'bilibili';
    if (v.includes('youtube.com') || v.includes('youtu.be') || v.includes('/watch')) return 'youtube';
    if (v.includes('xiaohongshu.com') || v.includes('xhslink.com')) return 'xiaohongshu';
    return fallback;
  };

  const readLocalCache = (): LocalCacheMap => {
    try {
      const raw = localStorage.getItem(LOCAL_ANALYSIS_CACHE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  };

  const writeLocalCache = (cache: LocalCacheMap) => {
    const entries = Object.entries(cache)
      .filter(([, v]) => Date.now() - v.updatedAt <= LOCAL_ANALYSIS_CACHE_TTL_MS)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, LOCAL_ANALYSIS_CACHE_MAX);
    localStorage.setItem(LOCAL_ANALYSIS_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  };

  const buildSingleCacheKey = (inputText: string, detectedModelName: string) =>
    `single|${localAnalysisProfile}|${detectedModelName || 'local'}|${hashText(inputText.trim())}`;

  const buildBatchCacheKey = (title: string, platformHint?: Platform, detectedModelName?: string) =>
    `batch|${localAnalysisProfile}|${detectedModelName || 'local'}|${platformHint || 'generic'}|${hashText(
      `${title.trim()}`
    )}`;

  const readPersistedCsvJob = (): PersistedCsvJob | null => {
    try {
      const raw = localStorage.getItem(CSV_JOB_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.files)) return null;
      return parsed as PersistedCsvJob;
    } catch {
      return null;
    }
  };

  const writePersistedCsvJob = (job: PersistedCsvJob | null): boolean => {
    try {
      if (!job) {
        localStorage.removeItem(CSV_JOB_STORAGE_KEY);
        return true;
      }
      localStorage.setItem(CSV_JOB_STORAGE_KEY, JSON.stringify(job));
      return true;
    } catch {
      setError('CSV 任务进度写入失败（存储空间不足）。将继续处理，但刷新后无法续跑。');
      return false;
    }
  };

  const initThermalRuntime = (config: ThermalGuardConfig, now = Date.now()): ThermalRuntimeState => ({
    ...config,
    windowStartedAt: now,
    lastRequestStartedAt: 0,
    coolingUntil: 0,
  });

  const waitWithAbort = async (ms: number) => {
    if (ms <= 0) return;
    const signal = abortRef.current?.signal;
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(resolve, ms);
      if (!signal) return;
      const onAbort = () => {
        window.clearTimeout(timer);
        reject(new Error('请求已取消。'));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    });
  };

  const analyzeBookmarkByEngine = async (inputText: string, signal?: AbortSignal) => {
    if (analysisEngine !== 'local') {
      return analyzeBookmarkCloud(inputText, signal);
    }
    const cache = readLocalCache();
    const singleCacheKey = buildSingleCacheKey(inputText, localModelName);
    const cached = cache[singleCacheKey];
    if (cached && cached.kind === 'single' && Date.now() - cached.updatedAt <= LOCAL_ANALYSIS_CACHE_TTL_MS) {
      return { ...cached.value, usage: undefined, model: `cache:${cached.model}` };
    }
    const res = await analyzeBookmarkLocal(inputText, signal, { profile: localAnalysisProfile });
    cache[singleCacheKey] = {
      kind: 'single',
      input: inputText,
      value: res,
      model: res.model,
      updatedAt: Date.now(),
    };
    writeLocalCache(cache);
    return res;
  };

  const analyzeBatchTitlesByEngine = async (
    titles: string[],
    signal?: AbortSignal,
    platformHint?: Platform,
    onProgress?: (progress: BatchTitlesProgress) => void
  ) => {
    if (analysisEngine !== 'local') {
      return analyzeBatchTitlesCloud(titles, signal, platformHint, onProgress);
    }

    const cache = readLocalCache();
    const cachedItems: Array<Awaited<ReturnType<typeof analyzeBatchTitlesLocal>>['items'][number] | null> =
      Array.from({ length: titles.length }, () => null);
    const missingTitles: string[] = [];
    const missingIndexes: number[] = [];

    titles.forEach((title, idx) => {
      const key = buildBatchCacheKey(title, platformHint, localModelName);
      const cached = cache[key];
      if (cached && cached.kind === 'batch-title' && Date.now() - cached.updatedAt <= LOCAL_ANALYSIS_CACHE_TTL_MS) {
        cachedItems[idx] = cached.value;
      } else {
        missingTitles.push(title);
        missingIndexes.push(idx);
      }
    });

    let usage: ModelUsage | undefined;
    let model = localModelName || 'ollama-local';
    let chunkCount = 0;

    if (missingTitles.length > 0) {
      const fresh = await analyzeBatchTitlesLocal(missingTitles, signal, platformHint, {
        profile: localAnalysisProfile,
        onProgress: onProgress
          ? (progress) =>
              onProgress({
                currentChunk: progress.chunkIndex || 1,
                totalChunks: progress.chunkCount || 1,
                chunkSize: progress.itemCount || missingTitles.length,
                model: progress.model || localModelName || 'ollama-local',
              })
          : undefined,
      });
      usage = fresh.usage;
      model = fresh.model || model;
      chunkCount = fresh.chunkCount;
      fresh.items.forEach((item, i) => {
        const target = missingIndexes[i];
        cachedItems[target] = item;
        const key = buildBatchCacheKey(missingTitles[i], platformHint, localModelName);
        cache[key] = {
          kind: 'batch-title',
          input: missingTitles[i],
          value: item,
          model,
          updatedAt: Date.now(),
        };
      });
      writeLocalCache(cache);
    }

    const items = cachedItems.map((x, idx) => {
      if (x) return x;
      return {
        mainCategory: '未分类',
        subCategory: 'Pending',
        tags: [],
        contentType: ['新领域/探索'],
        primaryPath: 'Pending' as const,
        insightSummary: titles[idx] || '',
        keyTakeaways: [],
        topics: [],
        skills: [],
        valueScore: 3 as 1 | 2 | 3 | 4 | 5,
        noveltyLevel: 3 as 1 | 2 | 3 | 4 | 5,
        recommendedAction: '补充信息后再分析',
        actionItems: [],
        expectedOutput: undefined,
        effortLevel: 'med' as const,
      };
    });

    return {
      items,
      usage,
      model: missingTitles.length > 0 ? model : `cache:${localModelName || 'ollama-local'}`,
      chunkCount: chunkCount || (missingTitles.length > 0 ? 1 : 0),
    };
  };

  const stripBiliTransformSuffix = (input: string): string => {
    const atIndex = input.indexOf('@');
    return atIndex > 0 ? input.substring(0, atIndex) : input;
  };

  const normalizeCoverUrl = (rawValue?: string): string | undefined => {
    if (!rawValue) return undefined;
    let value = rawValue.trim();
    if (!value) return undefined;

    value = value
      .replace(/\\u002f/gi, '/')
      .replace(/\\u003a/gi, ':')
      .replace(/\\u0026/gi, '&')
      .replace(/\\"/g, '"')
      .replace(/\\'/g, "'")
      .replace(/\\\//g, '/')
      .replace(/&quot;/g, '"')
      .replace(/&#34;/g, '"')
      .replace(/&amp;/g, '&')
      .replace(/^["'`]+|["'`]+$/g, '');

    // srcset like: "https://a.jpg 1x, https://b.jpg 2x"
    if (value.includes(',')) {
      const firstPart = value.split(',')[0]?.trim() || value;
      const firstToken = firstPart.split(/\s+/)[0]?.trim();
      if (firstToken) value = firstToken;
    }

    // background-image style: url("https://...")
    const cssUrl = value.match(/url\(([^)]+)\)/i);
    if (cssUrl?.[1]) {
      value = cssUrl[1].trim().replace(/^["'`]+|["'`]+$/g, '');
    }

    const embeddedHttp = value.match(/https?:\/\/[^\s"'<>),]+/i);
    if (embeddedHttp) value = embeddedHttp[0];

      const mapBiliHostToProxy = (host: string): string => {
        const m = host.match(/^i([0-9]+)\.hdslb\.com$/i);
        if (m?.[1]) return `/api/bili-img-i${m[1]}`;
        if (/^i\.hdslb\.com$/i.test(host)) return '/api/bili-img-i';
        return '/api/bili-img-i0';
      };

      const oldProxy = value.match(/^\/api\/bili-img\/([^/]+)(\/.*)$/i);
      if (oldProxy?.[1] && oldProxy?.[2]) {
        return `${mapBiliHostToProxy(oldProxy[1])}${stripBiliTransformSuffix(oldProxy[2])}`;
      }
      if (/^\/api\/bili-img-i[0-9]+\//i.test(value) || /^\/api\/bili-img-i\//i.test(value)) {
        return stripBiliTransformSuffix(value);
      }
      if (/^https?:\/\//i.test(value)) {
        try {
          const u = new URL(value);
          if (u.hostname.includes('hdslb.com')) {
            const rawPath = `${u.pathname}${u.search || ''}`;
            return `/api/img-proxy?url=${encodeURIComponent(`https://${u.host}${rawPath}`)}`;
          }
          if (u.hostname.includes('xhscdn.com')) {
            const rawPath = `${u.pathname}${u.search || ''}`;
            const proto = u.protocol === 'http:' ? 'http' : 'https';
            return `${proto}://${u.host}${rawPath}`;
          }
          if (u.hostname.includes('xiaohongshu.com')) {
            const rawPath = `${u.pathname}${u.search || ''}`;
            const proto = u.protocol === 'http:' ? 'http' : 'https';
            const targetUrl = `${proto}://${u.host}${rawPath}`;
            const referer = `https://${u.host}${u.pathname}`;
            return `/api/img-proxy?url=${encodeURIComponent(targetUrl)}&referer=${encodeURIComponent(referer)}`;
          }
      } catch {
        // fall back to original value
      }
      return value;
    }
    if (value.startsWith('//')) return `https:${value}`;
    return undefined;
  };

  const getCoverFallbackUrl = (url?: string): string | undefined => {
    if (!url) return undefined;
    // Bilibili cover URLs often append transform params like:
    // ...jpg@672w_378h_1c.avif
    const atIndex = url.indexOf('@');
    if (url.includes('hdslb.com') && atIndex > 0) {
      return normalizeCoverUrl(url.substring(0, atIndex));
    }
    if ((/^\/api\/bili-img\//i.test(url) || /^\/api\/bili-img-i[0-9]+\//i.test(url) || /^\/api\/bili-img-i\//i.test(url)) && atIndex > 0) {
      return url.substring(0, atIndex);
    }
    return undefined;
  };

  const getDirectCoverUrl = (url?: string): string | undefined => {
    if (!url) return undefined;
    const proxied = url.match(/^\/api\/bili-img-i([0-9]+)(\/.*)$/i);
    if (proxied?.[1] && proxied?.[2]) return `https://i${proxied[1]}.hdslb.com${proxied[2]}`;
    const proxiedCommon = url.match(/^\/api\/bili-img-i(\/.*)$/i);
    if (proxiedCommon?.[1]) return `https://i.hdslb.com${proxiedCommon[1]}`;
    if (/^\/api\/img-proxy\?/i.test(url)) {
      try {
        const parsed = new URL(url, 'http://localhost');
        const raw = parsed.searchParams.get('url');
        if (raw && /^https?:\/\//i.test(raw)) {
          return /hdslb\.com/i.test(raw) ? stripBiliTransformSuffix(raw) : raw;
        }
      } catch {
        // keep fallback below
      }
    }
    if (/^https?:\/\//i.test(url)) {
      return /hdslb\.com/i.test(url) ? stripBiliTransformSuffix(url) : url;
    }
    return undefined;
  };

  const getCoverProxyUrl = (url?: string): string | undefined => {
    if (!url) return undefined;
    if (/^\/api\/img-proxy\?/i.test(url)) return url;
    if (/^\/api\/bili-img-i[0-9]+\//i.test(url) || /^\/api\/bili-img-i\//i.test(url)) return url;
    if (/hdslb\.com/i.test(url)) return normalizeCoverUrl(url);
    if (/xhscdn\.com/i.test(url) || /xiaohongshu\.com/i.test(url)) return normalizeCoverUrl(url);
    return undefined;
  };

  const isSameResolvedUrl = (left?: string, right?: string): boolean => {
    if (!left || !right) return false;
    try {
      return new URL(left, window.location.origin).href === new URL(right, window.location.origin).href;
    } catch {
      return left === right;
    }
  };

  const getPathPreviewStyle = (primaryPath?: string) => {
    switch (primaryPath) {
      case 'Snack':
        return { bg: '#FDE68A', text: '#17171B' };
      case 'Inspire':
        return { bg: '#F8C0D8', text: '#17171B' };
      case 'Explore':
        return { bg: '#C7E6B5', text: '#17171B' };
      case 'Train':
        return { bg: '#BFE3F5', text: '#17171B' };
      case 'Study':
        return { bg: '#C8C2F0', text: '#17171B' };
      case 'Library':
        return { bg: '#F5D0A9', text: '#17171B' };
      default:
        return { bg: '#E5E7EB', text: '#17171B' };
    }
  };

  const getSketchIcon = (item: Pick<Bookmark, 'mainCategory' | 'primaryPath' | 'tags'>) => {
    const text = `${item.mainCategory || ''} ${item.primaryPath || ''} ${(item.tags || []).join(' ')}`.toLowerCase();
    const iconClass = "w-7 h-7 text-[#17171B]";

    if (/(学习|study|课程|教程|train|训练|跟练)/.test(text)) {
      return (
        <svg className={iconClass} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <path d="M4 6h12a2 2 0 0 1 2 2v10H6a2 2 0 0 0-2 2z" />
          <path d="M18 6h2v14h-2" />
          <path d="M8 10h6M8 13h6" />
        </svg>
      );
    }
    if (/(音乐|背景音|music|listen|library|书单|影单|watch|read)/.test(text)) {
      return (
        <svg className={iconClass} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <path d="M9 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM19 16a2 2 0 1 1-4 0 2 2 0 0 1 4 0z" />
          <path d="M9 18V6l10-2v12" />
        </svg>
      );
    }
    if (/(娱乐|搞笑|snack|fun|entertain)/.test(text)) {
      return (
        <svg className={iconClass} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <circle cx="12" cy="12" r="7.5" />
          <path d="M9 10h.01M15 10h.01M8.5 14.5c1 .8 2.1 1.2 3.5 1.2s2.5-.4 3.5-1.2" />
        </svg>
      );
    }
    return (
      <svg className={iconClass} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M4 18l5-6 4 4 3-3 4 5" />
        <path d="M4 6h16v12H4z" />
        <circle cx="9" cy="9" r="1.2" />
      </svg>
    );
  };

  const extractImageUrlFromText = (text?: string): string | undefined => {
    const value = (text || '')
      .trim()
      .replace(/\\u002f/gi, '/')
      .replace(/\\u003a/gi, ':')
      .replace(/\\u0026/gi, '&')
      .replace(/\\\//g, '/');
    if (!value) return undefined;
    const httpMatch = value.match(/https?:\/\/[^\s"'<>]+/i);
    if (httpMatch?.[0]) return httpMatch[0];
    const protocolRelativeMatch = value.match(/\/\/[^\s"'<>]+/i);
    if (protocolRelativeMatch?.[0]) return `https:${protocolRelativeMatch[0]}`;
    return undefined;
  };

  const extractFirstUrlFromRow = (row: string[]): string | undefined => {
    for (const cell of row) {
      const raw = String(cell || '')
        .trim()
        .replace(/\\u002f/gi, '/')
        .replace(/\\u003a/gi, ':')
        .replace(/\\u0026/gi, '&')
        .replace(/\\\//g, '/');
      if (!raw) continue;
      const httpMatch = raw.match(/https?:\/\/[^\s"'<>]+/i);
      if (httpMatch?.[0]) return httpMatch[0];
      const wwwMatch = raw.match(/\bwww\.[^\s"'<>]+/i);
      if (wwwMatch?.[0]) return `https://${wwwMatch[0]}`;
      const xhsShort = raw.match(/\bxhslink\.com\/[^\s"'<>]+/i);
      if (xhsShort?.[0]) return `https://${xhsShort[0]}`;
    }
    return undefined;
  };

  const extractXhsNoteId = (value?: string): string | undefined => {
    const raw = String(value || '').trim();
    if (!raw) return undefined;
    const match = raw.match(/xiaohongshu\.com\/explore\/([0-9a-f]+)/i);
    return match?.[1];
  };

  const pickCoverFromRow = (row: string[], preferred?: string): string | undefined => {
    const preferredUrl = normalizeCoverUrl(preferred);
    if (preferredUrl) return preferredUrl;
    for (const cell of row) {
      const candidate = extractImageUrlFromText(cell);
      if (!candidate) continue;
      const normalized = normalizeCoverUrl(candidate);
      if (!normalized) continue;
      const lower = normalized.toLowerCase();
        if (
          lower.includes('.jpg') ||
          lower.includes('.jpeg') ||
          lower.includes('.png') ||
          lower.includes('.webp') ||
          lower.includes('.gif') ||
          lower.includes('.avif') ||
          lower.includes('hdslb.com') ||
          lower.includes('xhscdn.com') ||
          lower.includes('ytimg.com') ||
          lower.includes('googleusercontent.com')
        ) {
          return normalized;
        }
    }
    return undefined;
  };

  const looksLikeUrl = (value?: string): boolean => /^https?:\/\//i.test(String(value || '').trim());
  const looksLikeDuration = (value?: string): boolean =>
    /^[0-9]{1,2}:[0-9]{2}(:[0-9]{2})?$/.test(String(value || '').trim());
  const scoreStatsCell = (value?: string): number => {
    const v = String(value || '').trim();
    if (!v) return -1;
    if (looksLikeUrl(v) || looksLikeDuration(v)) return -1;
    let score = 0;
    if (/[万亿]/.test(v)) score += 3;
    if (/\bviews?\b/i.test(v) || /播放|观看/.test(v)) score += 3;
    if (/[0-9]{1,3}(,[0-9]{3})+/.test(v)) score += 2;
    if (/\b[0-9]+(\.[0-9]+)?\s*[kmb]\b/i.test(v)) score += 2;
    if (/^[0-9]+(\.[0-9]+)?$/.test(v)) score += 1;
    return score;
  };
  const looksLikeStats = (value?: string): boolean => {
    const v = String(value || '').trim();
    if (!v) return false;
    if (looksLikeDuration(v)) return false;
    if (/[万亿]/.test(v)) return true;
    if (/views?|播放|观看/i.test(v)) return true;
    if (/[0-9]{1,3}(,[0-9]{3})+/.test(v)) return true;
    if (/\b[0-9]+(\.[0-9]+)?\s*[kmb]\b/i.test(v)) return true;
    return /^[0-9]+(\.[0-9]+)?$/.test(v);
  };
  const isLikelyTitle = (value?: string): boolean => {
    const v = String(value || '').trim();
    if (!v) return false;
    if (looksLikeUrl(v) || looksLikeDuration(v) || looksLikeStats(v)) return false;
    return v.length >= 2;
  };
  const pickBestTitleFromRow = (row: string[], urlIdx: number): string | undefined => {
    let best = '';
    for (let i = 0; i < row.length; i += 1) {
      if (i === urlIdx) continue;
      const v = String(row[i] || '').trim();
      if (!isLikelyTitle(v)) continue;
      if (v.length > best.length) best = v;
    }
    return best || undefined;
  };
  const pickDurationFromRow = (row: string[]): string | undefined => {
    for (const cell of row) {
      const v = String(cell || '').trim();
      if (looksLikeDuration(v)) return v;
    }
    return undefined;
  };
  const pickStatsFromRow = (row: string[]): string | undefined => {
    let best: { value: string; score: number } | null = null;
    for (const cell of row) {
      const v = String(cell || '').trim();
      const score = scoreStatsCell(v);
      if (score <= 0) continue;
      if (!best || score > best.score) best = { value: v, score };
    }
    return best?.value;
  };
  const pickRawTextFromRow = (row: string[], excludeIndices: number[] = []): string | undefined => {
    const exclude = new Set(excludeIndices.filter((idx) => idx >= 0));
    const candidates = row
      .map((cell, idx) => ({ idx, text: String(cell || '').trim() }))
      .filter(({ idx, text }) => {
        if (!text || exclude.has(idx)) return false;
        if (looksLikeUrl(text) || looksLikeDuration(text) || looksLikeStats(text)) return false;
        if (extractImageUrlFromText(text)) return false;
        if (looksLikeOpaqueIdentifier(text)) return false;
        return text.length >= 16;
      })
      .map(({ text }) => sanitizeEvidenceText(text, 1600))
      .filter((text): text is string => Boolean(text))
      .filter((text, idx, items) => items.indexOf(text) === idx);
    if (candidates.length === 0) return undefined;
    return candidates.join('\n\n').slice(0, 4000).trim() || undefined;
  };

  const extractBvid = (input?: string): string | null => {
    if (!input) return null;
    const match = input.match(/(BV[0-9A-Za-z]+)/i);
    return match?.[1] ? match[1].toUpperCase() : null;
  };

    const extractYouTubeVideoId = (input?: string): string | null => {
      const raw = (input || '').trim();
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

  const buildYouTubeCoverFromUrl = (url?: string): string | undefined => {
    const id = extractYouTubeVideoId(url);
    if (!id) return undefined;
    return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  };

  const fetchBiliCoverFromVideoUrl = async (url?: string, signal?: AbortSignal): Promise<string | undefined> => {
    const bvid = extractBvid(url);
    if (!bvid) return undefined;
    if (biliCoverCacheRef.current[bvid] !== undefined) {
      return biliCoverCacheRef.current[bvid] || undefined;
    }
    try {
      const resp = await fetch(`/api/bili/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, { signal });
      if (!resp.ok) throw new Error(`status ${resp.status}`);
      const json = await resp.json().catch(() => null);
      const pic = json?.data?.pic;
      const normalized = typeof pic === 'string' ? normalizeCoverUrl(pic) : undefined;
      if (normalized) {
        biliCoverCacheRef.current[bvid] = normalized;
        return normalized;
      }
    } catch {
      // continue to fallback parser
    }
    try {
      const pageResp = await fetch(`/api/bili-page/video/${encodeURIComponent(bvid)}`, { signal });
      if (!pageResp.ok) throw new Error(`status ${pageResp.status}`);
      const html = await pageResp.text();
      const match = html.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i);
      const fallback = normalizeCoverUrl(match?.[1]);
      if (fallback) {
        biliCoverCacheRef.current[bvid] = fallback;
        return fallback;
      }
    } catch {
      // ignore
    }
    biliCoverCacheRef.current[bvid] = null;
    return undefined;
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;

    cancelRequestedRef.current = false;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }

    setIsAnalyzing(true);
    setAnalyzingStep(analysisEngine === 'local' ? 'Requesting local model analysis...' : 'Requesting GLM analysis...');
    setError(null);
    setPreviewItems([]);
    setLastImportedItem(null);
    addToHistory(input);
    setShowHistory(false);
    
    try {
      const controller = new AbortController();
      abortRef.current = controller;
      const detectedPlatform = detectPlatformFromInput(input, platform);
      const { result, usage, model } = await analyzeBookmarkByEngine(input, controller.signal);
      if (analysisEngine === 'local' && model) {
        setLocalModelName(model);
        setLocalEngineHealth('online');
      }
      setAnalyzingStep('Writing to knowledge base...');
      const newBookmark: Bookmark = {
        id: Math.random().toString(36).substr(2, 9),
        url: normalizeImportedUrl(result.url || input, detectedPlatform),
        title: result.title,
        platform: detectedPlatform,
        mainCategory: result.mainCategory,
        subCategory: result.subCategory,
        tags: result.tags,
        summary: result.summary,
        aiAnalysis: result.aiAnalysis, // 新增 AI 深度总结
        addedAt: Date.now(),
        cover: normalizeCoverUrl(result.cover),
        author: result.author,
        stats: result.stats,
        duration: result.duration,
        sourcePlatform: result.sourcePlatform,
        sourceUrl: result.sourceUrl || result.url,
        creator: result.creator || result.author,
        publisher: result.publisher || result.creator || result.author,
        durationSec: result.durationSec,
        insightSummary: result.insightSummary,
        keyContentOverview: result.keyContentOverview || result.insightSummary,
        keyTakeaways: result.keyTakeaways,
        topics: result.topics,
        skills: result.skills,
        noveltyLevel: result.noveltyLevel,
        valueScore: result.valueScore,
        emotionTag: result.emotionTag,
        contentType: result.contentType,
        primaryPath: result.primaryPath,
        recommendedAction: result.recommendedAction,
        actionItems: result.actionItems,
        nextActionDate: result.nextActionDate,
        effortLevel: result.effortLevel,
        expectedOutput: result.expectedOutput,
        reuseMode: result.reuseMode,
        reuseFrequency: result.reuseFrequency,
        useScenario: result.useScenario,
        cueTrigger: result.cueTrigger,
        diversionTags: inferDiversionTags({
          primaryPath: result.primaryPath,
          contentType: result.contentType,
          tags: result.tags,
          title: result.title,
          summary: result.summary,
        }),
      };
      const calibration = calibrateByPreferences(
        {
          title: newBookmark.title,
          summary: newBookmark.summary,
          recommendedAction: newBookmark.recommendedAction,
          actionItems: newBookmark.actionItems,
          valueScore: newBookmark.valueScore,
          noveltyLevel: newBookmark.noveltyLevel,
          topics: newBookmark.topics,
          skills: newBookmark.skills,
          primaryPath: newBookmark.primaryPath,
        },
        preferences,
        bookmarks
      );
      const calibratedPath = recommendPathByPreferences(
        {
          title: newBookmark.title,
          summary: newBookmark.summary,
          recommendedAction: calibration.recommendedAction || newBookmark.recommendedAction,
          actionItems: calibration.actionItems || newBookmark.actionItems,
          valueScore: calibration.valueScore,
          noveltyLevel: calibration.noveltyLevel,
          topics: newBookmark.topics,
          skills: newBookmark.skills,
          primaryPath: newBookmark.primaryPath,
        },
        preferences,
        { preserveExplicitPath: true }
      );
      newBookmark.recommendedAction = calibration.recommendedAction;
      newBookmark.actionItems = calibration.actionItems;
      newBookmark.valueScore = calibration.valueScore;
      newBookmark.noveltyLevel = calibration.noveltyLevel;
      newBookmark.primaryPath = calibratedPath;
      newBookmark.subCategory = calibratedPath;
      newBookmark.customData = {
        ...(newBookmark.customData || {}),
        actionTier: calibration.actionTier,
      };
      newBookmark.diversionTags = inferDiversionTags({
        primaryPath: calibratedPath,
        contentType: newBookmark.contentType,
        tags: newBookmark.tags,
        title: newBookmark.title,
        summary: newBookmark.summary,
      });
      if (calibration.reasons.length > 0) {
        const reasonText = calibration.reasons.map(r => `- ${r}`).join('\n');
        newBookmark.aiAnalysis = `${newBookmark.aiAnalysis || ''}\n\nPreference calibration:\n${reasonText}`.trim();
      }
      const deduped = dedupeImportItems([newBookmark]);
      if (deduped.unique.length > 0) {
        onAdd(deduped.unique[0]);
        setLastImportedItem(deduped.unique[0]);
      }
      if (usageHasValue(usage)) {
        setLastUsage({ usage, source: 'single', model });
        appendUsageLog(usage, 'single', model);
      }
      setInput('');
      playNotificationTone('single');
    } catch (err: any) {
      console.error(err);
      setError(
        err instanceof Error
          ? err.message
          : analysisEngine === 'local'
          ? 'Analysis failed. Check local Ollama service and model status.'
          : 'Analysis failed. Check BigModel API key and quota.'
      );
    } finally {
      setIsAnalyzing(false);
      setAnalyzingStep('');
      abortRef.current = null;
    }
  };

  const handleSaveBatch = () => {
    const deduped = dedupeImportItems(pendingBatchItems);
    if (deduped.unique.length > 0) {
      onAddBatch(deduped.unique);
      onQueueBackgroundRefine?.(deduped.unique);
      if (deduped.merged > 0) {
        setError(`已合并当前批次内重复项 ${deduped.merged} 条；库内重复将用新分析结果覆盖。`);
      }
    } else if (pendingBatchItems.length > 0 || previewItems.length > 0) {
      setError('预览内容为空，未保存。');
    }
    setPendingBatchItems([]);
    setPreviewItems([]);
    setCollectionTitle('');
  };

  const cleanCsvCell = (value: string): string => value.replace(/^"|"$/g, '').trim();

  const normalizeHeaderName = (value: string): string =>
    (value || '')
      .replace(/^\uFEFF/, '')
      .replace(/[\u200B-\u200D\u2060]/g, '')
      .toLowerCase()
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const parseCSV = (text: string): { headers: string[]; data: string[][] } => {
    const rows: string[][] = [];
    let row: string[] = [];
    let current = '';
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

      if (char === ',' && !inQuotes) {
        row.push(cleanCsvCell(current));
        current = '';
        continue;
      }

      if ((char === '\n' || char === '\r') && !inQuotes) {
        if (char === '\r' && next === '\n') i += 1;
        row.push(cleanCsvCell(current));
        if (row.some(cell => cell.trim())) {
          rows.push(row);
        }
        row = [];
        current = '';
        continue;
      }

      current += char;
    }

    if (current.length > 0 || row.length > 0) {
      row.push(cleanCsvCell(current));
      if (row.some(cell => cell.trim())) {
        rows.push(row);
      }
    }

    if (rows.length < 2) return { headers: [], data: [] };
    const headers = rows[0].map(normalizeHeaderName);
    const data = rows.slice(1);
    return { headers, data };
  };

  const exportFailedCsvSummary = (failedRows: FailedCsvRow[]) => {
    if (failedRows.length === 0) return;

    const headers = ['source_file', 'error', 'row_index', 'headers', 'row_data'];
    const rows: string[][] = failedRows.map((row) => [
      row.sourceFile,
      row.error,
      String(row.rowIndex),
      row.headers,
      row.rowData,
    ]);

    const csv = [headers, ...rows]
      .map(row => row.map(escapeCsvCell).join(','))
      .join('\r\n');
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    a.href = url;
    a.download = `csv-failed-summary-${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const getAutoWorkflowSeenStorageKey = (kind: AutoWorkflowKind): string =>
    kind === 'xhs' ? XHS_AUTO_WORKFLOW_SEEN_KEY : AUTO_WORKFLOW_SEEN_KEY;

  const readSeenAutoWorkflowKeys = (kind: AutoWorkflowKind): string[] => {
    const raw = localStorage.getItem(getAutoWorkflowSeenStorageKey(kind));
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
    } catch {
      return [];
    }
  };

  const writeSeenAutoWorkflowKeys = (kind: AutoWorkflowKind, keys: string[]) => {
    localStorage.setItem(
      getAutoWorkflowSeenStorageKey(kind),
      JSON.stringify(Array.from(new Set(keys)).slice(-5000))
    );
  };

  const buildAutoWorkflowFileKey = (file: File) => `${file.name}::${file.size}::${file.lastModified}`;

  const collectCsvFilesFromDirectory = async (dirHandle: any): Promise<File[]> => {
    const files: File[] = [];
    const walk = async (handle: any) => {
      for await (const entry of handle.values()) {
        if (entry.kind === 'file' && String(entry.name || '').toLowerCase().endsWith('.csv')) {
          files.push(await entry.getFile());
        } else if (entry.kind === 'directory') {
          await walk(entry);
        }
      }
    };
    await walk(dirHandle);
    return files.sort((a, b) => a.name.localeCompare(b.name));
  };

  const importCsvFiles = async (list: File[], origin: CsvRunOrigin = 'manual'): Promise<CsvJobRunResult> => {
    if (list.length === 0) return { importedItems: [], completedFiles: [], failedFiles: [] };

    setPreviewItems([]);
    setPendingBatchItems([]);
    setBatchUsage(null);
    setBatchChunkCount(0);

    const fileTasks: PersistedCsvFileTask[] = [];
    for (const file of list) {
      const content = await file.text();
      fileTasks.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: file.name,
        content,
        status: 'pending',
      });
    }

    const job: PersistedCsvJob = {
      id: `csv-job-${Date.now()}`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      engine: analysisEngine,
      localProfile: localAnalysisProfile,
      files: fileTasks,
      usage: emptyUsage(),
      processedItems: 0,
      completedFiles: 0,
      failedFiles: 0,
      thermal: initThermalRuntime(thermalGuard),
    };

    writePersistedCsvJob(job);
    setPendingCsvJob(job);
    return runPersistedCsvJob(job, origin);
  };

  const pickAutoWorkflowFolder = async (kind: AutoWorkflowKind) => {
    const setStatus = kind === 'xhs' ? setXhsAutoWorkflowStatus : setAutoWorkflowStatus;
    const setHandle = kind === 'xhs' ? setXhsAutoDirectoryHandle : setAutoDirectoryHandle;
    const setName = kind === 'xhs' ? setXhsAutoDirectoryName : setAutoDirectoryName;
    const storeKey = kind === 'xhs' ? XHS_AUTO_DIRECTORY_STORE_KEY : AUTO_DIRECTORY_STORE_KEY;
    const label = kind === 'xhs' ? '小红书自动化目录' : '自动化目录';
    try {
      const handle = await (window as any).showDirectoryPicker();
      if (handle?.requestPermission) {
        const permission = await handle.requestPermission({ mode: 'read' });
        if (permission !== 'granted') {
          setStatus(`${label}未授予读取权限`);
          return;
        }
      }
      await saveAutoImportDirectoryHandle(handle, storeKey);
      setHandle(handle);
      setName(handle?.name || '');
      setStatus(handle?.name ? `${label}：${handle.name}` : `${label}已连接`);
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setStatus(`${label}选择失败`);
      }
    }
  };

  const clearAutoWorkflowFolder = async (kind: AutoWorkflowKind) => {
    const storeKey = kind === 'xhs' ? XHS_AUTO_DIRECTORY_STORE_KEY : AUTO_DIRECTORY_STORE_KEY;
    await clearAutoImportDirectoryHandle(storeKey).catch(() => undefined);
    if (kind === 'xhs') {
      setXhsAutoDirectoryHandle(null);
      setXhsAutoDirectoryName('');
      setXhsAutoWorkflowStatus('未配置小红书自动化目录');
      return;
    }
    setAutoDirectoryHandle(null);
    setAutoDirectoryName('');
    setAutoWorkflowStatus('未配置自动化目录');
  };

  const processSingleCsvContent = async (
    content: string,
    fileName: string
  ): Promise<CsvProcessResult> => {
    const { headers, data } = parseCSV(content);

    let urlIdx = -1, titleIdx = -1, coverIdx = -1, authorIdx = -1, statsIdx = -1, durationIdx = -1, infoIdx = -1, rawTextIdx = -1;
    let detectedPlatform: Platform = 'generic';

      const findHeaderIdx = (possibleNames: string[]) => {
        const normalized = possibleNames.map(normalizeHeaderName).filter(Boolean);
        return headers.findIndex(h => normalized.some(name => h === name || h.includes(name) || name.includes(h)));
      };
      const findHeaderIdxExcluding = (possibleNames: string[], exclude: string[]) => {
        const normalized = possibleNames.map(normalizeHeaderName).filter(Boolean);
        const excluded = exclude.map(normalizeHeaderName).filter(Boolean);
        return headers.findIndex((h) => {
          if (excluded.some(x => x && (h === x || h.includes(x) || x.includes(h)))) return false;
          return normalized.some(name => h === name || h.includes(name) || name.includes(h));
        });
      };
      const resolveRawTextIdx = () =>
        findHeaderIdx([
          'raw text',
          'raw_text',
          'retrieval text',
          'retrieval_text',
          'content',
          'body',
          'description',
          'notes',
          'text',
          'transcript',
          'caption',
          '正文',
          '内容',
          '描述',
          '笔记内容',
          '帖子正文',
          '全文',
        ]);

      if (headers.some(h => h.includes('bili'))) {
        urlIdx = findHeaderIdx(['bili-cover-card href', 'url', 'link']);
        titleIdx = findHeaderIdx(['bili-video-card__title', 'title', '视频标题']);
        coverIdx = findHeaderIdx([
          'b-img__inner src',
          'b img inner src',
          'bili cover card img',
          'cover image',
          '封面图',
          '封面链接',
          '封面地址',
          'thumbnail',
          'image',
          'img'
        ]);
        if (coverIdx === -1 || coverIdx === urlIdx) {
          coverIdx = findHeaderIdxExcluding(
            ['cover', '封面', 'thumbnail', 'image', 'img', '封面图', '封面链接', '封面地址'],
            ['href', 'link', 'url', '链接']
          );
        }
        statsIdx = findHeaderIdx(['bili-cover-card__stat', 'views', '播放量']);
        durationIdx = findHeaderIdx(['bili-cover-card__stat 3', 'duration', '时长']);
        infoIdx = findHeaderIdx(['bili-video-card__text', 'author', 'up主']);
        rawTextIdx = resolveRawTextIdx();
        detectedPlatform = 'bilibili';
      } else if (
        headers.some(h => ['笔记id', '链接', '封面图', '标题', '作者', '点赞数', '类型'].some(x => h.includes(normalizeHeaderName(x))))
      ) {
        urlIdx = findHeaderIdx(['链接', 'url', 'link', '视频链接', '网址']);
        titleIdx = findHeaderIdx(['标题', 'title']);
        coverIdx = findHeaderIdx(['封面图', '封面链接', '封面地址', '封面', 'cover', 'thumbnail', 'image']);
        authorIdx = findHeaderIdx(['作者', 'author', 'publisher']);
        statsIdx = findHeaderIdx(['点赞数', 'likes', 'like']);
        rawTextIdx = resolveRawTextIdx();
        detectedPlatform = 'xiaohongshu';
      } else {
        urlIdx = findHeaderIdx([
          'yt-simple-endpoint href',
          'video-url',
          'url',
          'link',
          'video url',
          'href',
          '链接',
          '视频链接',
          '网址'
        ]);
        titleIdx = findHeaderIdx(['title', 'video-title', 'video title', 'yt-simple-endpoint', 'hidden', '标题']);
        authorIdx = findHeaderIdx(['author', 'channel', 'channel-name', 'channel name', 'uploader', 'channeltitle', 'channel-title', 'yt-simple-endpoint 2', 'byline', '作者']);
        durationIdx = findHeaderIdx(['yt-badge-shape__text', 'duration', 'length', '时长']);
        statsIdx = findHeaderIdx(['views', 'view count', 'view-count', '观看', '播放', '播放量']);
        if (statsIdx === -1) {
          statsIdx = findHeaderIdx(['style-scope 6', 'views', 'view count', 'view-count', '播放量']);
        }
        coverIdx = findHeaderIdx([
          'thumbnail',
          'cover',
          'img',
          'src',
          '封面',
          '封面图',
          '封面链接',
          '封面地址',
          'image',
          'thumbnail url',
          'thumbnail_url'
        ]);
        rawTextIdx = resolveRawTextIdx();
        detectedPlatform = 'youtube';
      }

    if (titleIdx === -1) {
      // Best-effort fallback for variant CSV schemas:
      // 1) try URL-like column as url
      // 2) pick first meaningful non-url text column as title
      const sample = data[0] || [];
      if (urlIdx === -1) {
        urlIdx = sample.findIndex((cell) => {
          const v = String(cell || '').trim();
          return /^https?:\/\//i.test(v) || /^(BV|bv)[0-9A-Za-z]+$/.test(v);
        });
      }
      titleIdx = sample.findIndex((cell, idx) => {
        if (idx === urlIdx) return false;
        const v = String(cell || '').trim();
        if (!v) return false;
        if (/^https?:\/\//i.test(v)) return false;
        return true;
      });
      if (titleIdx === -1) titleIdx = 0;
    }

    const titles = data.map((row) => {
      const primary = titleIdx !== -1 ? String(row[titleIdx] || '').trim() : '';
      if (isLikelyTitle(primary)) return primary;
      return pickBestTitleFromRow(row, urlIdx) || primary || String(row[urlIdx] || '').trim();
    });
    const buildInputTextForRefine = (row: string[], fallbackTitle: string): string => {
      const rawUrlCandidate = urlIdx !== -1 ? String(row[urlIdx] || '').trim() : '';
      const rowUrlFallback = extractFirstUrlFromRow(row);
      const rawUrl =
        rawUrlCandidate ||
        rowUrlFallback ||
        (/^https?:\/\//i.test(fallbackTitle) ? fallbackTitle : '');
      if (rawUrl) return rawUrl;
      const author = authorIdx !== -1 ? String(row[authorIdx] || '').trim() : '';
      const duration = durationIdx !== -1 ? String(row[durationIdx] || '').trim() : '';
      const stats = statsIdx !== -1 ? String(row[statsIdx] || '').trim() : '';
      const pieces = [fallbackTitle, author && `作者:${author}`, duration && `时长:${duration}`, stats && `播放:${stats}`]
        .filter(Boolean)
        .join(' | ');
      return pieces || fallbackTitle;
    };
    const controller = new AbortController();
    const engineLabel = analysisEngine === 'local' ? '本地模型' : 'GLM';
    const stallTimeoutMs = analysisEngine === 'local' ? CSV_STALL_TIMEOUT_MS.local : CSV_STALL_TIMEOUT_MS.cloud;
    let stalled = false;
    let lastProgressAt = Date.now();
    const markProgress = (message?: string) => {
      lastProgressAt = Date.now();
      if (message) setAnalyzingStep(message);
    };
    const stallTimer = window.setInterval(() => {
      if (controller.signal.aborted || stalled) return;
      if (Date.now() - lastProgressAt < stallTimeoutMs) return;
      stalled = true;
      controller.abort();
    }, 5000);
    abortRef.current = controller;
    markProgress(`${engineLabel}处理中: ${fileName} | 准备分析 ${titles.length} 条`);

    try {
      const analysisContexts = await mapWithConcurrency(data, 6, async (row, idx): Promise<CsvRowAnalysisContext> => {
        const rawInfo = infoIdx !== -1 ? String(row[infoIdx] || '').trim() : '';
        const authorFromInfo = rawInfo.split('·')[0]?.trim() || '';
        const rawUrlCandidate = urlIdx !== -1 ? String(row[urlIdx] || '').trim() : '';
        const rowUrlFallback = extractFirstUrlFromRow(row);
        const rawUrl =
          rawUrlCandidate ||
          rowUrlFallback ||
          (/^https?:\/\//i.test(titles[idx] || '') ? titles[idx] : '#');
        const rowPlatform = detectPlatformFromInput(rawUrl || titles[idx] || '', detectedPlatform);
        const normalizedUrl = normalizeImportedUrl(rawUrl || '#', rowPlatform);
        const rawDuration = durationIdx !== -1 ? String(row[durationIdx] || '').trim() : '';
        const rawStats = statsIdx !== -1 ? String(row[statsIdx] || '').trim() : '';
        const resolvedDuration = looksLikeDuration(rawDuration) ? rawDuration : pickDurationFromRow(row);
        const rowStats = pickStatsFromRow(row);
        const statsScore = scoreStatsCell(rawStats);
        const rowStatsScore = scoreStatsCell(rowStats);
        const resolvedStats =
          rowStatsScore > statsScore
            ? rowStats
            : looksLikeStats(rawStats)
            ? rawStats
            : rowStats;
        const titleCandidate = titleIdx !== -1 ? String(row[titleIdx] || '').trim() : '';
        const rawTextCandidate = rawTextIdx !== -1 ? String(row[rawTextIdx] || '').trim() : '';
        const rowProvidedRawText = sanitizeEvidenceText(rawTextCandidate, 1800);
        const rowRawText =
          rowProvidedRawText ||
          pickRawTextFromRow(row, [urlIdx, titleIdx, coverIdx, authorIdx, statsIdx, durationIdx, infoIdx]) ||
          undefined;
        return {
          rawText: rowRawText,
          evidenceMode: 'title',
          evidenceSource: 'title',
        };
      });
      markProgress(`${engineLabel}处理中: ${fileName} | 准备分析 ${titles.length} 条`);
      const buildSingleFallbackAnalysis = async (
        progressLabel: string,
        targetIndexes?: number[]
      ): Promise<{
        items: Array<{
          mainCategory: string;
          subCategory: string;
          tags: string[];
          contentType: string[];
          primaryPath: 'Snack' | 'Inspire' | 'Explore' | 'Train' | 'Study' | 'Library' | 'Pending';
          insightSummary: string;
          keyTakeaways: string[];
          topics: string[];
          skills: string[];
          valueScore: 1 | 2 | 3 | 4 | 5;
          noveltyLevel: 1 | 2 | 3 | 4 | 5;
          recommendedAction: string;
          actionItems: string[];
          expectedOutput?: string;
          effortLevel: 'low' | 'med' | 'high';
        }>;
        usage?: ModelUsage;
        model: string;
        chunkCount: number;
      }> => {
        const fallbackItems: Array<{
          mainCategory: string;
          subCategory: string;
          tags: string[];
          contentType: string[];
          primaryPath: 'Snack' | 'Inspire' | 'Explore' | 'Train' | 'Study' | 'Library' | 'Pending';
          insightSummary: string;
          keyTakeaways: string[];
          topics: string[];
          skills: string[];
          valueScore: 1 | 2 | 3 | 4 | 5;
          noveltyLevel: 1 | 2 | 3 | 4 | 5;
          recommendedAction: string;
          actionItems: string[];
          expectedOutput?: string;
          effortLevel: 'low' | 'med' | 'high';
        }> = [];
        const indexes = targetIndexes && targetIndexes.length > 0 ? targetIndexes : data.map((_, idx) => idx);
        let usage: ModelUsage | undefined;
        markProgress(progressLabel);
        for (let pos = 0; pos < indexes.length; pos += 1) {
          const idx = indexes[pos];
          if (stalled) {
            throw new Error(`文件 ${fileName} 处理超时，已跳过并继续下一个文件。`);
          }
          if (pos === 0 || pos % 5 === 0) {
            markProgress(`${engineLabel}处理中: ${fileName} | 单条补分析 ${pos + 1}/${indexes.length}`);
          }
          const row = data[idx] || [];
          const rowTitle = String(row[titleIdx] || titles[idx] || '').trim();
          const inputText = buildInputTextForRefine(row, rowTitle);
          try {
            const single = await analyzeBookmarkByEngine(inputText, controller.signal);
            if (usageHasValue(single.usage)) {
              usage = addUsage(usage, single.usage);
            }
            fallbackItems.push({
              mainCategory: single.result.mainCategory || '未分类',
              subCategory: (single.result.primaryPath || single.result.subCategory || 'Pending') as 'Snack' | 'Inspire' | 'Explore' | 'Train' | 'Study' | 'Library' | 'Pending',
              tags: single.result.tags || [],
              contentType: single.result.contentType || ['新领域/探索'],
              primaryPath: (single.result.primaryPath || 'Pending') as 'Snack' | 'Inspire' | 'Explore' | 'Train' | 'Study' | 'Library' | 'Pending',
              insightSummary: single.result.insightSummary || single.result.summary || rowTitle,
              keyTakeaways: single.result.keyTakeaways || [],
              topics: single.result.topics || [],
              skills: single.result.skills || [],
              valueScore: (single.result.valueScore || 3) as 1 | 2 | 3 | 4 | 5,
              noveltyLevel: (single.result.noveltyLevel || 3) as 1 | 2 | 3 | 4 | 5,
              recommendedAction: single.result.recommendedAction || '补充信息后再分析',
              actionItems: single.result.actionItems || [],
              expectedOutput: single.result.expectedOutput,
              effortLevel: (single.result.effortLevel || 'med') as 'low' | 'med' | 'high',
            });
          } catch {
            if (cancelRequestedRef.current) {
              throw new Error('请求已取消。');
            }
            if (stalled) {
              throw new Error(`文件 ${fileName} 处理超时，已跳过并继续下一个文件。`);
            }
            fallbackItems.push({
              mainCategory: '未分类',
              subCategory: 'Pending',
              tags: [],
              contentType: ['新领域/探索'],
              primaryPath: 'Pending',
              insightSummary: rowTitle || titles[idx] || '',
              keyTakeaways: [],
              topics: [],
              skills: [],
              valueScore: 3,
              noveltyLevel: 3,
              recommendedAction: '补充信息后再分析',
              actionItems: [],
              expectedOutput: undefined,
              effortLevel: 'med',
            });
          }
        }
        return {
          items: fallbackItems,
          usage,
          model: analysisEngine === 'local' ? 'ollama-single-fallback' : 'glm-single-fallback',
          chunkCount: indexes.length > 0 ? 1 : 0,
        };
      };

      let batchAnalysis: Awaited<ReturnType<typeof analyzeBatchTitlesByEngine>>;
      try {
        batchAnalysis = await analyzeBatchTitlesByEngine(
          titles,
          controller.signal,
          detectedPlatform,
          (progress) => {
            markProgress(
              `${engineLabel}处理中: ${fileName} | 批量分析 chunk ${progress.currentChunk}/${progress.totalChunks}${progress.model ? ` · ${progress.model}` : ''}`
            );
          }
        );
      } catch (error) {
        if (cancelRequestedRef.current || isAbortLikeError(error)) {
          throw new Error('请求已取消。');
        }
        if (stalled) {
          throw new Error(`文件 ${fileName} 处理超时，已跳过并继续下一个文件。`);
        }
        batchAnalysis = await buildSingleFallbackAnalysis(
          `${engineLabel}处理中: ${fileName} | 批量失败，切换单条补分析`
        );
      }

    const toBatchFromSingle = (
      single: Awaited<ReturnType<typeof analyzeBookmarkByEngine>>['result'],
      fallbackTitle: string
    ) => ({
      mainCategory: single.mainCategory || (single.contentType?.[0] || '未分类'),
      subCategory: (single.primaryPath || single.subCategory || 'Pending') as 'Snack' | 'Inspire' | 'Explore' | 'Train' | 'Study' | 'Library' | 'Pending',
      tags: single.tags || [],
      contentType: single.contentType || ['新领域/探索'],
      primaryPath: (single.primaryPath || 'Pending') as 'Snack' | 'Inspire' | 'Explore' | 'Train' | 'Study' | 'Library' | 'Pending',
      insightSummary: single.insightSummary || single.summary || fallbackTitle,
      keyTakeaways: single.keyTakeaways || [],
      topics: single.topics || [],
      skills: single.skills || [],
      valueScore: (single.valueScore || 3) as 1 | 2 | 3 | 4 | 5,
      noveltyLevel: (single.noveltyLevel || 3) as 1 | 2 | 3 | 4 | 5,
      recommendedAction: single.recommendedAction || '补充信息后再分析',
      actionItems: single.actionItems || [],
      expectedOutput: single.expectedOutput,
      effortLevel: (single.effortLevel || 'med') as 'low' | 'med' | 'high',
    });

    const shouldRefineLargeBatch = titles.length >= 24;
    let refinedUsage: ModelUsage | undefined;
    let refinedCount = 0;
    if (shouldRefineLargeBatch) {
      const scored = batchAnalysis.items.map((item, idx) => {
        let score = 0;
        const types = item.contentType || [];
        const isGenericFallback = isGenericLocalFallbackItem(item);
        if (item.primaryPath === 'Pending') score += 2;
        if (types.length === 0 || (types.length === 1 && types[0] === '新领域/探索')) score += 1;
        if (!item.keyTakeaways || item.keyTakeaways.length === 0) score += 1;
        if ((!item.topics || item.topics.length === 0) && (!item.skills || item.skills.length === 0)) score += 1;
        if (!item.recommendedAction || item.recommendedAction.length < 6 || /补充信息/.test(item.recommendedAction)) score += 1;
        if (!item.tags || item.tags.length < 3) score += 1;
        if (isGenericFallback) score += 5;
        return { idx, score };
      });
      const fallbackLikeCount = batchAnalysis.items.filter((item) => isGenericLocalFallbackItem(item)).length;
      const baseMaxRefine = Math.min(40, Math.max(8, Math.ceil(titles.length * 0.25)));
      const maxRefine =
        fallbackLikeCount >= Math.max(6, Math.ceil(titles.length * 0.12))
          ? Math.min(titles.length, Math.max(baseMaxRefine, fallbackLikeCount))
          : baseMaxRefine;
      const primaryTargets = scored
        .filter((x) => x.score >= 2)
        .sort((a, b) => b.score - a.score)
        .slice(0, maxRefine);
      const tailCount = Math.max(4, Math.ceil(titles.length * 0.15));
      const tailStart = Math.max(0, titles.length - tailCount);
      const tailTargets = scored
        .filter((x) => x.idx >= tailStart && x.score >= 1)
        .sort((a, b) => b.score - a.score)
        .slice(0, Math.max(3, Math.ceil(tailCount * 0.5)));
      const seen = new Set<number>();
      const refineTargets = [...primaryTargets, ...tailTargets].filter((x) => {
        if (seen.has(x.idx)) return false;
        seen.add(x.idx);
        return true;
      }).slice(0, maxRefine);

      if (refineTargets.length > 0) {
        markProgress(`${engineLabel}处理中: ${fileName} | 大批量精修 ${refineTargets.length} 条`);
        for (let i = 0; i < refineTargets.length; i += 1) {
          if (stalled) {
            throw new Error(`文件 ${fileName} 处理超时，已跳过并继续下一个文件。`);
          }
          const idx = refineTargets[i].idx;
          const row = data[idx] || [];
          const title = titles[idx] || '';
          const inputText = buildInputTextForRefine(row, title);
          if (i === 0 || i % 5 === 0) {
            markProgress(`${engineLabel}处理中: ${fileName} | 精修 ${i + 1}/${refineTargets.length}`);
          }
          try {
            const single = await analyzeBookmarkByEngine(inputText, controller.signal);
            batchAnalysis.items[idx] = toBatchFromSingle(single.result, title);
            if (usageHasValue(single.usage)) {
              refinedUsage = addUsage(refinedUsage, single.usage);
            }
            refinedCount += 1;
          } catch (error) {
            if (cancelRequestedRef.current || isAbortLikeError(error)) {
              throw new Error('请求已取消。');
            }
            // keep original batch result
          }
        }
      }
    }

    const stableBatchItems = stabilizePrimaryPathDistribution(batchAnalysis.items);
    if (analysisEngine === 'local' && batchAnalysis.model) {
      setLocalModelName(batchAnalysis.model);
      setLocalEngineHealth('online');
    }

    const items: Bookmark[] = [];
    const failedRows: FailedCsvRow[] = [];
    for (let idx = 0; idx < data.length; idx += 1) {
      if (stalled) {
        throw new Error(`文件 ${fileName} 处理超时，已跳过并继续下一个文件。`);
      }
      if (idx === 0 || idx % 25 === 0) {
        markProgress(`${engineLabel}处理中: ${fileName} | 写入准备 ${idx + 1}/${data.length}`);
      }
      const row = data[idx];
        try {
          const rawInfo = infoIdx !== -1 ? row[infoIdx] : '';
          const authorFromInfo = rawInfo.split('·')[0]?.trim() || '';
          const rawUrlCandidate = urlIdx !== -1 ? String(row[urlIdx] || '').trim() : '';
          const titleCandidate = titleIdx !== -1 ? String(row[titleIdx] || '').trim() : '';
          const rowUrlFallback = extractFirstUrlFromRow(row);
          const rawUrl =
            rawUrlCandidate ||
            rowUrlFallback ||
            (/^https?:\/\//i.test(titleCandidate) ? titleCandidate : '#');
          const analysisContext = analysisContexts[idx];
          const resolvedTitle =
            (isLikelyTitle(titleCandidate) ? titleCandidate : '') ||
            pickBestTitleFromRow(row, urlIdx) ||
            analysisContext?.enrichedTitle ||
            titleCandidate ||
            'Untitled';
          const rawDuration = durationIdx !== -1 ? String(row[durationIdx] || '').trim() : '';
          const rawStats = statsIdx !== -1 ? String(row[statsIdx] || '').trim() : '';
          const resolvedDuration = looksLikeDuration(rawDuration) ? rawDuration : pickDurationFromRow(row);
          const rowStats = pickStatsFromRow(row);
          const statsScore = scoreStatsCell(rawStats);
          const rowStatsScore = scoreStatsCell(rowStats);
          const resolvedStats =
            rowStatsScore > statsScore
              ? rowStats
              : looksLikeStats(rawStats)
              ? rawStats
              : rowStats;
          const rowPlatform = detectPlatformFromInput(rawUrl || row[titleIdx] || '', detectedPlatform);
          const normalizedUrl = normalizeImportedUrl(rawUrl || '#', rowPlatform);
          const preferredCoverRaw = coverIdx !== -1 ? String(row[coverIdx] || '').trim() : undefined;
          let directCover = normalizeCoverUrl(preferredCoverRaw) || pickCoverFromRow(row, preferredCoverRaw);
          if (rowPlatform === 'bilibili') {
            if (preferredCoverRaw && /hdslb\.com/i.test(preferredCoverRaw)) {
              // Prefer proxy URL for hotlink protection, keep direct as fallback via data-direct-src.
              const proxy = normalizeCoverUrl(preferredCoverRaw);
              if (proxy) {
                directCover = proxy;
              } else {
                const raw = preferredCoverRaw
                  .replace(/\\u002f/gi, '/')
                  .replace(/\\u003a/gi, ':')
                  .replace(/\\u0026/gi, '&')
                  .replace(/\\\//g, '/')
                  .trim();
                if (raw) {
                  const stripped = stripBiliTransformSuffix(raw);
                  directCover = stripped.startsWith('//')
                    ? `https:${stripped}`
                    : stripped.replace(/^http:\/\//i, 'https://');
                }
              }
            }
          }
          const xhsNoteId =
            rowPlatform === 'xiaohongshu'
              ? extractXhsNoteId(rawUrl) ||
                extractXhsNoteId(rowUrlFallback) ||
                extractXhsNoteId(titleCandidate)
              : undefined;
          if (xhsNoteId && directCover) {
            const rawCover = directCover;
            directCover = `/api/xhs-cover?id=${encodeURIComponent(xhsNoteId)}`;
            // apply raw cover after baseItem is created
          }
        const biliCoverFromApi =
          rowPlatform === 'bilibili' && !directCover
            ? await fetchBiliCoverFromVideoUrl(normalizedUrl, controller.signal)
            : undefined;
        const resolvedCover =
          biliCoverFromApi ||
          directCover ||
          (rowPlatform === 'youtube'
            ? buildYouTubeCoverFromUrl(normalizedUrl)
            : undefined);

          const platformTag =
            rowPlatform === 'bilibili'
              ? 'B站'
              : rowPlatform === 'youtube'
              ? 'YouTube'
              : rowPlatform === 'xiaohongshu'
              ? '小红书'
              : '其他平台';
          const titleText = String(row[titleIdx] || '').trim();
          const rawTopics = stableBatchItems[idx]?.topics || [];
          const rawTags = stableBatchItems[idx]?.tags || [];
          const fallbackTopics =
            rawTopics.length > 0
              ? rawTopics
              : rawTags.filter((tag) => tag && tag !== platformTag).slice(0, 3);
          const safeTopics =
            fallbackTopics.length > 0
              ? fallbackTopics
              : (stableBatchItems[idx]?.contentType || []).slice(0, 2);
          const safeKeyTakeaways =
            stableBatchItems[idx]?.keyTakeaways && stableBatchItems[idx]!.keyTakeaways!.length > 0
              ? stableBatchItems[idx]!.keyTakeaways!
              : [titleText ? `整理《${titleText}》的关键要点并记录。` : '提炼关键要点并记录。'];
          const rawText = analysisContext?.rawText;
          const resolvedAuthor =
            sanitizeEvidenceText(
              authorIdx !== -1 ? String(row[authorIdx] || '').trim() : undefined,
              120
            ) ||
            (authorFromInfo && !/收藏于/.test(rawInfo) ? authorFromInfo : undefined) ||
            analysisContext?.enrichedAuthor ||
            (authorFromInfo || undefined);

          const baseItem: Bookmark = {
            id: Math.random().toString(36).substr(2, 9),
            title: resolvedTitle,
            url: normalizedUrl,
            platform: rowPlatform,
            mainCategory: stableBatchItems[idx]?.mainCategory || "Uncategorized",
            subCategory: stableBatchItems[idx]?.subCategory || "General",
            tags: stableBatchItems[idx]?.tags || [],
            summary: stableBatchItems[idx]?.insightSummary || "Imported from CSV",
            aiAnalysis: stableBatchItems[idx]?.recommendedAction || "No deep summary (batch import)",
          addedAt: Date.now(),
          isBatch: true,
          cover: resolvedCover,
            stats: resolvedStats || undefined,
            duration: resolvedDuration || undefined,
          author: resolvedAuthor,
            sourcePlatform:
              rowPlatform === 'bilibili'
                ? 'B站'
                : rowPlatform === 'youtube'
                ? 'YouTube'
                : rowPlatform === 'xiaohongshu'
                ? '小红书'
                : '其他',
            sourceUrl: normalizedUrl,
            creator: resolvedAuthor,
            publisher: resolvedAuthor,
            insightSummary: stableBatchItems[idx]?.insightSummary,
            keyContentOverview: stableBatchItems[idx]?.insightSummary,
            keyTakeaways: safeKeyTakeaways,
            topics: safeTopics,
            skills: stableBatchItems[idx]?.skills,
            valueScore: stableBatchItems[idx]?.valueScore,
            noveltyLevel: stableBatchItems[idx]?.noveltyLevel,
            contentType: stableBatchItems[idx]?.contentType,
            primaryPath: stableBatchItems[idx]?.primaryPath,
          recommendedAction: stableBatchItems[idx]?.recommendedAction,
          actionItems: stableBatchItems[idx]?.actionItems,
          expectedOutput: stableBatchItems[idx]?.expectedOutput,
          effortLevel: stableBatchItems[idx]?.effortLevel,
            rawText,
            retrievalText: rawText,
            diversionTags: inferDiversionTags({
              primaryPath: stableBatchItems[idx]?.primaryPath,
              contentType: stableBatchItems[idx]?.contentType,
              tags: stableBatchItems[idx]?.tags,
              title: resolvedTitle,
              summary: stableBatchItems[idx]?.insightSummary,
            }),
            customData: {
              analysisStage: 'base',
              analysisEvidenceMode: analysisContext?.evidenceMode || (rawText ? 'content' : 'title'),
              analysisEvidenceSource: analysisContext?.evidenceSource || (rawText ? 'row' : 'title'),
              analysisStageUpdatedAt: Date.now(),
            },
          };
          if (xhsNoteId) {
            baseItem.customData = {
              ...(baseItem.customData || {}),
              xhsRawCover: directCover,
              xhsNoteId,
            };
          }
        const calibration = calibrateByPreferences(
        {
          title: baseItem.title,
          summary: baseItem.summary,
          recommendedAction: baseItem.recommendedAction,
          actionItems: baseItem.actionItems,
          valueScore: baseItem.valueScore,
          noveltyLevel: baseItem.noveltyLevel,
          topics: baseItem.topics,
          skills: baseItem.skills,
          primaryPath: baseItem.primaryPath,
          },
          preferences,
          bookmarks
        );
        const calibratedPath = recommendPathByPreferences(
        {
          title: baseItem.title,
          summary: baseItem.summary,
          recommendedAction: calibration.recommendedAction || baseItem.recommendedAction,
          actionItems: calibration.actionItems || baseItem.actionItems,
          valueScore: calibration.valueScore,
          noveltyLevel: calibration.noveltyLevel,
          topics: baseItem.topics,
          skills: baseItem.skills,
          primaryPath: baseItem.primaryPath,
          },
          preferences,
          { preserveExplicitPath: true }
        );
        baseItem.recommendedAction = calibration.recommendedAction;
        baseItem.actionItems = calibration.actionItems;
        baseItem.valueScore = calibration.valueScore;
        baseItem.noveltyLevel = calibration.noveltyLevel;
        baseItem.primaryPath = calibratedPath;
        baseItem.subCategory = calibratedPath;
        baseItem.customData = {
          ...(baseItem.customData || {}),
          actionTier: calibration.actionTier,
        };
        baseItem.diversionTags = inferDiversionTags({
          primaryPath: calibratedPath,
          contentType: baseItem.contentType,
          tags: baseItem.tags,
          title: baseItem.title,
          summary: baseItem.summary,
        });
        if (calibration.reasons.length > 0) {
          const reasonText = calibration.reasons.map(r => `- ${r}`).join('\n');
          baseItem.aiAnalysis = `${baseItem.aiAnalysis || ''}\n\nPreference calibration:\n${reasonText}`.trim();
        }
        items.push(baseItem);
      } catch (err: any) {
        failedRows.push({
          sourceFile: fileName,
          error: err instanceof Error ? err.message : String(err || 'row processing error'),
          rowIndex: idx + 1,
          headers: headers.join('|'),
          rowData: row.join('|'),
        });
      }
    }

    const combinedUsage =
      usageHasValue(batchAnalysis.usage) || usageHasValue(refinedUsage)
        ? addUsage(batchAnalysis.usage, refinedUsage)
        : undefined;

    return {
      items,
      usage: combinedUsage,
      model: batchAnalysis.model,
      chunkCount: batchAnalysis.chunkCount + refinedCount,
      failedRows,
    };
    } finally {
      window.clearInterval(stallTimer);
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  };

  const runPersistedCsvJob = async (
    initialJob: PersistedCsvJob,
    origin: CsvRunOrigin = 'manual'
  ): Promise<CsvJobRunResult> => {
    cancelRequestedRef.current = false;
    if (analysisEngine !== initialJob.engine) setAnalysisEngine(initialJob.engine);
    if (localAnalysisProfile !== initialJob.localProfile) setLocalAnalysisProfile(initialJob.localProfile);

    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }

    setIsAnalyzing(true);
    setError(null);
    setBatchUsage(initialJob.usage.totalTokens > 0 ? initialJob.usage : null);
    setBatchChunkCount(
      initialJob.files.reduce((acc, f) => acc + (f.chunkCount || 0), 0)
    );

    let job = { ...initialJob, files: [...initialJob.files] };
    let totalUsage = { ...(job.usage || emptyUsage()) };
    let totalChunkCount = job.files.reduce((acc, f) => acc + (f.chunkCount || 0), 0);
    const importedItems: Bookmark[] = [];
    const pendingUiItems: Bookmark[] = [];
    const completedFileNames: string[] = [];
    const failedNames: string[] = [];
    const failedRowsAll: FailedCsvRow[] = [];
    let thermalState: ThermalRuntimeState = job.thermal
      ? {
          ...job.thermal,
          requestsPerMinute: Math.max(1, Math.min(60, Number(job.thermal.requestsPerMinute || thermalGuard.requestsPerMinute))),
          maxContinuousRunMinutes: Math.max(1, Math.min(120, Number(job.thermal.maxContinuousRunMinutes || thermalGuard.maxContinuousRunMinutes))),
          cooldownSeconds: Math.max(10, Math.min(3600, Number(job.thermal.cooldownSeconds || thermalGuard.cooldownSeconds))),
          enabled: Boolean(job.thermal.enabled),
          autoResume: Boolean(job.thermal.autoResume),
        }
      : initThermalRuntime(thermalGuard);
    job.thermal = thermalState;
    writePersistedCsvJob(job);
    setPendingCsvJob(job);

    const flushImportedItemsToUi = (reason?: string) => {
      if (pendingUiItems.length === 0) return;
      const batch = pendingUiItems.splice(0, pendingUiItems.length);
      onAddBatch(batch);
      if (reason) {
        setAnalyzingStep(reason);
      }
    };

    for (let i = 0; i < job.files.length; i += 1) {
      const fileTask = job.files[i];
      if (fileTask.status === 'completed') continue;

      if (thermalState.enabled) {
        const now = Date.now();
        const windowBudgetMs = thermalState.maxContinuousRunMinutes * 60 * 1000;
        if (thermalState.windowStartedAt <= 0) thermalState.windowStartedAt = now;

        if (thermalState.coolingUntil > now) {
          const restMs = thermalState.coolingUntil - now;
          setAnalyzingStep(`保温模式冷却中，剩余 ${Math.ceil(restMs / 1000)} 秒...`);
          if (!thermalState.autoResume) {
            setError('长任务保温模式已触发冷却暂停，请稍后点击“继续任务”。');
            job.thermal = thermalState;
            writePersistedCsvJob(job);
            setPendingCsvJob(job);
            break;
          }
          await waitWithAbort(restMs);
          thermalState.windowStartedAt = Date.now();
          thermalState.coolingUntil = 0;
        }

        const activeWindowMs = now - thermalState.windowStartedAt;
        if (activeWindowMs >= windowBudgetMs) {
          thermalState.coolingUntil = now + thermalState.cooldownSeconds * 1000;
          job.thermal = thermalState;
          job.updatedAt = now;
          writePersistedCsvJob(job);
          setPendingCsvJob(job);
          setAnalyzingStep(`达到保温阈值，自动冷却 ${thermalState.cooldownSeconds} 秒...`);
          if (!thermalState.autoResume) {
            setError('长任务保温模式已触发冷却暂停，请稍后点击“继续任务”。');
            break;
          }
          await waitWithAbort(thermalState.cooldownSeconds * 1000);
          thermalState.windowStartedAt = Date.now();
          thermalState.coolingUntil = 0;
        }

        const minIntervalMs = Math.ceil(60000 / Math.max(1, thermalState.requestsPerMinute));
        if (thermalState.lastRequestStartedAt > 0) {
          const elapsedSinceLastStart = Date.now() - thermalState.lastRequestStartedAt;
          if (elapsedSinceLastStart < minIntervalMs) {
            const waitMs = minIntervalMs - elapsedSinceLastStart;
            setAnalyzingStep(`保温模式限速中，等待 ${Math.ceil(waitMs / 1000)} 秒...`);
            await waitWithAbort(waitMs);
          }
        }
      }

      setAnalyzingStep(`${analysisEngine === 'local' ? '本地模型' : '云端模型'}处理中: ${fileTask.name} (${i + 1}/${job.files.length})`);
      if (thermalState.enabled) thermalState.lastRequestStartedAt = Date.now();
      job.files[i] = { ...fileTask, status: 'processing', error: undefined };
      job.thermal = thermalState;
      job.updatedAt = Date.now();
      writePersistedCsvJob(job);
      setPendingCsvJob(job);

      try {
        const processed = await processSingleCsvContent(fileTask.content, fileTask.name);
        const deduped = dedupeImportItems(processed.items);
        if (deduped.unique.length > 0) {
          if (origin === 'automation') {
            pendingUiItems.push(...deduped.unique);
            setPreviewItems(prev => [...deduped.unique.slice(-24), ...prev].slice(0, 120));
          } else {
            setPendingBatchItems(prev => {
              const merged = dedupeImportItems([...prev, ...deduped.unique]).unique;
              setPreviewItems(merged.slice(0, 120));
              return merged;
            });
          }
          importedItems.push(...deduped.unique);
        }
        totalUsage = addUsage(totalUsage, processed.usage);
        totalChunkCount += processed.chunkCount;
        job.files[i] = {
          ...job.files[i],
          status: 'completed',
          itemCount: deduped.unique.length,
          chunkCount: processed.chunkCount,
        };
        job.completedFiles += 1;
        completedFileNames.push(fileTask.name);
        job.processedItems += deduped.unique.length;
        job.usage = totalUsage;
        job.thermal = thermalState;
        job.updatedAt = Date.now();
        writePersistedCsvJob(job);
        setPendingCsvJob(job);
        if (processed.failedRows.length > 0) {
          failedRowsAll.push(...processed.failedRows);
        }

        setBatchChunkCount(totalChunkCount);
        if (usageHasValue(totalUsage)) {
          setBatchUsage(totalUsage);
          const model = processed.model || (analysisEngine === 'local' ? 'ollama-local' : 'glm-4.7-flash');
          setLastUsage({ usage: totalUsage, source: 'csv', model });
          appendUsageLog(totalUsage, 'csv', model, `csv-${job.id}`);
        }
        if (deduped.merged > 0) {
          setAnalyzingStep(`已合并当前文件内重复项 ${deduped.merged} 条；库内重复将自动覆盖。`);
        }
        if (origin === 'automation' && pendingUiItems.length >= IMPORT_UI_FLUSH_SIZE) {
          flushImportedItemsToUi(`正在批量写入知识库... 已缓存 ${importedItems.length} 条`);
          await waitWithAbort(16);
        }
      } catch (err: any) {
        const errMsg = err instanceof Error ? err.message : String(err || 'Unknown CSV error');
        if (cancelRequestedRef.current || isAbortLikeError(err)) {
          job.files[i] = { ...job.files[i], status: 'pending', error: undefined };
          job.thermal = thermalState;
          job.updatedAt = Date.now();
          writePersistedCsvJob(job);
          setPendingCsvJob(job);
          break;
        }
        job.files[i] = { ...job.files[i], status: 'failed', error: errMsg };
        job.failedFiles += 1;
        job.thermal = thermalState;
        job.updatedAt = Date.now();
        writePersistedCsvJob(job);
        setPendingCsvJob(job);
        failedNames.push(fileTask.name);
      }

      if (cancelRequestedRef.current) {
        break;
      }
      await waitWithAbort(300);
    }

    if (origin === 'automation') {
      flushImportedItemsToUi(importedItems.length > 0 ? `知识库已写入 ${importedItems.length} 条` : undefined);
    } else if (importedItems.length > 0) {
      setAnalyzingStep(`解析完成，待保存 ${importedItems.length} 条到知识库`);
    }

    setCollectionTitle(`Imported from ${job.files.length} CSV file(s)`);
    if (failedNames.length > 0) {
      setError(`部分文件失败但已继续处理。失败 ${failedNames.length} 个：${failedNames.slice(0, 4).join(', ')}${failedNames.length > 4 ? ' ...' : ''}`);
    }
    if (failedRowsAll.length > 0) {
      exportFailedCsvSummary(failedRowsAll);
    }

    const hasPending = job.files.some(f => f.status === 'pending' || f.status === 'processing');
    const cancelled = cancelRequestedRef.current;
    if (!hasPending) {
      writePersistedCsvJob(null);
      setPendingCsvJob(null);
      if (!cancelled) {
        playNotificationTone('batch');
      }
    } else {
      job.thermal = thermalState;
      job.updatedAt = Date.now();
      writePersistedCsvJob(job);
      setPendingCsvJob(job);
    }
    setIsAnalyzing(false);
    setAnalyzingStep('');
    abortRef.current = null;
    return {
      importedItems,
      completedFiles: completedFileNames,
      failedFiles: failedNames,
      cancelled,
    };
  };

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    try {
      await importCsvFiles(Array.from(files as FileList) as File[], 'manual');
    } catch (err: any) {
      setIsAnalyzing(false);
      setAnalyzingStep('');
      setError(err instanceof Error ? err.message : t('csvParseFailed'));
    } finally {
      e.target.value = '';
    }
  };

  const runAutomatedDirectoryScan = async (
    kind: AutoWorkflowKind,
    config: AutoWorkflowConfig,
    directoryHandle: any,
    directoryName: string,
    setStatus: React.Dispatch<React.SetStateAction<string>>
  ) => {
    if (directoryHandle?.queryPermission) {
      const permission = await directoryHandle.queryPermission({ mode: 'read' });
      if (permission !== 'granted') {
        setStatus(kind === 'xhs' ? '小红书自动化目录权限已失效，请重新选择目录' : '自动化目录权限已失效，请重新选择目录');
        return;
      }
    }

    const folderLabel = kind === 'xhs' ? '小红书 CSV 目录' : 'CSV 目录';
    const waitingLabel = kind === 'xhs' ? '小红书自动化待命中' : '自动化待命中';
    const foundLabel = kind === 'xhs' ? '发现新小红书 CSV' : '发现新 CSV';
    const doneLabel = kind === 'xhs' ? '小红书自动化完成' : '自动化完成';
    const errorLabel = kind === 'xhs' ? '小红书自动化异常' : '自动化异常';

    setStatus(`扫描目录中：${directoryName || folderLabel}`);
    const files = await collectCsvFilesFromDirectory(directoryHandle);
    const seen = new Set(readSeenAutoWorkflowKeys(kind));
    const newFiles = files.filter((file) => !seen.has(buildAutoWorkflowFileKey(file)));
    if (newFiles.length === 0) {
      setStatus(`${waitingLabel}：${directoryName || folderLabel}`);
      return;
    }

    setStatus(`${foundLabel} ${newFiles.length} 个，开始自动导入`);
    try {
      const result = await importCsvFiles(newFiles, 'automation');
      if (result.cancelled) {
        setStatus(`${kind === 'xhs' ? '小红书自动化已取消' : '自动化已取消'}：保留未完成任务，稍后可继续`);
        return;
      }
      const completedKeys = newFiles
        .filter((file) => result.completedFiles.includes(file.name))
        .map((file) => buildAutoWorkflowFileKey(file));
      if (completedKeys.length > 0) {
        writeSeenAutoWorkflowKeys(kind, [...Array.from(seen), ...completedKeys]);
      }
      setStatus(`${doneLabel}：成功 ${result.completedFiles.length}，失败 ${result.failedFiles.length}`);
      if (result.importedItems.length > 0 && onAutomatedBatchComplete) {
        setAnalyzingStep(kind === 'xhs' ? '小红书自动化后处理：低质量重分析 + 快照' : '自动化后处理：低质量重分析 + 快照');
        await onAutomatedBatchComplete(result.importedItems, {
          autoReanalyze: config.autoReanalyze,
          autoSnapshot: config.autoSnapshot,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || (kind === 'xhs' ? '小红书自动化导入失败' : '自动化导入失败'));
      setStatus(`${errorLabel}：${msg}`);
    }
  };

  useEffect(() => {
    if (!autoWorkflow.enabled || !autoDirectoryHandle) return;
    let cancelled = false;
    let running = false;

    const scan = async () => {
      if (running || cancelled || isAnalyzing || pendingCsvJob || autoWorkflowRunLockRef.current) return;
      autoWorkflowRunLockRef.current = 'csv';
      running = true;
      try {
        await runAutomatedDirectoryScan('csv', autoWorkflow, autoDirectoryHandle, autoDirectoryName, setAutoWorkflowStatus);
      } finally {
        autoWorkflowRunLockRef.current = null;
        running = false;
      }
    };

    setAutoWorkflowStatus(`自动化已启用：将在 ${autoWorkflow.pollSeconds} 秒后扫描${autoDirectoryName ? `（${autoDirectoryName}）` : ''}`);
    const timer = window.setInterval(scan, autoWorkflow.pollSeconds * 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [autoWorkflow.enabled, autoWorkflow.pollSeconds, autoDirectoryHandle, autoDirectoryName, isAnalyzing, pendingCsvJob]);

  useEffect(() => {
    if (!xhsAutoWorkflow.enabled || !xhsAutoDirectoryHandle) return;
    let cancelled = false;
    let running = false;

    const scan = async () => {
      if (running || cancelled || isAnalyzing || pendingCsvJob || autoWorkflowRunLockRef.current) return;
      autoWorkflowRunLockRef.current = 'xhs';
      running = true;
      try {
        await runAutomatedDirectoryScan('xhs', xhsAutoWorkflow, xhsAutoDirectoryHandle, xhsAutoDirectoryName, setXhsAutoWorkflowStatus);
      } finally {
        autoWorkflowRunLockRef.current = null;
        running = false;
      }
    };

    setXhsAutoWorkflowStatus(`小红书自动化已启用：将在 ${xhsAutoWorkflow.pollSeconds} 秒后扫描${xhsAutoDirectoryName ? `（${xhsAutoDirectoryName}）` : ''}`);
    const timer = window.setInterval(scan, xhsAutoWorkflow.pollSeconds * 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [xhsAutoWorkflow.enabled, xhsAutoWorkflow.pollSeconds, xhsAutoDirectoryHandle, xhsAutoDirectoryName, isAnalyzing, pendingCsvJob]);


  return (
    <div className="max-w-2xl mx-auto space-y-8 animate-in slide-in-from-bottom-4 duration-500 pb-20">
      <header className="text-center">
        <h2 className="text-3xl font-bold text-[#17171B] mb-2">{t('importTitle')}</h2>
        <p className="text-slate-500">{t('importSub')}</p>
        <div className="mt-4 flex flex-col sm:flex-row items-center justify-center gap-2">
          <span className="text-xs text-slate-500 uppercase tracking-wide">{t('aiEngine')}</span>
          <select
            className="bg-white border border-[#C9C1AE] rounded-lg px-3 py-1.5 text-xs font-bold text-[#17171B]"
            value={analysisEngine}
            onChange={(e) => setAnalysisEngine(e.target.value as AnalysisEngine)}
          >
            <option value="cloud">{t('engineCloud')}</option>
            <option value="local">{t('engineLocal')}</option>
          </select>
          {analysisEngine === 'local' && (
            <>
              <span className="text-xs text-slate-500 uppercase tracking-wide">{t('localProfile')}</span>
              <select
                className="bg-white border border-[#C9C1AE] rounded-lg px-3 py-1.5 text-xs font-bold text-[#17171B]"
                value={localAnalysisProfile}
                onChange={(e) => setLocalAnalysisProfile(e.target.value as LocalAnalysisProfile)}
              >
                <option value="fast">{t('localProfileFast')}</option>
                <option value="balanced">{t('localProfileBalanced')}</option>
              </select>
            </>
          )}
        </div>
        <div className="mt-3 bg-white border border-[#C9C1AE] rounded-xl p-3 text-left">
          <div className="flex items-center justify-between gap-3">
            <p className="text-[10px] uppercase tracking-wide text-slate-400">{t('engineStatus')}</p>
            <div className="flex items-center gap-2">
              <span
                className={`inline-block h-2.5 w-2.5 rounded-full ${
                  analysisEngine === 'cloud'
                    ? 'bg-emerald-500'
                    : localEngineHealth === 'online'
                    ? 'bg-emerald-500'
                    : localEngineHealth === 'checking'
                    ? 'bg-amber-500 animate-pulse'
                    : 'bg-rose-500'
                }`}
              />
              <span className="text-xs font-bold text-[#17171B]">
                {analysisEngine === 'cloud'
                  ? t('engineOnline')
                  : localEngineHealth === 'online'
                  ? t('engineOnline')
                  : localEngineHealth === 'checking'
                  ? t('engineChecking')
                  : t('engineOffline')}
              </span>
            </div>
          </div>
          <div className="mt-2 flex items-center justify-between gap-3">
            <p className="text-[10px] uppercase tracking-wide text-slate-400">{t('currentModel')}</p>
            <p className="text-xs font-bold text-[#17171B] truncate max-w-[65%] text-right" title={analysisEngine === 'local' ? (localModelName || 'N/A') : 'glm-4.7-flash'}>
              {analysisEngine === 'local' ? (localModelName || 'N/A') : 'glm-4.7-flash'}
            </p>
          </div>
        </div>
        <div className="flex justify-center mt-4 bg-white p-1 rounded-xl shadow-inner border border-[#C9C1AE] w-fit mx-auto">
          <button onClick={() => setImportMode('link')} className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${importMode === 'link' ? 'bg-[#17171B] text-white' : 'text-slate-400'}`}>{t('linkOrContent')}</button>
          <button onClick={() => setImportMode('csv')} className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${importMode === 'csv' ? 'bg-[#DFA8CA] text-white' : 'text-slate-400'}`}>{t('batchImportCsv')} 📄</button>
          <button onClick={() => setImportMode('xhs')} className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${importMode === 'xhs' ? 'bg-[#E26B8A] text-white' : 'text-slate-400'}`}>{t('xhsPostImport')} 📕</button>
        </div>
        <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3 text-left">
          <div className="bg-white border border-[#C9C1AE] rounded-xl p-3">
            <p className="text-[10px] uppercase tracking-wide text-slate-400">{t('thisRequest')}</p>
            <p className="text-sm font-bold text-[#17171B] mt-1">{lastUsage ? `${lastUsage.usage.totalTokens} tokens` : '--'}</p>
            <p className="text-[10px] text-slate-500 mt-1">
              {lastUsage ? `P:${lastUsage.usage.promptTokens} / C:${lastUsage.usage.completionTokens}` : '--'}
            </p>
          </div>
          <div className="bg-white border border-[#C9C1AE] rounded-xl p-3">
            <p className="text-[10px] uppercase tracking-wide text-slate-400">{t('todayTotal')}</p>
            <p className="text-sm font-bold text-[#17171B] mt-1">{todayUsage.totalTokens} tokens</p>
            <p className="text-[10px] text-slate-500 mt-1">P:{todayUsage.promptTokens} / C:{todayUsage.completionTokens}</p>
          </div>
          <div className="bg-white border border-[#C9C1AE] rounded-xl p-3">
            <p className="text-[10px] uppercase tracking-wide text-slate-400">{t('currentBatch')}</p>
            <p className="text-sm font-bold text-[#17171B] mt-1">{batchUsage ? `${batchUsage.totalTokens} tokens` : '--'}</p>
            <p className="text-[10px] text-slate-500 mt-1">{t('chunkRequests')}: {batchChunkCount || 0}</p>
          </div>
        </div>
        <div className="mt-3">
          <button
            type="button"
            onClick={() => setShowPreferencePanel(v => !v)}
            className="px-3 py-2 text-xs font-bold rounded-lg border border-[#C9C1AE] bg-white text-[#17171B] hover:bg-[#E7D26F]"
          >
            {showPreferencePanel ? t('hidePreferenceSettings') : t('preferenceSettings')}
          </button>
        </div>
        {showPreferencePanel && (
          <div className="mt-3 bg-white border border-[#C9C1AE] rounded-xl p-3 text-left space-y-3">
            <div className="text-[11px] text-slate-500 leading-4 bg-[#E7D26F] border border-[#C9C1AE] rounded-lg p-2">
              {t('prefIntro')}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label className="text-xs text-slate-600">
                <HintLabel text={t('focusGoals')} hint={t('focusGoalsHint')} />
                <input
                  type="text"
                  className="mt-1 w-full px-2 py-1.5 rounded border border-[#C9C1AE] text-xs"
                  value={preferences.focusGoals.join(', ')}
                  onChange={(e) => setPreferences(prev => ({ ...prev, focusGoals: parseCommaList(e.target.value) }))}
                />
              </label>
              <label className="text-xs text-slate-600">
                <HintLabel text={t('weeklyLearningHours')} hint={t('weeklyLearningHoursHint')} />
                <input
                  type="number"
                  min={1}
                  max={40}
                  className="mt-1 w-full px-2 py-1.5 rounded border border-[#C9C1AE] text-xs"
                  value={preferences.weeklyLearningHours}
                  onChange={(e) => setPreferences(prev => ({ ...prev, weeklyLearningHours: Math.max(1, Number(e.target.value || 1)) }))}
                />
              </label>
              <label className="text-xs text-slate-600">
                <HintLabel text={t('prioritizedSkills')} hint={t('prioritizedSkillsHint')} />
                <input
                  type="text"
                  className="mt-1 w-full px-2 py-1.5 rounded border border-[#C9C1AE] text-xs"
                  value={preferences.prioritizedSkills.join(', ')}
                  onChange={(e) => setPreferences(prev => ({ ...prev, prioritizedSkills: parseCommaList(e.target.value) }))}
                />
              </label>
              <label className="text-xs text-slate-600">
                <HintLabel text={t('prioritizedTopics')} hint={t('prioritizedTopicsHint')} />
                <input
                  type="text"
                  className="mt-1 w-full px-2 py-1.5 rounded border border-[#C9C1AE] text-xs"
                  value={preferences.prioritizedTopics.join(', ')}
                  onChange={(e) => setPreferences(prev => ({ ...prev, prioritizedTopics: parseCommaList(e.target.value) }))}
                />
              </label>
              <label className="text-xs text-slate-600">
                <HintLabel text={t('avoidTopics')} hint={t('avoidTopicsHint')} />
                <input
                  type="text"
                  className="mt-1 w-full px-2 py-1.5 rounded border border-[#C9C1AE] text-xs"
                  value={preferences.avoidTopics.join(', ')}
                  onChange={(e) => setPreferences(prev => ({ ...prev, avoidTopics: parseCommaList(e.target.value) }))}
                />
              </label>
              <label className="text-xs text-slate-600">
                <HintLabel text={t('actionStyle')} hint={t('actionStyleHint')} />
                <select
                  className="mt-1 w-full px-2 py-1.5 rounded border border-[#C9C1AE] text-xs"
                  value={preferences.preferredActionStyle}
                  onChange={(e) => setPreferences(prev => ({ ...prev, preferredActionStyle: e.target.value as UserPreferenceProfile['preferredActionStyle'] }))}
                >
                  <option value="concise">{t('concise')}</option>
                  <option value="checklist">{t('checklist')}</option>
                </select>
              </label>
            </div>
            <div>
              <p className="text-[11px] text-slate-500 mb-1">
                <HintLabel text={t('actionTierMix')} hint={t('actionTierMixHint')} />
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {(['none', 'light', 'strict'] as const).map((tierKey) => (
                  <label key={tierKey} className="text-xs text-slate-600">
                    {t(`actionTier${tierKey.charAt(0).toUpperCase()}${tierKey.slice(1)}`)}
                    <input
                      type="number"
                      min={0}
                      max={100}
                      className="mt-1 w-full px-2 py-1.5 rounded border border-[#C9C1AE] text-xs"
                      value={preferences.actionTierRatios[tierKey]}
                      onChange={(e) =>
                        setPreferences((prev) => ({
                          ...prev,
                          actionTierRatios: {
                            ...prev.actionTierRatios,
                            [tierKey]: Math.max(0, Math.min(100, Number(e.target.value || 0))),
                          },
                        }))
                      }
                      onBlur={() =>
                        setPreferences((prev) => ({
                          ...prev,
                          actionTierRatios: normalizeActionTierRatios(prev.actionTierRatios),
                        }))
                      }
                    />
                  </label>
                ))}
              </div>
              <div className="mt-1 text-[10px] text-slate-500">
                {t('actionTierTotal')}: {(
                  Number(preferences.actionTierRatios.none || 0) +
                  Number(preferences.actionTierRatios.light || 0) +
                  Number(preferences.actionTierRatios.strict || 0)
                ).toFixed(0)}%
              </div>
            </div>
            <div>
              <p className="text-[11px] text-slate-500 mb-1">
                <HintLabel text={t('pathWeights')} hint={t('pathWeightsHint')} />
              </p>
              <div className="flex flex-wrap items-center gap-2 mb-2">
                <input
                  type="text"
                  placeholder={t('addPathKey')}
                  className="px-2 py-1.5 rounded border border-[#C9C1AE] text-xs"
                  value={newPathKey}
                  onChange={(e) => setNewPathKey(e.target.value)}
                />
                <button
                  type="button"
                  onClick={addPathWeightKey}
                  className="px-2 py-1.5 text-xs rounded-lg bg-[#17171B] text-white"
                >
                  {t('add')}
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {Object.keys(preferences.pathWeights).sort().map(path => (
                  <div key={path} className="flex items-end gap-2">
                    <label className="text-xs text-slate-600 flex-1">
                      {path}
                      <input
                        type="number"
                        min={1}
                        max={5}
                        className="mt-1 w-full px-2 py-1.5 rounded border border-[#C9C1AE] text-xs"
                        value={preferences.pathWeights[path]}
                        onChange={(e) =>
                          setPreferences(prev => ({
                            ...prev,
                            pathWeights: {
                              ...prev.pathWeights,
                              [path]: Math.max(1, Math.min(5, Number(e.target.value || 3))),
                            },
                          }))
                        }
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => removePathWeightKey(path)}
                      className="px-2 py-1.5 text-xs rounded-lg bg-red-50 text-red-600 border border-red-200"
                    >
                      {t('delete')}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </header>

      <div className="bg-white p-8 rounded-3xl shadow-xl border border-[#C9C1AE] relative overflow-hidden">
        {isAnalyzing && (
          <div className="absolute inset-0 bg-white/80 backdrop-blur-sm z-50 flex flex-col items-center justify-center p-6 text-center">
            <div className="w-10 h-10 border-4 border-[#17171B] border-t-transparent rounded-full animate-spin"></div>
            <p className="mt-4 text-[#17171B] font-bold animate-pulse">
              {analysisEngine === 'local' ? t('analyzingEngineLocal') : t('analyzingEngine')}
            </p>
            <p className="text-xs text-slate-500 mt-2">{analyzingStep || t('analyzing')}</p>
            <p className="text-[10px] text-slate-400 mt-1">{t('waiting')} {elapsedSeconds}s...</p>
            <button
              type="button"
              onClick={requestCancelCurrentRun}
              className="mt-4 px-4 py-2 text-xs font-bold rounded-lg bg-slate-200 text-slate-600 hover:bg-slate-300 transition-colors"
            >
              {t('cancel')}
            </button>
          </div>
        )}

        {backgroundRefineState && (backgroundRefineState.active || backgroundRefineState.completed > 0) && (
          <div className="mb-4 rounded-2xl border border-[#C9C1AE] bg-[#F8F6EE] p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-bold text-[#17171B]">
                  {backgroundRefineState.active ? '后台精修中' : '后台精修已完成'}
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  {backgroundRefineState.active
                    ? `已完成 ${backgroundRefineState.done}/${backgroundRefineState.total}`
                    : `最近一轮已完成 ${backgroundRefineState.completed} 条精修`}
                </p>
                {backgroundRefineState.status && (
                  <p className="mt-1 text-[11px] text-[#17171B]/70">{backgroundRefineState.status}</p>
                )}
              </div>
              {backgroundRefineState.active && (
                <div className="min-w-[88px] text-right">
                  <p className="text-lg font-black text-[#17171B]">
                    {backgroundRefineState.total > 0
                      ? `${Math.round((backgroundRefineState.done / backgroundRefineState.total) * 100)}%`
                      : '0%'}
                  </p>
                </div>
              )}
            </div>
            {backgroundRefineState.active && (
              <div className="mt-3 h-2 rounded-full bg-[#E5DECD] overflow-hidden">
                <div
                  className="h-full bg-[#17171B] transition-all duration-300"
                  style={{
                    width: `${
                      backgroundRefineState.total > 0
                        ? Math.max(4, (backgroundRefineState.done / backgroundRefineState.total) * 100)
                        : 4
                    }%`,
                  }}
                />
              </div>
            )}
          </div>
        )}

        {importMode === 'link' && (
          <form onSubmit={handleImport} className="space-y-4">
            <div className="flex gap-2 relative" ref={inputContainerRef}>
              <select
                className="bg-slate-50 border border-[#C9C1AE] rounded-xl px-4 py-3 text-sm font-bold text-[#17171B] focus:ring-2 focus:ring-[#17171B] outline-none"
                value={platform}
                onChange={(e) => setPlatform(e.target.value as Platform)}
              >
                <option value="bilibili">Bilibili</option>
                <option value="youtube">YouTube</option>
                <option value="xiaohongshu">Xiaohongshu</option>
                <option value="generic">Generic</option>
              </select>
              <div className="flex-1 relative">
                <input
                  type="text"
                  placeholder={t('pasteLinkOrText')}
                  className="w-full bg-slate-50 border border-[#C9C1AE] rounded-xl px-4 py-3 text-sm focus:ring-2 focus:ring-[#17171B] outline-none"
                  value={input}
                  onFocus={() => setShowHistory(true)}
                  onChange={(e) => setInput(e.target.value)}
                />
                {showHistory && history.length > 0 && (
                  <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-[#C9C1AE] rounded-xl shadow-2xl z-[120] py-2 animate-in fade-in slide-in-from-top-1 overflow-hidden">
                    <div className="px-3 py-1 text-[9px] font-bold text-[#17171B] uppercase tracking-widest border-b border-slate-50 mb-1">{t('historyLinks')} (10)</div>
                    {history.map((term, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => { setInput(term); setShowHistory(false); }}
                        className="w-full text-left px-4 py-2 text-xs text-slate-500 hover:bg-[#E7D26F] hover:text-[#17171B] truncate transition-colors"
                      >
                        🔗 {term}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <button
              type="submit"
              disabled={isAnalyzing || !input.trim()}
              className={`w-full py-3 rounded-xl font-bold text-white transition-all ${isAnalyzing || !input.trim() ? 'bg-slate-300 cursor-not-allowed' : 'bg-[#17171B] hover:bg-[#17171B] shadow-lg shadow-[#C9C1AE] active:scale-[0.98]'}`}
            >
              {isAnalyzing ? t('analyzing') : t('requestNow')}
            </button>
          </form>
        )}

        {importMode === 'csv' && (
          <div className="mt-4">
            <h3 className="text-lg font-bold text-[#17171B] mb-1">{t('batchImportCsv')}</h3>
            <div className="mb-3 rounded-2xl border border-[#C9C1AE] bg-[#F8F6EE] p-4">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                <div>
                  <h4 className="text-sm font-bold text-[#17171B]">应用内自动化</h4>
                  <p className="mt-1 text-xs text-slate-600">
                    保持当前页面打开时，自动扫描目录中的新 CSV，完成导入后继续做低质量重分析，并缓存最近一次快照。
                  </p>
                  <p className="mt-2 text-[11px] text-[#17171B]/70">状态：{autoWorkflowStatus}</p>
                  {autoDirectoryName && (
                    <p className="mt-1 text-[11px] text-[#17171B]/70">目录：{autoDirectoryName}</p>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 min-w-[280px]">
                  <label className="inline-flex items-center gap-2 text-[11px] text-[#17171B]">
                    <input
                      type="checkbox"
                      checked={autoWorkflow.enabled}
                      onChange={(e) => setAutoWorkflow(prev => ({ ...prev, enabled: e.target.checked }))}
                      className="w-4 h-4"
                    />
                    启用自动导入
                  </label>
                  <label className="inline-flex items-center gap-2 text-[11px] text-[#17171B]">
                    <input
                      type="checkbox"
                      checked={autoWorkflow.autoReanalyze}
                      onChange={(e) => setAutoWorkflow(prev => ({ ...prev, autoReanalyze: e.target.checked }))}
                      className="w-4 h-4"
                    />
                    自动重分析低质量项
                  </label>
                  <label className="inline-flex items-center gap-2 text-[11px] text-[#17171B]">
                    <input
                      type="checkbox"
                      checked={autoWorkflow.autoSnapshot}
                      onChange={(e) => setAutoWorkflow(prev => ({ ...prev, autoSnapshot: e.target.checked }))}
                      className="w-4 h-4"
                    />
                    自动缓存快照
                  </label>
                  <label className="text-[11px] text-[#17171B]">
                    扫描间隔（秒）
                    <input
                      type="number"
                      min={15}
                      max={3600}
                      value={autoWorkflow.pollSeconds}
                      onChange={(e) =>
                        setAutoWorkflow(prev => ({
                          ...prev,
                          pollSeconds: Math.max(15, Math.min(3600, Number(e.target.value || 15))),
                        }))
                      }
                      className="mt-1 w-full rounded-lg border border-[#C9C1AE] bg-white px-2 py-1 text-xs"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => pickAutoWorkflowFolder('csv')}
                    className="px-3 py-2 rounded-lg text-xs font-semibold border border-[#C9C1AE] bg-white text-[#17171B] hover:bg-[#E7D26F]"
                  >
                    选择自动化目录
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      writeSeenAutoWorkflowKeys('csv', []);
                      setAutoWorkflowStatus('已清空自动化已处理记录');
                    }}
                    className="px-3 py-2 rounded-lg text-xs font-semibold border border-[#C9C1AE] bg-white text-[#17171B] hover:bg-[#E7D26F]"
                  >
                    清空已处理记录
                  </button>
                  <button
                    type="button"
                    onClick={() => clearAutoWorkflowFolder('csv')}
                    className="px-3 py-2 rounded-lg text-xs font-semibold border border-[#C9C1AE] bg-white text-[#17171B] hover:bg-[#E7D26F] sm:col-span-2"
                  >
                    移除自动化目录
                  </button>
                </div>
              </div>
            </div>
            <div className="mb-3 rounded-xl border border-[#C9C1AE] bg-[#F8F6EE] p-3">
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs font-bold text-[#17171B]">长任务保温模式</p>
                <label className="inline-flex items-center gap-2 text-xs text-[#17171B]">
                  <input
                    type="checkbox"
                    checked={thermalGuard.enabled}
                    onChange={(e) => setThermalGuard(prev => ({ ...prev, enabled: e.target.checked }))}
                    className="w-4 h-4"
                  />
                  启用
                </label>
              </div>
              <p className="mt-1 text-[10px] text-slate-500">
                自动限速 + 连续高负载阈值暂停 + 断点续跑。温度阈值采用连续运行时长代理（浏览器无法直接读硬件温度）。
              </p>
              <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label className="text-[11px] text-[#17171B]">
                  每分钟请求数
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={thermalGuard.requestsPerMinute}
                    onChange={(e) =>
                      setThermalGuard(prev => ({
                        ...prev,
                        requestsPerMinute: Math.max(1, Math.min(60, Number(e.target.value || 1))),
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-[#C9C1AE] bg-white px-2 py-1 text-xs"
                  />
                </label>
                <label className="text-[11px] text-[#17171B]">
                  连续高负载阈值（分钟）
                  <input
                    type="number"
                    min={1}
                    max={120}
                    value={thermalGuard.maxContinuousRunMinutes}
                    onChange={(e) =>
                      setThermalGuard(prev => ({
                        ...prev,
                        maxContinuousRunMinutes: Math.max(1, Math.min(120, Number(e.target.value || 1))),
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-[#C9C1AE] bg-white px-2 py-1 text-xs"
                  />
                </label>
                <label className="text-[11px] text-[#17171B]">
                  冷却时长（秒）
                  <input
                    type="number"
                    min={10}
                    max={3600}
                    value={thermalGuard.cooldownSeconds}
                    onChange={(e) =>
                      setThermalGuard(prev => ({
                        ...prev,
                        cooldownSeconds: Math.max(10, Math.min(3600, Number(e.target.value || 10))),
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-[#C9C1AE] bg-white px-2 py-1 text-xs"
                  />
                </label>
                <label className="inline-flex items-center gap-2 text-[11px] text-[#17171B] mt-5 sm:mt-0">
                  <input
                    type="checkbox"
                    checked={thermalGuard.autoResume}
                    onChange={(e) => setThermalGuard(prev => ({ ...prev, autoResume: e.target.checked }))}
                    className="w-4 h-4"
                  />
                  冷却后自动继续
                </label>
              </div>
            </div>
            {pendingCsvJob && (
              <div className="mb-3 p-3 rounded-xl border border-[#C9C1AE] bg-[#F8F6EE] text-xs text-[#17171B]">
                <p className="font-bold">
                  检测到未完成 CSV 任务：已完成 {pendingCsvJob.completedFiles}/{pendingCsvJob.files.length}，失败 {pendingCsvJob.failedFiles}
                </p>
                {pendingCsvJob.thermal?.enabled && (
                  <p className="mt-1 text-[11px] text-slate-600">
                    保温状态：{pendingCsvJob.thermal.coolingUntil > Date.now() ? '冷却中' : '运行中'}，限速 {pendingCsvJob.thermal.requestsPerMinute}/min
                  </p>
                )}
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={() => runPersistedCsvJob(pendingCsvJob)}
                    disabled={isAnalyzing}
                    className={`px-3 py-1.5 rounded-lg font-bold ${isAnalyzing ? 'bg-slate-300 text-slate-500' : 'bg-[#17171B] text-white'}`}
                  >
                    继续任务
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      writePersistedCsvJob(null);
                      setPendingCsvJob(null);
                    }}
                    disabled={isAnalyzing}
                    className="px-3 py-1.5 rounded-lg font-bold border border-[#C9C1AE] bg-white text-[#17171B]"
                  >
                    清除任务
                  </button>
                </div>
              </div>
            )}
            <label className="flex flex-col items-center justify-center w-full h-32 border-2 border-[#17171B] border-dashed rounded-3xl cursor-pointer hover:bg-[#17171B]/10 transition-colors group">
              <div className="flex flex-col items-center justify-center pt-5 pb-6">
                <span className="text-3xl mb-2 group-hover:scale-110 transition-transform">📄</span>
                <p className="text-sm text-[#17171B] font-bold">{t('clickUploadCsv')}</p>
              </div>
              <input type="file" multiple className="hidden" accept=".csv" onChange={handleCsvUpload} disabled={isAnalyzing} />
            </label>
            <p className="text-[10px] text-slate-400 mt-2">
              {analysisEngine === 'local' ? t('csvImportHintLocal') : t('csvImportHint')}
            </p>
          </div>
        )}

        {importMode === 'xhs' && (
          <div className="mt-4">
            <h3 className="text-lg font-bold text-[#17171B] mb-1">{t('xhsPostImport')}</h3>
            <div className="mb-3 rounded-2xl border border-[#C9C1AE] bg-[#F8F6EE] p-4">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                <div>
                  <h4 className="text-sm font-bold text-[#17171B]">小红书应用内自动化</h4>
                  <p className="mt-1 text-xs text-slate-600">
                    保持当前页面打开时，自动扫描目录中的小红书帖子 CSV，完成导入后继续做低质量重分析，并缓存最近一次快照。
                  </p>
                  <p className="mt-2 text-[11px] text-[#17171B]/70">状态：{xhsAutoWorkflowStatus}</p>
                  {xhsAutoDirectoryName && (
                    <p className="mt-1 text-[11px] text-[#17171B]/70">目录：{xhsAutoDirectoryName}</p>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 min-w-[280px]">
                  <label className="inline-flex items-center gap-2 text-[11px] text-[#17171B]">
                    <input
                      type="checkbox"
                      checked={xhsAutoWorkflow.enabled}
                      onChange={(e) => setXhsAutoWorkflow(prev => ({ ...prev, enabled: e.target.checked }))}
                      className="w-4 h-4"
                    />
                    启用自动导入
                  </label>
                  <label className="inline-flex items-center gap-2 text-[11px] text-[#17171B]">
                    <input
                      type="checkbox"
                      checked={xhsAutoWorkflow.autoReanalyze}
                      onChange={(e) => setXhsAutoWorkflow(prev => ({ ...prev, autoReanalyze: e.target.checked }))}
                      className="w-4 h-4"
                    />
                    自动重分析低质量项
                  </label>
                  <label className="inline-flex items-center gap-2 text-[11px] text-[#17171B]">
                    <input
                      type="checkbox"
                      checked={xhsAutoWorkflow.autoSnapshot}
                      onChange={(e) => setXhsAutoWorkflow(prev => ({ ...prev, autoSnapshot: e.target.checked }))}
                      className="w-4 h-4"
                    />
                    自动缓存快照
                  </label>
                  <label className="text-[11px] text-[#17171B]">
                    扫描间隔（秒）
                    <input
                      type="number"
                      min={15}
                      max={3600}
                      value={xhsAutoWorkflow.pollSeconds}
                      onChange={(e) =>
                        setXhsAutoWorkflow(prev => ({
                          ...prev,
                          pollSeconds: Math.max(15, Math.min(3600, Number(e.target.value || 15))),
                        }))
                      }
                      className="mt-1 w-full rounded-lg border border-[#C9C1AE] bg-white px-2 py-1 text-xs"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => pickAutoWorkflowFolder('xhs')}
                    className="px-3 py-2 rounded-lg text-xs font-semibold border border-[#C9C1AE] bg-white text-[#17171B] hover:bg-[#E7D26F]"
                  >
                    选择小红书自动化目录
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      writeSeenAutoWorkflowKeys('xhs', []);
                      setXhsAutoWorkflowStatus('已清空小红书自动化已处理记录');
                    }}
                    className="px-3 py-2 rounded-lg text-xs font-semibold border border-[#C9C1AE] bg-white text-[#17171B] hover:bg-[#E7D26F]"
                  >
                    清空已处理记录
                  </button>
                  <button
                    type="button"
                    onClick={() => clearAutoWorkflowFolder('xhs')}
                    className="px-3 py-2 rounded-lg text-xs font-semibold border border-[#C9C1AE] bg-white text-[#17171B] hover:bg-[#E7D26F] sm:col-span-2"
                  >
                    移除小红书自动化目录
                  </button>
                </div>
              </div>
            </div>
            <div className="mb-3 rounded-xl border border-[#C9C1AE] bg-[#F8F6EE] p-3">
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs font-bold text-[#17171B]">长任务保温模式</p>
                <label className="inline-flex items-center gap-2 text-xs text-[#17171B]">
                  <input
                    type="checkbox"
                    checked={thermalGuard.enabled}
                    onChange={(e) => setThermalGuard(prev => ({ ...prev, enabled: e.target.checked }))}
                    className="w-4 h-4"
                  />
                  启用
                </label>
              </div>
              <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label className="text-[11px] text-[#17171B]">
                  每分钟请求数
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={thermalGuard.requestsPerMinute}
                    onChange={(e) =>
                      setThermalGuard(prev => ({
                        ...prev,
                        requestsPerMinute: Math.max(1, Math.min(60, Number(e.target.value || 1))),
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-[#C9C1AE] bg-white px-2 py-1 text-xs"
                  />
                </label>
                <label className="text-[11px] text-[#17171B]">
                  连续高负载阈值（分钟）
                  <input
                    type="number"
                    min={1}
                    max={120}
                    value={thermalGuard.maxContinuousRunMinutes}
                    onChange={(e) =>
                      setThermalGuard(prev => ({
                        ...prev,
                        maxContinuousRunMinutes: Math.max(1, Math.min(120, Number(e.target.value || 1))),
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-[#C9C1AE] bg-white px-2 py-1 text-xs"
                  />
                </label>
                <label className="text-[11px] text-[#17171B]">
                  冷却时长（秒）
                  <input
                    type="number"
                    min={10}
                    max={3600}
                    value={thermalGuard.cooldownSeconds}
                    onChange={(e) =>
                      setThermalGuard(prev => ({
                        ...prev,
                        cooldownSeconds: Math.max(10, Math.min(3600, Number(e.target.value || 10))),
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-[#C9C1AE] bg-white px-2 py-1 text-xs"
                  />
                </label>
                <label className="inline-flex items-center gap-2 text-[11px] text-[#17171B] mt-5 sm:mt-0">
                  <input
                    type="checkbox"
                    checked={thermalGuard.autoResume}
                    onChange={(e) => setThermalGuard(prev => ({ ...prev, autoResume: e.target.checked }))}
                    className="w-4 h-4"
                  />
                  冷却后自动继续
                </label>
              </div>
            </div>
            {pendingCsvJob && (
              <div className="mb-3 p-3 rounded-xl border border-[#C9C1AE] bg-[#F8F6EE] text-xs text-[#17171B]">
                <p className="font-bold">
                  检测到未完成 CSV 任务：已完成 {pendingCsvJob.completedFiles}/{pendingCsvJob.files.length}，失败 {pendingCsvJob.failedFiles}
                </p>
                {pendingCsvJob.thermal?.enabled && (
                  <p className="mt-1 text-[11px] text-slate-600">
                    保温状态：{pendingCsvJob.thermal.coolingUntil > Date.now() ? '冷却中' : '运行中'}，限速 {pendingCsvJob.thermal.requestsPerMinute}/min
                  </p>
                )}
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={() => runPersistedCsvJob(pendingCsvJob)}
                    disabled={isAnalyzing}
                    className={`px-3 py-1.5 rounded-lg font-bold ${isAnalyzing ? 'bg-slate-300 text-slate-500' : 'bg-[#17171B] text-white'}`}
                  >
                    继续任务
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      writePersistedCsvJob(null);
                      setPendingCsvJob(null);
                    }}
                    disabled={isAnalyzing}
                    className="px-3 py-1.5 rounded-lg font-bold border border-[#C9C1AE] bg-white text-[#17171B]"
                  >
                    清除任务
                  </button>
                </div>
              </div>
            )}
            <label className="flex flex-col items-center justify-center w-full h-32 border-2 border-[#E26B8A] border-dashed rounded-3xl cursor-pointer hover:bg-[#E26B8A]/10 transition-colors group">
              <div className="flex flex-col items-center justify-center pt-5 pb-6">
                <span className="text-3xl mb-2 group-hover:scale-110 transition-transform">📕</span>
                <p className="text-sm text-[#17171B] font-bold">{t('clickUploadXhsCsv')}</p>
              </div>
              <input type="file" multiple className="hidden" accept=".csv" onChange={handleCsvUpload} disabled={isAnalyzing} />
            </label>
            <p className="text-[10px] text-slate-400 mt-2">{t('xhsCsvImportHint')}</p>
          </div>
        )}

        {error && (
          <div className="mt-6 p-4 bg-red-50 border border-red-100 rounded-xl flex items-start gap-3">
            <span className="text-lg">⚠️</span>
            <div className="text-xs text-red-600 font-bold leading-relaxed">{error}</div>
          </div>
        )}
      </div>

      {lastImportedItem && (
        <div className="bg-emerald-50 border border-emerald-100 rounded-2xl p-4 flex items-start gap-3">
          <div className="text-emerald-600 text-lg mt-0.5">✔</div>
          <div className="min-w-0 flex-1">
            <p className="text-xs text-emerald-700 font-bold">{t('importSuccess')}</p>
            <a
              href={lastImportedItem.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-bold text-[#17171B] hover:text-[#17171B] truncate block mt-1"
              title={lastImportedItem.title}
            >
              {lastImportedItem.title}
            </a>
            <p className="text-[10px] text-slate-500 mt-1">
              {lastImportedItem.mainCategory} / {lastImportedItem.subCategory}
            </p>
          </div>
        </div>
      )}

      {pendingBatchItems.length > 0 && (
        <div className="bg-white p-8 rounded-3xl shadow-xl border border-[#C9C1AE] animate-in zoom-in-95 duration-300">
          <div className="flex items-center justify-between mb-6">
            <h3 className="text-xl font-bold text-[#17171B]">{t('parsePreview')} ({pendingBatchItems.length})</h3>
            <button
              onClick={handleSaveBatch}
              className="px-6 py-2 bg-[#17171B] text-[#E7D26F] rounded-xl text-sm font-bold hover:bg-[#17171B] hover:text-white transition-colors shadow-lg shadow-[#C9C1AE]"
            >
              {t('saveToLibrary')}
            </button>
          </div>

          <div className="space-y-4 max-h-[500px] overflow-y-auto pr-2 custom-scrollbar">
            {previewItems.map((item, idx) => (
              <div key={idx} className="p-4 bg-slate-50 rounded-2xl border border-[#C9C1AE] flex gap-4 group">
                {item.platform === 'xiaohongshu' ? (
                  <div
                    className="w-24 h-16 rounded-lg border border-[#C9C1AE] flex items-center justify-center text-[10px] font-black p-2 text-center leading-4"
                    style={{ background: getPathPreviewStyle(item.primaryPath).bg, color: getPathPreviewStyle(item.primaryPath).text }}
                    title={item.title}
                  >
                    <span className="line-clamp-2">{item.title || t('previewNA')}</span>
                  </div>
                ) : item.cover ? (
                  <img
                    src={item.cover}
                    data-fallback-src={
                      (item.customData?.xhsRawCover as string | undefined) ||
                      getCoverFallbackUrl(item.cover) ||
                      getCoverProxyUrl(item.cover)
                    }
                    data-direct-src={
                      (item.customData?.biliDirectCover as string | undefined) ||
                      getDirectCoverUrl(item.cover)
                    }
                    alt=""
                    className="w-24 h-16 object-cover rounded-lg shadow-sm border border-[#C9C1AE]"
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    onError={(e) => {
                      const img = e.currentTarget as HTMLImageElement;
                      const fallbackSrc = img.dataset.fallbackSrc;
                      if (fallbackSrc && !isSameResolvedUrl(img.src, fallbackSrc)) {
                        img.src = fallbackSrc;
                        return;
                      }
                      const directSrc = img.dataset.directSrc;
                      if (directSrc && !isSameResolvedUrl(img.src, directSrc)) {
                        img.src = directSrc;
                        return;
                      }
                      img.style.display = 'none';
                      const fallback = img.nextElementSibling as HTMLDivElement | null;
                      if (fallback) fallback.style.display = 'flex';
                    }}
                  />
                ) : (
                  <div className="w-24 h-16 rounded-lg bg-[#E7D26F] border border-[#C9C1AE] flex flex-col items-center justify-center text-[10px] font-bold text-[#17171B]">
                    {getSketchIcon(item)}
                    <span className="mt-1">{t('noCover')}</span>
                  </div>
                )}
                {item.platform !== 'xiaohongshu' && item.cover && (
                  <div
                    className="w-24 h-16 rounded-lg bg-[#E7D26F] border border-[#C9C1AE] items-center justify-center text-[10px] font-bold text-[#17171B] flex-col"
                    style={{ display: 'none' }}
                  >
                    {getSketchIcon(item)}
                    <span className="mt-1">{t('noCover')}</span>
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-bold text-[#17171B] leading-tight truncate block group-hover:text-[#17171B]"
                    title={item.title}
                  >
                    {item.title}
                  </a>
                  <div className="flex items-center gap-3 mt-1">
                    <span className="text-[10px] font-bold text-white bg-[#17171B] px-2 py-0.5 rounded uppercase">{item.mainCategory}</span>
                    <span className="text-xs text-slate-400">/</span>
                    <span className="text-xs text-slate-600 font-medium">{item.subCategory}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default ImportTool;
