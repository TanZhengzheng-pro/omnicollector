/// <reference lib="webworker" />

import { loadBookmarksFromCsvFiles, LocalCsvLoadResult } from "../services/localCsvReader";

type WorkerRequest = {
  jobId: string;
  files: File[];
};

type WorkerResponse =
  | { jobId: string; ok: true; result: LocalCsvLoadResult }
  | { jobId: string; ok: false; error: string };

const ctx: DedicatedWorkerGlobalScope = self as DedicatedWorkerGlobalScope;

ctx.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const { jobId, files } = event.data;
  try {
    const result = await loadBookmarksFromCsvFiles(files);
    const message: WorkerResponse = { jobId, ok: true, result };
    ctx.postMessage(message);
  } catch (error) {
    const message: WorkerResponse = {
      jobId,
      ok: false,
      error: error instanceof Error ? error.message : String(error || "Local CSV worker failed."),
    };
    ctx.postMessage(message);
  }
};

export {};
