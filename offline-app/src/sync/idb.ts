/**
 * Minimal promise wrapper over IndexedDB. Database "vqo-sync":
 * - queue    (key opId)  queued changes (QueueItem)
 * - blobs    (key opId)  photo / video / document files waiting for upload
 * - projects (key id)    server copies of changed projects (overrides of the bundled snapshot)
 * - kv       (key k)     cursor, last sync, id map, cached leads
 */
const DB_NAME = "vqo-sync";
const VERSION = 1;
export type StoreName = "queue" | "blobs" | "projects" | "kv";

let dbp: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  dbp ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("queue")) db.createObjectStore("queue", { keyPath: "opId" });
      if (!db.objectStoreNames.contains("blobs")) db.createObjectStore("blobs");
      if (!db.objectStoreNames.contains("projects")) db.createObjectStore("projects", { keyPath: "id" });
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => { dbp = null; reject(req.error ?? new Error("IndexedDB is not available.")); };
    req.onblocked = () => reject(new Error("The app's storage is busy. Close other copies of the app and try again."));
  });
  return dbp;
}

const done = (req: IDBRequest) => new Promise<unknown>((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
const txDone = (tx: IDBTransaction) => new Promise<void>((res, rej) => {
  tx.oncomplete = () => res();
  tx.onerror = () => rej(tx.error);
  tx.onabort = () => rej(tx.error ?? new Error("Storage transaction aborted (is the phone's storage full?)."));
});

export async function get<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
  const db = await open();
  return (await done(db.transaction(store).objectStore(store).get(key))) as T | undefined;
}
export async function getAll<T>(store: StoreName): Promise<T[]> {
  const db = await open();
  return (await done(db.transaction(store).objectStore(store).getAll())) as T[];
}
/** Writes and deletes in one transaction. `puts` are [value] for keyPath stores or [value, key] for out-of-line stores. */
export async function write(store: StoreName, puts: Array<[unknown] | [unknown, IDBValidKey]>, deletes: IDBValidKey[] = []): Promise<void> {
  if (!puts.length && !deletes.length) return;
  const db = await open();
  const tx = db.transaction(store, "readwrite");
  const os = tx.objectStore(store);
  for (const p of puts) (p.length === 2 ? os.put(p[0], p[1]) : os.put(p[0]));
  for (const k of deletes) os.delete(k);
  await txDone(tx);
}
export async function clear(store: StoreName): Promise<void> {
  const db = await open();
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).clear();
  await txDone(tx);
}

export const kvGet = <T>(k: string) => get<T>("kv", k);
export const kvSet = (k: string, v: unknown) => write("kv", [[v, k]]);
export const kvDel = (k: string) => write("kv", [], [k]);
