import { Bookmark, Platform } from '../types';
import { isLowSignalXhsEvidence } from './platformTextEnrichment';

type AlignableBookmark = Pick<
  Bookmark,
  | 'platform'
  | 'sourcePlatform'
  | 'url'
  | 'sourceUrl'
  | 'title'
  | 'summary'
  | 'insightSummary'
  | 'keyContentOverview'
  | 'publisher'
  | 'author'
  | 'creator'
  | 'rawText'
  | 'retrievalText'
  | 'tags'
  | 'topics'
  | 'skills'
  | 'userEdited'
>;

export type SemanticAlignmentResult = {
  tags: string[];
  topics: string[];
  skills: string[];
  changed: boolean;
  evidenceMode: 'raw' | 'fallback' | 'manual';
  removed: {
    tags: string[];
    topics: string[];
    skills: string[];
  };
};

const GENERIC_LABELS = new Set([
  '干货',
  '必看',
  '高质量',
  '推荐',
  '收藏',
  '收藏夹',
  '稍后看',
  '稍后读',
  '稍后听',
  '内容',
  '视频',
  '帖子',
  '教程库',
]);

const LATIN_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'this',
  'that',
  'what',
  'how',
  'when',
  'where',
  'why',
  'your',
  'about',
  'into',
  'video',
  'content',
  'guide',
  'notes',
]);

const CANONICAL_LABELS: Record<string, string> = {
  'front end': 'frontend',
  frontend: 'frontend',
  'front-end': 'frontend',
  '前端': 'frontend',
  '前端开发': 'frontend',
  javascript: 'javascript',
  'java script': 'javascript',
  js: 'javascript',
  typescript: 'typescript',
  ts: 'typescript',
  react: 'react',
  'reactjs': 'react',
  vue: 'vue',
  vuejs: 'vue',
  performance: 'performance',
  perf: 'performance',
  '性能': 'performance',
  '性能优化': 'performance',
  ai: 'ai',
  '人工智能': 'ai',
  'artificial intelligence': 'ai',
  llm: 'llm',
  '大模型': 'llm',
  'large language model': 'llm',
  rag: 'rag',
  '检索增强': 'rag',
  '检索增强生成': 'rag',
  'retrieval augmented generation': 'rag',
  langchain: 'langchain',
  'prompt engineering': 'prompt-engineering',
  '提示工程': 'prompt-engineering',
  python: 'python',
  '机器学习': 'ml',
  ml: 'ml',
  'machine learning': 'ml',
  youtube: 'youtube',
  'b站': 'bilibili',
  bilibili: 'bilibili',
  '小红书': 'xiaohongshu',
  xiaohongshu: 'xiaohongshu',
};

const CANONICAL_PATTERNS: Record<string, RegExp[]> = {
  frontend: [/\bfront[\s-]*end\b/i, /\bfrontend\b/i, /前端/u],
  javascript: [/\bjavascript\b/i, /\bjs\b/i],
  typescript: [/\btypescript\b/i, /\bts\b/i],
  react: [/\breact(?:js)?\b/i],
  vue: [/\bvue(?:js)?\b/i],
  performance: [/\bperformance\b/i, /\bperf\b/i, /性能/u],
  ai: [/\bai\b/i, /人工智能/u, /artificial intelligence/i],
  llm: [/\bllm\b/i, /大模型/u, /large language model/i],
  rag: [/\brag\b/i, /检索增强/u, /retrieval augmented generation/i],
  langchain: [/\blangchain\b/i],
  'prompt-engineering': [/\bprompt engineering\b/i, /提示工程/u],
  python: [/\bpython\b/i],
  ml: [/\bml\b/i, /机器学习/u, /machine learning/i],
  youtube: [/\byoutube\b/i, /youtu\.?be/i],
  bilibili: [/\bbilibili\b/i, /b站/u, /BV[0-9A-Za-z]+/],
  xiaohongshu: [/\bxiaohongshu\b/i, /\bxhs\b/i, /小红书/u],
};

const normalizeText = (value?: string): string =>
  String(value || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const normalizeLabel = (value?: string): string =>
  normalizeText(value)
    .replace(/\s*\/\s*/g, ' ')
    .trim();

const uniqList = (values?: string[], max = 8): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  (values || []).forEach((value) => {
    const trimmed = String(value || '').trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(trimmed);
  });
  return result.slice(0, max);
};

const splitLabelSegments = (label: string): string[] =>
  label
    .split(/[\/|,&()（）:：·•\-_\s]+/g)
    .map((segment) => segment.trim())
    .filter(Boolean);

const canonicalizeLabel = (label: string): string => {
  const normalized = normalizeLabel(label);
  return CANONICAL_LABELS[normalized] || normalized;
};

const derivePlatformTag = (item: Pick<AlignableBookmark, 'platform' | 'sourcePlatform' | 'url' | 'sourceUrl'>): string | null => {
  const sourcePlatform = String(item.sourcePlatform || '').toLowerCase();
  if (sourcePlatform.includes('youtube')) return 'YouTube';
  if (sourcePlatform.includes('b站') || sourcePlatform.includes('bilibili')) return 'B站';
  if (sourcePlatform.includes('小红书')) return '小红书';
  if (item.platform === 'youtube') return 'YouTube';
  if (item.platform === 'bilibili') return 'B站';
  if (item.platform === 'xiaohongshu') return '小红书';
  const url = String(item.sourceUrl || item.url || '').toLowerCase();
  if (url.includes('youtube.com') || url.includes('youtu.be')) return 'YouTube';
  if (url.includes('bilibili.com') || /\/bv[0-9a-z]+/i.test(url)) return 'B站';
  if (url.includes('xiaohongshu.com') || url.includes('xhslink.com')) return '小红书';
  return null;
};

