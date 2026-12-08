const DB_NAME = 'esp32_studio_thumbs_v1';
const STORE_NAME = 'thumbnails';
const MAX_CACHED_THUMBS = 80;

interface CachedThumbRecord {
  key: string;
  dataUrl: string;
  storedAtMs: number;
}

function openThumbDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function getCachedThumbnail(key: string): Promise<string | null> {
  const db = await openThumbDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        const rec = req.result as CachedThumbRecord | undefined;
        resolve(rec?.dataUrl ?? null);
      };
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function setCachedThumbnail(key: string, dataUrl: string): Promise<void> {
  if (!dataUrl.startsWith('data:image/')) return;
  const db = await openThumbDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put({
        key,
        dataUrl,
        storedAtMs: Date.now(),
      } satisfies CachedThumbRecord);

      // Lightweight FIFO trim so client disk usage stays bounded
      const allReq = store.getAll();
      allReq.onsuccess = () => {
        const rows = (allReq.result as CachedThumbRecord[]) ?? [];
        if (rows.length > MAX_CACHED_THUMBS) {
          rows
            .sort((a, b) => a.storedAtMs - b.storedAtMs)
            .slice(0, rows.length - MAX_CACHED_THUMBS)
            .forEach((old) => store.delete(old.key));
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
