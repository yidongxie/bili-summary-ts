/** Shared HTTP client — Node 18+ fetch with full-body timeouts + retries. */

export interface HttpOptions {
  timeout?: number;
  headers?: Record<string, string>;
  /** Extra attempts on network errors / 429 / 5xx (default 2 extra). */
  retries?: number;
}

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function retryDelayMs(attempt: number, retryAfter?: string | null): number {
  const header = Number(retryAfter);
  if (Number.isFinite(header) && header > 0) return Math.min(header * 1000, 15000);
  const base = Math.min(500 * 2 ** attempt, 8000);
  return base + Math.floor(Math.random() * 250);
}

interface TextResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers: Headers;
  text: string;
}

/**
 * fetch + fully consume the body under one abort timer, so a stalled body
 * read cannot hang forever (a headers-only timeout misses that case).
 */
async function fetchText(url: string, init: RequestInit, timeoutMs: number): Promise<TextResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...init, signal: controller.signal });
    const text = await resp.text();
    return { ok: resp.ok, status: resp.status, statusText: resp.statusText, headers: resp.headers, text };
  } finally {
    clearTimeout(timer);
  }
}

async function requestJson<T>(
  method: "GET" | "POST",
  url: string,
  body: unknown,
  opts: HttpOptions,
  defaultTimeout: number,
): Promise<T> {
  const timeoutMs = opts.timeout || defaultTimeout;
  const attempts = Math.max(1, (opts.retries ?? 2) + 1);
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const headers = method === "POST"
        ? { "Content-Type": "application/json", ...(opts.headers || {}) }
        : (opts.headers || {});
      const r = await fetchText(url, {
        method,
        headers,
        ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
        redirect: "follow",
      }, timeoutMs);
      if (!r.ok) {
        if (RETRYABLE_STATUS.has(r.status) && attempt < attempts - 1) {
          await sleep(retryDelayMs(attempt, r.headers.get("retry-after")));
          continue;
        }
        throw new Error(`HTTP ${r.status}: ${r.text.slice(0, 200)}`);
      }
      if (!r.text) return {} as T;
      return JSON.parse(r.text) as T;
    } catch (err: any) {
      lastError = err;
      // HTTP 4xx/5xx errors were already shaped above — retry only transport
      // failures and explicitly retryable statuses (the latter `continue`ed).
      if (String(err?.message || err).startsWith("HTTP ") || attempt >= attempts - 1) throw err;
      await sleep(retryDelayMs(attempt));
    }
  }
  throw lastError;
}

export function getJson<T>(url: string, opts: HttpOptions = {}): Promise<T> {
  return requestJson<T>("GET", url, undefined, opts, 30000);
}

export function postJson<T>(url: string, body: unknown, opts: HttpOptions = {}): Promise<T> {
  return requestJson<T>("POST", url, body, opts, 120000);
}
