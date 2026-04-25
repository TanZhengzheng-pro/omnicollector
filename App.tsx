

import React, { useState, useEffect, useMemo } from 'react';
import Sidebar from './components/Sidebar';
import Dashboard from './components/Dashboard';
import Library from './components/Library';
import ImportTool from './components/ImportTool';
import LocalReadPanel, { LocalReadSummary } from './components/LocalReadPanel';
import KnowledgeQaPanel from './components/KnowledgeQaPanel';
import { Bookmark, ViewMode, PathConfig, ColumnDefinition, Platform, AnalysisResult } from './types';
import { useI18n } from './i18n';
import {
  calibrateByPreferences,
  DEFAULT_USER_PREFERENCES,
  normalizeActionTierRatios,
  recommendPathByPreferences,
  UserPreferenceProfile
} from './services/preferenceCalibrator';
import { analyzeBatchTitles as analyzeBatchTitlesLocal, analyzeBookmark as analyzeBookmarkLocal, isLocalFallbackLikeText } from './services/ollamaService';
import { playNotificationTone } from './services/audioSignals';
import { saveLatestSnapshot } from './services/localSnapshotStore';
import { ensureRetrievalIndexSeeded, loadStoredBookmarks, saveStoredBookmarks, syncPendingRetrievalJobs } from './services/bookmarkStore';

const DEFAULT_COLUMN_ORDER = [
  'select',
  'cover',
  'title',
  'durationSec',
  'publisher',
  'topics',
  'keyContentOverview',
  'keyTakeaways',
  'recommendedAction',
  'diversion',
  'skills',
  'valueScore',
  'noveltyLevel',
];
const PREFERENCE_STORAGE_KEY = 'omni-user-preferences';
const LEGACY_BOOKMARKS_STORAGE_KEY = 'omni-bookmarks';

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

const normalizeBookmarkForState = (item: Bookmark, existing?: Bookmark): Bookmark => {
  const sourceId = item.sourceId || existing?.sourceId || buildDedupKey(item);
  return {
    ...existing,
    ...item,
    sourceId,
    sourceFingerprint: item.sourceFingerprint || existing?.sourceFingerprint || buildDedupKey(item),
    version: typeof item.version === 'number' ? item.version : existing?.version || 1,
    updatedAt: item.updatedAt || existing?.updatedAt || item.addedAt || Date.now(),
    userEdited: Boolean(item.userEdited ?? existing?.userEdited ?? false),
    indexStatus: item.indexStatus || existing?.indexStatus || 'pending',
    lastIndexedAt: item.lastIndexedAt ?? existing?.lastIndexedAt ?? null,
  };
};

const markBookmarkAsEdited = (bookmark: Bookmark, patch: Partial<Bookmark>): Bookmark => {
  const next = normalizeBookmarkForState({ ...bookmark, ...patch }, bookmark);
  return {
    ...next,
    version: (bookmark.version || 1) + 1,
    updatedAt: Date.now(),
    userEdited: true,
    indexStatus: 'stale',
  };
};

const upsertBookmarksByDedupKey = (current: Bookmark[], incoming: Bookmark[]): Bookmark[] => {
  if (incoming.length === 0) return current;
  const indexByKey = new Map<string, number>();
  current.forEach((b, idx) => indexByKey.set(buildDedupKey(b), idx));
  const next = [...current];
  const prepend: Bookmark[] = [];

  incoming.forEach((item) => {
    const normalizedIncoming = normalizeBookmarkForState(item);
    const key = buildDedupKey(item);
    const existingIdx = indexByKey.get(key);
    if (existingIdx == null) {
      prepend.push(
        normalizeBookmarkForState({
          ...normalizedIncoming,
          indexStatus: normalizedIncoming.indexStatus || 'pending',
          userEdited: normalizedIncoming.userEdited ?? false,
          updatedAt: normalizedIncoming.updatedAt || normalizedIncoming.addedAt || Date.now(),
        })
      );
      return;
    }
    const existing = next[existingIdx];
    next[existingIdx] = normalizeBookmarkForState(
      {
        ...existing,
        ...normalizedIncoming,
        id: existing.id,
        customData: existing.customData || normalizedIncoming.customData,
        sourceId: existing.sourceId || normalizedIncoming.sourceId,
        tags: existing.userEdited ? existing.tags : normalizedIncoming.tags,
        topics: existing.userEdited ? existing.topics : normalizedIncoming.topics,
        skills: existing.userEdited ? existing.skills : normalizedIncoming.skills,
      },
      existing
    );
  });

  return prepend.length > 0 ? [...prepend, ...next] : next;
};

const INITIAL_BOOKMARKS: Bookmark[] = [
  {
    id: '1',
    url: 'https://www.bilibili.com/video/BV1...',
    title: 'Advanced React Patterns in 2024',
    platform: 'bilibili',
    mainCategory: 'Technology',
    subCategory: 'Frontend Development',
    tags: ['React', 'Frontend', 'Programming', 'JavaScript', 'Performance'],
    summary: 'Deep dive into modern web component patterns and rendering performance optimization.',
    addedAt: Date.now() - 86400000 * 2,
    cover: 'https://placehold.co/600x400/6366f1/ffffff?text=React',
    author: 'Code Archive',
    duration: '45:12',
    stats: '120w',
    diversionTags: ['Deep Learning'],
    customData: {}
  }
];

