import { Bookmark } from "../types";

export type PrimaryPath = "Snack" | "Inspire" | "Explore" | "Train" | "Study" | "Library" | "Pending";
export type ActionStyle = "concise" | "checklist";
type ActionFeedback = "helpful" | "not_helpful" | "done";
export type ActionTier = "none" | "light" | "strict";

export interface ActionTierRatios {
  none: number;
  light: number;
  strict: number;
}

export interface UserPreferenceProfile {
  focusGoals: string[];
  prioritizedSkills: string[];
  prioritizedTopics: string[];
  avoidTopics: string[];
  weeklyLearningHours: number;
  preferredActionStyle: ActionStyle;
  pathWeights: Record<string, number>;
  actionTierRatios: ActionTierRatios;
}

export interface CalibrationInput {
  title?: string;
  summary?: string;
  recommendedAction?: string;
  actionItems?: string[];
  valueScore?: 1 | 2 | 3 | 4 | 5;
  noveltyLevel?: 1 | 2 | 3 | 4 | 5;
  topics?: string[];
  skills?: string[];
  primaryPath?: PrimaryPath | string;
}

export interface CalibrationOutput {
  recommendedAction: string;
  actionItems: string[];
  actionTier: ActionTier;
  valueScore: 1 | 2 | 3 | 4 | 5;
  noveltyLevel: 1 | 2 | 3 | 4 | 5;
  reasons: string[];
}

export const DEFAULT_USER_PREFERENCES: UserPreferenceProfile = {
  focusGoals: ["career growth", "health", "knowledge system"],
  prioritizedSkills: [],
  prioritizedTopics: [],
  avoidTopics: [],
  weeklyLearningHours: 6,
  preferredActionStyle: "concise",
  pathWeights: {
    Snack: 2,
    Inspire: 3,
    Explore: 3,
    Train: 4,
    Study: 5,
    Library: 3,
    Pending: 3,
  },
  actionTierRatios: {
    none: 65,
    light: 20,
    strict: 15,
  },
};

export const normalizeActionTierRatios = (input?: Partial<ActionTierRatios> | null): ActionTierRatios => {
  const rawNone = Math.max(0, Number(input?.none ?? DEFAULT_USER_PREFERENCES.actionTierRatios.none));
  const rawLight = Math.max(0, Number(input?.light ?? DEFAULT_USER_PREFERENCES.actionTierRatios.light));
  const rawStrict = Math.max(0, Number(input?.strict ?? DEFAULT_USER_PREFERENCES.actionTierRatios.strict));
  const total = rawNone + rawLight + rawStrict;
  if (total <= 0) return { ...DEFAULT_USER_PREFERENCES.actionTierRatios };
  const none = Math.round((rawNone / total) * 100);
  const light = Math.round((rawLight / total) * 100);
  let strict = 100 - none - light;
  if (strict < 0) strict = 0;
  const rebalance = none + light + strict;
  if (rebalance !== 100) {
    strict += 100 - rebalance;
  }
  return { none, light, strict };
};

const clampScore = (score: number): 1 | 2 | 3 | 4 | 5 =>
  Math.max(1, Math.min(5, Math.round(score))) as 1 | 2 | 3 | 4 | 5;

type OutputLanguage = "zh" | "ja" | "en";

const normalize = (text: string): string =>
  text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

const detectTextLanguage = (text: string): OutputLanguage => {
  const value = String(text || "");
  let zhCount = 0;
  let jaCount = 0;
  let enCount = 0;
  for (const ch of value) {
    const code = ch.codePointAt(0) || 0;
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)) zhCount += 1;
    else if ((code >= 0x3040 && code <= 0x309f) || (code >= 0x30a0 && code <= 0x30ff)) jaCount += 1;
    else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) enCount += 1;
  }
  if (jaCount > 0 && jaCount >= zhCount * 0.35) return "ja";
  if (zhCount > 0 && zhCount >= enCount * 0.35) return "zh";
  return "en";
};

const detectPreferredTextLanguage = (text: string): OutputLanguage | null => {
  if (!/[\u3040-\u30ff\u3400-\u9fffA-Za-z]/u.test(String(text || ""))) return null;
  return detectTextLanguage(text);
};

const detectOutputLanguage = (input: CalibrationInput): OutputLanguage =>
  detectPreferredTextLanguage(input.title || "") ||
  detectPreferredTextLanguage(input.summary || "") ||
  detectPreferredTextLanguage([...(input.topics || []), ...(input.skills || [])].join(" ")) ||
  detectPreferredTextLanguage([input.recommendedAction || "", ...(input.actionItems || [])].join(" ")) ||
  "en";

const inLang = (lang: OutputLanguage, copy: { zh: string; ja: string; en: string }): string => copy[lang];

const formatMinutes = (minutes: number, lang: OutputLanguage): string => {
  if (lang === "ja") return `${minutes}分`;
  if (lang === "en") return `${minutes} min`;
  return `${minutes} 分钟`;
};

const formatSessions = (sessions: number, lang: OutputLanguage): string => {
  if (lang === "ja") return `${sessions}回`;
  if (lang === "en") return `${sessions} sessions`;
  return `${sessions} 次`;
};

const includesAny = (haystack: string, needles: string[]): boolean => {
  const source = normalize(haystack);
  return needles.some((needle) => source.includes(normalize(needle)));
};

const tokenize = (text: string): string[] => {
  const cleaned = normalize(text);
  return cleaned.split(" ").filter((x) => x.length > 1);
};

const jaccard = (a: string[], b: string[]): number => {
  if (a.length === 0 || b.length === 0) return 0;
  const sa = new Set(a);
  const sb = new Set(b);
  let inter = 0;
  sa.forEach((x) => {
    if (sb.has(x)) inter++;
  });
  const union = sa.size + sb.size - inter;
  return union <= 0 ? 0 : inter / union;
};

const defaultActionByPath = (path?: PrimaryPath): string => {
  switch (path) {
    case "Train":
      return "Schedule a concrete training session this week and log completion.";
    case "Study":
      return "Create a focused study note with key points and one follow-up task.";
    case "Inspire":
      return "Write one insight sentence and one action to execute within 24 hours.";
    case "Explore":
      return "Use only for first-touch new domains and set one quick validation step.";
    case "Library":
      return "Save to watch/read/listen later list and add a revisit trigger.";
    case "Pending":
      return "Mark as pending and review when more context is available.";
    default:
      return "Watch casually and keep only if useful.";
  }
};

const STANDARD_PATHS: PrimaryPath[] = ["Snack", "Inspire", "Explore", "Train", "Study", "Library", "Pending"];

const normalizePath = (path?: string): PrimaryPath => {
  const raw = (path || "").trim();
  return (STANDARD_PATHS as string[]).includes(raw) ? (raw as PrimaryPath) : "Pending";
};

