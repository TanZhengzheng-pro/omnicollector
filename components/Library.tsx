
import React, { useState, useEffect, useRef, useMemo, useDeferredValue } from 'react';
import { Bookmark, Platform, ColumnDefinition, PathConfig, ColumnType } from '../types';
import { useI18n } from '../i18n';
import { isLocalFallbackLikeText } from '../services/ollamaService';
import { saveLatestSnapshot } from '../services/localSnapshotStore';
import { isLowSignalXhsEvidence } from '../services/platformTextEnrichment';
import {
  buildNotionSyncItems,
  clearNotionSyncDatabaseBinding,
  fetchNotionSyncStatus,
  loadNotionSyncConfig,
  NotionSyncConfig,
  saveNotionSyncConfig,
  syncBookmarksToNotion,
} from '../services/notionSyncService';

interface LibraryProps {
  bookmarks: Bookmark[];
  onDelete: (ids: string[]) => void;
  onUpdateDiversion: (ids: string[], tags: string[]) => void;
  onUpdateBookmarkField: (id: string, patch: Partial<Bookmark>) => void;
  onUpdateCustomData: (id: string, columnId: string, value: any) => void;
  filter: string;
  setFilter: (f: string) => void;
  diversionLock?: string;
  pathConfig: PathConfig;
  onAddColumn?: (column: ColumnDefinition) => void;
  onRemoveColumn?: (columnId: string) => void;
  onUpdateColumnOrder: (newOrder: string[]) => void;
  availableDiversionTags: string[];
  onReclassifyByPreferences?: () => void;
  isReclassifying?: boolean;
  onReanalyzeLowQuality?: () => void;
  isReanalyzingLowQuality?: boolean;
  reanalysisProgress?: { done: number; total: number };
  reanalysisStatus?: string;
  backgroundRefineState?: {
    active: boolean;
    done: number;
    total: number;
    status: string;
    completed: number;
  };
}

const getStandardColumns = (t: (key: string) => string): ColumnDefinition[] => [
  { id: 'select', name: '', type: 'text', isStandard: true },
  { id: 'cover', name: t('colPreview'), type: 'text', isStandard: true },
  { id: 'title', name: t('colVideoTitle'), type: 'text', isStandard: true },
  { id: 'durationSec', name: t('colDurationViews'), type: 'text', isStandard: true },
  { id: 'publisher', name: t('colPublisher'), type: 'text', isStandard: true },
  { id: 'topics', name: t('colTopics'), type: 'text', isStandard: true },
  { id: 'keyContentOverview', name: t('colKeyOverview'), type: 'text', isStandard: true },
  { id: 'keyTakeaways', name: t('colKeyTakeaways'), type: 'text', isStandard: true },
  { id: 'recommendedAction', name: t('colRecommendedAction'), type: 'text', isStandard: true },
  { id: 'diversion', name: t('colDiversion'), type: 'text', isStandard: true },
  { id: 'skills', name: t('colSkills'), type: 'text', isStandard: true },
  { id: 'valueScore', name: t('colValueScore'), type: 'text', isStandard: true },
  { id: 'noveltyLevel', name: t('colNoveltyLevel'), type: 'text', isStandard: true },
];

const getCoverFallbackUrl = (url?: string): string | undefined => {
  if (!url) return undefined;
  if (/^\/api\/bili-img\//i.test(url) || /^\/api\/bili-img-i[0-9]+\//i.test(url) || /^\/api\/bili-img-i\//i.test(url)) {
    const atIndex = url.indexOf('@');
    return atIndex > 0 ? url.substring(0, atIndex) : url;
  }
  const atIndex = url.indexOf('@');
  if (url.includes('hdslb.com') && atIndex > 0) {
    try {
      const u = new URL(url);
      const m = u.host.match(/^i([0-9]+)\.hdslb\.com$/i);
      const prefix = m?.[1]
        ? `/api/bili-img-i${m[1]}`
        : /^i\.hdslb\.com$/i.test(u.host)
        ? '/api/bili-img-i'
        : '/api/bili-img-i0';
      return `${prefix}${u.pathname}${u.search || ''}`;
    } catch {
      return url.substring(0, atIndex);
    }
  }
  return undefined;
};