const App: React.FC = () => {
  const { t } = useI18n();
  const [view, setView] = useState<ViewMode | string>(ViewMode.DASHBOARD);
  const [globalFilter, setGlobalFilter] = useState('');
  const [isSidebarOpen, setIsSidebarOpen] = useState(false); // New state for sidebar visibility
  const [localBookmarks, setLocalBookmarks] = useState<Bookmark[]>([]);
  const [localSummary, setLocalSummary] = useState<LocalReadSummary | null>(null);
  const [localLoading, setLocalLoading] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [useLocalAsSource, setUseLocalAsSource] = useState(false);
  const [bookmarkStoreReady, setBookmarkStoreReady] = useState(false);

  const [bookmarks, setBookmarks] = useState<Bookmark[]>(() => {
    const saved = localStorage.getItem(LEGACY_BOOKMARKS_STORAGE_KEY);
    return saved ? JSON.parse(saved) : INITIAL_BOOKMARKS;
  });
  const bookmarksRef = React.useRef<Bookmark[]>(bookmarks);
  const retrievalSyncRunningRef = React.useRef(false);
  const retrievalSyncQueuedRef = React.useRef(false);

  const [pathConfigs, setPathConfigs] = useState<Record<string, PathConfig>>(() => {
    const saved = localStorage.getItem('omni-path-configs');
    const configs = saved ? JSON.parse(saved) : {};
    if (!configs[ViewMode.LIBRARY]) {
      configs[ViewMode.LIBRARY] = { pathName: ViewMode.LIBRARY, columns: [], columnOrder: DEFAULT_COLUMN_ORDER };
    } else if (Array.isArray(configs[ViewMode.LIBRARY].columnOrder)) {
      const oldDefault = ['select', 'actions', 'cover', 'title', 'diversion', 'author', 'mainCategory', 'stats', 'tags', 'info'];
      if (configs[ViewMode.LIBRARY].columnOrder.join('|') === oldDefault.join('|')) {
        configs[ViewMode.LIBRARY].columnOrder = DEFAULT_COLUMN_ORDER;
      } else {
        const base = configs[ViewMode.LIBRARY].columnOrder.filter((id: string) => id !== 'actions');
        if (!base.includes('cover')) {
          const idx = base.indexOf('select');
          if (idx >= 0) base.splice(idx + 1, 0, 'cover');
          else base.unshift('cover');
        }
        if (!base.includes('diversion')) {
          const idx = base.indexOf('primaryPath');
          if (idx >= 0) base.splice(idx + 1, 0, 'diversion');
          else base.push('diversion');
        }
        configs[ViewMode.LIBRARY].columnOrder = base;
      }
    }
    return configs;
  });

  const [diversionTabs, setDiversionTabs] = useState<string[]>(() => {
    const saved = localStorage.getItem('omni-diversion-tabs');
    return saved ? JSON.parse(saved) : ['Deep Learning', 'Project Assets', 'Shopping List'];
  });

  const availableDiversionTags = useMemo(() => {
    const tags = new Set<string>(diversionTabs);
    const active = useLocalAsSource ? localBookmarks : bookmarks;
    active.forEach(b => {
      if (b.diversionTags) b.diversionTags.forEach(t => tags.add(t));
    });
    return Array.from(tags).sort();
  }, [diversionTabs, bookmarks, localBookmarks, useLocalAsSource]);
  const [isReclassifying, setIsReclassifying] = useState(false);
  const [isReanalyzingFallback, setIsReanalyzingFallback] = useState(false);
  const [reanalysisProgress, setReanalysisProgress] = useState({ done: 0, total: 0 });
  const [reanalysisStatus, setReanalysisStatus] = useState('');
  const [backgroundRefineState, setBackgroundRefineState] = useState({
    active: false,
    done: 0,
    total: 0,
    status: '',
    completed: 0,
  });
  const [showReclassifyPreferencePanel, setShowReclassifyPreferencePanel] = useState(false);
  const [preferenceDraft, setPreferenceDraft] = useState<UserPreferenceProfile>(DEFAULT_USER_PREFERENCES);
  const [newPathKey, setNewPathKey] = useState('');
  const backgroundRefineRunningRef = React.useRef(false);
  const backgroundRefineQueuedIdsRef = React.useRef<Set<string>>(new Set());

  const runRetrievalSync = React.useCallback(async () => {
    if (retrievalSyncRunningRef.current) {
      retrievalSyncQueuedRef.current = true;
      return;
    }
    retrievalSyncRunningRef.current = true;
    try {
      do {
        retrievalSyncQueuedRef.current = false;
        while (true) {
          const result = await syncPendingRetrievalJobs(60);
          if (!result.hasMore || result.processed === 0) break;
          await new Promise((resolve) => window.setTimeout(resolve, 0));
        }
      } while (retrievalSyncQueuedRef.current);
    } catch (error) {
      console.error('Failed to sync retrieval jobs:', error);
    } finally {
      retrievalSyncRunningRef.current = false;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    const hydrateBookmarks = async () => {
      try {
        const stored = await loadStoredBookmarks();
        const legacy = localStorage.getItem(LEGACY_BOOKMARKS_STORAGE_KEY);
        let legacyParsed: Bookmark[] | null = null;
        if (legacy) {
          try {
            const parsed = JSON.parse(legacy);
            if (Array.isArray(parsed)) legacyParsed = parsed;
          } catch {
            legacyParsed = null;
          }
        }
        if (cancelled) return;
        const chosen =
          legacyParsed && legacyParsed.length > (stored?.length || 0)
            ? legacyParsed
            : stored && stored.length > 0
            ? stored
            : legacyParsed;
        if (chosen && chosen.length > 0) {
          const normalized = chosen.map((item) => normalizeBookmarkForState(item));
          setBookmarks(normalized);
          await saveStoredBookmarks(normalized);
        } else {
          await saveStoredBookmarks(bookmarksRef.current.map((item) => normalizeBookmarkForState(item)));
        }
        const seed = await ensureRetrievalIndexSeeded();
        if (!cancelled && seed.hasPending) {
          void runRetrievalSync();
        }
      } catch (error) {
        console.error('Failed to hydrate bookmarks from IndexedDB:', error);
      } finally {
        if (!cancelled) setBookmarkStoreReady(true);
      }
    };

    hydrateBookmarks();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!bookmarkStoreReady) return;
    const timer = window.setTimeout(() => {
      saveStoredBookmarks(bookmarks)
        .then(() => {
          try {
            localStorage.removeItem(LEGACY_BOOKMARKS_STORAGE_KEY);
          } catch {
            // ignore
          }
          void runRetrievalSync();
        })
        .catch((error) => {
          console.error('Failed to persist bookmarks to IndexedDB:', error);
        });
    }, 250);

    return () => window.clearTimeout(timer);
  }, [bookmarks, bookmarkStoreReady, runRetrievalSync]);

  useEffect(() => {
    bookmarksRef.current = bookmarks;
  }, [bookmarks]);

  useEffect(() => {
    localStorage.setItem('omni-diversion-tabs', JSON.stringify(diversionTabs));
    localStorage.setItem('omni-path-configs', JSON.stringify(pathConfigs));
  }, [diversionTabs, pathConfigs]);

  const handleUpdateDiversionBatch = (ids: string[], tags: string[]) => {
    setBookmarks(prev => prev.map(b => ids.includes(b.id) ? markBookmarkAsEdited(b, { diversionTags: tags }) : b));
  };

  const handleUpdateCustomData = (bookmarkId: string, columnId: string, value: any) => {
    setBookmarks(prev => prev.map(b => 
      b.id === bookmarkId 
        ? markBookmarkAsEdited(b, { customData: { ...(b.customData || {}), [columnId]: value } }) 
        : b
    ));
  };

  const handleUpdateBookmarkField = (bookmarkId: string, patch: Partial<Bookmark>) => {
    setBookmarks(prev => prev.map(b => (b.id === bookmarkId ? markBookmarkAsEdited(b, patch) : b)));
  };

  const readPreferences = (): UserPreferenceProfile => {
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
  };

  const parseCommaList = (text: string): string[] =>
    text
      .split(',')
      .map(v => v.trim())
      .filter(Boolean);

  const escapeCsvCell = (value: unknown): string => {
    const text = value == null ? '' : String(value);
    if (/[",\r\n]/.test(text)) {
      return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
  };

  const formatBookmarkDuration = (bookmark: Bookmark): string => {
    if (typeof bookmark.durationSec === 'number' && bookmark.durationSec > 0) {
      const h = Math.floor(bookmark.durationSec / 3600);
      const m = Math.floor((bookmark.durationSec % 3600) / 60);
      const s = bookmark.durationSec % 60;
      return h > 0
        ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
        : `${m}:${String(s).padStart(2, '0')}`;
    }
    return bookmark.duration || '';
  };

  const buildSnapshotCsv = (items: Bookmark[]) => {
    const headers = [
      'id',
      'title',
      'url',
      'platform',
      'publisher',
      'duration',
      'views',
      'topics',
      'skills',
      'key_content_overview',
      'key_takeaways',
      'recommended_action',
      'primary_path',
      'diversion_tags',
      'main_category',
      'sub_category',
      'tags',
      'value_score',
      'novelty_level',
      'raw_text',
      'retrieval_text',
      'added_at',
    ];
    const rows = items.map(b => [
      b.id,
      b.title,
      b.url,
      b.sourcePlatform || b.platform,
      b.publisher || b.creator || b.author || '',
      formatBookmarkDuration(b),
      b.stats || '',
      (b.topics || []).join(' | '),
      (b.skills || []).join(' | '),
      b.keyContentOverview || b.insightSummary || b.summary || '',
      (b.keyTakeaways || []).join(' | '),
      b.recommendedAction || '',
      b.primaryPath || '',
      (b.diversionTags || []).join(' | '),
      b.mainCategory || '',
      b.subCategory || '',
      (b.tags || []).join(' | '),
      b.valueScore ?? '',
      b.noveltyLevel ?? '',
      b.rawText || '',
      b.retrievalText || '',
      new Date(b.addedAt).toISOString(),
    ]);
    return [headers, ...rows].map(row => row.map(escapeCsvCell).join(',')).join('\r\n');
  };

  const cacheLatestSnapshot = async (items: Bookmark[]) => {
    if (items.length === 0) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await saveLatestSnapshot({
      fileName: `knowledge-base-snapshot-${stamp}.csv`,
      createdAt: Date.now(),
      rowCount: items.length,
      csvText: `\uFEFF${buildSnapshotCsv(items)}`,
      bookmarks: items,
    });
  };

  const generatedPathKeys = useMemo(() => {
    const defaults = ['Snack', 'Inspire', 'Explore', 'Train', 'Study', 'Library', 'Pending'];
    const fromBookmarks = new Set<string>();
    bookmarks.forEach((b) => {
      if (b.primaryPath) fromBookmarks.add(b.primaryPath);
      (b.diversionTags || []).forEach(tag => {
        if (tag && tag.trim()) fromBookmarks.add(tag.trim());
      });
    });
    diversionTabs.forEach(tag => {
      if (tag && tag.trim()) fromBookmarks.add(tag.trim());
    });
    return Array.from(new Set([...defaults, ...Array.from(fromBookmarks)]));
  }, [bookmarks, diversionTabs]);

  const inferDiversionTags = (input: {
    primaryPath?: string;
    contentType?: string[];
    tags?: string[];
    title?: string;
    summary?: string;
  }): string[] => {
    const direct = (input.primaryPath || '').trim();
    const allowed = new Set(['Snack', 'Inspire', 'Explore', 'Train', 'Study', 'Library', 'Pending']);
    if (allowed.has(direct)) return [direct];

    const text = [
      ...(input.contentType || []),
      ...(input.tags || []),
      input.title || '',
      input.summary || '',
    ].join(' ').toLowerCase();

    if (/(跟练|训练|康复|运动|train|rehab|practice)/.test(text)) return ['Train'];
    if (/(教程|课程|系统讲解|深度|学习|study|course|tutorial)/.test(text)) return ['Study'];
    if (/(激励|触动|inspire|motivat)/.test(text)) return ['Inspire'];
    if (/(书单|影单|watch later|read later|listen later|playlist|背景音|音乐)/.test(text)) return ['Library'];
    if (/(搞笑|娱乐|funny|comedy)/.test(text)) return ['Snack'];
    if (/(新领域|探索|first touch|explore)/.test(text)) return ['Explore'];
    return ['Pending'];
  };

const isLowQualityFallbackBookmark = (bookmark: Bookmark): boolean => {
  const combined = [
    bookmark.summary || '',
      bookmark.aiAnalysis || '',
      bookmark.insightSummary || '',
      bookmark.keyContentOverview || '',
      bookmark.recommendedAction || '',
      ...(bookmark.actionItems || []),
      ...(bookmark.keyTakeaways || []),
  ].join(' ');
  return isLocalFallbackLikeText(combined);
};

const shouldAcceptBackgroundRefine = (original: Bookmark, refined: Bookmark): boolean => {
  if (isLowQualityFallbackBookmark(refined)) {
    return false;
  }
  return true;
};

  const detectBookmarkPlatform = (bookmark: Bookmark): Platform => {
    if (bookmark.platform && bookmark.platform !== 'generic') return bookmark.platform;
    const sourcePlatform = String(bookmark.sourcePlatform || '').toLowerCase();
    if (sourcePlatform.includes('youtube')) return 'youtube';
    if (sourcePlatform.includes('小红书')) return 'xiaohongshu';
    if (sourcePlatform.includes('b站') || sourcePlatform.includes('bilibili')) return 'bilibili';

    const url = String(bookmark.sourceUrl || bookmark.url || '').toLowerCase();
    if (url.includes('youtube.com') || url.includes('youtu.be')) return 'youtube';
    if (url.includes('xiaohongshu.com') || url.includes('xhslink.com')) return 'xiaohongshu';
    if (url.includes('bilibili.com') || /\/bv[0-9a-z]+/i.test(url)) return 'bilibili';
    return 'generic';
  };

  const buildReanalysisBatchTitle = (bookmark: Bookmark): string => {
    const title = String(bookmark.title || '').trim();
    const creator = String(bookmark.publisher || bookmark.author || bookmark.creator || '').trim();
    if (title.length >= 12 || !creator) return title;
    return `${title} | ${creator}`;
  };

  const buildReanalyzedBookmark = (
    item: Bookmark,
    patch: Partial<AnalysisResult> & {
      insightSummary?: string;
      keyContentOverview?: string;
      keyTakeaways?: string[];
      topics?: string[];
      skills?: string[];
      primaryPath?: Bookmark['primaryPath'];
      recommendedAction?: string;
      actionItems?: string[];
      expectedOutput?: string;
      effortLevel?: Bookmark['effortLevel'];
    },
    preferences: UserPreferenceProfile,
    baseItems: Bookmark[],
    mode: 'batch' | 'single'
  ): Bookmark => {
    const nextTitle = patch.title || item.title;
    const nextSummary = patch.summary || patch.insightSummary || item.summary;
    const nextRecommendedAction = patch.recommendedAction || item.recommendedAction;
    const nextActionItems = patch.actionItems || item.actionItems;
    const nextTags = patch.tags || item.tags;
    const nextTopics = patch.topics || item.topics;
    const nextSkills = patch.skills || item.skills;
    const nextPrimaryPath = patch.primaryPath || item.primaryPath;

    const calibration = calibrateByPreferences(
      {
        title: nextTitle,
        summary: nextSummary,
        recommendedAction: nextRecommendedAction,
        actionItems: nextActionItems,
        valueScore: patch.valueScore || item.valueScore,
        noveltyLevel: patch.noveltyLevel || item.noveltyLevel,
        topics: nextTopics,
        skills: nextSkills,
        primaryPath: nextPrimaryPath,
      },
      preferences,
      baseItems
    );

    const calibratedPath = recommendPathByPreferences(
      {
        title: nextTitle,
        summary: nextSummary,
        recommendedAction: calibration.recommendedAction || nextRecommendedAction,
        actionItems: calibration.actionItems || nextActionItems,
        valueScore: calibration.valueScore,
        noveltyLevel: calibration.noveltyLevel,
        topics: nextTopics,
        skills: nextSkills,
        primaryPath: nextPrimaryPath,
      },
      preferences,
      { preserveExplicitPath: true }
    );

      return {
        ...item,
      title: nextTitle,
      url: patch.url || item.url,
      mainCategory: patch.mainCategory || item.mainCategory,
      subCategory: calibratedPath,
      tags: nextTags,
      summary: nextSummary,
      aiAnalysis: patch.aiAnalysis || patch.summary || patch.insightSummary || item.aiAnalysis,
      cover: patch.cover || item.cover,
      author: patch.author || item.author,
      stats: patch.stats || item.stats,
      duration: patch.duration || item.duration,
      sourcePlatform: patch.sourcePlatform || item.sourcePlatform,
      sourceUrl: patch.sourceUrl || patch.url || item.sourceUrl,
      creator: patch.creator || patch.author || item.creator,
      publisher: patch.publisher || patch.creator || patch.author || item.publisher,
      durationSec: patch.durationSec || item.durationSec,
      insightSummary: patch.insightSummary || patch.summary || item.insightSummary,
      keyContentOverview: patch.keyContentOverview || patch.insightSummary || patch.summary || item.keyContentOverview,
      keyTakeaways: patch.keyTakeaways || item.keyTakeaways,
      topics: nextTopics,
      skills: nextSkills,
      noveltyLevel: calibration.noveltyLevel,
      valueScore: calibration.valueScore,
      emotionTag: patch.emotionTag || item.emotionTag,
      contentType: patch.contentType || item.contentType,
      primaryPath: calibratedPath,
      recommendedAction: calibration.recommendedAction || nextRecommendedAction,
      actionItems: calibration.actionItems || nextActionItems,
      nextActionDate: patch.nextActionDate || item.nextActionDate,
      effortLevel: patch.effortLevel || item.effortLevel,
      expectedOutput: patch.expectedOutput || item.expectedOutput,
      reuseMode: patch.reuseMode || item.reuseMode,
      reuseFrequency: patch.reuseFrequency || item.reuseFrequency,
      useScenario: patch.useScenario || item.useScenario,
      cueTrigger: patch.cueTrigger || item.cueTrigger,
      diversionTags: inferDiversionTags({
        primaryPath: calibratedPath,
        contentType: patch.contentType || item.contentType,
        tags: nextTags,
        title: nextTitle,
        summary: nextSummary,
      }),
        customData: {
          ...(item.customData || {}),
          actionTier: calibration.actionTier,
          lowQualityReanalyzedAt: Date.now(),
          lowQualityReanalysisMode: mode,
        },
        updatedAt: Date.now(),
        indexStatus: 'stale',
      };
  };

  const buildReanalysisInput = (bookmark: Bookmark): string => {
    const primaryUrl = String(bookmark.sourceUrl || bookmark.url || '').trim();
    if (primaryUrl && primaryUrl !== '#' && primaryUrl !== 'local-video') return primaryUrl;
    return [
      bookmark.title || '',
      bookmark.publisher ? `作者:${bookmark.publisher}` : (bookmark.author ? `作者:${bookmark.author}` : ''),
      bookmark.duration ? `时长:${bookmark.duration}` : '',
      bookmark.stats ? `播放:${bookmark.stats}` : '',
    ]
      .filter(Boolean)
      .join(' | ');
  };

  const buildBackgroundRefineBatchInput = (bookmark: Bookmark) => {
    return {
      title: buildReanalysisBatchTitle(bookmark),
    };
  };

  const shouldQueueBackgroundRefine = (bookmark: Bookmark): boolean => {
    if (bookmark.userEdited) return false;
    if (isLowQualityFallbackBookmark(bookmark)) return true;
    if ((bookmark.topics?.length || 0) === 0) return true;
    if ((bookmark.skills?.length || 0) === 0) return true;
    if ((bookmark.tags?.length || 0) < 3) return true;
    return false;
  };

  const queueBackgroundRefine = React.useCallback((items: Bookmark[]) => {
    window.setTimeout(() => {
      const importedKeys = new Set(items.map((item) => buildDedupKey(item)));
      const ids = bookmarksRef.current
        .filter((entry) => importedKeys.has(buildDedupKey(entry)))
        .filter((entry) => shouldQueueBackgroundRefine(entry))
        .map((entry) => entry.id);
      if (ids.length === 0) return;
      ids.forEach((id) => backgroundRefineQueuedIdsRef.current.add(id));
      setBookmarks((prev) =>
        prev.map((entry) =>
          ids.includes(entry.id)
            ? {
                ...entry,
                customData: {
                  ...(entry.customData || {}),
                  analysisStage: 'queued',
                  analysisStageUpdatedAt: Date.now(),
                },
              }
            : entry
        )
      );
      if (!backgroundRefineRunningRef.current) {
        void (async () => {
          backgroundRefineRunningRef.current = true;
          try {
            while (backgroundRefineQueuedIdsRef.current.size > 0) {
              const idsToProcess = Array.from(backgroundRefineQueuedIdsRef.current);
              backgroundRefineQueuedIdsRef.current.clear();
              const currentItems = bookmarksRef.current;
              const targets = currentItems.filter((item) => idsToProcess.includes(item.id) && shouldQueueBackgroundRefine(item));
              if (targets.length === 0) continue;
              const preferences = readPreferences();
              const baseItems = [...currentItems];
              const startedAt = Date.now();
              let completed = 0;
              setBackgroundRefineState({
                active: true,
                done: 0,
                total: targets.length,
                status: '准备后台精修...',
                completed: 0,
              });
              setBookmarks((prev) =>
                prev.map((entry) =>
                  idsToProcess.includes(entry.id) && !entry.userEdited
                    ? {
                        ...entry,
                        customData: {
                          ...(entry.customData || {}),
                          analysisStage: 'refining',
                          analysisStageUpdatedAt: Date.now(),
                        },
                      }
                    : entry
                )
              );

              const advance = (status?: string) => {
                completed += 1;
                setBackgroundRefineState((prev) => ({
                  ...prev,
                  active: true,
                  done: Math.min(completed, targets.length),
                  total: targets.length,
                  status: status || prev.status,
                }));
              };

              const applyRefinedBookmark = (updated: Bookmark, mode: 'batch' | 'single') => {
                setBookmarks((prev) =>
                  prev.map((entry) => {
                    if (entry.id !== updated.id) return entry;
                    if (entry.userEdited && (entry.updatedAt || 0) > startedAt) {
                      return {
                        ...entry,
                        customData: {
                          ...(entry.customData || {}),
                          analysisStage: 'edited',
                          analysisStageUpdatedAt: Date.now(),
                        },
                      };
                    }
                    if (!shouldAcceptBackgroundRefine(entry, updated)) {
                      return {
                        ...entry,
                        customData: {
                          ...(entry.customData || {}),
                          analysisStage: 'base',
                          analysisStageUpdatedAt: Date.now(),
                          analysisRefineRejectedAt: Date.now(),
                          analysisRefineRejectedMode: mode,
                        },
                      };
                    }
                    return {
                      ...updated,
                      customData: {
                        ...(updated.customData || {}),
                        analysisStage: 'refined',
                        analysisStageUpdatedAt: Date.now(),
                        analysisRefineMode: mode,
                        analysisRefinedAt: Date.now(),
                      },
                    };
                  })
                );
              };

              const groups = new Map<Platform, Bookmark[]>();
              const singleRefineTargets: Bookmark[] = [];
              targets.forEach((item) => {
                const platform = detectBookmarkPlatform(item);
                const bucket = groups.get(platform) || [];
                bucket.push(item);
                groups.set(platform, bucket);
              });

              for (const [platform, group] of groups.entries()) {
                try {
                  const { items: batchItems } = await analyzeBatchTitlesLocal(
                    group.map(buildBackgroundRefineBatchInput),
                    undefined,
                    platform,
                    {
                      profile: 'balanced',
                      modelStrategy: 'primary',
                      onProgress: (progress) =>
                        setBackgroundRefineState((prev) => ({
                          ...prev,
                          active: true,
                          total: targets.length,
                          status: `后台精修 | ${formatReanalysisStatus(progress)}`,
                        })),
                    }
                  );
                  group.forEach((item, index) => {
                    const batch = batchItems[index];
                    if (!batch) {
                      singleRefineTargets.push(item);
                      return;
                    }
                    const updated = buildReanalyzedBookmark(
                      item,
                      {
                        mainCategory: batch.mainCategory,
                        subCategory: batch.subCategory,
                        tags: batch.tags,
                        summary: batch.insightSummary,
                        insightSummary: batch.insightSummary,
                        keyContentOverview: batch.insightSummary,
                        keyTakeaways: batch.keyTakeaways,
                        topics: batch.topics,
                        skills: batch.skills,
                        noveltyLevel: batch.noveltyLevel,
                        valueScore: batch.valueScore,
                        contentType: batch.contentType,
                        primaryPath: batch.primaryPath,
                        recommendedAction: batch.recommendedAction,
                        actionItems: batch.actionItems,
                        expectedOutput: batch.expectedOutput,
                        effortLevel: batch.effortLevel,
                      },
                      preferences,
                      baseItems,
                      'batch'
                    );
                    applyRefinedBookmark(updated, 'batch');
                    advance(`后台精修 | 已完成 ${Math.min(completed + 1, targets.length)}/${targets.length}`);
                  });
                } catch {
                  group.forEach((item) => singleRefineTargets.push(item));
                }
              }

              for (const item of singleRefineTargets) {
                try {
                  const { result } = await analyzeBookmarkLocal(buildReanalysisInput(item), undefined, {
                    profile: 'balanced',
                    modelStrategy: 'primary',
                    onProgress: (progress) =>
                      setBackgroundRefineState((prev) => ({
                        ...prev,
                        active: true,
                        total: targets.length,
                        status: `后台精修 | ${formatReanalysisStatus(progress)}`,
                      })),
                  });
                  const updated = buildReanalyzedBookmark(item, result, preferences, baseItems, 'single');
                  applyRefinedBookmark(updated, 'single');
                } catch {
                  setBookmarks((prev) =>
                    prev.map((entry) =>
                      entry.id === item.id
                        ? {
                            ...entry,
                            customData: {
                              ...(entry.customData || {}),
                              analysisStage: 'base',
                              analysisStageUpdatedAt: Date.now(),
                            },
                          }
                        : entry
                    )
                  );
                } finally {
                  advance(`后台精修 | 已完成 ${Math.min(completed + 1, targets.length)}/${targets.length}`);
                }
              }

              playNotificationTone('reanalyze');
              setBackgroundRefineState({
                active: false,
                done: targets.length,
                total: targets.length,
                status: '后台精修已完成',
                completed: targets.length,
              });
            }
          } finally {
            backgroundRefineRunningRef.current = false;
          }
        })();
      }
    }, 0);
  }, []);

  const formatReanalysisStatus = (progress: {
    phase: 'single' | 'batch';
    stage: 'chunk' | 'model';
    model?: string;
    chunkIndex?: number;
    chunkCount?: number;
  }): string => {
    const phaseLabel = progress.phase === 'batch' ? '批量重分析' : '单条精修';
    const chunkLabel =
      progress.chunkIndex && progress.chunkCount ? `chunk ${progress.chunkIndex}/${progress.chunkCount}` : '';
    const modelLabel = progress.model ? `model ${progress.model}` : '';
    return [phaseLabel, chunkLabel, modelLabel].filter(Boolean).join(' | ');
  };

  const reanalyzeFallbackBookmarks = async (source: 'main' | 'local', ids?: string[]): Promise<Bookmark[]> => {
    const currentItems = source === 'local' ? localBookmarks : bookmarks;
    const targets = currentItems.filter((item) => {
      if (ids && ids.length > 0 && !ids.includes(item.id)) return false;
      return isLowQualityFallbackBookmark(item);
    });
    if (targets.length === 0) return currentItems;

    const preferences = readPreferences();
    const baseItems = [...currentItems];
    setIsReanalyzingFallback(true);
    setReanalysisProgress({ done: 0, total: targets.length });
    setReanalysisStatus('准备重分析...');

    try {
      const updates = new Map<string, Bookmark>();
      let processedCount = 0;
      const advanceProgress = (count = 1) => {
        processedCount += count;
        setReanalysisProgress({ done: Math.min(processedCount, targets.length), total: targets.length });
      };
      const groups = new Map<Platform, Bookmark[]>();
      targets.forEach((item) => {
        const platform = detectBookmarkPlatform(item);
        const bucket = groups.get(platform) || [];
        bucket.push(item);
        groups.set(platform, bucket);
      });

      const singleRefineTargets: Bookmark[] = [];

      for (const [platform, group] of groups.entries()) {
        const titles = group.map(buildReanalysisBatchTitle).filter((value) => value.trim());
        if (titles.length !== group.length) {
          group.forEach((item) => singleRefineTargets.push(item));
          continue;
        }

        try {
          const { items } = await analyzeBatchTitlesLocal(titles, undefined, platform, {
            profile: 'balanced',
            modelStrategy: 'primary',
            onProgress: (progress) => setReanalysisStatus(formatReanalysisStatus(progress)),
          });
          group.forEach((item, index) => {
            const batch = items[index];
            if (!batch) {
              singleRefineTargets.push(item);
              return;
            }

            const updated = buildReanalyzedBookmark(
              item,
              {
                mainCategory: batch.mainCategory,
                subCategory: batch.subCategory,
                tags: batch.tags,
                summary: batch.insightSummary,
                insightSummary: batch.insightSummary,
                keyContentOverview: batch.insightSummary,
                keyTakeaways: batch.keyTakeaways,
                topics: batch.topics,
                skills: batch.skills,
                noveltyLevel: batch.noveltyLevel,
                valueScore: batch.valueScore,
                contentType: batch.contentType,
                primaryPath: batch.primaryPath,
                recommendedAction: batch.recommendedAction,
                actionItems: batch.actionItems,
                expectedOutput: batch.expectedOutput,
                effortLevel: batch.effortLevel,
              },
              preferences,
              baseItems,
              'batch'
            );

            if (isLowQualityFallbackBookmark(updated)) {
              singleRefineTargets.push(item);
              return;
            }
            updates.set(item.id, updated);
            advanceProgress();
          });
        } catch {
          group.forEach((item) => singleRefineTargets.push(item));
        }
      }

      for (const item of singleRefineTargets) {
        const input = buildReanalysisInput(item);
        if (!input.trim()) continue;
        try {
          const { result } = await analyzeBookmarkLocal(input, undefined, {
            profile: 'balanced',
            modelStrategy: 'primary',
            onProgress: (progress) => setReanalysisStatus(formatReanalysisStatus(progress)),
          });
          const updated = buildReanalyzedBookmark(item, result, preferences, baseItems, 'single');
          if (!isLowQualityFallbackBookmark(updated)) {
            updates.set(item.id, updated);
          }
        } catch {
          // keep original item if reanalysis fails
        } finally {
          advanceProgress();
        }
      }

      if (updates.size > 0) {
        const apply = (items: Bookmark[]) => items.map((entry) => updates.get(entry.id) || entry);
        const nextItems = apply(currentItems);
        if (source === 'local') setLocalBookmarks(nextItems);
        else setBookmarks(nextItems);
        playNotificationTone('reanalyze');
        return nextItems;
      }
      return currentItems;
    } finally {
      setIsReanalyzingFallback(false);
      setReanalysisProgress({ done: 0, total: 0 });
      setReanalysisStatus('');
    }
  };

  const doReclassifyByPreferences = (preferences: UserPreferenceProfile) => {
    setIsReclassifying(true);
    setBookmarks(prev => prev.map((b) => {
      const calibration = calibrateByPreferences(
        {
          title: b.title,
          summary: b.summary,
          recommendedAction: b.recommendedAction,
          actionItems: b.actionItems,
          valueScore: b.valueScore,
          noveltyLevel: b.noveltyLevel,
          topics: b.topics,
          skills: b.skills,
          primaryPath: b.primaryPath,
        },
        preferences,
        prev
      );

      const calibratedPath = recommendPathByPreferences(
        {
          title: b.title,
          summary: b.summary,
          recommendedAction: calibration.recommendedAction || b.recommendedAction,
          actionItems: calibration.actionItems || b.actionItems,
          valueScore: calibration.valueScore,
          noveltyLevel: calibration.noveltyLevel,
          topics: b.topics,
          skills: b.skills,
          primaryPath: b.primaryPath,
        },
        preferences,
        { preserveExplicitPath: false }
      );

      const reasons = calibration.reasons.length > 0
        ? `\n\nPreference reclassification:\n${calibration.reasons.map(r => `- ${r}`).join('\n')}`
        : '';

      return {
        ...b,
        primaryPath: calibratedPath,
        subCategory: calibratedPath,
        recommendedAction: calibration.recommendedAction,
        actionItems: calibration.actionItems,
        valueScore: calibration.valueScore,
        noveltyLevel: calibration.noveltyLevel,
        diversionTags: inferDiversionTags({
          primaryPath: calibratedPath,
          contentType: b.contentType,
          tags: b.tags,
          title: b.title,
          summary: b.summary,
        }),
        customData: {
          ...(b.customData || {}),
          actionTier: calibration.actionTier,
        },
        aiAnalysis: `${b.aiAnalysis || ''}${reasons}`.trim(),
        version: (b.version || 1) + 1,
        updatedAt: Date.now(),
        userEdited: true,
        indexStatus: 'stale',
      };
    }));
    setTimeout(() => setIsReclassifying(false), 0);
  };

  const handleOpenReclassifyPreferencePanel = () => {
    const prefs = readPreferences();
    const mergedWeights: Record<string, number> = { ...prefs.pathWeights };
    generatedPathKeys.forEach((key) => {
      if (!(key in mergedWeights)) mergedWeights[key] = 3;
    });
    setPreferenceDraft({ ...prefs, pathWeights: mergedWeights });
    setShowReclassifyPreferencePanel(true);
  };

  const handleSaveAndReclassify = () => {
    const normalizedPreferences: UserPreferenceProfile = {
      ...preferenceDraft,
      actionTierRatios: normalizeActionTierRatios(preferenceDraft.actionTierRatios),
    };
    setPreferenceDraft(normalizedPreferences);
    localStorage.setItem(PREFERENCE_STORAGE_KEY, JSON.stringify(normalizedPreferences));
    setShowReclassifyPreferencePanel(false);
    doReclassifyByPreferences(normalizedPreferences);
  };

  const addPathWeightKey = () => {
    const key = newPathKey.trim();
    if (!key) return;
    setPreferenceDraft(prev => {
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
    setPreferenceDraft(prev => {
      const next = { ...prev.pathWeights };
      delete next[key];
      return { ...prev, pathWeights: next };
    });
  };

  const handleAddColumn = (pathKey: string, column: ColumnDefinition) => {
    setPathConfigs(prev => {
      const current = prev[pathKey] || { pathName: pathKey, columns: [], columnOrder: DEFAULT_COLUMN_ORDER };
      return {
        ...prev,
        [pathKey]: { 
          ...current, 
          columns: [...current.columns, column],
          columnOrder: [...current.columnOrder, column.id]
        }
      };
    });
  };

  const handleRemoveColumn = (pathKey: string, columnId: string) => {
    setPathConfigs(prev => {
      const current = prev[pathKey];
      if (!current) return prev;
      return {
        ...prev,
        [pathKey]: { 
          ...current, 
          columns: current.columns.filter(c => c.id !== columnId),
          columnOrder: current.columnOrder.filter(id => id !== columnId)
        }
      };
    });
  };

  const handleUpdateColumnOrder = (pathKey: string, newOrder: string[]) => {
    setPathConfigs(prev => ({
      ...prev,
      [pathKey]: { ...(prev[pathKey] || { pathName: pathKey, columns: [], columnOrder: [] }), columnOrder: newOrder }
    }));
  };

  const handleAddDiversionTab = (name: string) => {
    if (!diversionTabs.includes(name)) {
      setDiversionTabs(prev => [...prev, name]);
      setPathConfigs(prev => ({ ...prev, [name]: { pathName: name, columns: [], columnOrder: DEFAULT_COLUMN_ORDER } }));
    }
  };

  const toggleSidebar = () => setIsSidebarOpen(!isSidebarOpen);

  const handleAutomatedCsvBatchComplete = async (
    items: Bookmark[],
    options: { autoReanalyze: boolean; autoSnapshot: boolean }
  ) => {
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    const importedKeys = new Set(items.map((item) => buildDedupKey(item)));
    const targetIds = bookmarksRef.current
      .filter((entry) => importedKeys.has(buildDedupKey(entry)))
      .map((entry) => entry.id);
    const nextItems = options.autoReanalyze
      ? await reanalyzeFallbackBookmarks('main', targetIds)
      : bookmarksRef.current;
    if (options.autoSnapshot) {
      await cacheLatestSnapshot(nextItems);
    }
  };

  const renderContent = () => {
    const isDiversionView = typeof view === 'string' && !Object.values(ViewMode).includes(view as ViewMode);
    const pathKey = isDiversionView ? (view as string) : ViewMode.LIBRARY;
    const currentPathConfig = pathConfigs[pathKey] || { pathName: pathKey, columns: [], columnOrder: DEFAULT_COLUMN_ORDER };
    const dataSource = useLocalAsSource ? localBookmarks : bookmarks;
    const setDataSource = useLocalAsSource ? setLocalBookmarks : setBookmarks;

    if (view === ViewMode.DASHBOARD) {
      return (
        <Dashboard
          bookmarks={dataSource}
          onTagClick={(t) => {
            setGlobalFilter(t);
            setView(useLocalAsSource ? ViewMode.LOCAL : ViewMode.LIBRARY);
          }}
          onPlatformClick={(platform) => {
            setGlobalFilter(platform);
            setView(useLocalAsSource ? ViewMode.LOCAL : ViewMode.LIBRARY);
          }}
        />
      );
    }

    if (view === ViewMode.IMPORT) {
      return (
        <ImportTool
          bookmarks={bookmarks}
          onAdd={(b) => setBookmarks(p => upsertBookmarksByDedupKey(p, [b]))}
          onAddBatch={(items) => {
            setBookmarks(p => upsertBookmarksByDedupKey(p, items));
          }}
          onQueueBackgroundRefine={queueBackgroundRefine}
          onAutomatedBatchComplete={handleAutomatedCsvBatchComplete}
          backgroundRefineState={backgroundRefineState}
        />
      );
    }

    if (view === ViewMode.QA) {
      return <KnowledgeQaPanel />;
    }

    if (view === ViewMode.LOCAL) {
      return (
        <div className="space-y-4">
          <LocalReadPanel
            onLoaded={(items, summary) => {
              setLocalBookmarks(items);
              setLocalSummary(summary);
              setUseLocalAsSource(true);
            }}
            onClear={() => {
              setLocalBookmarks([]);
              setLocalSummary(null);
              setLocalError(null);
              setUseLocalAsSource(false);
            }}
            summary={localSummary}
            loading={localLoading}
            error={localError}
            setLoading={setLocalLoading}
            setError={setLocalError}
          />
          <Library
            bookmarks={localBookmarks}
            onDelete={(ids) => setLocalBookmarks(p => p.filter(b => !ids.includes(b.id)))}
            onUpdateDiversion={(ids, tags) => setLocalBookmarks(prev => prev.map(b => ids.includes(b.id) ? markBookmarkAsEdited(b, { diversionTags: tags }) : b))}
            onUpdateBookmarkField={(bookmarkId, patch) => setLocalBookmarks(prev => prev.map(b => (b.id === bookmarkId ? markBookmarkAsEdited(b, patch) : b)))}
            onUpdateCustomData={(bookmarkId, columnId, value) =>
              setLocalBookmarks(prev => prev.map(b =>
                b.id === bookmarkId ? markBookmarkAsEdited(b, { customData: { ...(b.customData || {}), [columnId]: value } }) : b
              ))
            }
            filter={globalFilter}
            setFilter={setGlobalFilter}
            diversionLock={undefined}
            pathConfig={currentPathConfig}
            onAddColumn={(col) => handleAddColumn(pathKey, col)}
            onRemoveColumn={(id) => handleRemoveColumn(pathKey, id)}
            onUpdateColumnOrder={(order) => handleUpdateColumnOrder(pathKey, order)}
            availableDiversionTags={availableDiversionTags}
            onReclassifyByPreferences={handleOpenReclassifyPreferencePanel}
            isReclassifying={isReclassifying}
            onReanalyzeLowQuality={() => reanalyzeFallbackBookmarks('local')}
            isReanalyzingLowQuality={isReanalyzingFallback}
            reanalysisProgress={reanalysisProgress}
            reanalysisStatus={reanalysisStatus}
            backgroundRefineState={backgroundRefineState}
          />
        </div>
      );
    }

    return (
      <Library 
        bookmarks={dataSource} 
        onDelete={(ids) => setDataSource(p => p.filter(b => !ids.includes(b.id)))} 
        onUpdateDiversion={(ids, tags) =>
          setDataSource(prev => prev.map(b => ids.includes(b.id) ? markBookmarkAsEdited(b, { diversionTags: tags }) : b))
        }
        onUpdateBookmarkField={(bookmarkId, patch) =>
          setDataSource(prev => prev.map(b => (b.id === bookmarkId ? markBookmarkAsEdited(b, patch) : b)))
        }
        onUpdateCustomData={(bookmarkId, columnId, value) =>
          setDataSource(prev => prev.map(b =>
            b.id === bookmarkId ? markBookmarkAsEdited(b, { customData: { ...(b.customData || {}), [columnId]: value } }) : b
          ))
        }
        filter={globalFilter}
        setFilter={setGlobalFilter}
        diversionLock={isDiversionView ? (view as string) : undefined}
        pathConfig={currentPathConfig}
        onAddColumn={(col) => handleAddColumn(pathKey, col)}
        onRemoveColumn={(id) => handleRemoveColumn(pathKey, id)}
        onUpdateColumnOrder={(order) => handleUpdateColumnOrder(pathKey, order)}
        availableDiversionTags={availableDiversionTags}
        onReclassifyByPreferences={handleOpenReclassifyPreferencePanel}
        isReclassifying={isReclassifying}
        onReanalyzeLowQuality={() => reanalyzeFallbackBookmarks(useLocalAsSource ? 'local' : 'main')}
        isReanalyzingLowQuality={isReanalyzingFallback}
        reanalysisProgress={reanalysisProgress}
        reanalysisStatus={reanalysisStatus}
        backgroundRefineState={backgroundRefineState}
      />
    );
  };

  const isDashboardView = view === ViewMode.DASHBOARD;
  const isDataView = view === ViewMode.LIBRARY || view === ViewMode.LOCAL || diversionTabs.includes(view as string);

  return (
    <div className="flex min-h-screen bg-[var(--theme-bg)] text-[var(--theme-ink)]">
      {/* Sidebar - responsive */}
      <Sidebar 
        currentView={view} 
        setView={(v) => { setView(v); if(v !== ViewMode.LIBRARY && !diversionTabs.includes(v as string)) setGlobalFilter(''); }}
        diversionTabs={diversionTabs}
        onAddDiversionTab={handleAddDiversionTab}
        onRemoveDiversionTab={(name) => { setDiversionTabs(p => p.filter(t => t !== name)); if(view === name) setView(ViewMode.LIBRARY); }}
        availableDiversionTags={availableDiversionTags}
        isOpen={isSidebarOpen} // Pass isOpen state
        onClose={toggleSidebar} // Pass onClose handler
      />

      {/* Overlay for mobile sidebar */}
      {isSidebarOpen && (
        <div 
          className="fixed inset-0 bg-black/45 z-[190] lg:hidden"
          onClick={toggleSidebar}
        ></div>
      )}

      <main className="flex-1 p-4 lg:p-6 w-full overflow-y-auto">
        {/* Hamburger menu for mobile */}
        <button 
          onClick={toggleSidebar} 
          className="lg:hidden fixed top-4 left-4 p-2 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-surface-soft)] shadow-md text-[var(--theme-ink)] z-10"
          aria-label="Open sidebar"
        >
          <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 6h16M4 12h16M4 18h16" /></svg>
        </button>

        <div className="w-full">
          <div
            className={
              isDashboardView
                ? ''
                : isDataView
                ? 'w-full'
                : 'rounded-[28px] border border-[#17171B]/24 bg-[#F5F1E6]/76 p-4 md:p-6 shadow-[0_10px_24px_rgba(23,23,27,0.08)]'
            }
          >
            {renderContent()}
          </div>
        </div>
      </main>

      {showReclassifyPreferencePanel && (
        <div className="fixed inset-0 z-[260] flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-4xl max-h-[88vh] overflow-y-auto rounded-2xl border border-[#C9C1AE] bg-[#F5F1E6] p-4 md:p-5 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-base font-bold text-[#17171B]">{t('preferenceSettings')}</h3>
              <button
                type="button"
                onClick={() => setShowReclassifyPreferencePanel(false)}
                className="px-3 py-1.5 text-xs rounded-lg border border-[#C9C1AE] bg-white text-[#17171B] hover:bg-[#E7D26F]"
              >
                {t('cancel')}
              </button>
            </div>

            <p className="text-[11px] text-[#17171B] mb-3">{t('prefIntro')}</p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <label className="text-xs text-[#17171B]">
                <div className="font-semibold mb-1">{t('focusGoals')}</div>
                <input
                  type="text"
                  className="w-full rounded-lg border border-[#C9C1AE] bg-white px-3 py-2 text-xs"
                  value={preferenceDraft.focusGoals.join(', ')}
                  onChange={(e) => setPreferenceDraft(prev => ({ ...prev, focusGoals: parseCommaList(e.target.value) }))}
                />
                <div className="mt-1 text-[10px] text-[#17171B]/75">{t('focusGoalsHint')}</div>
              </label>

              <label className="text-xs text-[#17171B]">
                <div className="font-semibold mb-1">{t('weeklyLearningHours')}</div>
                <input
                  type="number"
                  min={1}
                  className="w-full rounded-lg border border-[#C9C1AE] bg-white px-3 py-2 text-xs"
                  value={preferenceDraft.weeklyLearningHours}
                  onChange={(e) => setPreferenceDraft(prev => ({ ...prev, weeklyLearningHours: Math.max(1, Number(e.target.value || 1)) }))}
                />
                <div className="mt-1 text-[10px] text-[#17171B]/75">{t('weeklyLearningHoursHint')}</div>
              </label>

              <label className="text-xs text-[#17171B]">
                <div className="font-semibold mb-1">{t('prioritizedSkills')}</div>
                <input
                  type="text"
                  className="w-full rounded-lg border border-[#C9C1AE] bg-white px-3 py-2 text-xs"
                  value={preferenceDraft.prioritizedSkills.join(', ')}
                  onChange={(e) => setPreferenceDraft(prev => ({ ...prev, prioritizedSkills: parseCommaList(e.target.value) }))}
                />
                <div className="mt-1 text-[10px] text-[#17171B]/75">{t('prioritizedSkillsHint')}</div>
              </label>

              <label className="text-xs text-[#17171B]">
                <div className="font-semibold mb-1">{t('prioritizedTopics')}</div>
                <input
                  type="text"
                  className="w-full rounded-lg border border-[#C9C1AE] bg-white px-3 py-2 text-xs"
                  value={preferenceDraft.prioritizedTopics.join(', ')}
                  onChange={(e) => setPreferenceDraft(prev => ({ ...prev, prioritizedTopics: parseCommaList(e.target.value) }))}
                />
                <div className="mt-1 text-[10px] text-[#17171B]/75">{t('prioritizedTopicsHint')}</div>
              </label>

              <label className="text-xs text-[#17171B]">
                <div className="font-semibold mb-1">{t('avoidTopics')}</div>
                <input
                  type="text"
                  className="w-full rounded-lg border border-[#C9C1AE] bg-white px-3 py-2 text-xs"
                  value={preferenceDraft.avoidTopics.join(', ')}
                  onChange={(e) => setPreferenceDraft(prev => ({ ...prev, avoidTopics: parseCommaList(e.target.value) }))}
                />
                <div className="mt-1 text-[10px] text-[#17171B]/75">{t('avoidTopicsHint')}</div>
              </label>

              <label className="text-xs text-[#17171B]">
                <div className="font-semibold mb-1">{t('actionStyle')}</div>
                <select
                  className="w-full rounded-lg border border-[#C9C1AE] bg-white px-3 py-2 text-xs"
                  value={preferenceDraft.preferredActionStyle}
                  onChange={(e) => setPreferenceDraft(prev => ({ ...prev, preferredActionStyle: e.target.value as UserPreferenceProfile['preferredActionStyle'] }))}
                >
                  <option value="concise">{t('concise')}</option>
                  <option value="checklist">{t('checklist')}</option>
                </select>
                <div className="mt-1 text-[10px] text-[#17171B]/75">{t('actionStyleHint')}</div>
              </label>
            </div>

            <div className="mt-4 rounded-xl border border-[#C9C1AE] bg-white/65 p-3">
              <div className="text-xs font-semibold text-[#17171B]">{t('actionTierMix')}</div>
              <div className="mt-1 text-[10px] text-[#17171B]/75">{t('actionTierMixHint')}</div>
              <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                {(['none', 'light', 'strict'] as const).map((tierKey) => (
                  <label key={tierKey} className="text-xs text-[#17171B] rounded-lg border border-[#C9C1AE] bg-white px-2 py-2">
                    <div className="mb-1 font-semibold">{t(`actionTier${tierKey.charAt(0).toUpperCase()}${tierKey.slice(1)}`)}</div>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      className="w-full rounded-md border border-[#C9C1AE] bg-white px-2 py-1 text-xs"
                      value={preferenceDraft.actionTierRatios[tierKey]}
                      onChange={(e) =>
                        setPreferenceDraft((prev) => ({
                          ...prev,
                          actionTierRatios: {
                            ...prev.actionTierRatios,
                            [tierKey]: Math.max(0, Math.min(100, Number(e.target.value || 0))),
                          },
                        }))
                      }
                      onBlur={() =>
                        setPreferenceDraft((prev) => ({
                          ...prev,
                          actionTierRatios: normalizeActionTierRatios(prev.actionTierRatios),
                        }))
                      }
                    />
                  </label>
                ))}
              </div>
              <div className="mt-2 text-[10px] text-[#17171B]/75">
                {t('actionTierTotal')}: {(
                  Number(preferenceDraft.actionTierRatios.none || 0) +
                  Number(preferenceDraft.actionTierRatios.light || 0) +
                  Number(preferenceDraft.actionTierRatios.strict || 0)
                ).toFixed(0)}%
              </div>
            </div>

            <div className="mt-4 rounded-xl border border-[#C9C1AE] bg-white/65 p-3">
              <div className="text-xs font-semibold text-[#17171B]">{t('pathWeights')}</div>
              <div className="mt-1 text-[10px] text-[#17171B]/75">{t('pathWeightsHint')}</div>
              <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                {Object.keys(preferenceDraft.pathWeights).sort().map(path => (
                  <label key={path} className="text-xs text-[#17171B] rounded-lg border border-[#C9C1AE] bg-white px-2 py-2">
                    <div className="mb-1 flex items-center justify-between">
                      <span className="font-semibold">{path}</span>
                      {!['Snack', 'Inspire', 'Explore', 'Train', 'Study', 'Library', 'Pending'].includes(path) && (
                        <button
                          type="button"
                          className="text-[10px] text-[#17171B]/70 hover:text-[#17171B]"
                          onClick={() => removePathWeightKey(path)}
                        >
                          {t('delete')}
                        </button>
                      )}
                    </div>
                    <input
                      type="number"
                      min={1}
                      max={5}
                      className="w-full rounded-md border border-[#C9C1AE] bg-white px-2 py-1 text-xs"
                      value={preferenceDraft.pathWeights[path]}
                      onChange={(e) =>
                        setPreferenceDraft(prev => ({
                          ...prev,
                          pathWeights: {
                            ...prev.pathWeights,
                            [path]: Math.max(1, Math.min(5, Number(e.target.value || 3))),
                          },
                        }))
                      }
                    />
                  </label>
                ))}
              </div>

              <div className="mt-3 flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  className="flex-1 rounded-lg border border-[#C9C1AE] bg-white px-3 py-2 text-xs"
                  placeholder={t('addPathKey')}
                  value={newPathKey}
                  onChange={(e) => setNewPathKey(e.target.value)}
                />
                <button
                  type="button"
                  onClick={addPathWeightKey}
                  className="px-3 py-2 rounded-lg border border-[#C9C1AE] bg-white text-xs font-semibold text-[#17171B] hover:bg-[#E7D26F]"
                >
                  {t('add')}
                </button>
              </div>
            </div>

            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowReclassifyPreferencePanel(false)}
                className="px-3 py-2 rounded-lg border border-[#C9C1AE] bg-white text-xs font-semibold text-[#17171B] hover:bg-[#E7D26F]"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                onClick={handleSaveAndReclassify}
                disabled={isReclassifying}
                className={`px-3 py-2 rounded-lg text-xs font-semibold border border-[#C9C1AE] ${
                  isReclassifying ? 'bg-slate-100 text-slate-400 cursor-not-allowed' : 'bg-[#17171B] text-white hover:bg-[#7C9354]'
                }`}
              >
                {isReclassifying ? t('reclassifyingByPreference') : t('reclassifyByPreference')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;





