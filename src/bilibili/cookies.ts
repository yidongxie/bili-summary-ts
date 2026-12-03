/**
 * Bilibili browser-fingerprint cookies.
 *
 * The web API returns `-412 request was banned` (or an HTML challenge) to
 * clients that look like bots — most commonly datacenter IPs without the
 * `buvid3`/`buvid4` cookies a real browser carries. Fetch them once from the
 * public SPI endpoint, cache for a few hours, and merge with the user's
 * SESSDATA so every B站 request looks like a logged-in browser session.
 */

import http from 'http';
import https from 'https';
import { URL } from 'url';

const SPI_URL = 'https://api.bilibili.com/x/frontend/finger/spi';
const FINGERPRINT_TTL_MS = 6 * 60 * 60 * 1000;

const HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Referer: 'https://www.bilibili.com',
  Origin: 'https://www.bilibili.com',
  Accept: 'application/json, text/plain, */*',
};

interface Fingerprint {
  b3: string;
  b4: string;
}

let cached: (Fingerprint & { at: number }) | null = null;
let inflight: Promise<Fingerprint | null> | null = null;

function fetchFingerprint(): Promise<Fingerprint | null> {
  return new Promise((resolve) => {
    const parsed = new URL(SPI_URL);
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.get(SPI_URL, { headers: HEADERS, timeout: 8000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
          const b3 = String(body?.data?.b_3 || '').trim();
          const b4 = String(body?.data?.b_4 || '').trim();
          resolve(b3 ? { b3, b4 } : null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

async function getFingerprint(): Promise<Fingerprint | null> {
  if (cached && Date.now() - cached.at < FINGERPRINT_TTL_MS) return cached;
  if (inflight) return inflight;
  inflight = fetchFingerprint()
    .then((fp) => {
      if (fp) cached = { ...fp, at: Date.now() };
      return fp;
    })
    .finally(() => { inflight = null; });
  return inflight;
}

/** Drop the cached fingerprint so the next call fetches a fresh one. */
export async function refreshBiliFingerprint(): Promise<void> {
  cached = null;
  inflight = null;
  await getFingerprint();
}

/** Build a Cookie header: browser fingerprint cookies + optional SESSDATA. */
export async function getBiliCookieHeader(sessdata?: string): Promise<string> {
  const parts: string[] = [];
  if (sessdata && sessdata.trim()) parts.push(`SESSDATA=${sessdata.trim()}`);
  const fp = await getFingerprint();
  if (fp) {
    parts.push(`buvid3=${fp.b3}`);
    if (fp.b4) parts.push(`buvid4=${fp.b4}`);
  }
  return parts.join('; ');
}

/** True when the API rejected the request via risk control. */
export function isBiliBanned(code: number, message?: string): boolean {
  return code === -412 || code === -352 || /banned/i.test(String(message || ''));
}

export const BILI_BANNED_HINT =
  'B站风控拦截（request was banned）。请在设置页配置 B站 Cookies 后重试，或稍后再试（风控一般几十分钟后解除）。';