const classifyBySignals = (input: CalibrationInput): PrimaryPath => {
  const contextText = [
    input.title || "",
    input.summary || "",
    ...(input.topics || []),
    ...(input.skills || []),
  ].join(" ").toLowerCase();
  const actionText = [input.recommendedAction || "", ...(input.actionItems || [])].join(" ").toLowerCase();
  const fullText = `${contextText} ${actionText}`.trim();

  const hasAny = (keywords: string[]) => keywords.some((k) => fullText.includes(k));
  const hasAction = /(执行|安排|计划|练习|打卡|复盘|整理|输出|跟练|加入|完成|学习|行动|execute|practice|plan|schedule)/.test(actionText);
  const hasTimeAnchor = /(今天|本周|明天|24小时|48小时|today|this week|tomorrow|within 24 hours|within 48 hours)/.test(actionText);
  const hasExplicitInspire = /(激励|触动|励志|启发|灵感|动力|inspire|motivat|insight|mindset)/.test(fullText);
  const isActionableInspire = hasExplicitInspire && hasAction && (hasTimeAnchor || (input.actionItems || []).length > 0);

  if (hasAny(["教程", "课程", "系统讲解", "代码实操", "深度学习", "course", "tutorial", "lesson", "code"])) return "Study";
  if (hasAny(["跟练", "训练", "康复", "复健", "运动", "workout", "rehab", "drill", "practice"])) return "Train";
  if (hasAny(["搞笑", "娱乐", "无脑", "纯看", "funny", "comedy", "entertain"]) && (!hasAction || Number(input.valueScore || 3) <= 2)) return "Snack";
  if (hasAny(["书单", "影单", "片单", "稍后看", "稍后读", "稍后听", "watch later", "read later", "listen later", "playlist"])) return "Library";

  const firstTouchExplore = hasAny(["新领域", "探索", "初识", "入门", "first touch", "explore"]);
  if (firstTouchExplore) return isActionableInspire && Number(input.valueScore || 3) >= 4 ? "Inspire" : "Explore";
  if (isActionableInspire && Number(input.valueScore || 3) >= 3) return "Inspire";
  return "Pending";
};

export const recommendPathByPreferences = (
  input: CalibrationInput,
  preferences: UserPreferenceProfile,
  options?: {
    preserveExplicitPath?: boolean;
  }
): PrimaryPath => {
  const preserveExplicitPath = options?.preserveExplicitPath ?? true;
  const currentPath = normalizePath(input.primaryPath || "Pending");
  if (preserveExplicitPath && currentPath !== "Pending" && currentPath !== "Explore") {
    return currentPath;
  }
  const bySignal = classifyBySignals(input);
  if (bySignal !== "Pending") return bySignal;
  if (preserveExplicitPath && currentPath !== "Pending") return currentPath;
  const text = [
    input.title || "",
    input.summary || "",
    input.recommendedAction || "",
    ...(input.actionItems || []),
    ...(input.topics || []),
    ...(input.skills || []),
  ].join(" ");

  if (includesAny(text, preferences.avoidTopics || [])) return "Pending";

  const hasPriorityMatch =
    includesAny(text, preferences.prioritizedTopics || []) ||
    includesAny(text, preferences.prioritizedSkills || []) ||
    includesAny(text, preferences.focusGoals || []);

  if (!hasPriorityMatch) return "Pending";

  const candidates: PrimaryPath[] = ["Study", "Train", "Inspire", "Library", "Pending"];
  let bestPath: PrimaryPath = "Pending";
  let bestWeight = Number.NEGATIVE_INFINITY;
  for (const path of candidates) {
    const w = Number(preferences.pathWeights[path] ?? 3);
    if (w > bestWeight) {
      bestWeight = w;
      bestPath = path;
    }
  }
  return bestPath;
};

const dedupe = (items: string[]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const key = normalize(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item.trim());
  }
  return out;
};

const parseChecklistItems = (text: string): string[] =>
  dedupe(
    text
      .replace(/^(\s*1[.)]\s*)+/i, "1) ")
      .split(/\s*\d+[.)]\s*/g)
      .map((x) => x.trim())
      .filter(Boolean)
  );

const compactActionText = (action: string): string => {
  const trimmed = (action || "").trim();
  if (!trimmed) return "";
  return trimmed
    .replace(/^(轻量动作（light）|入库归档（none）)[:：]\s*/u, "")
    .replace(/[。；;]\s*验收[:：].*$/u, "")
    .replace(/\s+/g, " ")
    .trim();
};

const stripItemMarker = (item: string): string => {
  let text = (item || "").trim();
  while (/^(?:[-*•]+|\(?\d+\)?[.)]|[a-zA-Z][.)])\s+/u.test(text)) {
    text = text.replace(/^(?:[-*•]+|\(?\d+\)?[.)]|[a-zA-Z][.)])\s+/u, "").trim();
  }
  return text;
};

const styleAction = (action: string, style: ActionStyle): string => {
  const trimmed = compactActionText(action);
  const looksLikeChecklist = /^\s*1[.)]\s+/m.test(trimmed);
  const lang = detectTextLanguage(trimmed);

  if (style === "checklist") {
    const parsed = looksLikeChecklist ? parseChecklistItems(trimmed) : [trimmed];
    const normalized = dedupe([
      ...parsed,
      inLang(lang, { zh: "记录结果", ja: "結果を記録", en: "Record the result" }),
      inLang(lang, { zh: "7天后复盘", ja: "7日後に見直す", en: "Review in 7 days" }),
    ]).slice(0, 3);
    return normalized.map((item, idx) => `${idx + 1}) ${item}`).join("\n");
  }

  if (looksLikeChecklist) {
    const parsed = parseChecklistItems(trimmed);
    return parsed[0] || trimmed;
  }
  return trimmed;
};

const looksLikeChecklist = (text: string): boolean => /^\s*1[.)]\s+/m.test((text || "").trim());

const styleActionItems = (items: string[], style: ActionStyle): string[] => {
  const normalized = dedupe(items.map((x) => stripItemMarker(x)).filter(Boolean)).slice(0, 4);
  if (normalized.length === 0) return [];
  if (style === "checklist") {
    if (normalized.every((item) => /^D\d/i.test(item))) {
      return normalized;
    }
    return normalized.map((item, idx) => `${idx + 1}) ${item}`);
  }
  return normalized;
};

const matchedKeywords = (text: string, candidates: string[], limit = 2): string[] => {
  const source = normalize(text);
  const picked: string[] = [];
  for (const item of candidates) {
    const n = normalize(item);
    if (!n) continue;
    if (source.includes(n)) picked.push(item.trim());
    if (picked.length >= limit) break;
  }
  return dedupe(picked).slice(0, limit);
};

const toSessionPlan = (weeklyHours: number): { sessions: number; minutes: number } => {
  const h = Math.max(1, Number(weeklyHours || 6));
  if (h <= 2) return { sessions: 2, minutes: 20 };
  if (h <= 4) return { sessions: 2, minutes: 30 };
  if (h <= 8) return { sessions: 3, minutes: 35 };
  if (h <= 12) return { sessions: 3, minutes: 45 };
  return { sessions: 4, minutes: 45 };
};

const isWeakAction = (action: string): boolean => {
  const text = normalize(action || "");
  if (!text || text.length < 8) return true;
  return (
    /(pending|study|train|explore|library|snack|inspire)/.test(text) ||
    /补充信息后再分析|安排一次可执行动作|mark as pending|watch casually|follow up task/.test(text)
  );
};