const buildEvidence = (item: AlignableBookmark): { raw: string; normalized: string; mode: 'raw' | 'fallback' } => {
  const baseParts = uniqList([
    item.title,
    item.publisher,
    item.author,
    item.creator,
    item.sourceUrl,
    item.url,
  ]);
  const rawCandidates =
    item.platform === 'xiaohongshu' || String(item.sourcePlatform || '').includes('小红书')
      ? [item.retrievalText, item.rawText].filter((value) => !isLowSignalXhsEvidence(value))
      : [item.retrievalText, item.rawText];
  const rawParts = uniqList(rawCandidates, 4);
  const fallbackParts = uniqList([item.keyContentOverview, item.insightSummary, item.summary], 6);
  const mode = rawParts.some((part) => part.trim().length >= 24) ? 'raw' : 'fallback';
  const parts = mode === 'raw' ? [...baseParts, ...rawParts] : [...baseParts, ...fallbackParts];
  const raw = parts.join('\n');
  return {
    raw,
    normalized: normalizeText(raw),
    mode,
  };
};

const isPlatformLabel = (label: string): boolean => {
  const canonical = canonicalizeLabel(label);
  return canonical === 'youtube' || canonical === 'bilibili' || canonical === 'xiaohongshu';
};

const hasTokenEvidence = (label: string, normalizedEvidence: string): boolean => {
  const tokens = splitLabelSegments(label)
    .map((segment) => normalizeText(segment))
    .flatMap((segment) => segment.split(/\s+/))
    .filter((token) => token.length >= 3 && !LATIN_STOPWORDS.has(token));
  if (tokens.length === 0) return false;
  const matched = tokens.filter((token) => normalizedEvidence.includes(token)).length;
  return tokens.length === 1 ? matched === 1 : matched / tokens.length >= 0.5;
};

const hasEvidenceForLabel = (
  label: string,
  evidence: { raw: string; normalized: string },
  platformTag: string | null
): boolean => {
  const trimmed = String(label || '').trim();
  if (!trimmed) return false;
  const normalized = normalizeLabel(trimmed);
  if (!normalized || GENERIC_LABELS.has(normalized)) return false;

  if (isPlatformLabel(trimmed)) {
    return !!platformTag && canonicalizeLabel(trimmed) === canonicalizeLabel(platformTag);
  }

  if (evidence.normalized.includes(normalized)) {
    return true;
  }

  const canonical = canonicalizeLabel(trimmed);
  const patterns = CANONICAL_PATTERNS[canonical];
  if (patterns?.some((pattern) => pattern.test(evidence.raw))) {
    return true;
  }

  const segments = splitLabelSegments(trimmed)
    .map((segment) => normalizeLabel(segment))
    .filter((segment) => segment.length >= 2);
  if (segments.some((segment) => evidence.normalized.includes(segment))) {
    return true;
  }

  return hasTokenEvidence(trimmed, evidence.normalized);
};

const filterByEvidence = (
  values: string[] | undefined,
  evidence: { raw: string; normalized: string },
  platformTag: string | null,
  max: number
): { kept: string[]; removed: string[] } => {
  const kept: string[] = [];
  const removed: string[] = [];
  uniqList(values, max * 2).forEach((value) => {
    if (hasEvidenceForLabel(value, evidence, platformTag)) {
      kept.push(value);
    } else {
      removed.push(value);
    }
  });
  return { kept: kept.slice(0, max), removed };
};

export const alignBookmarkSemanticFields = (
  item: AlignableBookmark,
  options?: { preserveUserEdited?: boolean }
): SemanticAlignmentResult => {
  if (options?.preserveUserEdited !== false && item.userEdited) {
    return {
      tags: uniqList(item.tags, 5),
      topics: uniqList(item.topics, 8),
      skills: uniqList(item.skills, 8),
      changed: false,
      evidenceMode: 'manual',
      removed: { tags: [], topics: [], skills: [] },
    };
  }

  const platformTag = derivePlatformTag(item);
  const evidence = buildEvidence(item);
  const topicResult = filterByEvidence(item.topics, evidence, platformTag, 8);
  const skillResult = filterByEvidence(item.skills, evidence, platformTag, 8);
  const tagResult = filterByEvidence(item.tags, evidence, platformTag, 8);

  const mergedTags = uniqList(
    [
      ...tagResult.kept,
      ...topicResult.kept,
      ...skillResult.kept,
      ...(platformTag ? [platformTag] : []),
    ],
    5
  );
  const tags = mergedTags.filter((tag) => !GENERIC_LABELS.has(normalizeLabel(tag))).slice(0, 5);
  const topics = uniqList(topicResult.kept, 8);
  const skills = uniqList(skillResult.kept, 8);
  const originalTags = uniqList(item.tags, 5);
  const originalTopics = uniqList(item.topics, 8);
  const originalSkills = uniqList(item.skills, 8);
  const changed =
    JSON.stringify(tags) !== JSON.stringify(originalTags) ||
    JSON.stringify(topics) !== JSON.stringify(originalTopics) ||
    JSON.stringify(skills) !== JSON.stringify(originalSkills);

  return {
    tags,
    topics,
    skills,
    changed,
    evidenceMode: evidence.mode,
    removed: {
      tags: originalTags.filter((value) => !tags.includes(value)),
      topics: originalTopics.filter((value) => !topics.includes(value)),
      skills: originalSkills.filter((value) => !skills.includes(value)),
    },
  };
};
