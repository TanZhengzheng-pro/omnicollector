import React, { useEffect, useMemo, useState } from "react";
import { useI18n } from "../i18n";
import { answerKnowledgeQuestionLocal, KnowledgeQaResult } from "../services/knowledgeQaService";
import { loadRetrievalChunks, loadRetrievalJobs, loadStoredBookmarks } from "../services/bookmarkStore";
import { Bookmark, Platform } from "../types";

type RetrievalStats = {
  itemCount: number;
  chunkCount: number;
  pendingSyncCount: number;
};

const PATH_OPTIONS: Array<NonNullable<Bookmark["primaryPath"]>> = [
  "Snack",
  "Inspire",
  "Explore",
  "Train",
  "Study",
  "Library",
  "Pending",
];

const statusKey = (status: KnowledgeQaResult["status"]) => {
  if (status === "answered") return "knowledgeQaStatusAnswered";
  if (status === "no_hits") return "knowledgeQaStatusNoHits";
  return "knowledgeQaStatusModelUnavailable";
};

const KnowledgeQaPanel: React.FC = () => {
  const { t } = useI18n();
  const [question, setQuestion] = useState("");
  const [platformFilter, setPlatformFilter] = useState<"" | Platform>("");
  const [pathFilter, setPathFilter] = useState<"" | NonNullable<Bookmark["primaryPath"]>>("");
  const [asking, setAsking] = useState(false);
  const [progressLabel, setProgressLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<KnowledgeQaResult | null>(null);
  const [stats, setStats] = useState<RetrievalStats>({
    itemCount: 0,
    chunkCount: 0,
    pendingSyncCount: 0,
  });

  const loadStats = async () => {
    const [bookmarks, chunks, jobs] = await Promise.all([
      loadStoredBookmarks(),
      loadRetrievalChunks(),
      loadRetrievalJobs(),
    ]);
    setStats({
      itemCount: (bookmarks || []).length,
      chunkCount: chunks.length,
      pendingSyncCount: jobs.filter((job) => job.status === "pending" || job.status === "running").length,
    });
  };

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      try {
        const [bookmarks, chunks, jobs] = await Promise.all([
          loadStoredBookmarks(),
          loadRetrievalChunks(),
          loadRetrievalJobs(),
        ]);
        if (cancelled) return;
        setStats({
          itemCount: (bookmarks || []).length,
          chunkCount: chunks.length,
          pendingSyncCount: jobs.filter((job) => job.status === "pending" || job.status === "running").length,
        });
      } catch {
        if (!cancelled) setStats({ itemCount: 0, chunkCount: 0, pendingSyncCount: 0 });
      }
    };

    void tick();
    const timer = window.setInterval(() => {
      void tick();
    }, 2000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const filters = useMemo(
    () => ({
      ...(platformFilter ? { platform: platformFilter } : {}),
      ...(pathFilter ? { primaryPath: pathFilter } : {}),
    }),
    [platformFilter, pathFilter]
  );

  const handleAsk = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || asking) return;
    setAsking(true);
    setError(null);
    setProgressLabel("");
    try {
      const nextResult = await answerKnowledgeQuestionLocal(trimmed, undefined, {
        filters,
        onProgress: (progress) => {
          if (progress.stage === "expand") {
            setProgressLabel(t("knowledgeQaExpanding"));
            return;
          }
          if (progress.stage === "retrieval") {
            setProgressLabel(t("knowledgeQaRetrieving"));
            return;
          }
          const suffix = progress.model ? ` · ${progress.model}` : "";
          setProgressLabel(`${t("knowledgeQaThinking")}${suffix}`);
        },
      });
      setResult(nextResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err || "Unknown QA error"));
    } finally {
      setAsking(false);
      setProgressLabel("");
      loadStats().catch(() => undefined);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-[28px] border border-[#17171B]/24 bg-[#F5F1E6]/76 p-4 md:p-6 shadow-[0_10px_24px_rgba(23,23,27,0.08)]">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <h2 className="text-3xl font-black tracking-tight text-[#17171B]">{t("knowledgeQaTitle")}</h2>
            <p className="mt-2 text-sm text-[#17171B]/72">{t("knowledgeQaSub")}</p>
            <p className="mt-2 text-xs text-[#17171B]/60">{t("knowledgeQaSyncHint")}</p>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="rounded-xl border border-[#C9C1AE] bg-white/90 px-3 py-2">
              <div className="text-[10px] uppercase text-[#17171B]/55">{t("knowledgeQaIndexedItems")}</div>
              <div className="text-lg font-bold text-[#17171B]">{stats.itemCount}</div>
            </div>
            <div className="rounded-xl border border-[#C9C1AE] bg-white/90 px-3 py-2">
              <div className="text-[10px] uppercase text-[#17171B]/55">{t("knowledgeQaIndexedChunks")}</div>
              <div className="text-lg font-bold text-[#17171B]">{stats.chunkCount}</div>
            </div>
            <div className="rounded-xl border border-[#C9C1AE] bg-white/90 px-3 py-2">
              <div className="text-[10px] uppercase text-[#17171B]/55">{t("knowledgeQaPendingSync")}</div>
              <div className="text-lg font-bold text-[#17171B]">{stats.pendingSyncCount}</div>
            </div>
          </div>
        </div>
      </div>

      <div className="rounded-[28px] border border-[#17171B]/24 bg-[#F5F1E6]/76 p-4 md:p-6 shadow-[0_10px_24px_rgba(23,23,27,0.08)]">
        <form className="space-y-4" onSubmit={handleAsk}>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="space-y-1">
              <span className="text-xs font-semibold text-[#17171B]/75">{t("knowledgeQaPlatform")}</span>
              <select
                value={platformFilter}
                onChange={(e) => setPlatformFilter((e.target.value || "") as "" | Platform)}
                className="w-full rounded-xl border border-[#C9C1AE] bg-white px-3 py-2 text-sm text-[#17171B] outline-none focus:ring-2 focus:ring-[#17171B]"
              >
                <option value="">{t("knowledgeQaAllPlatforms")}</option>
                <option value="bilibili">Bilibili</option>
                <option value="youtube">YouTube</option>
                <option value="xiaohongshu">Xiaohongshu</option>
                <option value="generic">Generic</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-xs font-semibold text-[#17171B]/75">{t("knowledgeQaPath")}</span>
              <select
                value={pathFilter}
                onChange={(e) => setPathFilter((e.target.value || "") as "" | NonNullable<Bookmark["primaryPath"]>)}
                className="w-full rounded-xl border border-[#C9C1AE] bg-white px-3 py-2 text-sm text-[#17171B] outline-none focus:ring-2 focus:ring-[#17171B]"
              >
                <option value="">{t("knowledgeQaAllPaths")}</option>
                {PATH_OPTIONS.map((path) => (
                  <option key={path} value={path}>
                    {path}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-semibold text-[#17171B]/75">{t("knowledgeQaQuestion")}</span>
            <textarea
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={t("knowledgeQaQuestionPlaceholder")}
              rows={5}
              className="w-full rounded-2xl border border-[#C9C1AE] bg-white px-4 py-3 text-sm text-[#17171B] outline-none focus:ring-2 focus:ring-[#17171B]"
            />
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={asking || !question.trim()}
              className={`rounded-xl px-4 py-2 text-sm font-semibold ${
                asking || !question.trim()
                  ? "bg-slate-200 text-slate-500"
                  : "bg-[#17171B] text-white hover:bg-[#2C2C31]"
              }`}
            >
              {asking ? t("knowledgeQaAsking") : t("knowledgeQaAsk")}
            </button>
            <button
              type="button"
              onClick={() => {
                setQuestion("");
                setResult(null);
                setError(null);
                setProgressLabel("");
              }}
              disabled={asking}
              className="rounded-xl border border-[#C9C1AE] bg-white px-4 py-2 text-sm font-semibold text-[#17171B] hover:bg-[#E7D26F]"
            >
              {t("knowledgeQaClear")}
            </button>
            {progressLabel && <span className="text-xs text-[#17171B]/65">{progressLabel}</span>}
          </div>
        </form>

        {error && (
          <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}
      </div>

      <div className="rounded-[28px] border border-[#17171B]/24 bg-[#F5F1E6]/76 p-4 md:p-6 shadow-[0_10px_24px_rgba(23,23,27,0.08)]">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-lg font-bold text-[#17171B]">{t("knowledgeQaAnswer")}</h3>
          {result && (
            <span className="rounded-full border border-[#C9C1AE] bg-white px-3 py-1 text-[11px] font-semibold text-[#17171B]/80">
              {t(statusKey(result.status))}
            </span>
          )}
        </div>

        {result ? (
          <div className="mt-4 space-y-4">
            <div className="rounded-2xl border border-[#C9C1AE] bg-white px-4 py-4 text-sm leading-7 text-[#17171B] whitespace-pre-wrap">
              {result.answer}
            </div>

            <div>
              <div className="mb-2 text-xs font-semibold text-[#17171B]/75">{t("knowledgeQaCitations")}</div>
              <div className="flex flex-wrap gap-2">
                {result.citations.length > 0 ? (
                  result.citations.map((citation) => (
                    <span
                      key={citation}
                      className="rounded-full border border-[#C9C1AE] bg-white px-3 py-1 text-[11px] font-semibold text-[#17171B]"
                    >
                      {citation}
                    </span>
                  ))
                ) : (
                  <span className="text-xs text-[#17171B]/60">{t("knowledgeQaNoSources")}</span>
                )}
              </div>
            </div>

            <div>
              <div className="mb-2 text-xs font-semibold text-[#17171B]/75">{t("knowledgeQaSources")}</div>
              <div className="space-y-3">
                {result.hits.length > 0 ? (
                  result.hits.map((item, index) => (
                    <div key={`${item.knowledgeItemId}-${index}`} className="rounded-2xl border border-[#C9C1AE] bg-white px-4 py-3">
                      <div className="flex flex-col gap-1 md:flex-row md:items-start md:justify-between">
                        <div>
                          <div className="text-sm font-bold text-[#17171B]">
                            {item.bookmark?.title || item.chunks[0]?.chunk.title}
                          </div>
                          <div className="text-[11px] text-[#17171B]/60">
                            {(item.bookmark?.publisher || item.bookmark?.creator || item.bookmark?.author || item.chunks[0]?.chunk.publisher || "").trim()}
                          </div>
                        </div>
                        {(item.bookmark?.sourceUrl || item.chunks[0]?.chunk.sourceUrl) && (
                          <a
                            href={item.bookmark?.sourceUrl || item.chunks[0]?.chunk.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-[11px] font-semibold text-[#1F4E79] hover:underline"
                          >
                            {item.bookmark?.sourceUrl || item.chunks[0]?.chunk.sourceUrl}
                          </a>
                        )}
                      </div>
                      <div className="mt-3 space-y-2">
                        {item.chunks.map((chunk, chunkIndex) => (
                          <div key={chunk.chunk.id} className="rounded-xl bg-[#F5F1E6] px-3 py-2">
                            <div className="mb-1 text-[11px] font-semibold text-[#17171B]/70">
                              Source {index + 1}.{chunkIndex + 1}
                            </div>
                            <div className="text-xs leading-6 text-[#17171B] whitespace-pre-wrap">
                              {chunk.snippet || chunk.chunk.chunkText}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="rounded-2xl border border-[#C9C1AE] bg-white px-4 py-4 text-sm text-[#17171B]/65">
                    {t("knowledgeQaNoSources")}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-4 rounded-2xl border border-[#C9C1AE] bg-white px-4 py-4 text-sm text-[#17171B]/65">
            {t("knowledgeQaEmpty")}
          </div>
        )}
      </div>
    </div>
  );
};

export default KnowledgeQaPanel;