const hasTimeAnchor = (text: string): boolean =>
  /(今天|明天|本周|24\s*小时|48\s*小时|D0|D1|D3|周[一二三四五六日天]|\d+\s*(分钟|小时|天)|today|tomorrow|this week|within\s*\d+\s*(hours?|days?)|24h|48h)/i.test(
    text || ""
  );

const hasDeliverableAnchor = (text: string): boolean =>
  /(笔记|清单|复盘|总结|输出|草稿|文档|截图|代码|demo|报告|卡片|artifact|deliverable|note|summary|report|draft)/i.test(
    text || ""
  );

const hasVerificationAnchor = (text: string): boolean =>
  /(验收|标准|检查|确认|达成|完成|通过|验证|review|verify|acceptance|done|完成标准|复盘)/i.test(text || "");

const assessExecutability = (action: string, actionItems: string[]): number => {
  let score = 0;
  if (String(action || "").trim().length >= 18) score += 1;
  if (hasTimeAnchor(action)) score += 1;
  if (hasDeliverableAnchor(action)) score += 1;
  if (hasVerificationAnchor(action)) score += 1;
  const itemText = actionItems.join(" ");
  if (actionItems.length >= 2) score += 1;
  if (hasTimeAnchor(itemText)) score += 1;
  if (hasDeliverableAnchor(itemText)) score += 1;
  return score;
};

const shouldRewriteStrictAction = (action: string, actionItems: string[]): boolean => {
  const trimmed = compactActionText(action);
  if (!trimmed) return true;
  if (trimmed.length > 42) return true;
  if (!hasTimeAnchor(trimmed)) return true;
  const itemText = actionItems.join(" ");
  if (!hasTimeAnchor(itemText)) return true;
  return false;
};

const adaptToEditedActionLength = (
  action: string,
  actionItems: string[],
  editedCount: number,
  editedAvgActionLength: number
): string => {
  if (editedCount < 2 || editedAvgActionLength <= 0) return compactActionText(action);
  const maxLen = Math.max(18, Math.min(36, editedAvgActionLength + 6));
  let next = compactActionText(action).split(/[。！？!?]/u)[0].trim();
  if (next.length <= maxLen) return next;
  const firstItem = stripItemMarker(actionItems[0] || "").replace(/^D\d(?:（[^）]+）)?[:：]\s*/u, "").trim();
  if (firstItem && firstItem.length <= maxLen + 6) return firstItem;
  return next.slice(0, maxLen).trim();
};

const applyLearnedStructurePreferences = (params: {
  action: string;
  actionItems: string[];
  learned: LearnedActionPreferences;
  actionTier: ActionTier;
  path: PrimaryPath;
  minutes: number;
  lang: OutputLanguage;
}): { action: string; actionItems: string[] } => {
  const { learned, actionTier, path, minutes, lang } = params;
  let action = compactActionText(params.action);
  let actionItems = [...params.actionItems];

  if (
    learned.preferValidationFirst &&
    actionTier !== "none" &&
    (path === "Explore" || path === "Inspire" || path === "Pending")
  ) {
    action = inLang(lang, {
      zh: `先做 1 次 ${formatMinutes(minutes, lang)}验证，再决定是否继续。`,
      ja: `まず ${formatMinutes(minutes, lang)}の検証を1回行い、その後に続行可否を決める。`,
      en: `Run one ${formatMinutes(minutes, lang)} validation first, then decide whether to continue.`,
    });
    if (actionItems.length > 0) {
      actionItems[0] = inLang(lang, {
        zh: `D0（${formatMinutes(minutes, lang)}）：先完成 1 次验证`,
        ja: `D0（${formatMinutes(minutes, lang)}）：まず1回検証する`,
        en: `D0 (${formatMinutes(minutes, lang)}): run one validation`,
      });
    }
  }

  if (learned.preferDeliverable) {
    const merged = `${action} ${actionItems.join(" ")}`;
    if (!mentionsDeliverable(merged) && !hasDeliverableAnchor(merged)) {
      if (path === "Study") {
        action = inLang(lang, {
          zh: `今天用 ${formatMinutes(minutes, lang)}整理 1 页笔记，并写 1 个应用动作。`,
          ja: `今日 ${formatMinutes(minutes, lang)}で1ページのノートを整理し、実行アクションを1つ書く。`,
          en: `Use ${formatMinutes(minutes, lang)} today to write a one-page note and one application step.`,
        });
      }
      if (actionTier === "strict") {
        actionItems = dedupe([
          ...actionItems,
          inLang(lang, {
            zh: "D1（15分钟）：写出 1 条结论或 1 份小清单",
            ja: "D1（15分）：結論を1つ、または短いチェックリストを1つ書く",
            en: "D1 (15 min): write one takeaway or one short checklist",
          }),
        ]).slice(0, 3);
      }
    }
  }

  if (learned.preferDeadline && actionTier !== "none" && !hasTimeAnchor(action)) {
    if (path === "Inspire") {
      action = inLang(lang, {
        zh: `24 小时内完成：${action}`,
        ja: `24時間以内に完了：${action}`,
        en: `Complete within 24 hours: ${action}`,
      });
    } else if (actionTier === "strict") {
      action = inLang(lang, {
        zh: `今天完成：${action}`,
        ja: `今日中に完了：${action}`,
        en: `Finish today: ${action}`,
      });
    } else {
      action = inLang(lang, {
        zh: `本周完成：${action}`,
        ja: `今週中に完了：${action}`,
        en: `Finish this week: ${action}`,
      });
    }
  }

  return { action, actionItems };
};

const parseActionFeedback = (bookmark: Bookmark): ActionFeedback | null => {
  const raw = bookmark.customData?.actionFeedback;
  if (raw === "helpful" || raw === "not_helpful" || raw === "done") return raw;
  return null;
};

const getUserEditedActionGuide = (
  bookmark: Bookmark
): { action: string; items: string[] } | null => {
  if (!bookmark.customData?.actionGuideEditedAt) return null;
  const action = String(bookmark.recommendedAction || "").trim();
  const items = Array.isArray(bookmark.actionItems)
    ? bookmark.actionItems.map((item) => String(item || "").trim()).filter(Boolean)
    : [];
  if (!action && items.length === 0) return null;
  return { action, items };
};

const prefersValidationFirst = (text: string): boolean =>
  /(先.{0,8}(验证|试做|试跑|试一遍|判断)|先做.{0,8}(验证|判断)|first.{0,8}(validate|test|check)|quick.{0,8}(validation|check))/i.test(
    text || ""
  );

const mentionsDeliverable = (text: string): boolean =>
  /(输出|写出|整理成|形成|产出|记录成|笔记|清单|复盘|总结|卡片|文档|表格|截图|demo|report|note|summary|checklist|artifact)/i.test(
    text || ""
  );

type LearnedActionPreferences = {
  preferValidationFirst: boolean;
  preferDeliverable: boolean;
  preferDeadline: boolean;
};

const inferLearnedActionPreferences = (
  editedCount: number,
  validationFirstCount: number,
  deliverableCount: number,
  deadlineCount: number
): LearnedActionPreferences => {
  if (editedCount < 2) {
    return {
      preferValidationFirst: false,
      preferDeliverable: false,
      preferDeadline: false,
    };
  }
  return {
    preferValidationFirst: validationFirstCount / editedCount >= 0.4,
    preferDeliverable: deliverableCount / editedCount >= 0.4,
    preferDeadline: deadlineCount / editedCount >= 0.5,
  };
};

