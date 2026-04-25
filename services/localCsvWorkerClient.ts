import { loadBookmarksFromCsvFiles, LocalCsvLoadResult } from "./localCsvReader";

type WorkerSuccess = {
  jobId: string;
  ok: true;
  result: LocalCsvLoadResult;
};

type WorkerFailure = {
  jobId: string;
  ok: false;
  error: string;
};

type WorkerResponse = WorkerSuccess | WorkerFailure;

export const loadBookmarksFromCsvWithWorker = async (files: File[]): Promise<LocalCsvLoadResult> => {
  if (typeof Worker === "undefined") {
    return loadBookmarksFromCsvFiles(files);
  }

  const worker = new Worker(new URL("../workers/localCsv.worker.ts", import.meta.url), {
    type: "module",
  });
  const jobId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  try {
    return await new Promise<LocalCsvLoadResult>((resolve, reject) => {
      const cleanup = () => worker.terminate();

      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const message = event.data;
        if (!message || message.jobId !== jobId) return;
        cleanup();
        if (message.ok) {
          resolve(message.result);
        } else {
          reject(new Error(message.error));
        }
      };

      worker.onerror = () => {
        cleanup();
        reject(new Error("Local CSV worker crashed."));
      };

      worker.postMessage({ jobId, files });
    });
  } catch (error) {
    worker.terminate();
    return loadBookmarksFromCsvFiles(files);
  }
};
