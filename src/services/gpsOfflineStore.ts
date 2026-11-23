/**
 * Хранилище неотправленных GPS-точек (Offline-first трекинг).
 * Сохраняет геопозиции в IndexedDB с автоматическим фоллбэком на localStorage
 * при отсутствии IndexedDB или приватном режиме.
 */

export interface GpsTrackPoint {
  obj: string;
  lat: number;
  lon: number;
  t: string;
  acc?: number;
  spd?: number;
}

const DB_NAME = 'lineops_gps_store';
const DB_VERSION = 1;
const STORE_NAME = 'pending_points';
const LOCAL_STORAGE_KEY = 'lineops.pending_gps_points';
const MAX_STORED_POINTS = 1000;

function openDB(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { autoIncrement: true });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function saveToLocalStorage(pts: GpsTrackPoint[]): void {
  try {
    const existing = loadFromLocalStorage();
    const merged = [...existing, ...pts].slice(-MAX_STORED_POINTS);
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(merged));
  } catch {}
}

function loadFromLocalStorage(): GpsTrackPoint[] {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function clearLocalStorage(count?: number): void {
  try {
    if (count === undefined) {
      localStorage.removeItem(LOCAL_STORAGE_KEY);
    } else {
      const existing = loadFromLocalStorage();
      const remain = existing.slice(count);
      if (remain.length === 0) {
        localStorage.removeItem(LOCAL_STORAGE_KEY);
      } else {
        localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(remain));
      }
    }
  } catch {}
}

/** Сохранить пакет точек в офлайн-буфер (IndexedDB -> localStorage) */
export async function saveOfflineGpsBatch(pts: GpsTrackPoint[]): Promise<void> {
  if (!pts || pts.length === 0) return;
  const db = await openDB();
  if (!db) {
    saveToLocalStorage(pts);
    return;
  }

  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const p of pts) {
        store.add(p);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => {
        saveToLocalStorage(pts);
        resolve();
      };
    } catch {
      saveToLocalStorage(pts);
      resolve();
    }
  });
}

/** Сохранить одну точку в офлайн-буфер */
export async function saveOfflineGpsPoint(pt: GpsTrackPoint): Promise<void> {
  return saveOfflineGpsBatch([pt]);
}

/** Получить все накопленные офлайн-точки */
export async function getOfflineGpsPoints(): Promise<GpsTrackPoint[]> {
  const db = await openDB();
  if (!db) {
    return loadFromLocalStorage();
  }

  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const idbPoints = (req.result || []) as GpsTrackPoint[];
        const lsPoints = loadFromLocalStorage();
        resolve([...lsPoints, ...idbPoints]);
      };
      req.onerror = () => resolve(loadFromLocalStorage());
    } catch {
      resolve(loadFromLocalStorage());
    }
  });
}

/** Очистить отправленные офлайн-точки (первые count или все) */
export async function clearOfflineGpsPoints(count?: number): Promise<void> {
  clearLocalStorage(count);
  const db = await openDB();
  if (!db) return;

  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      if (count === undefined) {
        const req = store.clear();
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
      } else {
        let removed = 0;
        const cursorReq = store.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor && removed < count) {
            cursor.delete();
            removed++;
            cursor.continue();
          } else {
            resolve();
          }
        };
        cursorReq.onerror = () => resolve();
      }
    } catch {
      resolve();
    }
  });
}

/** Количество точек в офлайн-буфере */
export async function getOfflineGpsCount(): Promise<number> {
  const lsCount = loadFromLocalStorage().length;
  const db = await openDB();
  if (!db) return lsCount;

  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.count();
      req.onsuccess = () => resolve(lsCount + (req.result || 0));
      req.onerror = () => resolve(lsCount);
    } catch {
      resolve(lsCount);
    }
  });
}