const summarizeFeedback = (
  existingBookmarks: Bookmark[]
): {
  total: number;
  helpful: number;
  notHelpful: number;
  done: number;
  forceStrict: boolean;
  preferredStyle?: ActionStyle;
  pathDelta: Record<PrimaryPath, number>;
  editedCount: number;
  editedAvgActionLength: number;
  learned: LearnedActionPreferences;
} => {
  const pathStats: Record<PrimaryPath, { score: number; count: number }> = {
    Snack: { score: 0, count: 0 },
    Inspire: { score: 0, count: 0 },
    Explore: { score: 0, count: 0 },
    Train: { score: 0, count: 0 },
    Study: { score: 0, count: 0 },
    Library: { score: 0, count: 0 },
    Pending: { score: 0, count: 0 },
  };
  let total = 0;
  let helpful = 0;
  let notHelpful = 0;
  let done = 0;
  let checklistPositive = 0;
  let concisePositive = 0;
  let editedCount = 0;
  let editedChecklist = 0;
  let editedConcise = 0;
  let editedActionLengthTotal = 0;
  let validationFirstCount = 0;
  let deliverableCount = 0;
  let deadlineCount = 0;

  for (const b of existingBookmarks) {
    const fb = parseActionFeedback(b);
    const editedGuide = getUserEditedActionGuide(b);
    if (editedGuide) {
      editedCount += 1;
      const editedText = `${editedGuide.action} ${editedGuide.items.join(" ")}`.trim();
      editedActionLengthTotal += compactActionText(editedGuide.action).length;
      if (prefersValidationFirst(editedText)) validationFirstCount += 1;
      if (mentionsDeliverable(editedText) || hasDeliverableAnchor(editedText)) deliverableCount += 1;
      if (hasTimeAnchor(editedText)) deadlineCount += 1;
      const isChecklistEdited =
        looksLikeChecklist(editedGuide.action || "") ||
        (Array.isArray(editedGuide.items) && editedGuide.items.some((x) => looksLikeChecklist(String(x)) || /^D\d/i.test(String(x))));
      if (isChecklistEdited) editedChecklist += 1;
      else editedConcise += 1;
    }
    if (!fb) continue;
    total += 1;
    const path = normalizePath(b.primaryPath || "Pending");
    const positive = fb === "helpful" || fb === "done";
    pathStats[path].count += 1;
    pathStats[path].score += positive ? 1 : -1;
    if (fb === "helpful") helpful += 1;
    if (fb === "not_helpful") notHelpful += 1;
    if (fb === "done") done += 1;
    if (positive) {
      const isChecklist =
        looksLikeChecklist(b.recommendedAction || "") ||
        (Array.isArray(b.actionItems) && b.actionItems.some((x) => looksLikeChecklist(String(x))));
      if (isChecklist) checklistPositive += 1;
      else concisePositive += 1;
    }
  }

  const pathDelta: Record<PrimaryPath, number> = {
    Snack: 0,
    Inspire: 0,
    Explore: 0,
    Train: 0,
    Study: 0,
    Library: 0,
    Pending: 0,
  };
  (Object.keys(pathStats) as PrimaryPath[]).forEach((path) => {
    const s = pathStats[path];
    if (s.count < 3) {
      pathDelta[path] = 0;
      return;
    }
    const ratio = s.score / s.count;
    if (ratio >= 0.35) pathDelta[path] = 1;
    else if (ratio <= -0.35) pathDelta[path] = -1;
  });

  const preferredStyle =
    editedCount >= 2
      ? editedChecklist >= editedConcise
        ? "checklist"
        : "concise"
      : checklistPositive + concisePositive >= 6
      ? checklistPositive >= concisePositive
        ? "checklist"
        : "concise"
      : undefined;
  const negativeRatio = total > 0 ? notHelpful / total : 0;
  const forceStrict = total >= 8 && negativeRatio >= 0.35;
  const editedAvgActionLength = editedCount > 0 ? Math.round(editedActionLengthTotal / editedCount) : 0;
  const learned = inferLearnedActionPreferences(
    editedCount,
    validationFirstCount,
    deliverableCount,
    deadlineCount
  );
  return {
    total,
    helpful,
    notHelpful,
    done,
    forceStrict,
    preferredStyle,
    pathDelta,
    editedCount,
    editedAvgActionLength,
    learned,
  };
};

const topTokens = (text: string, max = 4): string[] => tokenize(text).slice(0, max);

const buildClusterSignature = (input: {
  title?: string;
  summary?: string;
  topics?: string[];
  skills?: string[];
  primaryPath?: string;
}): string => {
  const topicKey = dedupe((input.topics || []).map((x) => normalize(x)).filter(Boolean)).slice(0, 2).join("|");
  const skillKey = dedupe((input.skills || []).map((x) => normalize(x)).filter(Boolean)).slice(0, 2).join("|");
  const tokenKey = topTokens(`${input.title || ""} ${input.summary || ""}`, 3).join("|");
  const pathKey = normalizePath(input.primaryPath || "Pending");
  return `${pathKey}::${topicKey || "_"}::${skillKey || "_"}::${tokenKey || "_"}`;
};

const buildClusterCounts = (items: Bookmark[]): Map<string, number> => {
  const map = new Map<string, number>();
  items.forEach((item) => {
    const key = buildClusterSignature({
      title: item.title,
      summary: item.summary,
      topics: item.topics,
      skills: item.skills,
      primaryPath: item.primaryPath,
    });
    map.set(key, (map.get(key) || 0) + 1);
  });
  return map;
};

const quantile = (values: number[], q: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = Math.max(0, Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * q)));
  return sorted[pos];
};

const computePriorityScore = (
  input: {
    title?: string;
    summary?: string;
    recommendedAction?: string;
    actionItems?: string[];
    topics?: string[];
    skills?: string[];
    valueScore?: number;
    noveltyLevel?: number;
    primaryPath?: string;
  },
  preferences: UserPreferenceProfile,
  clusterSize: number
): number => {
  const text = [
    input.title || "",
    input.summary || "",
    input.recommendedAction || "",
    ...(input.actionItems || []),
    ...(input.topics || []),
    ...(input.skills || []),
  ].join(" ");
  const path = normalizePath(input.primaryPath || "Pending");
  const pathWeight = Number(preferences.pathWeights[path] ?? 3);
  let score = 0;
  score += Number(input.valueScore || 3) * 1.35;
  score += Number(input.noveltyLevel || 3) * 0.75;
  score += (pathWeight - 3) * 1.2;
  if (includesAny(text, preferences.prioritizedSkills || [])) score += 1.2;
  if (includesAny(text, preferences.prioritizedTopics || [])) score += 1.2;
  if (includesAny(text, preferences.focusGoals || [])) score += 1.0;
  if (includesAny(text, preferences.avoidTopics || [])) score -= 3.5;
  if (path === "Study" || path === "Train") score += 0.6;
  if (clusterSize >= 12) score -= 2.2;
  else if (clusterSize >= 6) score -= 1.1;
  return score;
};

