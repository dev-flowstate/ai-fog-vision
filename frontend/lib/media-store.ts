"use client";

// Camera captures and recordings stay in this browser (IndexedDB) until the user deletes
// them or sends them for analysis. Nothing is uploaded without an explicit action.

export interface Capture {
  id: string;
  createdAt: number;
  original: Blob;
  enhanced: Blob | null;
  width: number;
  height: number;
}

export interface Recording {
  id: string;
  createdAt: number;
  blob: Blob;
  mimeType: string;
  durationS: number;
  source: "camera" | "enhanced";
}

const DB = "fogvision";
const VERSION = 1;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("captures")) db.createObjectStore("captures", { keyPath: "id" });
      if (!db.objectStoreNames.contains("recordings")) db.createObjectStore("recordings", { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    t.oncomplete = () => db.close();
  });
}

export const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export const saveCapture = (c: Capture) => tx("captures", "readwrite", (s) => s.put(c));
export const listCaptures = async () =>
  (await tx<Capture[]>("captures", "readonly", (s) => s.getAll())).sort((a, b) => b.createdAt - a.createdAt);
export const deleteCapture = (id: string) => tx("captures", "readwrite", (s) => s.delete(id));

export const saveRecording = (r: Recording) => tx("recordings", "readwrite", (s) => s.put(r));
export const getRecording = (id: string) => tx<Recording | undefined>("recordings", "readonly", (s) => s.get(id));
export const deleteRecording = (id: string) => tx("recordings", "readwrite", (s) => s.delete(id));
