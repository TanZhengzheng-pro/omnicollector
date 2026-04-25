import React, { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { LocalCsvLoadResult } from "../services/localCsvReader";
import { loadBookmarksFromCsvWithWorker } from "../services/localCsvWorkerClient";
import { buildSnapshotFile, loadLatestSnapshot, LocalSnapshotRecord } from "../services/localSnapshotStore";
import { Bookmark } from "../types";

export type LocalReadSummary = {
  sourceLabel: string;
  fileCount: number;
  rowCount: number;
  errors: string[];
  loadedAt: number;
};

interface LocalReadPanelProps {
  onLoaded: (bookmarks: Bookmark[], summary: LocalReadSummary) => void;
  onClear: () => void;
  summary: LocalReadSummary | null;
  loading: boolean;
  error: string | null;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
}

const isCsvFile = (name: string) => name.toLowerCase().endsWith(".csv");
type LocalReadAction = "snapshot" | "folder" | "files" | null;

const LocalReadPanel: React.FC<LocalReadPanelProps> = ({
  onLoaded,
  onClear,
  summary,
  loading,
  error,
  setLoading,
  setError,
}) => {
  const { t } = useI18n();
  const fileInputId = useId();
  const folderInputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const [folderName, setFolderName] = useState<string>("");
  const [latestSnapshot, setLatestSnapshot] = useState<LocalSnapshotRecord | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [activeAction, setActiveAction] = useState<LocalReadAction>(null);

  useEffect(() => {
    if (!folderInputRef.current) return;
    folderInputRef.current.setAttribute("webkitdirectory", "");
    folderInputRef.current.setAttribute("directory", "");
  }, []);

  useEffect(() => {
    loadLatestSnapshot()
      .then(setLatestSnapshot)
      .catch(() => setLatestSnapshot(null));
  }, [summary?.loadedAt]);

  const handleLoadResult = (result: LocalCsvLoadResult, label: string) => {
    setNotice(null);
    onLoaded(result.bookmarks, {
      sourceLabel: label,
      fileCount: result.fileCount,
      rowCount: result.rowCount,
      errors: result.errors,
      loadedAt: Date.now(),
    });
  };

  const handleFilesPicked = async (files: FileList | null, source: Exclude<LocalReadAction, "snapshot" | null>) => {
    if (!files || files.length === 0) return;
    setNotice(null);
    setError(null);
    setActiveAction(source);
    setLoading(true);
    try {
      const fileArray = Array.from(files).filter((file) => isCsvFile(file.name));
      if (fileArray.length === 0) {
        setError(t("localReadNoCsvSelected"));
        return;
      }
      const result = await loadBookmarksFromCsvWithWorker(fileArray);
      handleLoadResult(result, "Selected Files");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || "Unknown error");
      setError(msg);
    } finally {
      setLoading(false);
      setActiveAction(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      if (folderInputRef.current) folderInputRef.current.value = "";
    }
  };

  const openLatestSnapshot = async () => {
    setNotice(null);
    setError(null);
    setActiveAction("snapshot");
    setLoading(true);
    try {
      const snapshot = await loadLatestSnapshot();
      if (!snapshot) {
        setNotice(t("localReadNoSnapshot"));
        return;
      }
      setLatestSnapshot(snapshot);
      if (Array.isArray(snapshot.bookmarks) && snapshot.bookmarks.length > 0) {
        handleLoadResult(
          {
            bookmarks: snapshot.bookmarks,
            fileCount: 1,
            rowCount: snapshot.bookmarks.length,
            errors: [],
          },
          `${t("localReadLatestSnapshot")}: ${snapshot.fileName}`
        );
        return;
      }
      const file = buildSnapshotFile(snapshot);
      const result = await loadBookmarksFromCsvWithWorker([file]);
      handleLoadResult(result, `${t("localReadLatestSnapshot")}: ${snapshot.fileName}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || "Unknown error");
      setError(msg);
    } finally {
      setLoading(false);
      setActiveAction(null);
    }
  };

  return (
    <div className="rounded-2xl border border-[#17171B]/12 bg-[#F5F1E6]/78 p-4 md:p-5 shadow-[0_10px_24px_rgba(23,23,27,0.08)]">
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div>
          <h2 className="text-lg font-bold text-[#17171B]">{t("localRead")}</h2>
          <p className="text-xs text-[#17171B]">{t("localReadDesc")}</p>
          {folderName && (
            <p className="mt-1 text-[11px] text-[#17171B]/70">{t("localReadSource")}: {folderName}</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={openLatestSnapshot}
            disabled={loading || !latestSnapshot}
            className={`px-3 py-2 rounded-lg text-xs font-semibold border border-[#C9C1AE] ${
              loading || !latestSnapshot ? "bg-slate-100 text-slate-400" : "bg-white text-[#17171B] hover:bg-[#E7D26F]"
            }`}
          >
            {loading && activeAction === "snapshot" ? t("localReadLoading") : t("localReadOpenLatestSnapshot")}
          </button>
          <label
            htmlFor={folderInputId}
            className={`px-3 py-2 rounded-lg text-xs font-semibold border border-[#C9C1AE] ${
              loading ? "bg-slate-100 text-slate-400 pointer-events-none" : "bg-white text-[#17171B] hover:bg-[#E7D26F] cursor-pointer"
            }`}
          >
            {loading && activeAction === "folder" ? t("localReadLoading") : t("localReadPickFolder")}
          </label>
          <label
            htmlFor={fileInputId}
            className={`px-3 py-2 rounded-lg text-xs font-semibold border border-[#C9C1AE] ${
              loading ? "bg-slate-100 text-slate-400 pointer-events-none" : "bg-white text-[#17171B] hover:bg-[#E7D26F] cursor-pointer"
            }`}
          >
            {loading && activeAction === "files" ? t("localReadLoading") : t("localReadPickFiles")}
          </label>
          <button
            type="button"
            onClick={() => {
              onClear();
              setFolderName("");
              setNotice(t("localReadCleared"));
              setError(null);
            }}
            disabled={loading}
            className="px-3 py-2 rounded-lg text-xs font-semibold border border-[#C9C1AE] bg-white text-[#17171B] hover:bg-[#E7D26F]"
          >
            {t("localReadClear")}
          </button>
        </div>
      </div>

      <input
        id={fileInputId}
        ref={fileInputRef}
        type="file"
        className="sr-only"
        multiple
        accept=".csv"
        onChange={(e) => handleFilesPicked(e.target.files, "files")}
      />
      <input
        id={folderInputId}
        ref={folderInputRef}
        type="file"
        className="sr-only"
        multiple
        accept=".csv"
        webkitdirectory=""
        directory=""
        onChange={(e) => {
          const files = e.target.files;
          if (files && files.length > 0) {
            const firstName = files[0]?.webkitRelativePath?.split("/")[0] || "";
            if (firstName) setFolderName(firstName);
          }
          handleFilesPicked(files, "folder");
        }}
      />

      {error && (
        <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {error}
        </div>
      )}

      {notice && (
        <div className="mt-3 rounded-lg border border-[#C9C1AE] bg-white px-3 py-2 text-xs text-[#17171B]">
          {notice}
        </div>
      )}

      {summary ? (
        <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
          <div className="rounded-lg border border-[#C9C1AE] bg-white px-3 py-2 text-xs text-[#17171B]">
            <div className="text-[10px] uppercase text-[#17171B]/60">{t("localReadLoaded")}</div>
            <div className="font-semibold">
              {summary.rowCount} {t("localReadRows")}
            </div>
          </div>
          <div className="rounded-lg border border-[#C9C1AE] bg-white px-3 py-2 text-xs text-[#17171B]">
            <div className="text-[10px] uppercase text-[#17171B]/60">{t("localReadSource")}</div>
            <div className="font-semibold">{summary.sourceLabel}</div>
          </div>
          <div className="rounded-lg border border-[#C9C1AE] bg-white px-3 py-2 text-xs text-[#17171B]">
            <div className="text-[10px] uppercase text-[#17171B]/60">{t("localReadFiles")}</div>
            <div className="font-semibold">{summary.fileCount}</div>
          </div>
          <div className="rounded-lg border border-[#C9C1AE] bg-white px-3 py-2 text-xs text-[#17171B]">
            <div className="text-[10px] uppercase text-[#17171B]/60">{t("localReadErrors")}</div>
            <div className="font-semibold">{summary.errors.length}</div>
          </div>
        </div>
      ) : (
        <p className="mt-3 text-xs text-[#17171B]/70">{t("localReadEmpty")}</p>
      )}

      {latestSnapshot && (
        <div className="mt-3 rounded-lg border border-[#C9C1AE] bg-white px-3 py-2 text-xs text-[#17171B]">
          <div className="font-semibold">{t("localReadLatestSnapshot")}</div>
          <div className="mt-1 text-[11px] text-[#17171B]/70">
            {latestSnapshot.fileName} · {latestSnapshot.rowCount} {t("localReadRows")}
          </div>
        </div>
      )}

      <p className="mt-3 text-[10px] text-[#17171B]/60">{t("localReadTips")}</p>
    </div>
  );
};

export default LocalReadPanel;