const chooseActionTier = (params: {
  input: CalibrationInput;
  preferences: UserPreferenceProfile;
  existingBookmarks: Bookmark[];
  clusterSize: number;
  reasons: string[];
}): ActionTier => {
  const { input, preferences, existingBookmarks, clusterSize, reasons } = params;
  const ratios = normalizeActionTierRatios(preferences.actionTierRatios);
  const currentScore = computePriorityScore(
    {
      ...input,
      valueScore: input.valueScore || 3,
      noveltyLevel: input.noveltyLevel || 3,
      primaryPath: input.primaryPath || "Pending",
    },
    preferences,
    clusterSize
  );

  const corpusScores = existingBookmarks.map((item) =>
    computePriorityScore(
      {
        title: item.title,
        summary: item.summary,
        recommendedAction: item.recommendedAction,
        actionItems: item.actionItems,
        topics: item.topics,
        skills: item.skills,
        valueScore: item.valueScore,
        noveltyLevel: item.noveltyLevel,
        primaryPath: item.primaryPath,
      },
      preferences,
      1
    )
  );

  const strictCut = corpusScores.length >= 20 ? quantile(corpusScores, 1 - ratios.strict / 100) : 9.5;
  const lightCut = corpusScores.length >= 20 ? quantile(corpusScores, ratios.none / 100) : 7.2;

  let tier: ActionTier = "none";
  if (currentScore >= strictCut) tier = "strict";
  else if (currentScore >= lightCut) tier = "light";

  const strictWeeklyCap = Math.max(1, Math.floor((Math.max(1, Number(preferences.weeklyLearningHours || 6)) * 60) / 45));
  const activeStrictCount = existingBookmarks.filter(
    (b) => b.customData?.actionTier === "strict" && b.customData?.actionFeedback !== "done"
  ).length;
  if (tier === "strict" && activeStrictCount >= strictWeeklyCap) {
    tier = "light";
    reasons.push(`Weekly strict-cap reached (${strictWeeklyCap}); downgraded to light.`);
  }

  if (clusterSize >= 20) {
    tier = "none";
    reasons.push(`Very large similar cluster (${clusterSize}); archived as none tier.`);
  } else if (clusterSize >= 12 && tier !== "none") {
    tier = tier === "strict" ? "light" : "none";
    reasons.push(`Large similar cluster (${clusterSize}) downgraded action tier.`);
  }
  return tier;
};

const buildStrictExecutablePlan = (
  path: PrimaryPath,
  goalLabel: string,
  focusLabel: string,
  minutes: number,
  lang: OutputLanguage
): { action: string; actionItems: string[] } => {
  const focus = focusLabel || inLang(lang, { zh: "当前内容", ja: "この内容", en: "this item" });
  switch (path) {
    case "Train":
      return {
        action: inLang(lang, {
          zh: `今天练 ${focus} ${formatMinutes(minutes, lang)}，结束后记 1 个卡点和 1 个改法。`,
          ja: `今日 ${focus} を ${formatMinutes(minutes, lang)}練習し、終わったら課題を1つと改善案を1つ記録する。`,
          en: `Practice ${focus} for ${formatMinutes(minutes, lang)} today, then record one blocker and one fix.`,
        }),
        actionItems: [
          inLang(lang, {
            zh: `D0（${formatMinutes(minutes, lang)}）：完成 1 次训练，记 1 个卡点`,
            ja: `D0（${formatMinutes(minutes, lang)}）：1回練習し、課題を1つ記録する`,
            en: `D0 (${formatMinutes(minutes, lang)}): complete one practice round and record one blocker`,
          }),
          inLang(lang, {
            zh: `D1（${formatMinutes(minutes, lang)}）：按卡点复练 1 次`,
            ja: `D1（${formatMinutes(minutes, lang)}）：課題に沿ってもう1回練習する`,
            en: `D1 (${formatMinutes(minutes, lang)}): practice once more against that blocker`,
          }),
          inLang(lang, {
            zh: `D3（15分钟）：判断这项训练是否推进 ${goalLabel}`,
            ja: `D3（15分）：この練習が ${goalLabel} を前に進めるか判断する`,
            en: `D3 (15 min): decide whether this practice moves ${goalLabel} forward`,
          }),
        ],
      };
    case "Study":
      return {
        action: inLang(lang, {
          zh: `今天用 ${formatMinutes(minutes, lang)}整理 1 页 ${focus} 笔记，并写 1 个本周应用动作。`,
          ja: `今日 ${formatMinutes(minutes, lang)}で ${focus} のノートを1ページ整理し、今週の実行アクションを1つ書く。`,
          en: `Use ${formatMinutes(minutes, lang)} today to write a one-page ${focus} note and one action for this week.`,
        }),
        actionItems: [
          inLang(lang, {
            zh: `D0（${formatMinutes(minutes, lang)}）：提炼 3 条要点`,
            ja: `D0（${formatMinutes(minutes, lang)}）：要点を3つ抽出する`,
            en: `D0 (${formatMinutes(minutes, lang)}): extract three key points`,
          }),
          inLang(lang, {
            zh: `D1（${formatMinutes(minutes, lang)}）：把 1 条要点用于实际任务`,
            ja: `D1（${formatMinutes(minutes, lang)}）：要点を1つ実務に使う`,
            en: `D1 (${formatMinutes(minutes, lang)}): apply one key point to a real task`,
          }),
          inLang(lang, {
            zh: `D3（15分钟）：复盘是否继续投入 ${goalLabel}`,
            ja: `D3（15分）：${goalLabel} に対して継続投入するか見直す`,
            en: `D3 (15 min): review whether to keep investing for ${goalLabel}`,
          }),
        ],
      };
    case "Inspire":
      return {
        action: inLang(lang, {
          zh: `24 小时内把这条启发变成 1 个 ${formatMinutes(minutes, lang)}动作并完成。`,
          ja: `24時間以内にこの着想を ${formatMinutes(minutes, lang)}の行動1つに変えて実行する。`,
          en: `Turn this insight into one ${formatMinutes(minutes, lang)} action and complete it within 24 hours.`,
        }),
        actionItems: [
          inLang(lang, {
            zh: "D0（15分钟）：写下 1 句启发和使用场景",
            ja: "D0（15分）：着想を1文で書き、使う場面を決める",
            en: "D0 (15 min): write one insight sentence and its use case",
          }),
          inLang(lang, {
            zh: `D1（${formatMinutes(minutes, lang)}）：执行 1 个最小动作`,
            ja: `D1（${formatMinutes(minutes, lang)}）：最小アクションを1つ実行する`,
            en: `D1 (${formatMinutes(minutes, lang)}): execute one minimum action`,
          }),
          inLang(lang, {
            zh: `D3（15分钟）：判断是否继续推进 ${goalLabel}`,
            ja: `D3（15分）：${goalLabel} に向けて続けるか判断する`,
            en: `D3 (15 min): decide whether to continue toward ${goalLabel}`,
          }),
        ],
      };
    case "Explore":
      return {
        action: inLang(lang, {
          zh: `今天只做 1 次 ${formatMinutes(minutes, lang)}验证，并给出继续或暂缓结论。`,
          ja: `今日は ${formatMinutes(minutes, lang)}の検証を1回だけ行い、続行か保留かを決める。`,
          en: `Do one ${formatMinutes(minutes, lang)} validation today and decide whether to continue or pause.`,
        }),
        actionItems: [
          inLang(lang, {
            zh: `D0（${formatMinutes(minutes, lang)}）：记录 3 条发现`,
            ja: `D0（${formatMinutes(minutes, lang)}）：発見を3つ記録する`,
            en: `D0 (${formatMinutes(minutes, lang)}): record three findings`,
          }),
          inLang(lang, {
            zh: "D1（20分钟）：写下继续或暂缓结论",
            ja: "D1（20分）：続行か保留かの結論を書く",
            en: "D1 (20 min): write a continue-or-pause decision",
          }),
          inLang(lang, {
            zh: "D3（10分钟）：继续则建任务，否则归档",
            ja: "D3（10分）：続けるならタスク化、やめるならアーカイブ",
            en: "D3 (10 min): create a task if continuing, otherwise archive it",
          }),
        ],
      };
    case "Library":
      return {
        action: inLang(lang, {
          zh: "先入库，本周回看时提炼 1 条可复用要点。",
          ja: "まず保存し、今週の見直し時に再利用できる要点を1つ抽出する。",
          en: "Save it first, then extract one reusable takeaway during this week's review.",
        }),
        actionItems: [
          inLang(lang, {
            zh: `D0（10分钟）：打标签并入库 ${focus}`,
            ja: `D0（10分）：タグを付けて ${focus} として保存する`,
            en: `D0 (10 min): tag and save it under ${focus}`,
          }),
          inLang(lang, {
            zh: "D1（20分钟）：提炼 1 条可复用要点",
            ja: "D1（20分）：再利用できる要点を1つ抽出する",
            en: "D1 (20 min): extract one reusable takeaway",
          }),
          inLang(lang, {
            zh: "D3（10分钟）：无复用价值则清理",
            ja: "D3（10分）：再利用価値がなければ整理する",
            en: "D3 (10 min): remove it if it has no reuse value",
          }),
        ],
      };
    case "Snack":
      return {
        action: inLang(lang, {
          zh: "限时看完，最多保留 1 条要点，不追加任务。",
          ja: "時間を区切って見て、要点は1つだけ残し、追加タスクは作らない。",
          en: "Consume it within a time limit, keep at most one takeaway, and add no follow-up task.",
        }),
        actionItems: [
          inLang(lang, {
            zh: "D0（10分钟）：设定浏览上限",
            ja: "D0（10分）：視聴時間の上限を決める",
            en: "D0 (10 min): set a viewing limit",
          }),
          inLang(lang, {
            zh: "D1（10分钟）：只保留 1 条要点",
            ja: "D1（10分）：要点は1つだけ残す",
            en: "D1 (10 min): keep only one takeaway",
          }),
          inLang(lang, {
            zh: "D3（5分钟）：无增量则清理",
            ja: "D3（5分）：増分がなければ整理する",
            en: "D3 (5 min): remove it if there is no value gain",
          }),
        ],
      };
    default:
      return {
        action: inLang(lang, {
          zh: "先补全标题、主题、来源，再决定是否继续。",
          ja: "まずタイトル・テーマ・出所を補い、その後に続行可否を決める。",
          en: "Fill in the title, topic, and source first, then decide whether to continue.",
        }),
        actionItems: [
          inLang(lang, {
            zh: "D0（10分钟）：补全标题、主题、来源",
            ja: "D0（10分）：タイトル・テーマ・出所を補う",
            en: "D0 (10 min): fill in the title, topic, and source",
          }),
          inLang(lang, {
            zh: "D1（15分钟）：判断是否匹配当前目标",
            ja: "D1（15分）：現在の目標に合うか判断する",
            en: "D1 (15 min): decide whether it matches the current goal",
          }),
          inLang(lang, {
            zh: "D3（10分钟）：匹配则升级，不匹配则待定",
            ja: "D3（10分）：合えば昇格、合わなければ保留",
            en: "D3 (10 min): upgrade if it matches, otherwise keep pending",
          }),
        ],
      };
  }
};

