const DB_NAME = "omni-auto-import";
const STORE_NAME = "handles";
const DEFAULT_DIRECTORY_KEY = "watch-directory";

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
    request.onerror = () => reject(request.error || new Error("Failed to open auto-import store."));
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
      reject(tx.error || new Error("Auto-import transaction failed."));
    };
  });
};

export const saveAutoImportDirectoryHandle = async (
  handle: any,
  key: string = DEFAULT_DIRECTORY_KEY
): Promise<void> => {
  await withStore<void>("readwrite", (store, resolve, reject) => {
    const request = store.put(handle, key);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error("Failed to save auto-import directory."));
  });
};

export const loadAutoImportDirectoryHandle = async (key: string = DEFAULT_DIRECTORY_KEY): Promise<any | null> =>
  withStore<any | null>("readonly", (store, resolve, reject) => {
    const request = store.get(key);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error("Failed to load auto-import directory."));
  });

export const clearAutoImportDirectoryHandle = async (key: string = DEFAULT_DIRECTORY_KEY): Promise<void> => {
  await withStore<void>("readwrite", (store, resolve, reject) => {
    const request = store.delete(key);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error("Failed to clear auto-import directory."));
  });
};
