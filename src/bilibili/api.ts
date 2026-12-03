/** Bilibili API – video info, page list, paragraph grouping */

import http from 'http';
import https from 'https';
import { URL } from 'url';
import { BILI_BANNED_HINT, getBiliCookieHeader, isBiliBanned, refreshBiliFingerprint } from './cookies';

// ── Types ───────────────────────────────────────────────────────────

export interface VideoInfo {
  bvid: string;
  aid: number;
  title: string;
  author: string;
  duration: number;
  cid: number;
  pic: string;
  desc: string;
}

export interface SubtitleSegment {
  from: number;
  to: number;
  content: string;
}

// ── Constants ───────────────────────────────────────────────────────

/**
 * 检测是否为 B站链接
 */
export function isBilibiliUrl(url: string): boolean {
  return /bilibili\.com|b23\.tv/i.test(url);
}

const BILI_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Referer: 'https://www.bilibili.com',
  Origin: 'https://www.bilibili.com',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

async function biliHeaders(sessdata?: string): Promise<Record<string, string>> {
  const cookie = await getBiliCookieHeader(sessdata);
  return cookie ? { ...BILI_HEADERS, Cookie: cookie } : BILI_HEADERS;
}

// ── HTTP helper (zero-dependency) ──────────────────────────────────

function requestJson<T>(url: string, headers?: Record<string, string>, timeout = 15000): Promise<T> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.get(url, { headers, timeout }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf-8');
        const contentType = String(res.headers['content-type'] || '');
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          // B站风控/验证页会以 HTML 响应；把原始解析错误换成可操作提示。
          if (/html/i.test(contentType) || /^\s*<!doctype/i.test(body)) {
            console.error(`[bilibili] non-JSON response status=${res.statusCode} type=${contentType} body=${body.slice(0, 120).replace(/\s+/g, ' ')}`);
            reject(new Error(res.statusCode === 412
              ? 'B站接口触发风控（HTTP 412）。请在设置页配置 B 站 Cookies 后重试，或稍后再试。'
              : `B站接口返回了 HTML 而非 JSON（HTTP ${res.statusCode}）。请稍后重试，或在设置页配置 B 站 Cookies。`));
            return;
          }
          reject(new Error(`JSON parse error: ${e}`));
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Request timeout')); });
  });
}

// ── URL parsing ─────────────────────────────────────────────────────

export async function extractVideoId(url: string): Promise<string> {
  if (url.includes('b23.tv')) {
    // follow redirect
    const info = await new Promise<string>((resolve, reject) => {
      const mod = url.startsWith('https') ? https : http;
      const req = mod.get(url, { headers: BILI_HEADERS, timeout: 10000 }, (res) => {
        res.resume(); // drain the body, we only need the Location header
        if (res.headers.location) {
          resolve(res.headers.location);
        } else {
          reject(new Error('b23.tv redirect failed'));
        }
      });
      req.on('timeout', () => { req.destroy(); reject(new Error('b23.tv redirect timeout')); });
      req.on('error', reject);
    });
    url = info;
  }
  const bvMatch = url.match(/BV[a-zA-Z0-9]{10,}/);
  if (bvMatch) return bvMatch[0];
  const avMatch = url.match(/av(\d+)/i);
  if (avMatch) return `av${avMatch[1]}`;
  throw new Error(`无法识别视频链接: ${url}`);
}

// ── Video info ──────────────────────────────────────────────────────

interface BiliViewResponse {
  code: number;
  message: string;
  data: {
    bvid: string;
    aid: number;
    title: string;
    owner: { name: string };
    duration: number;
    cid: number;
    pic: string;
    desc: string;
  };
}

export async function fetchVideoInfo(videoId: string, sessdata?: string): Promise<VideoInfo> {
  const params = videoId.startsWith('BV') ? `bvid=${videoId}` : `aid=${videoId.slice(2)}`;
  const url = `https://api.bilibili.com/x/web-interface/view?${params}`;
  let res = await requestJson<BiliViewResponse>(url, await biliHeaders(sessdata));
  if (isBiliBanned(res.code, res.message)) {
    // A stale/absent buvid fingerprint is the usual trigger; refresh and retry once.
    await refreshBiliFingerprint();
    res = await requestJson<BiliViewResponse>(url, await biliHeaders(sessdata));
  }
  if (res.code !== 0) {
    throw new Error(isBiliBanned(res.code, res.message) ? BILI_BANNED_HINT : `Bilibili API 错误: ${res.message}`);
  }
  const d = res.data;
  return {
    bvid: d.bvid,
    aid: d.aid,
    title: d.title,
    author: d.owner.name,
    duration: d.duration,
    cid: d.cid,
    pic: d.pic,
    desc: d.desc,
  };
}

// ── Page list (get correct CID) ─────────────────────────────────────

interface PageListResponse {
  code: number;
  message: string;
  data: { cid: number; page: number; part: string; duration: number }[];
}

export async function fetchPageList(bvid: string, sessdata?: string): Promise<{ cid: number; page: number; part: string; duration: number }[]> {
  const url = `https://api.bilibili.com/x/player/pagelist?bvid=${bvid}`;
  try {
    let res = await requestJson<PageListResponse>(url, await biliHeaders(sessdata));
    if (isBiliBanned(res.code, res.message)) {
      await refreshBiliFingerprint();
      res = await requestJson<PageListResponse>(url, await biliHeaders(sessdata));
    }
    if (res.code === 0 && Array.isArray(res.data) && res.data.length) {
      return res.data.map((p) => ({ cid: p.cid, page: p.page, part: p.part, duration: p.duration }));
    }
  } catch { /* fallback */ }
  return [];
}

export interface Paragraph {
  from: number;
  to: number;
  content: string;
}

/** Group subtitle segments into paragraphs based on time gaps (>3s gap = new paragraph). */
export function segmentsToParagraphs(segments: SubtitleSegment[], maxGap = 3): Paragraph[] {
  const active = segments.map((s) => ({ from: s.from, to: s.to, content: s.content.trim() })).filter((s) => s.content);
  if (!active.length) return [];
  const groups: { from: number; to: number; texts: string[] }[] = [{ from: active[0].from, to: active[0].to, texts: [active[0].content] }];
  for (let i = 1; i < active.length; i++) {
    const cur = active[i];
    const prev = active[i - 1];
    if (cur.from - prev.to >= maxGap || cur.from - prev.from >= maxGap * 3) {
      groups.push({ from: cur.from, to: cur.to, texts: [cur.content] });
    } else {
      const g = groups[groups.length - 1];
      g.to = cur.to;
      g.texts.push(cur.content);
    }
  }
  return groups.map((g) => ({ from: g.from, to: g.to, content: g.texts.join('\uff0c') }));
}