const buildPreferenceActionPlan = (
  input: CalibrationInput,
  preferences: UserPreferenceProfile,
  path: PrimaryPath,
  lang: OutputLanguage
): { action: string; actionItems: string[]; goalLabel: string; focusLabel: string; minutes: number } => {
  const text = [
    input.title || "",
    input.summary || "",
    input.recommendedAction || "",
    ...(input.actionItems || []),
    ...(input.topics || []),
    ...(input.skills || []),
  ].join(" ");
  const matchedSkills = dedupe([
    ...matchedKeywords(text, preferences.prioritizedSkills || [], 2),
    ...(input.skills || []).slice(0, 1),
  ]).slice(0, 2);
  const matchedTopics = dedupe([
    ...matchedKeywords(text, preferences.prioritizedTopics || [], 2),
    ...(input.topics || []).slice(0, 1),
  ]).slice(0, 2);
  const matchedGoals = matchedKeywords(text, preferences.focusGoals || [], 1);
  const avoidHit = matchedKeywords(text, preferences.avoidTopics || [], 1);
  const focusLabel = dedupe([...matchedSkills, ...matchedTopics]).slice(0, 2).join(" / ");
  const goalLabel =
    matchedGoals[0] ||
    preferences.focusGoals[0] ||
    inLang(lang, { zh: "当前重点目标", ja: "現在の重点目標", en: "the current priority goal" });
  const { sessions, minutes } = toSessionPlan(preferences.weeklyLearningHours);

  if (avoidHit.length > 0) {
    const action = inLang(lang, {
      zh: `命中回避主题（${avoidHit[0]}），先转待定，仅保留一句摘要。`,
      ja: `回避テーマ（${avoidHit[0]}）に該当するため、保留にして要約だけ残す。`,
      en: `This hits an avoided topic (${avoidHit[0]}), so keep it pending and retain only a short summary.`,
    });
    const actionItems = [
      inLang(lang, {
        zh: "标记为 Pending 并降低优先级",
        ja: "Pending にして優先度を下げる",
        en: "Mark it as Pending and lower its priority",
      }),
      inLang(lang, {
        zh: "仅保留一句摘要，避免继续投入时间",
        ja: "一文の要約だけ残し、これ以上時間を使わない",
        en: "Keep only a one-line summary and stop investing more time",
      }),
      inLang(lang, {
        zh: "7 天后复查是否仍与目标冲突",
        ja: "7日後に目標とまだ衝突するか見直す",
        en: "Review in 7 days whether it still conflicts with the goal",
      }),
    ];
    return { action, actionItems, goalLabel, focusLabel, minutes };
  }

  switch (path) {
    case "Train":
      return {
        action: inLang(lang, {
          zh: `本周围绕 ${focusLabel || "核心技能"} 练 ${formatSessions(sessions, lang)}，每次 ${formatMinutes(minutes, lang)}。`,
          ja: `今週は ${focusLabel || "コアスキル"} を ${formatSessions(sessions, lang)}、各 ${formatMinutes(minutes, lang)}練習する。`,
          en: `Practice ${focusLabel || "the core skill"} ${formatSessions(sessions, lang)} this week, ${formatMinutes(minutes, lang)} each.`,
        }),
        actionItems: [
          inLang(lang, {
            zh: `锁定 ${formatSessions(sessions, lang)}训练时段（${formatMinutes(minutes, lang)}/次）`,
            ja: `${formatSessions(sessions, lang)}の練習枠を確保する（各 ${formatMinutes(minutes, lang)}）`,
            en: `Block ${formatSessions(sessions, lang)} on the calendar (${formatMinutes(minutes, lang)} each)`,
          }),
          inLang(lang, {
            zh: "每次训练后记 1 个卡点和 1 个改法",
            ja: "各練習後に課題を1つと改善案を1つ記録する",
            en: "After each session, record one blocker and one fix",
          }),
          inLang(lang, {
            zh: `周末复盘是否推进 ${goalLabel}`,
            ja: `週末に ${goalLabel} が進んだか見直す`,
            en: `Review at the end of the week whether it moved ${goalLabel} forward`,
          }),
        ],
        goalLabel,
        focusLabel,
        minutes,
      };
    case "Study":
      return {
        action: inLang(lang, {
          zh: `今天整理 1 页学习笔记，并写 1 个本周应用动作。`,
          ja: `今日、学習ノートを1ページ整理し、今週の実行アクションを1つ書く。`,
          en: `Write a one-page study note today and define one action to apply this week.`,
        }),
        actionItems: [
          inLang(lang, {
            zh: `用 ${formatMinutes(minutes, lang)}提炼 3-5 条结论`,
            ja: `${formatMinutes(minutes, lang)}で結論を3-5個抽出する`,
            en: `Use ${formatMinutes(minutes, lang)} to extract 3-5 conclusions`,
          }),
          inLang(lang, {
            zh: `把 ${focusLabel || "重点主题"} 关联到现有知识库路径`,
            ja: `${focusLabel || "重点テーマ"} を既存の知識パスに関連付ける`,
            en: `Link ${focusLabel || "the key topic"} to an existing knowledge path`,
          }),
          inLang(lang, {
            zh: "写 1 个可执行后续任务并设截止时间",
            ja: "実行可能な次タスクを1つ書き、締切を決める",
            en: "Write one executable follow-up task and set a deadline",
          }),
        ],
        goalLabel,
        focusLabel,
        minutes,
      };
    case "Inspire":
      return {
        action: inLang(lang, {
          zh: "24 小时内把启发变成 1 个可执行动作。",
          ja: "24時間以内に、この着想を実行可能なアクション1つに変える。",
          en: "Turn the insight into one executable action within 24 hours.",
        }),
        actionItems: [
          inLang(lang, {
            zh: "写下 1 句核心启发与触发场景",
            ja: "核心となる着想を1文で書き、発動場面を決める",
            en: "Write one core insight sentence and its trigger scenario",
          }),
          inLang(lang, {
            zh: `在 24 小时内执行 1 个 ${formatMinutes(minutes, lang)}的最小动作`,
            ja: `24時間以内に ${formatMinutes(minutes, lang)}の最小アクションを1つ実行する`,
            en: `Execute one ${formatMinutes(minutes, lang)} minimum action within 24 hours`,
          }),
          inLang(lang, {
            zh: `记录结果并判断是否推进 ${goalLabel}`,
            ja: `結果を記録し、${goalLabel} に向けて続けるか判断する`,
            en: `Record the result and decide whether to continue toward ${goalLabel}`,
          }),
        ],
        goalLabel,
        focusLabel,
        minutes,
      };
    case "Library":
      return {
        action: inLang(lang, {
          zh: "先入库，并设回看提醒，避免堆积。",
          ja: "まず保存し、見直しリマインドを設定して溜め込みを防ぐ。",
          en: "Save it first and set a review reminder to avoid backlog.",
        }),
        actionItems: [
          inLang(lang, {
            zh: `标记 ${focusLabel || "主题"} 并加入 Library`,
            ja: `${focusLabel || "テーマ"} としてタグ付けし Library に入れる`,
            en: `Tag it as ${focusLabel || "a topic"} and add it to Library`,
          }),
          inLang(lang, {
            zh: `设置回看提醒：每周 ${formatSessions(sessions, lang)}`,
            ja: `見直しリマインドを設定する：週 ${formatSessions(sessions, lang)}`,
            en: `Set a review reminder: ${formatSessions(sessions, lang)} per week`,
          }),
          inLang(lang, {
            zh: "回看后只保留高价值条目，其余归档",
            ja: "見直し後は高価値のものだけ残し、他はアーカイブする",
            en: "Keep only high-value items after review and archive the rest",
          }),
        ],
        goalLabel,
        focusLabel,
        minutes,
      };
    case "Explore":
      return {
        action: inLang(lang, {
          zh: "先做 1 次轻量验证，再决定是否深挖。",
          ja: "まず軽い検証を1回行い、その後に深掘りするか決める。",
          en: "Run one light validation first, then decide whether to go deeper.",
        }),
        actionItems: [
          inLang(lang, {
            zh: `投入 1 次 ${formatMinutes(minutes, lang)}快速调研`,
            ja: `${formatMinutes(minutes, lang)}のクイック調査を1回行う`,
            en: `Spend ${formatMinutes(minutes, lang)} on one quick investigation`,
          }),
          inLang(lang, {
            zh: "记录“值得继续 / 暂缓”的判断依据",
            ja: "続行 / 保留の判断理由を記録する",
            en: `Record the reason for "continue" or "pause"`,
          }),
          inLang(lang, {
            zh: "若与目标匹配，升级到 Study 并创建正式任务",
            ja: "目標に合えば Study に上げ、正式タスクを作る",
            en: "If it matches the goal, upgrade it to Study and create a formal task",
          }),
        ],
        goalLabel,
        focusLabel,
        minutes,
      };
    case "Snack":
      return {
        action: inLang(lang, {
          zh: "限时消费，不挤占核心学习时间。",
          ja: "時間を区切って消費し、コア学習時間を圧迫しない。",
          en: "Consume it within a time limit and do not crowd out core learning time.",
        }),
        actionItems: [
          inLang(lang, {
            zh: "限制浏览时长，完成后不追加深挖任务",
            ja: "閲覧時間を制限し、終わったら追加タスクを作らない",
            en: "Limit viewing time and add no deep-dive task afterward",
          }),
          inLang(lang, {
            zh: "仅保留有复用价值的 1 条要点",
            ja: "再利用価値のある要点を1つだけ残す",
            en: "Keep only one reusable takeaway",
          }),
          inLang(lang, {
            zh: "若无价值增量，直接清理",
            ja: "価値の増分がなければ整理する",
            en: "Remove it if there is no value gain",
          }),
        ],
        goalLabel,
        focusLabel,
        minutes,
      };
    default:
      return {
        action: inLang(lang, {
          zh: "先补全关键信息，再决定投入级别。",
          ja: "まず重要情報を補い、その後に投入レベルを決める。",
          en: "Fill in the key information first, then decide the investment level.",
        }),
        actionItems: [
          inLang(lang, {
            zh: "补充标题、主题或来源上下文",
            ja: "タイトル・テーマ・出所の文脈を補う",
            en: "Add missing title, topic, or source context",
          }),
          inLang(lang, {
            zh: "判断是否匹配当前重点目标",
            ja: "現在の重点目標に合うか判断する",
            en: "Decide whether it matches the current priority goal",
          }),
          inLang(lang, {
            zh: "匹配后再分流到 Study/Train/Inspire",
            ja: "合えば Study / Train / Inspire に振り分ける",
            en: "Route it to Study, Train, or Inspire only if it matches",
          }),
        ],
        goalLabel,
        focusLabel,
        minutes,
      };
  }
};

