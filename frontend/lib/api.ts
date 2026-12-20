// Thin client for the FastAPI backend. Only NEXT_PUBLIC_* values reach the browser;
// no secrets live in the frontend (the Vision Lab token is typed in by the developer).

export const BACKEND_URL = (process.env.NEXT_PUBLIC_BACKEND_URL || "http://localhost:8000").replace(/\/$/, "");
export const WS_URL = BACKEND_URL.replace(/^http/, "ws");

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function absolute(path: string): string {
  return path.startsWith("http") ? path : `${BACKEND_URL}${path}`;
}

async function parse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      detail = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail ?? body);
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(res.status, detail || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export async function api<T>(path: string, init?: RequestInit & { adminToken?: string }): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.adminToken) headers.set("X-Admin-Token", init.adminToken);
  let res: Response;
  try {
    res = await fetch(absolute(path), { ...init, headers });
  } catch {
    throw new ApiError(0, `Cannot reach the backend at ${BACKEND_URL}. Is it running?`);
  }
  return parse<T>(res);
}

/** Upload with progress (fetch has no upload progress events). */
export function uploadWithProgress<T>(
  path: string,
  form: FormData,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", absolute(path));
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let body: { detail?: unknown } = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body as T);
      else reject(new ApiError(xhr.status, typeof body.detail === "string" ? body.detail : `HTTP ${xhr.status}`));
    };
    xhr.onerror = () => reject(new ApiError(0, `Cannot reach the backend at ${BACKEND_URL}.`));
    xhr.onabort = () => reject(new ApiError(-1, "Upload cancelled"));
    signal?.addEventListener("abort", () => xhr.abort());
    xhr.send(form);
  });
}

/** Fetch a protected file (Vision Lab) and return an object URL. */
export async function blobUrl(path: string, adminToken?: string): Promise<string> {
  const headers = new Headers();
  if (adminToken) headers.set("X-Admin-Token", adminToken);
  const res = await fetch(absolute(path), { headers });
  if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
  return URL.createObjectURL(await res.blob());
}

export async function downloadProtected(path: string, filename: string, adminToken?: string) {
  const url = await blobUrl(path, adminToken);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ---- live-stream framing: [uint32 BE header length][JSON header][payload] ----
const enc = new TextEncoder();
const dec = new TextDecoder();

export function packFrame(header: object, payload: ArrayBuffer): ArrayBuffer {
  const hb = enc.encode(JSON.stringify(header));
  const out = new Uint8Array(4 + hb.length + payload.byteLength);
  new DataView(out.buffer).setUint32(0, hb.length);
  out.set(hb, 4);
  out.set(new Uint8Array(payload), 4 + hb.length);
  return out.buffer;
}

export function unpackFrame<H>(buf: ArrayBuffer): { header: H; payload: Uint8Array } {
  const n = new DataView(buf).getUint32(0);
  const header = JSON.parse(dec.decode(new Uint8Array(buf, 4, n))) as H;
  return { header, payload: new Uint8Array(buf, 4 + n) };
}
