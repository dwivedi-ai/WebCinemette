// Everything the player remembers lives in this browser's IndexedDB: where you stopped, which subtitles
// you chose, your folders. Nothing leaves the machine.

// The project's first name. Kept so libraries saved before the rename (folders, positions, posters) carry over.
const DB_NAME = 'webfp';
const DB_VERSION = 1;

export interface SidecarRef {
  name: string;
  handle: FileSystemFileHandle;
}

export interface MovieRecord {
  /** `${file name}:${size}`: survives the file being moved between folders. */
  key: string;
  name: string;
  size: number;
  title: string;
  year?: string;
  handle?: FileSystemFileHandle;
  folderId?: string;
  sidecars: SidecarRef[];
  /** Hidden from the library after a rescan no longer finds it. */
  gone?: boolean;
  duration?: number;
  details?: { resolution: string; channels: string; subtitles: number };
  position?: number;
  watchedAt?: number;
  finished?: boolean;
  poster?: Blob;
  /** Chrome couldn't make a poster from this file; don't try again on every visit. */
  noPoster?: boolean;
  /** The frame where you stopped, for "Continue watching". */
  stillAt?: Blob;
  subtitle?: { id: string; delay: number };
  addedAt: number;
}

export interface FolderRecord {
  id: string;
  name: string;
  handle: FileSystemDirectoryHandle;
  addedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('movies')) d.createObjectStore('movies', { keyPath: 'key' });
      if (!d.objectStoreNames.contains('folders')) d.createObjectStore('folders', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('settings')) d.createObjectStore('settings');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

type StoreName = 'movies' | 'folders' | 'settings';

async function run<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export const movies = {
  get: (key: string) => run<MovieRecord | undefined>('movies', 'readonly', (s) => s.get(key)),
  all: () => run<MovieRecord[]>('movies', 'readonly', (s) => s.getAll()),
  put: (m: MovieRecord) => run('movies', 'readwrite', (s) => s.put(m)),
  delete: (key: string) => run('movies', 'readwrite', (s) => s.delete(key)),
  /**
   * Many read-modify-writes in one transaction: a folder of hundreds of films is one commit, not hundreds,
   * and a patch can't overwrite something written meanwhile (a poster made in the background).
   */
  async mergeMany(list: { key: string; patch: Partial<MovieRecord>; create?: MovieRecord }[]): Promise<void> {
    if (!list.length) return;
    const d = await db();
    await new Promise<void>((resolve, reject) => {
      const tx = d.transaction('movies', 'readwrite');
      const s = tx.objectStore('movies');
      for (const { key, patch, create } of list) {
        const req = s.get(key);
        req.onsuccess = () => {
          const m = req.result as MovieRecord | undefined;
          if (m) s.put({ ...m, ...patch });
          else if (create) s.put(create);
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  },
  /** Read-modify-write of one record; returns the result (or undefined if it doesn't exist). */
  async update(key: string, patch: Partial<MovieRecord>): Promise<MovieRecord | undefined> {
    const m = await movies.get(key);
    if (!m) return undefined;
    const next = { ...m, ...patch };
    await movies.put(next);
    return next;
  },
};

export const folders = {
  all: () => run<FolderRecord[]>('folders', 'readonly', (s) => s.getAll()),
  put: (f: FolderRecord) => run('folders', 'readwrite', (s) => s.put(f)),
  delete: (id: string) => run('folders', 'readwrite', (s) => s.delete(id)),
};

export interface Settings {
  volume: number;
  muted: boolean;
  subtitleSize: 'S' | 'M' | 'L' | 'XL';
  subtitleBackground: 'shadow' | 'box';
  /** Language last chosen for subtitles; new movies start with a track in it. "" means off. */
  subtitleLanguage: string;
  nightMode: boolean;
  timeDisplay: 'elapsed' | 'remaining';
}

export const DEFAULT_SETTINGS: Settings = {
  volume: 1,
  muted: false,
  subtitleSize: 'M',
  subtitleBackground: 'shadow',
  subtitleLanguage: '',
  nightMode: false,
  timeDisplay: 'elapsed',
};

export async function loadSettings(): Promise<Settings> {
  const stored = await run<Partial<Settings> | undefined>('settings', 'readonly', (s) => s.get('settings')).catch(() => undefined);
  return { ...DEFAULT_SETTINGS, ...stored };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await run('settings', 'readwrite', (s) => s.put(settings, 'settings')).catch(() => {});
}
