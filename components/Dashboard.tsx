

import React from 'react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell, PieChart, Pie } from 'recharts';
import { Bookmark } from '../types';
import { useI18n } from '../i18n';

interface DashboardProps {
  bookmarks: Bookmark[];
  onTagClick: (tag: string) => void;
  onPlatformClick?: (platform: string) => void;
}

const Dashboard: React.FC<DashboardProps> = ({ bookmarks, onTagClick, onPlatformClick }) => {
  const { t } = useI18n();
  const normalizeText = (text: string): string =>
    text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

  const includesAny = (text: string, needles: string[]): boolean => {
    const source = normalizeText(text);
    return needles.some((n) => source.includes(normalizeText(n)));
  };
  const normalizeCategory = (raw?: string): string => {
    const v = (raw || '').toLowerCase();
    if (!v) return 'cat_explore';
    if (v.includes('搞笑') || v.includes('娱乐') || v.includes('fun') || v.includes('entertain')) return 'cat_fun';
    if (v.includes('触动') || v.includes('激励') || v.includes('inspire') || v.includes('motiv')) return 'cat_inspire';
    if (v.includes('新领域') || v.includes('探索') || v.includes('explore') || v.includes('new domain')) return 'cat_explore';
    if (v.includes('跟练') || v.includes('训练') || v.includes('train') || v.includes('practice')) return 'cat_train';
    if (v.includes('深度') || v.includes('学习') || v.includes('study') || v.includes('deep')) return 'cat_study';
    if (v.includes('书单') || v.includes('影单') || v.includes('book') || v.includes('film list')) return 'cat_list';
    if (v.includes('背景音') || v.includes('音乐') || v.includes('music') || v.includes('audio')) return 'cat_music';
    if (v.includes('影子练习') || v.includes('shadow')) return 'cat_shadowing';
    return raw || 'cat_explore';
  };

  const displayCategory = (raw?: string): string => {
    const key = normalizeCategory(raw);
    return key.startsWith('cat_') ? t(key) : (raw || t('cat_explore'));
  };
  const COLORS = [
    '#E7D26F',
    '#DFA8CA',
    '#A8BBDC',
    '#9FB871',
    '#E7D26F',
    '#DFA8CA',
    '#A8BBDC',
    '#9FB871',
    '#E3DCCB',
    '#17171B',
    '#6A6772'
  ];
  const CATEGORY_COLOR_MAP: Record<string, string> = {
    cat_fun: '#7A284A',
    cat_inspire: '#2F5D36',
    cat_explore: '#1F4E79',
    cat_train: '#7A5A00',
    cat_study: '#17171B',
    cat_list: '#4A3B2A',
    cat_music: '#2B4D66',
    cat_shadowing: '#2F5D36',
  };

  const categoryKeyOrder = [
    'cat_fun',
    'cat_inspire',
    'cat_explore',
    'cat_train',
    'cat_study',
    'cat_list',
    'cat_music',
    'cat_shadowing',
  ];

  const availableCategoryKeys = React.useMemo(() => {
    const unique = new Set<string>();
    bookmarks.forEach((b) => {
      unique.add(normalizeCategory(b.mainCategory));
    });
    return Array.from(unique).sort((a, b) => {
      const ia = categoryKeyOrder.indexOf(a);
      const ib = categoryKeyOrder.indexOf(b);
      if (ia === -1 && ib === -1) return a.localeCompare(b);
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });
  }, [bookmarks]);

  const [selectedCategoryKeys, setSelectedCategoryKeys] = React.useState<string[]>([]);

  React.useEffect(() => {
    setSelectedCategoryKeys((prev) => {
      const valid = prev.filter((k) => availableCategoryKeys.includes(k));
      if (valid.length > 0) return valid;
      return [...availableCategoryKeys];
    });
  }, [availableCategoryKeys]);

  const selectedCategorySet = React.useMemo(() => new Set(selectedCategoryKeys), [selectedCategoryKeys]);
  const tagCloudHostRef = React.useRef<HTMLDivElement | null>(null);
  const [tagCloudViewport, setTagCloudViewport] = React.useState({ width: 980, height: 360 });

  const filteredBookmarks = React.useMemo(() => {
    if (selectedCategorySet.size === 0) return [];
    return bookmarks.filter((b) => selectedCategorySet.has(normalizeCategory(b.mainCategory)));
  }, [bookmarks, selectedCategorySet]);

  React.useEffect(() => {
    const node = tagCloudHostRef.current;
    if (!node) return;

    const updateViewport = () => {
      const rect = node.getBoundingClientRect();
      const width = Math.max(320, Math.floor(rect.width || 0));
      const height = Math.max(220, Math.floor(rect.height || 0));
      setTagCloudViewport((prev) => {
        if (prev.width === width && prev.height === height) return prev;
        return { width, height };
      });
    };

    updateViewport();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateViewport);
      return () => window.removeEventListener('resize', updateViewport);
    }

    const observer = new ResizeObserver(() => updateViewport());
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const toggleCategory = (categoryKey: string) => {
    setSelectedCategoryKeys((prev) => {
      if (prev.includes(categoryKey)) return prev.filter((k) => k !== categoryKey);
      return [...prev, categoryKey];
    });
  };

  const categoryData = React.useMemo(() => {
    const counts: Record<string, number> = {};
    filteredBookmarks.forEach(b => {
      const key = normalizeCategory(b.mainCategory);
      counts[key] = (counts[key] || 0) + 1;
    });
    return Object.entries(counts).map(([name, value]) => ({ name: displayCategory(name), value }));
  }, [filteredBookmarks, t]);

  const platformData = React.useMemo(() => {
    const counts: Record<string, number> = {};
    filteredBookmarks.forEach(b => {
      // Fix: Explicitly cast b.platform to string to resolve 'unknown' index type error.
      // This is a common workaround when TypeScript's strictness misinterprets a string literal union as 'unknown' in indexing.
      counts[b.platform as string] = (counts[b.platform as string] || 0) + 1;
    });
    return Object.entries(counts).map(([name, value]) => ({ name, value }));
  }, [filteredBookmarks]);

  const handlePlatformClick = (payload?: { name?: string }) => {
    if (!onPlatformClick) return;
    const name = payload?.name;
    if (name) onPlatformClick(name);
  };

  const preferenceProfile = React.useMemo(() => {
    const fallback = {
      prioritizedSkills: [] as string[],
      prioritizedTopics: [] as string[],
      avoidTopics: [] as string[],
      pathWeights: {} as Record<string, number>,
    };
    try {
      const raw = localStorage.getItem('omni-user-preferences');
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return {
        prioritizedSkills: Array.isArray(parsed?.prioritizedSkills) ? parsed.prioritizedSkills : [],
        prioritizedTopics: Array.isArray(parsed?.prioritizedTopics) ? parsed.prioritizedTopics : [],
        avoidTopics: Array.isArray(parsed?.avoidTopics) ? parsed.avoidTopics : [],
        pathWeights: typeof parsed?.pathWeights === 'object' && parsed?.pathWeights ? parsed.pathWeights : {},
      };
    } catch {
      return fallback;
    }
  }, []);

  const totalGrowth = React.useMemo(() => {
    const now = Date.now();
    const weekMs = 7 * 24 * 60 * 60 * 1000;
    const thisWeek = bookmarks.filter((b) => {
      const ts = new Date(b.addedAt).getTime();
      return !Number.isNaN(ts) && ts >= now - weekMs && ts <= now;
    }).length;
    const lastWeek = bookmarks.filter((b) => {
      const ts = new Date(b.addedAt).getTime();
      return !Number.isNaN(ts) && ts >= now - 2 * weekMs && ts < now - weekMs;
    }).length;
    return {
      thisWeek,
      delta: thisWeek - lastWeek,
    };
  }, [bookmarks]);

  const actionReadyCount = React.useMemo(() => {
    return bookmarks.filter((b) => {
      const hasAction = Boolean((b.recommendedAction || '').trim()) || Boolean(b.actionItems && b.actionItems.length > 0);
      const actionablePath = b.primaryPath === 'Train' || b.primaryPath === 'Study' || b.primaryPath === 'Inspire' || b.primaryPath === 'Explore';
      return hasAction || actionablePath;
    }).length;
  }, [bookmarks]);

  const highValueCount = React.useMemo(() => {
    return bookmarks.filter((b) => (b.valueScore || 0) >= 4).length;
  }, [bookmarks]);

  const tagCloudData = React.useMemo(() => {
    const counts: Record<string, number> = {};
    const categoryStats: Record<string, Record<string, number>> = {};
    const platformTags = new Set([
      'b站', 'bilibili', 'youtube', '小红书', '其他平台', '其他', 'xiaohongshu'
    ]);
    filteredBookmarks.forEach((b) => {
      const catKey = normalizeCategory(b.mainCategory);
      (b.tags || []).forEach((tag) => {
        const key = (tag || '').trim();
        if (!key || platformTags.has(key.toLowerCase())) return;
        counts[key] = (counts[key] || 0) + 1;
        if (!categoryStats[key]) categoryStats[key] = {};
        categoryStats[key][catKey] = (categoryStats[key][catKey] || 0) + 1;
      });
    });
    const items = Object.entries(counts).map(([tag, count]) => {
      const cats = categoryStats[tag] || {};
      const dominant = Object.entries(cats).sort((a, b) => b[1] - a[1])[0]?.[0] || 'cat_explore';
      return {
        tag,
        count,
        categoryKey: dominant,
        color: CATEGORY_COLOR_MAP[dominant] || '#17171B',
      };
    });
    items.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
    return items;
  }, [filteredBookmarks]);

  const visibleTagCloudData = React.useMemo(() => {
    return tagCloudData.slice(0, 300);
  }, [tagCloudData]);

  const tagCloudCanvas = React.useMemo(() => {
    const width = Math.max(320, tagCloudViewport.width);
    const height = Math.max(220, tagCloudViewport.height);
    return { width, height };
  }, [tagCloudViewport]);

  const tagCloudLayout = React.useMemo(() => {
    const canvasW = tagCloudCanvas.width;
    const canvasH = tagCloudCanvas.height;
    const refArea = 980 * 360;
    const areaScale = Math.max(0.74, Math.min(1.08, Math.sqrt((canvasW * canvasH) / refArea)));
    const data = visibleTagCloudData;
    if (data.length === 0) return [];

    const min = data[data.length - 1]?.count ?? 1;
    const max = data[0]?.count ?? 1;
    const margin = 12;
    const centerX = canvasW / 2;
    const centerY = canvasH / 2;
    const cloudPalette = ['#1F5B95', '#2E7C76', '#E67A3C', '#89A44B', '#28457A', '#C8443F'];
    const fontFamily = "'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', 'Helvetica Neue', Arial, sans-serif";
    const fontWeight = 500;
    const measureCanvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
    const measureCtx = measureCanvas?.getContext('2d') ?? null;
    const placed: Array<{
      tag: string;
      count: number;
      x: number;
      y: number;
      w: number;
      h: number;
      fontSize: number;
      color: string;
      rotate: number;
    }> = [];

    const hashText = (input: string): number => {
      let h = 2166136261;
      for (let i = 0; i < input.length; i += 1) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return (h >>> 0) || 1;
    };

    const intersects = (
      a: { x: number; y: number; w: number; h: number },
      b: { x: number; y: number; w: number; h: number }
    ) => {
      return Math.abs(a.x - b.x) * 2 < a.w + b.w + 8 && Math.abs(a.y - b.y) * 2 < a.h + b.h + 6;
    };

    const verticalPattern = [0];

    const tryPlaceWithScale = (fontScale: number) => {
      const placedItems: typeof placed = [];
      data.forEach((item, index) => {
        const ratio = max === min ? 0.5 : (item.count - min) / (max - min);
        const fontSize = Math.max(8, Math.round((10 + ratio * 20) * areaScale * fontScale));
        const seed = hashText(`${item.tag}|${index}`);
        const rotate = verticalPattern[seed % verticalPattern.length];
        const isVertical = Math.abs(rotate) === 90;
        if (measureCtx) measureCtx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
        const measured = measureCtx?.measureText(item.tag);
        const measuredW = measured?.width ?? Math.max(2, item.tag.length) * fontSize * 0.62;
        const measuredH = measured
          ? Math.max(
            (measured.actualBoundingBoxAscent || fontSize * 0.8) + (measured.actualBoundingBoxDescent || fontSize * 0.2),
            fontSize * 1.04
          )
          : fontSize * 1.08;
        const baseW = Math.max(20, Math.ceil(measuredW + 8));
        const baseH = Math.max(14, Math.ceil(measuredH + 4));
        const w = isVertical ? baseH : baseW;
        const h = isVertical ? baseW : baseH;
        let placedItem:
          | { x: number; y: number; w: number; h: number; tag: string; count: number; fontSize: number; color: string; rotate: number }
          | null = null;

        const angleSeed = (seed % 628) / 100;
        const spread = 3.1 - ratio * 1.2;
        for (let step = 0; step < 1400; step += 1) {
          const angle = angleSeed + step * 0.3;
          const radius = spread * Math.sqrt(step) * 5.2;
          const rawX = centerX + Math.cos(angle) * radius * 1.28;
          const rawY = centerY + Math.sin(angle) * radius * 1.02;
          const x = Math.min(canvasW - margin - w / 2, Math.max(margin + w / 2, rawX));
          const y = Math.min(canvasH - margin - h / 2, Math.max(margin + h / 2, rawY));
          const candidate = {
            tag: item.tag,
            count: item.count,
            x: Math.round(x),
            y: Math.round(y),
            w,
            h,
            fontSize,
            color: cloudPalette[(seed + index) % cloudPalette.length],
            rotate,
          };
          if (!placedItems.some((p) => intersects(candidate, p))) {
            placedItem = candidate;
            break;
          }
        }

        if (!placedItem) {
          const cell = Math.max(10, Math.floor(Math.min(w, h) * 0.72));
          const cols = Math.max(1, Math.floor((canvasW - margin * 2) / cell));
          const rows = Math.max(1, Math.floor((canvasH - margin * 2) / cell));
          const total = cols * rows;
          const offset = seed % Math.max(1, total);
          for (let probe = 0; probe < total; probe += 1) {
            const idx = (probe + offset) % total;
            const col = idx % cols;
            const row = Math.floor(idx / cols);
            const x = margin + ((col + 0.5) * (canvasW - margin * 2)) / cols;
            const y = margin + ((row + 0.5) * (canvasH - margin * 2)) / rows;
            const candidate = {
              tag: item.tag,
              count: item.count,
              x: Math.round(x),
              y: Math.round(y),
              w,
              h,
              fontSize,
              color: cloudPalette[(seed + index) % cloudPalette.length],
              rotate,
            };
            if (!placedItems.some((p) => intersects(candidate, p))) {
              placedItem = candidate;
              break;
            }
          }
        }

        if (placedItem) {
          placedItems.push(placedItem);
        }
      });
      return placedItems;
    };

    const fontScales = [1, 0.93, 0.86, 0.79, 0.72, 0.65];
    let best: typeof placed = [];
    for (const scale of fontScales) {
      const candidate = tryPlaceWithScale(scale);
      if (candidate.length > best.length) best = candidate;
      if (candidate.length >= data.length) {
        best = candidate;
        break;
      }
    }

    return best;
  }, [tagCloudCanvas, visibleTagCloudData]);

  const priorityTop3 = React.useMemo(() => {
    const now = Date.now();
    const twoWeeksMs = 14 * 24 * 60 * 60 * 1000;
    const scored = bookmarks.map((b) => {
      let score = (b.valueScore || 3) * 2 + (b.noveltyLevel || 3);
      const text = [
        b.title || '',
        b.keyContentOverview || b.insightSummary || b.summary || '',
        ...(b.topics || []),
        ...(b.skills || []),
      ].join(' ');

      if (includesAny(text, preferenceProfile.prioritizedSkills)) score += 2;
      if (includesAny(text, preferenceProfile.prioritizedTopics)) score += 2;
      if (includesAny(text, preferenceProfile.avoidTopics)) score -= 3;

      const candidatePaths = new Set<string>();
      if (b.primaryPath) candidatePaths.add(b.primaryPath);
      (b.diversionTags || []).forEach((p) => candidatePaths.add(p));
      let bestPathWeight = 3;
      candidatePaths.forEach((p) => {
        const w = Number(preferenceProfile.pathWeights[p]);
        if (!Number.isNaN(w)) bestPathWeight = Math.max(bestPathWeight, w);
      });
      score += (bestPathWeight - 3) * 1.4;

      if ((b.recommendedAction || '').trim().length > 8) score += 1.5;
      if (b.actionItems && b.actionItems.length > 0) score += 1.5;

      const ts = Number(b.addedAt);
      if (!Number.isNaN(ts) && ts >= now - twoWeeksMs) score += 1;

      return { item: b, score };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 3);
  }, [bookmarks, preferenceProfile]);

  const toOpenableUrl = (raw: string): string | null => {
    const url = (raw || '').trim();
    if (!url || url === '#' || url === 'local-video') return null;
    if (/^https?:\/\//i.test(url)) return url;
    if (url.startsWith('//')) return `https:${url}`;
    if (url.startsWith('/watch') || url.startsWith('watch?v=')) {
      const path = url.startsWith('/') ? url : `/${url}`;
      return `https://www.youtube.com${path}`;
    }
    if (url.startsWith('BV') || url.startsWith('bv')) return `https://www.bilibili.com/video/${url}`;
    if (url.startsWith('youtu.be/')) return `https://${url}`;
    return `https://${url.replace(/^\/+/, '')}`;
  };

  return (
    <div className="animate-in fade-in duration-500">
      <div className="rounded-[28px] border border-[#17171B]/28 bg-[#F5F1E6]/78 p-4 md:p-6 shadow-[0_12px_28px_rgba(23,23,27,0.08)]">
        <header className="mb-5 rounded-2xl border border-[#17171B]/12 bg-[#F5F1E6]/82 px-4 py-3">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div>
              <h2 className="text-[30px] leading-tight font-semibold text-[#17171B] tracking-[-0.02em]">{t('dashboardGreeting')}</h2>
              <p className="text-xs text-[#17171B]">{t('dashboardGreetingSub')}</p>
            </div>
          </div>
        </header>

        <div className="grid grid-cols-1 xl:grid-cols-[1.6fr_0.8fr] gap-4">
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
              <div className="rounded-2xl border border-[#17171B]/12 bg-[#E7D26F] p-3">
                <p className="text-[11px] font-semibold text-[#17171B]">{t('totalContent')}</p>
                <p className="mt-1 text-2xl font-bold text-[#17171B]">{bookmarks.length}</p>
                <p className={`mt-1 text-[11px] font-semibold ${totalGrowth.delta >= 0 ? 'text-[#7C9354]' : 'text-[#DFA8CA]'}`}>
                  {totalGrowth.delta >= 0 ? '+' : ''}{totalGrowth.delta} {t('vsLastWeek')}
                </p>
                <p className="text-[10px] text-[#17171B]">{totalGrowth.thisWeek} {t('thisWeekAdded')}</p>
              </div>
              <div className="rounded-2xl border border-[#17171B]/12 bg-[#DFA8CA] p-3">
                <p className="text-[11px] font-semibold text-white">{t('actionReady')}</p>
                <p className="mt-1 text-2xl font-bold text-white">{actionReadyCount}</p>
              </div>
              <div className="rounded-2xl border border-[#17171B]/12 bg-[#9FB871] p-3">
                <p className="text-[11px] font-semibold text-[#17171B]">{t('highValueItems')}</p>
                <p className="mt-1 text-2xl font-bold text-[#17171B]">{highValueCount}</p>
              </div>
              <div className="rounded-2xl border border-[#17171B]/12 bg-[#A8BBDC] p-3">
                <p className="text-[11px] font-semibold text-[#17171B]">{t('aiCategories')}</p>
                <p className="mt-1 text-2xl font-bold text-[#17171B]">{categoryData.length}</p>
              </div>
            </div>

            <div className="rounded-2xl border border-[#17171B]/12 bg-[#F5F1E6]/82 p-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <h3 className="text-sm font-bold text-[#17171B]">{t('categoryFilter')}</h3>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedCategoryKeys([...availableCategoryKeys])}
                    className="rounded-lg border border-[#17171B]/20 px-2 py-1 text-[11px] font-semibold text-[#17171B] hover:bg-white/70"
                  >
                    {t('selectAll')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedCategoryKeys([])}
                    className="rounded-lg border border-[#17171B]/20 px-2 py-1 text-[11px] font-semibold text-[#17171B] hover:bg-white/70"
                  >
                    {t('clearAll')}
                  </button>
                </div>
              </div>
              <p className="mt-1 text-[11px] text-[#17171B]">
                {t('selectedCategories')}: {selectedCategoryKeys.length}/{availableCategoryKeys.length}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {availableCategoryKeys.map((key) => {
                  const active = selectedCategorySet.has(key);
                  return (
                    <button
                      type="button"
                      key={key}
                      onClick={() => toggleCategory(key)}
                      className={`rounded-full border px-3 py-1 text-[11px] font-semibold transition-colors ${
                        active
                          ? 'border-[#17171B]/25 text-[#17171B]'
                          : 'border-[#17171B]/12 text-[#17171B]/55'
                      }`}
                      style={active ? { backgroundColor: `${CATEGORY_COLOR_MAP[key] || '#E3DCCB'}33` } : undefined}
                    >
                      {displayCategory(key)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <div className="rounded-2xl border border-[#17171B]/12 bg-[#F5F1E6]/82 p-4">
                <h3 className="text-sm font-bold mb-3 text-[#17171B]">{t('categoryDistribution')}</h3>
                <div className="h-56 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={categoryData} layout="vertical">
                      <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#C9C1AE" />
                      <XAxis type="number" hide />
                      <YAxis dataKey="name" type="category" width={84} style={{ fontSize: '11px', fontWeight: 'bold' }} />
                      <Tooltip
                        cursor={{ fill: '#F5F1E6' }}
                        contentStyle={{ borderRadius: '10px', border: '1px solid #C9C1AE', boxShadow: '0 8px 20px -8px rgb(23 23 27 / 0.22)', backgroundColor: '#F5F1E6' }}
                        labelStyle={{ fontWeight: 'bold' }}
                      />
                      <Bar dataKey="value" radius={[0, 4, 4, 0]}>
                        {categoryData.map((entry, index) => (
                          <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="rounded-2xl border border-[#17171B]/12 bg-[#F5F1E6]/82 p-4">
                <h3 className="text-sm font-bold mb-3 text-[#17171B]">{t('platformShare')}</h3>
                <div className="h-56 w-full flex items-center justify-center">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={platformData}
                        cx="50%"
                        cy="50%"
                        innerRadius={54}
                        outerRadius={78}
                        paddingAngle={4}
                        dataKey="value"
                      >
                        {platformData.map((entry, index) => (
                          <Cell
                            key={`cell-${index}`}
                            fill={COLORS[index % COLORS.length]}
                            className="cursor-pointer"
                            onClick={() => handlePlatformClick(entry)}
                          />
                        ))}
                      </Pie>
                      <Tooltip />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>

            <div className="rounded-2xl border border-[#17171B]/12 bg-[#F5F1E6]/82 p-4">
              <h3 className="text-sm font-bold mb-1 text-[#17171B]">{t('popularTags')}</h3>
              <p className="text-[11px] text-[#17171B] mb-4">{t('clickTagFilter')}</p>
              <div ref={tagCloudHostRef} className="relative h-[260px] sm:h-[300px] rounded-xl overflow-hidden border border-[#17171B]/14">
                <div className="relative w-full" style={{ height: `${tagCloudCanvas.height}px` }}>
                  {tagCloudLayout.map((item) => (
                    <button
                      key={item.tag}
                      onClick={() => onTagClick(item.tag)}
                      className="absolute px-1 py-0.5 leading-none transition-colors"
                      style={{
                        left: `${Math.round(item.x - item.w / 2)}px`,
                        top: `${Math.round(item.y - item.h / 2)}px`,
                        transform: 'none',
                        fontSize: `${item.fontSize}px`,
                        color: item.color,
                        fontWeight: 600,
                        fontFamily: "'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', 'Helvetica Neue', Arial, sans-serif",
                        textShadow: 'none',
                        letterSpacing: '0',
                        textRendering: 'geometricPrecision',
                        WebkitFontSmoothing: 'antialiased',
                        MozOsxFontSmoothing: 'grayscale',
                        whiteSpace: 'nowrap',
                        textTransform: /[a-z]/i.test(item.tag) && !/[\u4E00-\u9FFF]/.test(item.tag) ? 'uppercase' : 'none',
                      }}
                      title={`${item.tag} (${item.count})`}
                    >
                      {item.tag}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <aside className="rounded-2xl border border-[#17171B]/12 bg-[#F5F1E6]/82 p-4 flex flex-col">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h3 className="text-sm font-bold text-[#17171B]">{t('priorityTop3')}</h3>
                <p className="text-[10px] text-[#17171B]">{t('priorityTop3Hint')}</p>
              </div>
            </div>
            <div className="space-y-2 overflow-y-auto pr-1 max-h-[640px]">
              {priorityTop3.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#17171B]/16 p-3 text-xs text-[#17171B]">
                  {t('noRecommendations')}
                </div>
              ) : (
                priorityTop3.map(({ item }, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      const target = toOpenableUrl(item.url || '');
                      if (target) window.open(target, '_blank', 'noopener,noreferrer');
                    }}
                    className={`text-left rounded-xl border border-[#17171B]/12 bg-white/68 p-3 transition-shadow hover:shadow-md ${
                      toOpenableUrl(item.url || '') ? 'cursor-pointer' : 'cursor-default'
                    }`}
                    title={item.url || ''}
                  >
                    <div className="flex items-center gap-2">
                      <span className="w-5 h-5 rounded-full text-[10px] font-bold flex items-center justify-center text-[#17171B]" style={{ backgroundColor: `${COLORS[idx % COLORS.length]}55` }}>
                        {idx + 1}
                      </span>
                      <span className="text-[10px] uppercase tracking-wide text-[#17171B]">{displayCategory(item.mainCategory)}</span>
                    </div>
                    <p className="mt-1 text-xs font-semibold text-[#17171B] line-clamp-2">{item.title}</p>
                    <p className="mt-1 text-[10px] text-[#17171B]">{item.publisher || item.author || item.creator || '-'}</p>
                    {(item.recommendedAction || '').trim() && (
                      <p className="mt-1 text-[10px] text-[#17171B] line-clamp-2">{item.recommendedAction}</p>
                    )}
                  </button>
                ))
              )}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
};

export default Dashboard;