const toDisplayCoverUrl = (url?: string): string | undefined => {
  if (!url) return undefined;
  const oldProxy = url.match(/^\/api\/bili-img\/([^/]+)(\/.*)$/i);
  if (oldProxy?.[1] && oldProxy?.[2]) {
    const host = oldProxy[1];
    const m = host.match(/^i([0-9]+)\.hdslb\.com$/i);
    const prefix = m?.[1]
      ? `/api/bili-img-i${m[1]}`
      : /^i\.hdslb\.com$/i.test(host)
      ? '/api/bili-img-i'
      : '/api/bili-img-i0';
    return `${prefix}${oldProxy[2]}`;
  }
  if (/^\/api\/bili-img-i[0-9]+\//i.test(url) || /^\/api\/bili-img-i\//i.test(url)) return url;
  if (!url.includes('hdslb.com')) return url;
  try {
    const u = new URL(url);
    const m = u.host.match(/^i([0-9]+)\.hdslb\.com$/i);
    const prefix = m?.[1]
      ? `/api/bili-img-i${m[1]}`
      : /^i\.hdslb\.com$/i.test(u.host)
      ? '/api/bili-img-i'
      : '/api/bili-img-i0';
    return `${prefix}${u.pathname}${u.search || ''}`;
  } catch {
    return url;
  }
};

const toDirectCoverUrl = (url?: string): string | undefined => {
  if (!url) return undefined;
  const proxied = url.match(/^\/api\/bili-img-i([0-9]+)(\/.*)$/i);
  if (proxied?.[1] && proxied?.[2]) return `https://i${proxied[1]}.hdslb.com${proxied[2]}`;
  const proxiedCommon = url.match(/^\/api\/bili-img-i(\/.*)$/i);
  if (proxiedCommon?.[1]) return `https://i.hdslb.com${proxiedCommon[1]}`;
  if (/^https?:\/\//i.test(url)) return url;
  return undefined;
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

const getAnalysisStageBadge = (bookmark: Bookmark): { label: string; className: string } | null => {
  const stage = String(bookmark.customData?.analysisStage || '');
  const evidenceSource = String(bookmark.customData?.analysisEvidenceSource || '');
  const rawEvidence = String(bookmark.rawText || bookmark.retrievalText || '').trim();
  const xhsLowSignalEvidence =
    bookmark.platform === 'xiaohongshu' &&
    rawEvidence &&
    isLowSignalXhsEvidence(rawEvidence);
  const xhsUntrustedEvidence =
    bookmark.platform === 'xiaohongshu' &&
    rawEvidence &&
    evidenceSource === 'platform' &&
    !bookmark.userEdited;
  if (bookmark.userEdited || stage === 'edited') {
    return {
      label: '已人工修改',
      className: 'border border-[#B7D1F3] bg-[#DCEBFF] text-[#184A8B]',
    };
  }
  if (stage === 'queued') {
    return {
      label: '排队精修',
      className: 'border border-[#E7D26F] bg-[#FFF4CF] text-[#7A5A00]',
    };
  }
  if (stage === 'refining') {
    return {
      label: '精修中',
      className: 'border border-[#E7C47A] bg-[#FDE3B4] text-[#7A4200]',
    };
  }
  if (stage === 'refined') {
    return {
      label: '已精修',
      className: 'border border-[#A9D5A9] bg-[#D8F1D8] text-[#255B2D]',
    };
  }
  if (xhsLowSignalEvidence || xhsUntrustedEvidence) {
    return {
      label: '基础分析',
      className: 'border border-[#CDC4F0] bg-[#ECE7FB] text-[#4A3E82]',
    };
  }
  return {
    label: '基础分析',
    className: 'border border-[#CDC4F0] bg-[#ECE7FB] text-[#4A3E82]',
  };
};

const VIRTUAL_ROW_HEIGHT = 148;
const VIRTUAL_ROW_BUFFER = 4;

const toSortableText = (value: any): string => {
  if (value == null) return '';
  if (Array.isArray(value)) return value.join(' ');
  return String(value);
};

const getSketchIconByBookmark = (bookmark: Bookmark) => {
  const text = `${bookmark.mainCategory || ''} ${bookmark.primaryPath || ''} ${(bookmark.tags || []).join(' ')}`.toLowerCase();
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

const toOpenableUrl = (url: string, platform: Platform): string | null => {
  let raw = (url || '').trim();
  raw = raw.replace(/\\"/g, '"').replace(/\\'/g, "'");
  raw = raw.replace(/^["'`]+|["'`]+$/g, '');
  const embeddedHttp = raw.match(/https?:\/\/[^\s"'<>]+/i);
  if (embeddedHttp) raw = embeddedHttp[0];
  if (!raw || raw === '#' || raw === 'local-video') return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith('//')) return `https:${raw}`;
  if (raw.startsWith('/watch') || raw.startsWith('watch?v=')) {
    const path = raw.startsWith('/') ? raw : `/${raw}`;
    return `https://www.youtube.com${path}`;
  }
  if (raw.startsWith('BV') || raw.startsWith('bv')) return `https://www.bilibili.com/video/${raw}`;
  if (platform === 'youtube' && raw.startsWith('youtu.be/')) return `https://${raw}`;
  return `https://${raw.replace(/^\/+/, '')}`;
};

const Library: React.FC<LibraryProps> = ({ 
  bookmarks, 
  onDelete, 
  onUpdateDiversion,
  onUpdateBookmarkField,
  onUpdateCustomData,
  filter, 
  setFilter,
  diversionLock,
  pathConfig,
  onAddColumn,
  onRemoveColumn,
  onUpdateColumnOrder,
  availableDiversionTags,
  onReclassifyByPreferences,
  isReclassifying,
  onReanalyzeLowQuality,
  isReanalyzingLowQuality,
  reanalysisProgress,
  reanalysisStatus,
  backgroundRefineState,
}) => {
  const { t } = useI18n();
  const standardColumns = useMemo(() => getStandardColumns(t), [t]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [newDiversionInput, setNewDiversionInput] = useState<Record<string, string>>({});
  const [activePickerId, setActivePickerId] = useState<string | null>(null);
  const [isAddingCol, setIsAddingCol] = useState(false);
  const [newColName, setNewColName] = useState('');
  const [newColType, setNewColType] = useState<ColumnType>('text');
  const [newColOptions, setNewColOptions] = useState('');
  const [batchTagMenuOpen, setBatchTagMenuOpen] = useState(false);
  const [sortConfig, setSortConfig] = useState<{ id: string; dir: 'asc' | 'desc' } | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [topicDrafts, setTopicDrafts] = useState<Record<string, string>>({});
  const [actionGuideDrafts, setActionGuideDrafts] = useState<Record<string, string>>({});
  const [actionItemsDrafts, setActionItemsDrafts] = useState<Record<string, string>>({});
  const [actionGuideEditorOpen, setActionGuideEditorOpen] = useState<Record<string, boolean>>({});
  const [contentEditorId, setContentEditorId] = useState<string | null>(null);
  const [contentDrafts, setContentDrafts] = useState<Record<string, string>>({});
  const [isNotionDialogOpen, setIsNotionDialogOpen] = useState(false);
  const [notionScope, setNotionScope] = useState<'current' | 'selected'>('current');
  const [notionConfig, setNotionConfig] = useState<NotionSyncConfig>(() => loadNotionSyncConfig());
  const [notionStatusLoading, setNotionStatusLoading] = useState(false);
  const [notionServerConfigured, setNotionServerConfigured] = useState(false);
  const [notionStatusMessage, setNotionStatusMessage] = useState('');
  const [notionSyncing, setNotionSyncing] = useState(false);
  const [notionResultMessage, setNotionResultMessage] = useState('');
  
  const [searchHistory, setSearchHistory] = useState<string[]>(() => {
    const saved = localStorage.getItem('omni-search-history');
    return saved ? JSON.parse(saved) : [];
  });
  const [showHistory, setShowHistory] = useState(false);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const batchTagRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const deferredBookmarks = useDeferredValue(bookmarks);
  const deferredFilter = useDeferredValue(filter);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(720);

  const [colWidths, setColWidths] = useState<Record<string, number>>({
    select: 40,
    cover: 100,
    title: 280,
    durationSec: 110,
    publisher: 140,
    topics: 180,
    keyContentOverview: 360,
    keyTakeaways: 360,
    recommendedAction: 260,
    diversion: 180,
    skills: 170,
    valueScore: 110,
    noveltyLevel: 120,
  });

  const resizingCol = useRef<string | null>(null);
  const startX = useRef<number>(0);
  const startWidth = useRef<number>(0);
  const pickerRef = useRef<HTMLDivElement>(null);

  const filteredBookmarks = useMemo(() => {
    return deferredBookmarks.filter(b => {
      if (diversionLock) {
        const lock = diversionLock.trim();
        const synonyms: Record<string, string[]> = {
          Inspire: ['Inspire', '触动/激励', '激励', '触动', 'inspire', 'motiv'],
          Snack: ['Snack', '搞笑/娱乐', '娱乐', '搞笑', 'fun', 'entertain'],
          Explore: ['Explore', '新领域/探索', '探索', 'new domain', 'explore'],
          Train: ['Train', '跟练/训练', '训练', '跟练', 'train', 'practice'],
          Study: ['Study', '深度/学习', '学习', '深度', 'study'],
          Library: ['Library', '书单/影单', '书单', '影单', 'library', 'list'],
          Pending: ['Pending', '未分类', 'pending'],
        };
        const candidates = new Set([lock, ...(synonyms[lock] || [])]);
        const inSet = (value?: string) => {
          const v = (value || '').trim();
          if (!v) return false;
          for (const c of candidates) {
            if (v === c) return true;
            if (v.toLowerCase().includes(c.toLowerCase())) return true;
          }
          return false;
        };
        const hasTag = (b.diversionTags || []).some(tag => inSet(tag));
        if (!hasTag) return false;
      }
      const lowerFilter = deferredFilter.toLowerCase();
      return b.title.toLowerCase().includes(lowerFilter) || 
             b.mainCategory.toLowerCase().includes(lowerFilter) ||
             (b.tags && b.tags.some(t => t.toLowerCase().includes(lowerFilter))) ||
             (b.author && b.author.toLowerCase().includes(lowerFilter)) ||
             (b.publisher && b.publisher.toLowerCase().includes(lowerFilter)) ||
             (b.topics && b.topics.some(t => t.toLowerCase().includes(lowerFilter))) ||
             (b.skills && b.skills.some(t => t.toLowerCase().includes(lowerFilter))) ||
             (b.platform && String(b.platform).toLowerCase().includes(lowerFilter)) ||
             (b.sourcePlatform && b.sourcePlatform.toLowerCase().includes(lowerFilter));
    });
  }, [deferredBookmarks, deferredFilter, diversionLock]);

  const sortedBookmarks = useMemo(() => {
    if (!sortConfig) return filteredBookmarks;
    const { id, dir } = sortConfig;
    const factor = dir === 'asc' ? 1 : -1;
    const sorted = [...filteredBookmarks].sort((a, b) => {
      const getValue = (bookmark: Bookmark) => {
        if (id === 'diversion') return bookmark.diversionTags?.join(' ') || '';
        if (id === 'cover') return toSortableText(bookmark.title);
        const standardValue = (bookmark as any)[id];
        if (standardValue !== undefined) return standardValue;
        return bookmark.customData?.[id];
      };
      const left = getValue(a);
      const right = getValue(b);
      if (typeof left === 'number' && typeof right === 'number') return (left - right) * factor;
      const leftNum = Number(left);
      const rightNum = Number(right);
      if (!Number.isNaN(leftNum) && !Number.isNaN(rightNum)) return (leftNum - rightNum) * factor;
      return toSortableText(left).localeCompare(toSortableText(right), 'zh-Hans', { numeric: true }) * factor;
    });
    return sorted;
  }, [filteredBookmarks, sortConfig]);

  useEffect(() => {
    setCurrentPage(1);
  }, [filter, diversionLock, sortConfig, bookmarks.length]);

  const totalPages = Math.max(1, Math.ceil(sortedBookmarks.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const pageStart = (safePage - 1) * pageSize;
  const pageItems = useMemo(
    () => sortedBookmarks.slice(pageStart, pageStart + pageSize),
    [sortedBookmarks, pageStart, pageSize]
  );
  const virtualEnabled = pageItems.length > 40;
  const visibleRange = useMemo(() => {
    if (!virtualEnabled) {
      return { start: 0, end: pageItems.length, topPadding: 0, bottomPadding: 0 };
    }
    const visibleCount = Math.max(1, Math.ceil(viewportHeight / VIRTUAL_ROW_HEIGHT));
    const start = Math.max(0, Math.floor(scrollTop / VIRTUAL_ROW_HEIGHT) - VIRTUAL_ROW_BUFFER);
    const end = Math.min(pageItems.length, start + visibleCount + VIRTUAL_ROW_BUFFER * 2);
    return {
      start,
      end,
      topPadding: start * VIRTUAL_ROW_HEIGHT,
      bottomPadding: Math.max(0, (pageItems.length - end) * VIRTUAL_ROW_HEIGHT),
    };
  }, [pageItems.length, scrollTop, viewportHeight, virtualEnabled]);
  const visiblePageItems = useMemo(
    () => (virtualEnabled ? pageItems.slice(visibleRange.start, visibleRange.end) : pageItems),
    [pageItems, visibleRange, virtualEnabled]
  );
  const allBookmarkIds = useMemo(() => bookmarks.map((b) => b.id), [bookmarks]);

  const allAvailableColumns = useMemo(() => {
    const map = new Map<string, ColumnDefinition>();
    standardColumns.forEach(col => map.set(col.id, col));
    pathConfig.columns.forEach(col => map.set(col.id, col));
    return map;
  }, [pathConfig.columns, standardColumns]);

  const currentOrder = useMemo(() => {
    // Ensure 'select' is always first
    const order = pathConfig.columnOrder.filter(id => allAvailableColumns.has(id));
    if (!order.includes('select')) return ['select', ...order];
    return order;
  }, [pathConfig.columnOrder, allAvailableColumns]);
  const isDiversionView = Boolean(diversionLock);
  const hiddenStandardColumns = useMemo(
    () =>
      standardColumns.filter(col => col.id !== 'select' && !currentOrder.includes(col.id)),
    [currentOrder, standardColumns]
  );

  const lowQualityFallbackCount = useMemo(
    () =>
      filteredBookmarks.filter((bookmark) =>
        isLocalFallbackLikeText(
          [
            bookmark.summary || '',
            bookmark.aiAnalysis || '',
            bookmark.insightSummary || '',
            bookmark.keyContentOverview || '',
            bookmark.recommendedAction || '',
            ...(bookmark.actionItems || []),
            ...(bookmark.keyTakeaways || []),
          ].join(' ')
        )
      ).length,
    [filteredBookmarks]
  );

  const notionScopeItems = useMemo(
    () => (notionScope === 'selected' ? bookmarks.filter((item) => selectedIds.has(item.id)) : filteredBookmarks),
    [bookmarks, filteredBookmarks, notionScope, selectedIds]
  );

  const parseActionItemsDraft = (text: string): string[] =>
    text
      .split('\n')
      .map(item => item.trim())
      .filter(Boolean);

  const activeContentBookmark = useMemo(
    () => (contentEditorId ? bookmarks.find((item) => item.id === contentEditorId) || null : null),
    [bookmarks, contentEditorId]
  );

  const openContentEditor = (bookmark: Bookmark) => {
    setContentDrafts(prev => ({
      ...prev,
      [bookmark.id]: prev[bookmark.id] ?? bookmark.rawText ?? bookmark.retrievalText ?? '',
    }));
    setContentEditorId(bookmark.id);
  };

  const refreshNotionStatus = React.useCallback(async () => {
    setNotionStatusLoading(true);
    try {
      const status = await fetchNotionSyncStatus();
      setNotionServerConfigured(status.configured);
      setNotionStatusMessage(status.message || (status.configured ? t('notionSyncReady') : t('notionSyncMissingToken')));
    } catch (error) {
      setNotionServerConfigured(false);
      setNotionStatusMessage(error instanceof Error ? error.message : String(error || t('notionSyncMissingToken')));
    } finally {
      setNotionStatusLoading(false);
    }
  }, [t]);

  const openNotionDialog = (scope: 'current' | 'selected') => {
    setNotionScope(scope);
    setNotionResultMessage('');
    setIsNotionDialogOpen(true);
  };

  const handleNotionTargetChange = (value: string) => {
    setNotionConfig(prev => {
      if (prev.targetInput === value) return prev;
      return clearNotionSyncDatabaseBinding({
        ...prev,
        targetInput: value,
      });
    });
  };

  const handleNotionSync = async () => {
    if (notionScopeItems.length === 0) {
      setNotionResultMessage(t('notionSyncNothingToSync'));
      return;
    }
    if (!notionConfig.databaseId && !notionConfig.targetInput.trim()) {
      setNotionResultMessage(t('notionSyncTargetRequired'));
      return;
    }
    setNotionSyncing(true);
    setNotionResultMessage('');
    try {
      const result = await syncBookmarksToNotion(notionConfig, buildNotionSyncItems(notionScopeItems));
      const nextConfig: NotionSyncConfig = {
        ...notionConfig,
        databaseId: result.databaseId || notionConfig.databaseId,
        databaseUrl: result.databaseUrl || notionConfig.databaseUrl,
        databaseTitle: result.databaseTitle || notionConfig.databaseTitle,
      };
      setNotionConfig(nextConfig);
      setNotionServerConfigured(result.configured);
      setNotionStatusMessage(result.message || t('notionSyncReady'));
      setNotionResultMessage(
        `${t('notionSyncSuccess')}：${result.created} 新增，${result.updated} 更新，${result.skipped} 跳过。`
      );
    } catch (error) {
      setNotionResultMessage(error instanceof Error ? error.message : String(error || 'Notion sync failed.'));
    } finally {
      setNotionSyncing(false);
    }
  };

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) setActivePickerId(null);
      if (searchContainerRef.current && !searchContainerRef.current.contains(event.target as Node)) setShowHistory(false);
      if (batchTagRef.current && !batchTagRef.current.contains(event.target as Node)) setBatchTagMenuOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const updateViewport = () => setViewportHeight(container.clientHeight || 720);
    updateViewport();

    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => updateViewport())
      : null;
    observer?.observe(container);

    return () => observer?.disconnect();
  }, []);

  useEffect(() => {
    setScrollTop(0);
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [safePage, pageSize, filter, diversionLock, sortConfig]);

  useEffect(() => {
    saveNotionSyncConfig(notionConfig);
  }, [notionConfig]);

  useEffect(() => {
    if (!isNotionDialogOpen) return;
    refreshNotionStatus();
  }, [isNotionDialogOpen, refreshNotionStatus]);

  useEffect(() => {
    if (selectedIds.size === 0 && notionScope === 'selected') {
      setNotionScope('current');
    }
  }, [notionScope, selectedIds.size]);

  const toggleSelectAll = () => {
    const pageIds = pageItems.map(b => b.id);
    const isAllSelected = pageIds.length > 0 && pageIds.every(id => selectedIds.has(id));
    const next = new Set(selectedIds);
    if (isAllSelected) {
      pageIds.forEach(id => next.delete(id));
    } else {
      pageIds.forEach(id => next.add(id));
    }
    setSelectedIds(next);
  };

  const toggleSelect = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  const onMouseDown = (col: string, e: React.MouseEvent) => {
    resizingCol.current = col;
    startX.current = e.pageX;
    startWidth.current = colWidths[col] || 150;
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    document.body.style.cursor = 'col-resize';
  };

  const onMouseMove = (e: MouseEvent) => {
    if (!resizingCol.current) return;
    const diff = e.pageX - startX.current;
    setColWidths(prev => ({ ...prev, [resizingCol.current!]: Math.max(20, startWidth.current + diff) }));
  };

  const onMouseUp = () => {
    resizingCol.current = null;
    document.removeEventListener('mousemove', onMouseMove);
    document.removeEventListener('mouseup', onMouseUp);
    document.body.style.cursor = 'default';
  };

  const moveColumn = (index: number, direction: 'left' | 'right') => {
    const newOrder = [...currentOrder];
    const targetIndex = direction === 'left' ? index - 1 : index + 1;
    // Don't allow moving anything before 'select'
    if (targetIndex > 0 && targetIndex < newOrder.length && index > 0) {
      [newOrder[index], newOrder[targetIndex]] = [newOrder[targetIndex], newOrder[index]];
      onUpdateColumnOrder(newOrder);
    }
  };

  const handleCreateColumn = () => {
    if (!onAddColumn) return;
    const name = newColName.trim();
    if (!name) return;
    const id = `col_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const options =
      newColType === 'select' || newColType === 'multi-select'
        ? newColOptions.split(',').map(v => v.trim()).filter(Boolean)
        : undefined;
    onAddColumn({ id, name, type: newColType, options });
    setNewColName('');
    setNewColType('text');
    setNewColOptions('');
    setIsAddingCol(false);
  };

  const handleAddStandardColumn = (columnId: string) => {
    const next = [...currentOrder];
    if (!next.includes(columnId)) {
      next.push(columnId);
      onUpdateColumnOrder(next);
    }
  };

  const handleBatchTag = (tag: string) => {
    onUpdateDiversion(Array.from(selectedIds), [tag]);
    setBatchTagMenuOpen(false);
    setSelectedIds(new Set());
  };

  const escapeCsvCell = (value: unknown): string => {
    const text = value == null ? '' : String(value);
    if (/[",\r\n]/.test(text)) {
      return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
  };

  const formatDuration = (bookmark: Bookmark): string => {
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

  const buildCsvPayload = (items: Bookmark[]) => {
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
      formatDuration(b),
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

    return [headers, ...rows]
      .map(row => row.map(escapeCsvCell).join(','))
      .join('\r\n');
  };

  const downloadCsv = (csv: string, fileName: string) => {
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const exportSelectedToCsv = () => {
    const selected = bookmarks.filter(b => selectedIds.has(b.id));
    if (selected.length === 0) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    downloadCsv(buildCsvPayload(selected), `knowledge-base-selected-${stamp}.csv`);
  };

  const exportLibrarySnapshot = async () => {
    if (bookmarks.length === 0) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = `knowledge-base-snapshot-${stamp}.csv`;
    const csv = buildCsvPayload(bookmarks);
    downloadCsv(csv, fileName);
    try {
      await saveLatestSnapshot({
        fileName,
        createdAt: Date.now(),
        rowCount: bookmarks.length,
        csvText: `\uFEFF${csv}`,
        bookmarks,
      });
    } catch {
      // Download still succeeds if snapshot cache write fails.
    }
  };

  const renderStandardCell = (bookmark: Bookmark, colId: string) => {
    const setField = (patch: Partial<Bookmark>) => onUpdateBookmarkField(bookmark.id, patch);
    switch (colId) {
      case 'select':
        return (
          <div className="flex items-center justify-center">
            <input 
              type="checkbox" 
              className="w-4 h-4 rounded border-[#C9C1AE] text-[#17171B] focus:ring-[#17171B] cursor-pointer" 
              checked={selectedIds.has(bookmark.id)}
              onChange={() => toggleSelect(bookmark.id)}
            />
          </div>
        );
        case 'cover':
          if (bookmark.platform === 'xiaohongshu') {
            const tone = getPathPreviewStyle(bookmark.primaryPath);
            return (
              <div
                className="h-14 rounded-lg flex items-center justify-center text-[10px] font-black p-2 text-center border border-[#C9C1AE] leading-4"
                style={{ background: tone.bg, color: tone.text }}
                title={bookmark.title}
              >
                <span className="line-clamp-2">{bookmark.title || t('previewNA')}</span>
              </div>
            );
          }
          return bookmark.cover ? (
            <div className="relative h-14 rounded overflow-hidden shadow-sm bg-[#E7D26F] border border-[#C9C1AE]">
            <img
              src={toDisplayCoverUrl(bookmark.cover)}
              data-fallback-src={getCoverFallbackUrl(bookmark.cover)}
              data-direct-src={toDirectCoverUrl(bookmark.cover)}
              className="w-full h-full object-cover"
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={(e) => {
                const img = e.currentTarget as HTMLImageElement;
                const fallbackSrc = img.dataset.fallbackSrc;
                if (fallbackSrc && img.src !== fallbackSrc) {
                  img.src = fallbackSrc;
                  return;
                }
                const directSrc = img.dataset.directSrc;
                if (directSrc && img.src !== directSrc) {
                  img.src = directSrc;
                  return;
                }
                img.style.display = 'none';
                const fallback = img.nextElementSibling as HTMLDivElement | null;
                if (fallback) fallback.style.display = 'flex';
              }}
            />
                <div className="absolute inset-0 flex-col items-center justify-center text-[10px] text-[#17171B] font-bold bg-[#E7D26F]" style={{ display: 'none' }}>
                  {getSketchIconByBookmark(bookmark)}
                  <span className="mt-1">{t('previewNA')}</span>
                </div>
              </div>
            ) : (
              <div className="h-14 bg-[#E7D26F] rounded-lg flex flex-col items-center justify-center text-[10px] text-[#17171B] font-black p-2 text-center border border-[#C9C1AE]">
                {getSketchIconByBookmark(bookmark)}
                <span className="mt-1">{t('previewNA')}</span>
              </div>
            );
      case 'title':
        const openableUrl = toOpenableUrl(bookmark.url, bookmark.platform);
        if (!openableUrl) {
          return (
            <span className="text-sm font-bold text-slate-400 line-clamp-2 cursor-not-allowed">
              {bookmark.title}
            </span>
          );
        }
        return (
          <a href={openableUrl} target="_blank" rel="noopener noreferrer" className="text-sm font-bold text-[#17171B] line-clamp-2 hover:text-[#17171B] transition-colors">
            {bookmark.title}
          </a>
        );
      case 'durationSec': {
        const viewsText = bookmark.stats || '--';
        if (typeof bookmark.durationSec === 'number' && bookmark.durationSec > 0) {
          const h = Math.floor(bookmark.durationSec / 3600);
          const m = Math.floor((bookmark.durationSec % 3600) / 60);
          const s = bookmark.durationSec % 60;
          const formatted = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
          return (
            <div className="text-xs text-slate-600 leading-5">
              <div className="font-semibold">{formatted}</div>
              <div className="text-slate-400">{t('views')}: {viewsText}</div>
            </div>
          );
        }
        return (
          <div className="text-xs text-slate-600 leading-5">
            <div className="font-semibold">{bookmark.duration || '--'}</div>
            <div className="text-slate-400">{t('views')}: {viewsText}</div>
          </div>
        );
      }
      case 'publisher':
        return <span className="text-xs text-slate-600 font-semibold truncate">{bookmark.publisher || bookmark.creator || bookmark.author || '--'}</span>;
      case 'topics':
        return (
          <div className="flex flex-wrap items-center gap-1">
            {(bookmark.topics || []).map(topic => (
              <span key={topic} className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-md border border-[#C9C1AE] bg-[#E7D26F] text-[#17171B] font-semibold">
                {topic}
                <button
                  type="button"
                  onClick={() => setField({ topics: (bookmark.topics || []).filter(t => t !== topic) })}
                  className="text-[10px] text-[#17171B]/60 hover:text-[#17171B]"
                  aria-label={`remove-${topic}`}
                >
                  ×
                </button>
              </span>
            ))}
            <div className="flex items-center gap-1">
              <input
                type="text"
                value={topicDrafts[bookmark.id] || ''}
                onChange={(e) => setTopicDrafts(prev => ({ ...prev, [bookmark.id]: e.target.value }))}
                placeholder="+ topic"
                className="w-20 rounded-full border border-[#C9C1AE] bg-white px-2 py-0.5 text-[10px]"
              />
              <button
                type="button"
                onClick={() => {
                  const raw = (topicDrafts[bookmark.id] || '').trim();
                  if (!raw) return;
                  const next = Array.from(new Set([...(bookmark.topics || []), raw]));
                  setField({ topics: next });
                  setTopicDrafts(prev => ({ ...prev, [bookmark.id]: '' }));
                }}
                className="rounded-full border border-[#C9C1AE] bg-white px-2 py-0.5 text-[10px] text-[#17171B] hover:bg-[#E7D26F]"
              >
                +
              </button>
            </div>
          </div>
        );
      case 'keyContentOverview':
        const rawEvidence = String(bookmark.rawText || bookmark.retrievalText || '').trim();
        const evidenceSource = String(bookmark.customData?.analysisEvidenceSource || '');
        const hasRawContent =
          Boolean(rawEvidence) &&
          !(bookmark.platform === 'xiaohongshu' && (isLowSignalXhsEvidence(rawEvidence) || (evidenceSource === 'platform' && !bookmark.userEdited)));
        const contentStatus =
          bookmark.indexStatus === 'pending' || bookmark.indexStatus === 'stale'
            ? t('contentRepairSyncing')
            : hasRawContent
            ? t('contentRepairHasRaw')
            : t('contentRepairDerivedOnly');
        const stageBadge = getAnalysisStageBadge(bookmark);
        const evidenceMode = String(bookmark.customData?.analysisEvidenceMode || '');
        return (
          <div className="space-y-1.5">
            <p className="text-xs text-slate-700 leading-5 line-clamp-3">
              {bookmark.keyContentOverview || bookmark.insightSummary || bookmark.summary || '--'}
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              {stageBadge && (
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${stageBadge.className}`}>
                  {stageBadge.label}
                </span>
              )}
              <span className="text-[10px] text-slate-500">{contentStatus}</span>
              <button
                type="button"
                onClick={() => openContentEditor(bookmark)}
                className="px-1.5 py-0.5 rounded border border-[#C9C1AE] bg-white text-[#17171B] text-[10px] hover:bg-[#E7D26F]"
              >
                {hasRawContent ? t('contentRepairEdit') : t('contentRepairOpen')}
              </button>
            </div>
          </div>
        );
      case 'keyTakeaways':
        return (
          <div className="text-xs text-slate-700 leading-5">
            {(bookmark.keyTakeaways && bookmark.keyTakeaways.length > 0) ? (
              <ul className="list-disc pl-4 space-y-1">
                {bookmark.keyTakeaways.slice(0, 3).map((item, idx) => <li key={`${bookmark.id}-kt-${idx}`}>{item}</li>)}
              </ul>
            ) : '--'}
          </div>
        );
      case 'recommendedAction':
        const feedback = String(bookmark.customData?.actionFeedback || '');
        const needsManualGuide =
          Boolean(actionGuideEditorOpen[bookmark.id]) ||
          Boolean(bookmark.customData?.actionGuideNeedsEdit);
        const actionDraft = actionGuideDrafts[bookmark.id] ?? bookmark.recommendedAction ?? '';
        const actionItemsDraft = actionItemsDrafts[bookmark.id] ?? (bookmark.actionItems || []).join('\n');
        const saveManualGuide = () => {
          setField({
            recommendedAction: actionDraft.trim(),
            actionItems: parseActionItemsDraft(actionItemsDraft),
            customData: {
              ...(bookmark.customData || {}),
              actionGuideNeedsEdit: false,
              actionGuideEditedAt: Date.now(),
              actionGuideSource: 'user',
            },
          });
          setActionGuideEditorOpen(prev => ({ ...prev, [bookmark.id]: false }));
        };
        const setFeedback = (kind: 'helpful' | 'not_helpful' | 'done') => {
          const current = String(bookmark.customData?.actionFeedback || '');
          const next = current === kind ? '' : kind;
          if (kind === 'not_helpful' && next === 'not_helpful') {
            setActionGuideDrafts(prev => ({ ...prev, [bookmark.id]: prev[bookmark.id] ?? '' }));
            setActionItemsDrafts(prev => ({ ...prev, [bookmark.id]: prev[bookmark.id] ?? '' }));
            setField({
              recommendedAction: '',
              actionItems: [],
              customData: {
                ...(bookmark.customData || {}),
                actionFeedback: next,
                actionFeedbackUpdatedAt: Date.now(),
                actionGuideNeedsEdit: true,
                generatedRecommendedAction:
                  String(bookmark.customData?.generatedRecommendedAction || bookmark.recommendedAction || '').trim(),
                generatedActionItems:
                  Array.isArray(bookmark.customData?.generatedActionItems) && bookmark.customData?.generatedActionItems.length > 0
                    ? bookmark.customData?.generatedActionItems
                    : (bookmark.actionItems || []),
              },
            });
            setActionGuideEditorOpen(prev => ({ ...prev, [bookmark.id]: true }));
            return;
          }
          setField({
            customData: {
              ...(bookmark.customData || {}),
              actionFeedback: next,
              actionFeedbackUpdatedAt: Date.now(),
              actionGuideNeedsEdit: next === 'not_helpful',
            },
          });
          if (next !== 'not_helpful') {
            setActionGuideEditorOpen(prev => ({ ...prev, [bookmark.id]: false }));
          }
        };
        return (
          <div className="space-y-1">
            <p className="text-xs text-[#17171B] font-semibold leading-5 line-clamp-3">{bookmark.recommendedAction || '--'}</p>
            {bookmark.actionItems && bookmark.actionItems.length > 0 && (
              <ul className="text-[10px] text-slate-600 leading-4 list-disc pl-4">
                {bookmark.actionItems.slice(0, 2).map((item, idx) => (
                  <li key={`${bookmark.id}-ai-${idx}`} className="line-clamp-1">{item}</li>
                ))}
              </ul>
            )}
            {!needsManualGuide && bookmark.customData?.actionGuideEditedAt && (
              <button
                type="button"
                onClick={() => setActionGuideEditorOpen(prev => ({ ...prev, [bookmark.id]: true }))}
                className="px-1.5 py-0.5 rounded border border-[#C9C1AE] bg-white text-[#17171B] text-[10px]"
              >
                编辑
              </button>
            )}
            {needsManualGuide && (
              <div className="rounded-lg border border-[#C9C1AE] bg-white/80 p-2 space-y-2">
                <div className="text-[10px] text-slate-500">
                  AI 生成已清空。这里填写你自己的行动指南，后续会优先学习你的写法。
                </div>
                <textarea
                  value={actionDraft}
                  onChange={(e) => setActionGuideDrafts(prev => ({ ...prev, [bookmark.id]: e.target.value }))}
                  placeholder="手动填写行动指南"
                  rows={2}
                  className="w-full rounded-lg border border-[#C9C1AE] bg-white px-2 py-1.5 text-[11px] text-[#17171B] leading-5"
                />
                <textarea
                  value={actionItemsDraft}
                  onChange={(e) => setActionItemsDrafts(prev => ({ ...prev, [bookmark.id]: e.target.value }))}
                  placeholder="可选：每行一个步骤"
                  rows={3}
                  className="w-full rounded-lg border border-[#C9C1AE] bg-white px-2 py-1.5 text-[10px] text-slate-600 leading-4"
                />
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={saveManualGuide}
                    className="px-2 py-1 rounded border border-[#C9C1AE] bg-[#17171B] text-white text-[10px]"
                  >
                    保存自定义指南
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActionGuideDrafts(prev => ({ ...prev, [bookmark.id]: '' }));
                      setActionItemsDrafts(prev => ({ ...prev, [bookmark.id]: '' }));
                    }}
                    className="px-2 py-1 rounded border border-[#C9C1AE] bg-white text-[#17171B] text-[10px]"
                  >
                    清空草稿
                  </button>
                  <button
                    type="button"
                    onClick={() => setActionGuideEditorOpen(prev => ({ ...prev, [bookmark.id]: false }))}
                    className="px-2 py-1 rounded border border-[#C9C1AE] bg-white text-[#17171B] text-[10px]"
                  >
                    收起
                  </button>
                </div>
              </div>
            )}
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setFeedback('helpful')}
                className={`px-1.5 py-0.5 rounded border text-[10px] ${
                  feedback === 'helpful'
                    ? 'bg-green-100 border-green-300 text-green-700'
                    : 'bg-white border-[#C9C1AE] text-[#17171B]'
                }`}
                title="有用"
              >
                有用
              </button>
              <button
                type="button"
                onClick={() => setFeedback('not_helpful')}
                className={`px-1.5 py-0.5 rounded border text-[10px] ${
                  feedback === 'not_helpful'
                    ? 'bg-red-100 border-red-300 text-red-700'
                    : 'bg-white border-[#C9C1AE] text-[#17171B]'
                }`}
                title="不满意"
              >
                无用
              </button>
              <button
                type="button"
                onClick={() => setFeedback('done')}
                className={`px-1.5 py-0.5 rounded border text-[10px] ${
                  feedback === 'done'
                    ? 'bg-blue-100 border-blue-300 text-blue-700'
                    : 'bg-white border-[#C9C1AE] text-[#17171B]'
                }`}
                title="已执行"
              >
                已做
              </button>
            </div>
          </div>
        );
      case 'diversion':
        const inputValue = newDiversionInput[bookmark.id] || '';
        const currentTags = bookmark.diversionTags || [];
        return (
          <div className="flex flex-wrap gap-1 relative" ref={activePickerId === bookmark.id ? pickerRef : null}>
            {currentTags.map(tag => (
              <span key={tag} className="flex items-center gap-1 text-[10px] font-bold text-[#17171B] bg-[#C9C1AE]/50 px-2 py-0.5 rounded-lg border border-[#C9C1AE] shadow-sm">
                {tag}
                <button onClick={() => onUpdateDiversion([bookmark.id], currentTags.filter(t => t !== tag))} className="hover:text-red-500">
                  <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path d="M6 18L18 6M6 6l12 12" strokeLinecap="round" strokeWidth="3"/></svg>
                </button>
              </span>
            ))}
            <input
              type="text"
              placeholder={t('addPathShort')}
              className="w-16 bg-transparent border border-[#C9C1AE] rounded px-1 py-0.5 text-[10px] focus:ring-0 text-[#17171B] font-bold focus:w-24 transition-all"
              value={inputValue}
              onFocus={() => setActivePickerId(bookmark.id)}
              onChange={(e) => setNewDiversionInput(prev => ({ ...prev, [bookmark.id]: e.target.value }))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && inputValue.trim()) {
                  onUpdateDiversion([bookmark.id], [...currentTags, inputValue.trim()]);
                  setNewDiversionInput(prev => ({ ...prev, [bookmark.id]: '' }));
                }
              }}
            />
          </div>
        );
      case 'skills':
        return (
          <div className="flex flex-wrap gap-1">
            {(bookmark.skills || []).slice(0, 4).map(t => (
              <span key={t} className="text-[10px] px-2 py-0.5 rounded-md border border-[#E7D26F]/40 bg-[#E7D26F]/10 text-[#17171B] font-semibold">{t}</span>
            ))}
            {(!bookmark.skills || bookmark.skills.length === 0) && <span className="text-xs text-slate-400">--</span>}
          </div>
        );
      case 'valueScore':
        return (
          <select
            className="w-full bg-white border border-[#C9C1AE] rounded px-2 py-1 text-xs text-slate-700"
            value={String(bookmark.valueScore ?? 3)}
            onChange={(e) => setField({ valueScore: Number(e.target.value) as 1 | 2 | 3 | 4 | 5 })}
          >
            {['1', '2', '3', '4', '5'].map(v => <option key={v} value={v}>{v}</option>)}
          </select>
        );
      case 'noveltyLevel':
        return (
          <select
            className="w-full bg-white border border-[#C9C1AE] rounded px-2 py-1 text-xs text-slate-700"
            value={String(bookmark.noveltyLevel ?? 3)}
            onChange={(e) => setField({ noveltyLevel: Number(e.target.value) as 1 | 2 | 3 | 4 | 5 })}
          >
            {['1', '2', '3', '4', '5'].map(v => <option key={v} value={v}>{v}</option>)}
          </select>
        );
      default: return null;
    }
  };

  const renderCellEditor = (bookmark: Bookmark, column: ColumnDefinition) => {
    const value = bookmark.customData?.[column.id];
    switch (column.type) {
      case 'number':
        return (
          <input
            type="number"
            className="w-full bg-transparent border border-[#C9C1AE] rounded px-2 py-1 text-xs text-slate-700"
            value={value ?? ''}
            onChange={(e) => onUpdateCustomData(bookmark.id, column.id, e.target.value === '' ? '' : Number(e.target.value))}
          />
        );
      case 'select':
        return (
          <select
            className="w-full bg-white border border-[#C9C1AE] rounded px-2 py-1 text-xs text-slate-700"
            value={value ?? ''}
            onChange={(e) => onUpdateCustomData(bookmark.id, column.id, e.target.value)}
          >
            <option value="">--</option>
            {(column.options || []).map(opt => <option key={opt} value={opt}>{opt}</option>)}
          </select>
        );
      case 'multi-select': {
        const selected = Array.isArray(value) ? value : [];
        const options = column.options || [];
        return (
          <div className="flex flex-wrap gap-1">
            {options.map(opt => {
              const active = selected.includes(opt);
              return (
                <button
                  key={opt}
                  type="button"
                  onClick={() => {
                    const next = active ? selected.filter((x: string) => x !== opt) : [...selected, opt];
                    onUpdateCustomData(bookmark.id, column.id, next);
                  }}
                  className={`text-[10px] px-2 py-0.5 rounded-md border ${
                    active ? 'bg-[#17171B] text-white border-[#17171B]' : 'bg-white text-slate-600 border-[#C9C1AE]'
                  }`}
                >
                  {opt}
                </button>
              );
            })}
          </div>
        );
      }
      case 'date':
        return (
          <input
            type="date"
            className="w-full bg-transparent border border-[#C9C1AE] rounded px-2 py-1 text-xs text-slate-700"
            value={value ?? ''}
            onChange={(e) => onUpdateCustomData(bookmark.id, column.id, e.target.value)}
          />
        );
      case 'boolean':
        return (
          <label className="inline-flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              className="w-4 h-4 rounded border-[#C9C1AE] text-[#17171B] focus:ring-[#17171B]"
              checked={Boolean(value)}
              onChange={(e) => onUpdateCustomData(bookmark.id, column.id, e.target.checked)}
            />
            {Boolean(value) ? t('yes') : t('no')}
          </label>
        );
      case 'rating':
        return <div className="flex items-center gap-0.5">{[1, 2, 3, 4, 5].map((star) => (<button key={star} onClick={() => onUpdateCustomData(bookmark.id, column.id, star)} className={`text-lg transition-transform hover:scale-125 ${star <= (value || 0) ? 'text-[#E7D26F]' : 'text-[#E7D26F]'}`}>★</button>))}</div>;
      default:
        return <input type="text" placeholder={t('inputPlaceholder')} className="w-full bg-transparent border border-[#C9C1AE] rounded px-2 py-1 text-xs text-slate-700" value={value || ''} onChange={(e) => onUpdateCustomData(bookmark.id, column.id, e.target.value)} />;
    }
  };

  return (
    <div className={`animate-in fade-in duration-500 h-[calc(100vh-120px)] lg:h-[calc(100vh-140px)] flex flex-col gap-6 ${selectedIds.size > 0 ? 'pb-24' : ''}`}>
      <header className="flex flex-col xl:flex-row xl:items-start justify-between gap-6">
        <div>
          <h2 className="text-2xl font-bold text-[#17171B] flex flex-wrap items-center gap-x-2 gap-y-1 leading-tight">
            {diversionLock ? <><span className="text-[#E7D26F]">🛤️</span> {diversionLock}</> : t('myKnowledgeBase')}
            <span className="text-sm font-normal text-[#17171B] bg-[#E7D26F] px-2 py-0.5 rounded-full shadow-sm whitespace-nowrap">{filteredBookmarks.length} {t('items')}</span>
          </h2>
        </div>
        <div className="flex flex-col sm:flex-row items-center gap-3 w-full xl:w-auto">
          {!isDiversionView && onReanalyzeLowQuality && (
            <button
              type="button"
              onClick={onReanalyzeLowQuality}
              disabled={Boolean(isReanalyzingLowQuality) || lowQualityFallbackCount <= 0}
              className={`w-full sm:w-auto px-3 py-2.5 rounded-xl text-xs font-bold border border-[#C9C1AE] ${
                isReanalyzingLowQuality || lowQualityFallbackCount <= 0
                  ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                  : 'bg-white text-[#17171B] hover:bg-[#E7D26F]'
              }`}
              title={isReanalyzingLowQuality && reanalysisStatus ? reanalysisStatus : undefined}
            >
              {isReanalyzingLowQuality
                ? `${t('reanalyzingLowQuality')} ${t('completedProgress')} ${reanalysisProgress?.done || 0} / ${reanalysisProgress?.total || lowQualityFallbackCount}${reanalysisStatus ? ` | ${reanalysisStatus}` : ''}`
                : `${t('reanalyzeLowQuality')} (${lowQualityFallbackCount})`}
            </button>
          )}
          {!isDiversionView && onReclassifyByPreferences && (
            <button
              type="button"
              onClick={onReclassifyByPreferences}
              disabled={Boolean(isReclassifying) || filteredBookmarks.length === 0}
              className={`w-full sm:w-auto px-3 py-2.5 rounded-xl text-xs font-bold border border-[#C9C1AE] ${
                isReclassifying
                  ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                  : 'bg-white text-[#17171B] hover:bg-[#E7D26F]'
              }`}
            >
              {isReclassifying ? t('reclassifyingByPreference') : t('reclassifyByPreference')}
            </button>
          )}
          {!isDiversionView && (
            <button
              type="button"
              onClick={exportLibrarySnapshot}
              disabled={bookmarks.length === 0}
              className={`w-full sm:w-auto px-3 py-2.5 rounded-xl text-xs font-bold border border-[#C9C1AE] ${
                bookmarks.length === 0
                  ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                  : 'bg-white text-[#17171B] hover:bg-[#E7D26F]'
              }`}
            >
              {t('exportSnapshot')}
            </button>
          )}
          {!isDiversionView && (
            <button
              type="button"
              onClick={() => openNotionDialog('current')}
              disabled={filteredBookmarks.length === 0}
              className={`w-full sm:w-auto px-3 py-2.5 rounded-xl text-xs font-bold border border-[#C9C1AE] ${
                filteredBookmarks.length === 0
                  ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                  : 'bg-white text-[#17171B] hover:bg-[#E7D26F]'
              }`}
            >
              {t('syncToNotion')}
            </button>
          )}
          <div className="flex-1 sm:min-w-[300px] relative" ref={searchContainerRef}>
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[#17171B] z-10"><svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" strokeLinecap="round" strokeWidth="2"/></svg></span>
            <input type="text" placeholder={t('searchTitleTopicTag')} className="w-full pl-10 pr-4 py-2.5 bg-white border border-[#C9C1AE] rounded-xl focus:ring-2 focus:ring-[#17171B] outline-none text-sm shadow-sm transition-all" value={filter} onFocus={() => setShowHistory(true)} onChange={(e) => setFilter(e.target.value)} />
            {showHistory && searchHistory.length > 0 && (
              <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-[#C9C1AE] rounded-xl shadow-2xl z-[110] py-2">
                {searchHistory.map((term, i) => (<button key={i} onClick={() => { setFilter(term); setShowHistory(false); }} className="w-full text-left px-4 py-2 text-xs text-slate-600 hover:bg-[#E7D26F] flex items-center gap-2 truncate">{term}</button>))}
              </div>
            )}
          </div>
          {isDiversionView && onAddColumn && (
            <div className="w-full sm:w-auto">
              {!isAddingCol ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsAddingCol(true)}
                    className="px-3 py-2.5 bg-[#17171B] text-white rounded-xl text-xs font-bold hover:bg-[#7C9354]"
                  >
                    {t('addCustomColumn')}
                  </button>
                  {hiddenStandardColumns.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1">
                      {hiddenStandardColumns.map(col => (
                        <button
                          key={col.id}
                          type="button"
                          onClick={() => handleAddStandardColumn(col.id)}
                          className="px-2 py-1 text-[11px] rounded-lg border border-[#C9C1AE] bg-white text-slate-700 hover:bg-[#E7D26F]"
                        >
                          + {col.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2 bg-white border border-[#C9C1AE] rounded-xl p-2">
                  <input
                    type="text"
                    placeholder={t('columnName')}
                    className="px-2 py-1 text-xs border border-[#C9C1AE] rounded-lg"
                    value={newColName}
                    onChange={(e) => setNewColName(e.target.value)}
                  />
                  <select
                    className="px-2 py-1 text-xs border border-[#C9C1AE] rounded-lg"
                    value={newColType}
                    onChange={(e) => setNewColType(e.target.value as ColumnType)}
                  >
                    <option value="text">{t('text')}</option>
                    <option value="number">{t('number')}</option>
                    <option value="select">{t('singleSelect')}</option>
                    <option value="multi-select">{t('multiSelect')}</option>
                    <option value="date">{t('date')}</option>
                    <option value="boolean">{t('boolean')}</option>
                  </select>
                  {(newColType === 'select' || newColType === 'multi-select') && (
                    <input
                      type="text"
                      placeholder={t('optionPlaceholder')}
                      className="px-2 py-1 text-xs border border-[#C9C1AE] rounded-lg"
                      value={newColOptions}
                      onChange={(e) => setNewColOptions(e.target.value)}
                    />
                  )}
                  <button type="button" onClick={handleCreateColumn} className="px-2 py-1 text-xs rounded-lg bg-[#17171B] text-white">{t('save')}</button>
                  <button type="button" onClick={() => setIsAddingCol(false)} className="px-2 py-1 text-xs rounded-lg bg-slate-200 text-slate-700">{t('cancel')}</button>
                </div>
              )}
            </div>
          )}
        </div>
      </header>

      {backgroundRefineState && (backgroundRefineState.active || backgroundRefineState.completed > 0) && (
        <div className="rounded-2xl border border-[#C9C1AE] bg-[#F8F6EE] px-4 py-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <p className="text-sm font-bold text-[#17171B]">
                {backgroundRefineState.active ? '后台精修中' : '后台精修已完成'}
              </p>
              <p className="mt-1 text-xs text-[#17171B]/70">
                {backgroundRefineState.active
                  ? `已完成 ${backgroundRefineState.done}/${backgroundRefineState.total}`
                  : `最近一轮已完成 ${backgroundRefineState.completed} 条精修`}
              </p>
              {backgroundRefineState.status && (
                <p className="mt-1 text-[11px] text-[#17171B]/70">{backgroundRefineState.status}</p>
              )}
            </div>
            {backgroundRefineState.active && (
              <p className="text-lg font-black text-[#17171B]">
                {backgroundRefineState.total > 0
                  ? `${Math.round((backgroundRefineState.done / backgroundRefineState.total) * 100)}%`
                  : '0%'}
              </p>
            )}
          </div>
          {backgroundRefineState.active && (
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-[#E5DECD]">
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

      <div className="bg-white rounded-2xl shadow-xl border border-[#C9C1AE] overflow-hidden flex-1 min-h-0 flex flex-col">
        <div
          ref={scrollContainerRef}
          className="overflow-auto custom-scrollbar flex-1 min-h-0"
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        >
          <table className="w-full text-left border-collapse table-fixed min-w-[2400px]">
            <thead>
              <tr className="bg-[#C9C1AE]/10 border-b border-[#C9C1AE] select-none sticky top-0 z-20">
                  {currentOrder.map((colId, index) => {
                    const col = allAvailableColumns.get(colId);
                    if (!col) return null;
                    const isSortable = colId !== 'select';
                    const isActiveSort = sortConfig?.id === colId;
                    const pageIds = pageItems.map(b => b.id);
                    const isPageAllSelected = pageIds.length > 0 && pageIds.every(id => selectedIds.has(id));
                    const isPagePartial = pageIds.some(id => selectedIds.has(id));
                  return (
                    <th key={colId} style={{ width: colWidths[colId] }} className={`relative px-4 py-3 text-[11px] font-semibold tracking-normal leading-4 group ${!col.isStandard ? 'text-[#E7D26F] bg-[#E7D26F]/5' : 'text-[#17171B]'}`}>
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex items-center gap-1">
                          {colId === 'select' ? (
                            <input 
                              type="checkbox" 
                              className="w-4 h-4 rounded border-[#C9C1AE] text-[#17171B] focus:ring-[#17171B] cursor-pointer" 
                              checked={isPageAllSelected}
                              ref={el => { if (el) el.indeterminate = !isPageAllSelected && isPagePartial }}
                              onChange={toggleSelectAll}
                            />
                          ) : (
                            <>
                              <button onClick={() => moveColumn(index, 'left')} className="opacity-0 group-hover:opacity-100 p-0.5 hover:bg-[#E7D26F] rounded" disabled={index <= 1}><svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path d="M15 19l-7-7 7-7" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2"/></svg></button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (!isSortable) return;
                                    setSortConfig((prev) => {
                                      if (!prev || prev.id !== colId) return { id: colId, dir: 'asc' };
                                      return { id: colId, dir: prev.dir === 'asc' ? 'desc' : 'asc' };
                                    });
                                  }}
                                  className="flex items-center gap-1 hover:text-[#17171B] transition-colors"
                                >
                                  <span className="whitespace-normal break-words">{col.name}</span>
                                  {isSortable && (
                                    <span className={`text-[10px] ${isActiveSort ? 'text-[#17171B]' : 'text-slate-400'}`}>
                                      {isActiveSort ? (sortConfig?.dir === 'asc' ? '▲' : '▼') : '↕'}
                                    </span>
                                  )}
                                </button>
                              {isDiversionView && onRemoveColumn && col.id !== 'select' && (
                                <button
                                  type="button"
                                  onClick={() => onRemoveColumn(col.id)}
                                  className="opacity-0 group-hover:opacity-100 p-0.5 hover:bg-red-50 text-red-500 rounded"
                                  title={t('removeColumn')}
                                >
                                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path d="M6 18L18 6M6 6l12 12" strokeLinecap="round" strokeWidth="2"/></svg>
                                </button>
                              )}
                              <button onClick={() => moveColumn(index, 'right')} className="opacity-0 group-hover:opacity-100 p-0.5 hover:bg-[#E7D26F] rounded" disabled={index === currentOrder.length - 1}><svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path d="M9 5l7 7-7 7" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2"/></svg></button>
                            </>
                          )}
                        </div>
                      </div>
                      <div onMouseDown={(e) => onMouseDown(colId, e)} className="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-[#17171B] transition-colors z-10" />
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#C9C1AE]/30">
                {virtualEnabled && visibleRange.topPadding > 0 && (
                  <tr aria-hidden="true">
                    <td colSpan={currentOrder.length} style={{ height: `${visibleRange.topPadding}px`, padding: 0, border: 0 }} />
                  </tr>
                )}
                {visiblePageItems.map((bookmark) => (
                <tr key={bookmark.id} className={`h-[148px] align-top transition-colors group ${selectedIds.has(bookmark.id) ? 'bg-[#C9C1AE]/10' : 'hover:bg-[#C9C1AE]/5'}`}>
                  {currentOrder.map(colId => {
                    const col = allAvailableColumns.get(colId);
                    if (!col) return null;
                    return (
                      <td key={colId} className={`px-4 py-4 ${!col.isStandard ? 'bg-[#E7D26F]/5' : ''}`}>
                        {col.isStandard ? renderStandardCell(bookmark, colId) : renderCellEditor(bookmark, col)}
                      </td>
                    );
                  })}
                </tr>
              ))}
                {virtualEnabled && visibleRange.bottomPadding > 0 && (
                  <tr aria-hidden="true">
                    <td colSpan={currentOrder.length} style={{ height: `${visibleRange.bottomPadding}px`, padding: 0, border: 0 }} />
                  </tr>
                )}
            </tbody>
          </table>
        </div>
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 px-4 py-3 border-t border-[#C9C1AE]/40 bg-[#F5F1E6]/70">
          <div className="text-xs text-[#17171B]">
            {t('page')} {safePage} / {totalPages} · {filteredBookmarks.length} {t('items')}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-xs text-[#17171B] flex items-center gap-2">
              {t('page')}
              <input
                type="number"
                min={1}
                max={totalPages}
                value={safePage}
                onChange={(e) => {
                  const raw = Number(e.target.value);
                  if (Number.isNaN(raw)) return;
                  const next = Math.min(totalPages, Math.max(1, raw));
                  setCurrentPage(next);
                }}
                className="w-16 rounded-lg border border-[#C9C1AE] bg-white px-2 py-1 text-xs"
              />
            </label>
            <label className="text-xs text-[#17171B] flex items-center gap-2">
              {t('perPage')}
              <select
                className="rounded-lg border border-[#C9C1AE] bg-white px-2 py-1 text-xs"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setCurrentPage(1);
                }}
              >
                {[50, 100, 200, 500].map(size => (
                  <option key={size} value={size}>{size}</option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              disabled={safePage <= 1}
              className="px-2.5 py-1 text-xs rounded-lg border border-[#C9C1AE] bg-white text-[#17171B] disabled:opacity-40"
            >
              {t('prev')}
            </button>
            <button
              type="button"
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              disabled={safePage >= totalPages}
              className="px-2.5 py-1 text-xs rounded-lg border border-[#C9C1AE] bg-white text-[#17171B] disabled:opacity-40"
            >
              {t('next')}
            </button>
          </div>
        </div>
      </div>

      {activeContentBookmark && (
        <div className="fixed inset-0 z-[140] flex items-center justify-center bg-[#17171B]/30 px-4">
          <div className="w-full max-w-3xl rounded-3xl border border-[#C9C1AE] bg-[#F5F1E6] p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold text-[#17171B]">{t('contentRepairTitle')}</h3>
                <p className="mt-2 text-xs leading-5 text-[#17171B]/70">{t('contentRepairHint')}</p>
                <p className="mt-2 text-sm font-semibold text-[#17171B]">{activeContentBookmark.title}</p>
                {(activeContentBookmark.sourceUrl || activeContentBookmark.url) && (
                  <a
                    href={activeContentBookmark.sourceUrl || activeContentBookmark.url}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-1 inline-block text-[11px] text-[#1F4E79] hover:underline break-all"
                  >
                    {activeContentBookmark.sourceUrl || activeContentBookmark.url}
                  </a>
                )}
              </div>
              <button
                type="button"
                onClick={() => setContentEditorId(null)}
                className="rounded-full border border-[#C9C1AE] bg-white px-3 py-1 text-xs font-semibold text-[#17171B] hover:bg-[#E7D26F]"
              >
                {t('cancel')}
              </button>
            </div>

            <div className="mt-4 space-y-2">
              <div className="text-xs font-semibold text-[#17171B]/75">{t('contentRepairField')}</div>
              <textarea
                value={contentDrafts[activeContentBookmark.id] ?? activeContentBookmark.rawText ?? activeContentBookmark.retrievalText ?? ''}
                onChange={(e) =>
                  setContentDrafts(prev => ({ ...prev, [activeContentBookmark.id]: e.target.value }))
                }
                rows={12}
                className="w-full rounded-2xl border border-[#C9C1AE] bg-white px-4 py-3 text-sm leading-6 text-[#17171B] outline-none focus:ring-2 focus:ring-[#17171B]"
              />
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const fallbackText =
                    activeContentBookmark.keyContentOverview ||
                    activeContentBookmark.insightSummary ||
                    activeContentBookmark.summary ||
                    '';
                  setContentDrafts(prev => ({ ...prev, [activeContentBookmark.id]: fallbackText }));
                }}
                className="rounded-xl border border-[#C9C1AE] bg-white px-3 py-2 text-xs font-semibold text-[#17171B] hover:bg-[#E7D26F]"
              >
                {t('contentRepairFillSummary')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const nextText = (contentDrafts[activeContentBookmark.id] ?? '').trim();
                  onUpdateBookmarkField(activeContentBookmark.id, {
                    rawText: nextText,
                    retrievalText: nextText,
                    customData: {
                      ...(activeContentBookmark.customData || {}),
                      analysisEvidenceMode: nextText ? 'content' : 'title',
                      analysisEvidenceSource: nextText ? 'manual' : 'title',
                      analysisStage: 'base',
                      analysisStageUpdatedAt: Date.now(),
                    },
                  });
                  setContentEditorId(null);
                }}
                className="rounded-xl border border-[#17171B] bg-[#17171B] px-3 py-2 text-xs font-semibold text-white hover:bg-[#2C2C31]"
              >
                {t('contentRepairSave')}
              </button>
            </div>
          </div>
        </div>
      )}

      {isNotionDialogOpen && (
        <div className="fixed inset-0 z-[145] flex items-center justify-center bg-[#17171B]/35 px-4">
          <div className="w-full max-w-2xl rounded-3xl border border-[#C9C1AE] bg-[#F5F1E6] p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold text-[#17171B]">{t('notionSyncTitle')}</h3>
                <p className="mt-2 text-xs leading-5 text-[#17171B]/70">{t('notionSyncHint')}</p>
              </div>
              <button
                type="button"
                onClick={() => setIsNotionDialogOpen(false)}
                className="rounded-full border border-[#C9C1AE] bg-white px-3 py-1 text-xs font-semibold text-[#17171B] hover:bg-[#E7D26F]"
              >
                {t('cancel')}
              </button>
            </div>

            <div className="mt-4 grid gap-4">
              <div className="rounded-2xl border border-[#C9C1AE] bg-white/70 p-4">
                <div className="text-xs font-semibold text-[#17171B]">{t('notionSyncTarget')}</div>
                <input
                  type="text"
                  value={notionConfig.targetInput}
                  onChange={(e) => handleNotionTargetChange(e.target.value)}
                  placeholder={t('notionSyncTargetPlaceholder')}
                  className="mt-2 w-full rounded-xl border border-[#C9C1AE] bg-white px-3 py-2 text-sm text-[#17171B] outline-none focus:ring-2 focus:ring-[#17171B]"
                />
                <div className="mt-3 text-xs font-semibold text-[#17171B]">{t('notionSyncDatabaseTitle')}</div>
                <input
                  type="text"
                  value={notionConfig.databaseTitle}
                  onChange={(e) => setNotionConfig(prev => ({ ...prev, databaseTitle: e.target.value }))}
                  placeholder={t('notionSyncDatabaseTitlePlaceholder')}
                  className="mt-2 w-full rounded-xl border border-[#C9C1AE] bg-white px-3 py-2 text-sm text-[#17171B] outline-none focus:ring-2 focus:ring-[#17171B]"
                />
                {notionConfig.databaseUrl && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-[#17171B]/75">
                    <span>{t('notionSyncBoundDatabase')}:</span>
                    <a
                      href={notionConfig.databaseUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[#1F4E79] hover:underline break-all"
                    >
                      {notionConfig.databaseUrl}
                    </a>
                  </div>
                )}
                {notionConfig.databaseId && (
                  <button
                    type="button"
                    onClick={() => setNotionConfig(prev => clearNotionSyncDatabaseBinding(prev))}
                    className="mt-3 rounded-xl border border-[#C9C1AE] bg-white px-3 py-2 text-xs font-semibold text-[#17171B] hover:bg-[#E7D26F]"
                  >
                    {t('notionSyncClearBinding')}
                  </button>
                )}
              </div>

              <div className="rounded-2xl border border-[#C9C1AE] bg-white/70 p-4">
                <div className="text-xs font-semibold text-[#17171B]">{t('notionSyncScopeCount')}</div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {selectedIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setNotionScope('selected')}
                      className={`rounded-xl border px-3 py-2 text-xs font-semibold ${
                        notionScope === 'selected'
                          ? 'border-[#17171B] bg-[#17171B] text-white'
                          : 'border-[#C9C1AE] bg-white text-[#17171B]'
                      }`}
                    >
                      {t('notionSyncScopeSelected')} · {selectedIds.size}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setNotionScope('current')}
                    className={`rounded-xl border px-3 py-2 text-xs font-semibold ${
                      notionScope === 'current'
                        ? 'border-[#17171B] bg-[#17171B] text-white'
                        : 'border-[#C9C1AE] bg-white text-[#17171B]'
                    }`}
                  >
                    {t('notionSyncScopeCurrent')} · {filteredBookmarks.length}
                  </button>
                </div>
                <div className="mt-3 text-xs text-[#17171B]/70">
                  {notionScopeItems.length} {t('items')}
                </div>
              </div>

              <div
                className={`rounded-2xl border p-4 text-xs leading-5 ${
                  notionServerConfigured
                    ? 'border-[#B7D1F3] bg-[#EAF3FF] text-[#184A8B]'
                    : 'border-[#E7C47A] bg-[#FFF1D8] text-[#7A4200]'
                }`}
              >
                {notionStatusLoading ? t('waiting') : notionStatusMessage || (notionServerConfigured ? t('notionSyncReady') : t('notionSyncMissingToken'))}
              </div>

              {notionResultMessage && (
                <div className="rounded-2xl border border-[#C9C1AE] bg-white p-4 text-xs leading-5 text-[#17171B]">
                  {notionResultMessage}
                </div>
              )}
            </div>

            <div className="mt-5 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleNotionSync}
                disabled={notionSyncing || notionScopeItems.length === 0 || (!notionServerConfigured && !notionStatusLoading)}
                className={`rounded-xl border px-4 py-2 text-xs font-semibold ${
                  notionSyncing || notionScopeItems.length === 0 || (!notionServerConfigured && !notionStatusLoading)
                    ? 'border-[#C9C1AE] bg-slate-100 text-slate-400 cursor-not-allowed'
                    : 'border-[#17171B] bg-[#17171B] text-white hover:bg-[#2C2C31]'
                }`}
              >
                {notionSyncing ? t('notionSyncRunning') : t('notionSyncStart')}
              </button>
              {notionConfig.databaseUrl && (
                <button
                  type="button"
                  onClick={() => window.open(notionConfig.databaseUrl, '_blank', 'noopener,noreferrer')}
                  className="rounded-xl border border-[#C9C1AE] bg-white px-4 py-2 text-xs font-semibold text-[#17171B] hover:bg-[#E7D26F]"
                >
                  {t('notionSyncOpenDatabase')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Floating Batch Action Bar */}
      {selectedIds.size > 0 && (
        <div className="fixed bottom-8 left-1/2 -translate-x-1/2 z-[150] animate-in slide-in-from-bottom-10 duration-500">
          <div className="bg-[#17171B]/90 backdrop-blur-md border border-[#E7D26F] rounded-2xl shadow-2xl px-6 py-3 flex items-center gap-6">
            <div className="flex items-center gap-2 pr-6 border-r border-white/20">
              <span className="bg-[#E7D26F] text-[#17171B] font-black w-6 h-6 flex items-center justify-center rounded-full text-xs">{selectedIds.size}</span>
              <span className="text-white text-sm font-bold">{t('itemsSelected')}</span>
            </div>
            
            <div className="flex items-center gap-4">
              <div className="relative" ref={batchTagRef}>
                <button 
                  onClick={() => setBatchTagMenuOpen(!batchTagMenuOpen)}
                  className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-white hover:bg-white/10 transition-colors text-xs font-bold"
                >
                  <span className="text-lg">🛤️</span> {t('batchDiversion')}
                </button>
                {batchTagMenuOpen && (
                  <div className="absolute bottom-full mb-2 left-0 w-48 bg-white rounded-xl shadow-2xl border border-[#C9C1AE] overflow-hidden animate-in fade-in slide-in-from-bottom-2">
                    <div className="px-3 py-2 text-[10px] font-bold text-[#17171B] uppercase border-b border-slate-50">{t('selectDiversionPath')}</div>
                    {availableDiversionTags.length > 0 ? (
                      availableDiversionTags.map(tag => (
                        <button 
                          key={tag} 
                          onClick={() => handleBatchTag(tag)}
                          className="w-full text-left px-4 py-2 text-xs text-slate-700 hover:bg-[#E7D26F] font-bold"
                        >
                          {tag}
                        </button>
                      ))
                    ) : (
                      <div className="px-4 py-3 text-xs text-slate-400">{t('noPaths')}</div>
                    )}
                  </div>
                )}
              </div>

              <button 
                onClick={() => { onDelete(Array.from(selectedIds)); setSelectedIds(new Set()); }}
                className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-white hover:bg-red-500/80 transition-colors text-xs font-bold"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                {t('deleteSelected')}
              </button>

              <button
                onClick={exportSelectedToCsv}
                className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-white hover:bg-[#17171B]/80 transition-colors text-xs font-bold"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 16V4m0 12l4-4m-4 4l-4-4M4 20h16" /></svg>
                {t('exportCsv')}
              </button>

              <button
                type="button"
                onClick={() => openNotionDialog('selected')}
                className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-white hover:bg-[#E7D26F]/20 transition-colors text-xs font-bold"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M7 7h10v10H7z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 4h10v2H6v8H4zM10 18h10V8h-2v8h-8z" /></svg>
                {t('syncSelectedToNotion')}
              </button>

            <button 
              onClick={() => {
                if (allBookmarkIds.length === 0) return;
                onDelete(allBookmarkIds);
                setSelectedIds(new Set());
                setBatchTagMenuOpen(false);
              }}
              className="px-3 py-1.5 rounded-lg text-white/80 hover:text-white hover:bg-white/10 transition-colors text-xs font-bold"
            >
              {t('oneClickClear')}
            </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Library;