export const calibrateByPreferences = (
  input: CalibrationInput,
  preferences: UserPreferenceProfile,
  existingBookmarks: Bookmark[]
): CalibrationOutput => {
  const lang = detectOutputLanguage(input);
  let valueScore = Number(input.valueScore || 3);
  let noveltyLevel = Number(input.noveltyLevel || 3);
  const reasons: string[] = [];
  const feedback = summarizeFeedback(existingBookmarks);

  const text = [
    input.title || "",
    input.summary || "",
    input.recommendedAction || "",
    ...(input.actionItems || []),
    ...(input.topics || []),
    ...(input.skills || []),
  ].join(" ");

  if (includesAny(text, preferences.prioritizedSkills)) {
    valueScore += 1;
    reasons.push("Matched prioritized skills.");
  }
  if (includesAny(text, preferences.prioritizedTopics)) {
    valueScore += 1;
    reasons.push("Matched prioritized topics.");
  }
  if (includesAny(text, preferences.avoidTopics)) {
    valueScore -= 2;
    reasons.push("Hit avoided topics.");
  }

  const path = normalizePath(input.primaryPath || "Pending");
  const pathWeight = preferences.pathWeights[path] ?? 3;
  if (pathWeight >= 4) {
    valueScore += 1;
    reasons.push(`Path weight boost (${path}).`);
  } else if (pathWeight <= 2) {
    valueScore -= 1;
    reasons.push(`Path weight penalty (${path}).`);
  }
  const pathFeedbackDelta = feedback.pathDelta[path] || 0;
  if (pathFeedbackDelta > 0) {
    valueScore += 1;
    reasons.push(`Positive execution feedback on path (${path}).`);
  } else if (pathFeedbackDelta < 0) {
    valueScore -= 1;
    reasons.push(`Negative execution feedback on path (${path}).`);
  }

  const currentTokens = tokenize(`${input.title || ""} ${(input.topics || []).join(" ")}`);
  let maxSimilarity = 0;
  for (const item of existingBookmarks) {
    const cmpTokens = tokenize(`${item.title} ${(item.topics || []).join(" ")}`);
    maxSimilarity = Math.max(maxSimilarity, jaccard(currentTokens, cmpTokens));
  }
  if (maxSimilarity > 0.62) {
    noveltyLevel -= 2;
    reasons.push("High similarity to existing library.");
  } else if (maxSimilarity > 0.45) {
    noveltyLevel -= 1;
    reasons.push("Moderate similarity to existing library.");
  } else if (maxSimilarity < 0.2) {
    noveltyLevel += 1;
    reasons.push("Low similarity; likely novel.");
  }

  valueScore = clampScore(valueScore);
  noveltyLevel = clampScore(noveltyLevel);

  const clusterCounts = buildClusterCounts(existingBookmarks);
  const currentSignature = buildClusterSignature({
    title: input.title,
    summary: input.summary,
    topics: input.topics,
    skills: input.skills,
    primaryPath: input.primaryPath,
  });
  const clusterSize = (clusterCounts.get(currentSignature) || 0) + 1;

  const actionTier = chooseActionTier({
    input,
    preferences,
    existingBookmarks,
    clusterSize,
    reasons,
  });

  const rawAction = (input.recommendedAction || "").trim();
  const rawItems = dedupe((input.actionItems || []).map((x) => String(x || "").trim()).filter(Boolean));
  const generatedPlan = buildPreferenceActionPlan(input, preferences, path, lang);
  const keepRawAction = rawAction.length > 6 && !isWeakAction(rawAction);

  let action = "";
  let actionItems: string[] = [];
  if (actionTier === "none") {
    action = inLang(lang, {
      zh: "先入库，暂不执行。",
      ja: "まず保存し、今は実行しない。",
      en: "Save it first and do not execute it for now.",
    });
    actionItems = [];
    reasons.push("Tier=none by ratio+budget+cluster strategy.");
  } else if (actionTier === "light") {
    action = keepRawAction
      ? rawAction
      : inLang(lang, {
          zh: "本周回看时提炼 1 条可复用要点。",
          ja: "今週の見直し時に、再利用できる要点を1つ抽出する。",
          en: "Extract one reusable takeaway during this week's review.",
        });
    actionItems = keepRawAction
      ? (rawItems.length > 0 ? [rawItems[0]] : [generatedPlan.actionItems[0]])
      : [generatedPlan.actionItems[0]];
    reasons.push("Tier=light: single-step action for scalable execution.");
  } else {
    action = keepRawAction ? rawAction : generatedPlan.action || defaultActionByPath(path);
    actionItems = keepRawAction ? (rawItems.length > 0 ? rawItems : generatedPlan.actionItems) : generatedPlan.actionItems;

    const executableScore = assessExecutability(action, actionItems);
    const shouldForceStrict = feedback.forceStrict || pathFeedbackDelta < 0;
    if (executableScore < 5 || shouldForceStrict || shouldRewriteStrictAction(action, actionItems)) {
      const strictPlan = buildStrictExecutablePlan(path, generatedPlan.goalLabel, generatedPlan.focusLabel, generatedPlan.minutes, lang);
      action = strictPlan.action;
      actionItems = strictPlan.actionItems;
      reasons.push("Stage-2 executable QA rewrote strict action plan.");
    } else if (keepRawAction) {
      reasons.push("Kept original strict recommendation because it passed executable QA.");
    } else {
      reasons.push("Used strict preference-driven action plan.");
    }
  }

  const learnedStructured = applyLearnedStructurePreferences({
    action,
    actionItems,
    learned: feedback.learned,
    actionTier,
    path,
    minutes: generatedPlan.minutes,
    lang,
  });
  action = learnedStructured.action;
  actionItems = learnedStructured.actionItems;
  if (feedback.learned.preferValidationFirst || feedback.learned.preferDeliverable || feedback.learned.preferDeadline) {
    reasons.push("Learned action structure from user-edited guides.");
  }

  action = adaptToEditedActionLength(
    action,
    actionItems,
    feedback.editedCount,
    feedback.editedAvgActionLength
  );
  if (feedback.editedCount >= 2) {
    reasons.push("Learned action length/tone from user-edited guides.");
  }

  const finalStyle = feedback.preferredStyle || preferences.preferredActionStyle;
  if (feedback.preferredStyle) {
    reasons.push(`Feedback loop adjusted action style to ${feedback.preferredStyle}.`);
  }

  return {
    recommendedAction: styleAction(action, finalStyle),
    actionItems: styleActionItems(actionItems, finalStyle),
    actionTier,
    valueScore: valueScore as 1 | 2 | 3 | 4 | 5,
    noveltyLevel: noveltyLevel as 1 | 2 | 3 | 4 | 5,
    reasons,
  };
};
