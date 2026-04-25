import { Bookmark } from "../types";

export type LocalSnapshotRecord = {
  fileName: string;
  createdAt: number;
  rowCount: number;
  csvText: string;
  bookmarks?: Bookmark[];
};

const DB_NAME = "omni-local-snapshots";
const STORE_NAME = "snapshots";
const LATEST_SNAPSHOT_KEY = "latest-knowledge-base";

const openDb = async (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Failed to open snapshot database."));
  });

const withStore = async <T>(
  mode: IDBTransactionMode,
  handler: (store: IDBObjectStore, resolve: (value: T) => void, reject: (reason?: unknown) => void) => void
): Promise<T> => {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, mode);
    const store = tx.objectStore(STORE_NAME);
    handler(store, resolve, reject);
    tx.oncomplete = () => db.close();
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error("Snapshot transaction failed."));
    };
  });
};

export const saveLatestSnapshot = async (record: LocalSnapshotRecord): Promise<void> => {
  await withStore<void>("readwrite", (store, resolve, reject) => {
    const request = store.put(record, LATEST_SNAPSHOT_KEY);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error("Failed to save snapshot."));
  });
};

export const loadLatestSnapshot = async (): Promise<LocalSnapshotRecord | null> =>
  withStore<LocalSnapshotRecord | null>("readonly", (store, resolve, reject) => {
    const request = store.get(LATEST_SNAPSHOT_KEY);
    request.onsuccess = () => resolve((request.result as LocalSnapshotRecord | undefined) || null);
    request.onerror = () => reject(request.error || new Error("Failed to load snapshot."));
  });

export const buildSnapshotFile = (record: LocalSnapshotRecord): File =>
  new File([record.csvText], record.fileName, { type: "text/csv;charset=utf-8;" });
