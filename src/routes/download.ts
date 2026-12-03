/** Bilibili video download route. */

import { Router, Request, Response } from "express";
import fs from "fs";
import path from "path";
import http from "http";
import https from "https";
import { URL } from "url";
import { spawn } from "child_process";
import Database from "better-sqlite3";
import { enforceRateLimit } from "../common/rateLimit";
import { assertSafePublicUrl } from "../common/urlSafety";
import { getDecryptedConfig } from "../db/configStore";
import { contentDisposition, slugify } from "./utils";
import { fetchVideoInfo, extractVideoId, fetchPageList } from "../bilibili/api";
import { BILI_BANNED_HINT, getBiliCookieHeader, isBiliBanned, refreshBiliFingerprint } from "../bilibili/cookies";
import { isXiaoyuzhouUrl, extractEpisodeId, fetchEpisodeInfo, getDirectAudioUrl } from "../xiaoyuzhou/api";
import { findYtDlpPath } from "../common/YtDlpExtractor";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

const BILI_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Referer: "https://www.bilibili.com",
};

const MAX_VIDEO_DOWNLOAD_BYTES = parseInt(process.env.MAX_VIDEO_DOWNLOAD_BYTES || String(2 * 1024 * 1024 * 1024), 10);

function resolveFfmpegPath(): string {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) return process.env.FFMPEG_PATH;
  return "ffmpeg";
}

function requireUser(req: Request, res: Response): number | null {
  const user = req.user;
  if (!user) { res.status(401).json({ success: false, error: "请先登录" }); return null; }
  return user.id;
}

function requestJson<T>(url: string, headers?: Record<string, string>, timeout = 20000): Promise<T> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const mod = parsed.protocol === "https:" ? https : http;
    const req = mod.get(url, { headers, timeout }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf-8");
        const contentType = String(res.headers["content-type"] || "");
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          // B站风控/验证页会以 HTML 响应；把原始解析错误换成可操作提示。
          if (/html/i.test(contentType) || /^\s*<!doctype/i.test(body)) {
            console.error(`[download] non-JSON response status=${res.statusCode} type=${contentType} body=${body.slice(0, 120).replace(/\s+/g, " ")}`);
            reject(new Error(res.statusCode === 412
              ? "B站接口触发风控（HTTP 412）。请在设置页配置 B 站 Cookies 后重试，或稍后再试。"
              : `B站接口返回了 HTML 而非 JSON（HTTP ${res.statusCode}）。请稍后重试，或在设置页配置 B 站 Cookies。`));
            return;
          }
          reject(new Error(`JSON parse error: ${e}`));
        }
      });
    });
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(); reject(new Error("Request timeout")); });
  });
}

interface PlayUrlResponse {
  code: number;
  message: string;
  data?: {
    durl?: Array<{ url: string; size: number }>;
    dash?: {
      video?: Array<{ baseUrl?: string; base_url?: string; bandwidth?: number; height?: number; width?: number; codecs?: string; id?: number }>;
      audio?: Array<{ baseUrl?: string; base_url?: string; bandwidth?: number }>;
    };
  };
}

async function biliMediaHeaders(sessdata: string): Promise<Record<string, string>> {
  const cookie = await getBiliCookieHeader(sessdata);
  return cookie ? { ...BILI_HEADERS, Cookie: cookie } : { ...BILI_HEADERS };
}

/** playurl + one automatic retry with a refreshed buvid fingerprint on -412. */
async function fetchPlayUrl(url: string, sessdata: string): Promise<PlayUrlResponse> {
  let res = await requestJson<PlayUrlResponse>(url, await biliMediaHeaders(sessdata));
  if (isBiliBanned(res.code, res.message)) {
    await refreshBiliFingerprint();
    res = await requestJson<PlayUrlResponse>(url, await biliMediaHeaders(sessdata));
  }
  return res;
}

type ResolvedStream =
  | { kind: "durl"; url: string; size?: number; height?: number }
  | { kind: "dash"; videoUrl: string; audioUrl: string; height?: number };

/**
 * Extract the SESSDATA value from a cookie dump that may be either
 * header style ("SESSDATA=abc; bili_jct=...") or Netscape cookies.txt
 * (domain / path / secure / expiry / name / value, tab-separated).
 */
export function extractSessdata(cookieDump: string): string {
  const raw = String(cookieDump || "");
  // Header style: SESSDATA=value;
  const header = raw.match(/SESSDATA=([^;\s]+)/);
  if (header) return header[1].trim();
  // Netscape style: look for a row whose 5th field is SESSDATA.
  for (const line of raw.split(/\r?\n/)) {
    const cols = line.split(/\t+/);
    if (cols.length >= 7 && cols[5]?.trim() === "SESSDATA") {
      const value = cols[6]?.trim();
      if (value) return value;
    }
  }
  return "";
}

/**
 * Resolve the best video stream. 1080p+ on Bilibili is only served via DASH
 * and requires a logged-in SESSDATA cookie, so we prefer DASH and fall back
 * to a combined MP4 (durl) which tops out around 720p.
 */
async function resolveStreams(bvid: string, cid: number, sessdata: string, qn = 116): Promise<ResolvedStream | null> {
  // DASH carries every quality level (1080p / 1080p60 / 4K with membership).
  const dash = await fetchPlayUrl(
    `https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&qn=${qn}&fnval=4048&fnver=0&fourk=1`,
    sessdata,
  );
  if (dash.code === 0 && dash.data?.dash?.video?.length && dash.data.dash.audio?.length) {
    // Prefer highest resolution, then highest bitrate within it.
    const video = [...dash.data.dash.video].sort(
      (a, b) => (b.height || 0) - (a.height || 0) || (b.bandwidth || 0) - (a.bandwidth || 0),
    )[0];
    const audio = [...dash.data.dash.audio].sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0))[0];
    const videoUrl = video.baseUrl || video.base_url || "";
    const audioUrl = audio.baseUrl || audio.base_url || "";
    if (videoUrl && audioUrl) return { kind: "dash", videoUrl, audioUrl, height: video.height };
  }

  // Fallback: combined MP4 (only up to ~720p).
  const durlRes = await fetchPlayUrl(
    `https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&qn=${qn}&fnval=0&fnver=0&fourk=1`,
    sessdata,
  );
  if (durlRes.code === 0 && durlRes.data?.durl?.length) {
    const first = durlRes.data.durl[0];
    return { kind: "durl", url: first.url, size: first.size };
  }

  if (isBiliBanned(dash.code, dash.message)) throw new Error(BILI_BANNED_HINT);
  throw new Error(`B站接口错误: ${dash.code !== 0 ? dash.message : "无可用视频流"}`);
}

/** Resolve the best DASH audio-only stream (for "仅音频" downloads). */
async function resolveAudioStream(bvid: string, cid: number, sessdata: string): Promise<string | null> {
  const dash = await fetchPlayUrl(
    `https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&qn=116&fnval=4048&fnver=0&fourk=1`,
    sessdata,
  );
  if (dash.code === 0 && dash.data?.dash?.audio?.length) {
    const audio = [...dash.data.dash.audio].sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0))[0];
    return audio.baseUrl || audio.base_url || "";
  }
  if (isBiliBanned(dash.code, dash.message)) throw new Error(BILI_BANNED_HINT);
  return null;
}

/** Resolve the best DASH video-only stream URL (for frame extraction / vision). */
export async function resolveVideoStreamUrl(bvid: string, cid: number, sessdata: string): Promise<string | null> {
  const streams = await resolveStreams(bvid, cid, sessdata, 116);
  if (streams?.kind === "dash") return streams.videoUrl;
  if (streams?.kind === "durl") return streams.url;
  return null;
}

/** Resolve a seekable combined-MP4 (durl) stream URL for inline <video> playback. */
async function resolveCombinedStream(bvid: string, cid: number, sessdata: string): Promise<{ url: string; size?: number } | null> {
  for (const qn of [64, 32, 16]) {
    const res = await fetchPlayUrl(
      `https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&qn=${qn}&fnval=0&fnver=0&fourk=1`,
      sessdata,
    );
    if (res.code === 0 && res.data?.durl?.length) {
      const first = res.data.durl[0];
      return { url: first.url, size: first.size };
    }
    if (isBiliBanned(res.code, res.message)) throw new Error(BILI_BANNED_HINT);
  }
  return null;
}

/** Stream an upstream response to res, forwarding Range for resumable downloads. */
function proxyStream(req: Request, res: Response, upstreamUrl: string, headers: Record<string, string> = BILI_HEADERS, platform = "B站", contentType?: string): void {
  const parsed = new URL(upstreamUrl);
  const mod = parsed.protocol === "https:" ? https : http;
  const range = req.headers.range || undefined;
  const upstreamReq = mod.get(
    upstreamUrl,
    { headers: { ...headers, ...(range ? { Range: range } : {}) }, timeout: 30000 },
    (upstream) => {
      if (upstream.statusCode && upstream.statusCode >= 400) {
        res.status(502).json({ success: false, error: `${platform}媒体返回 ${upstream.statusCode}` });
        upstream.resume();
        return;
      }
      res.status(upstream.statusCode === 206 ? 206 : 200);
      ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"].forEach((h) => {
        const v = upstream.headers[h];
        if (v) res.setHeader(h, v);
      });
      if (contentType) res.setHeader("Content-Type", contentType);
      res.setHeader("X-Accel-Buffering", "no");
      let aborted = false;
      res.on("close", () => { aborted = true; upstreamReq.destroy(); });
      upstream.on("data", (c: Buffer) => { if (!aborted) res.write(c); });
      upstream.on("end", () => { if (!aborted) res.end(); });
      upstream.on("error", () => { if (!aborted) res.end(); });
    },
  );
  upstreamReq.on("error", (err: Error) => {
    console.error("[download] upstream error", err.message);
    if (!res.headersSent) res.status(502).json({ success: false, error: "获取视频流失败" });
    else res.end();
  });
  upstreamReq.on("timeout", () => { upstreamReq.destroy(new Error("timeout")); });
}

/**
 * List all videos from a Bilibili uploader's space via yt-dlp's flat
 * playlist mode (fast — no downloads, just metadata).
 */
async function listUploaderVideos(url: string, cookies?: string): Promise<{ uploader: string; videos: Array<{ title: string; bvid: string; duration?: number }> }> {
  const ytDlpPath = findYtDlpPath();
  if (!ytDlpPath) throw new Error("yt-dlp 未安装，无法获取博主视频列表");

  const args = [
    "--flat-playlist",
    "--no-warnings",
    "--no-update",
    "--print-json",
    "--user-agent",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    url,
  ];
  let cookieFile = "";
  try {
    if (cookies?.trim()) {
      cookieFile = path.join(process.cwd(), "data", `yt-dlp-uploader-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`);
      fs.mkdirSync(path.dirname(cookieFile), { recursive: true });
      fs.writeFileSync(cookieFile, cookies.trim() + "\n", { mode: 0o600 });
      args.splice(args.length - 1, 0, "--cookies", cookieFile);
    }
  } catch (err: any) {
    console.error("[uploader] cookies setup failed:", err.message);
  }

  let stdout = "";
  try {
    const result = await execFileAsync(ytDlpPath, args, { timeout: 60000, maxBuffer: 32 * 1024 * 1024 });
    stdout = result.stdout;
  } catch (err: any) {
    console.error("[uploader] yt-dlp failed:", err.message);
    throw new Error("无法获取博主视频列表，请确认输入的是博主空间链接（如 space.bilibili.com/UID）");
  } finally {
    if (cookieFile) { try { fs.unlinkSync(cookieFile); } catch { /* ignore */ } }
  }

  const videos: Array<{ title: string; bvid: string; duration?: number }> = [];
  let uploader = "";

  // With --print-json + --flat-playlist yt-dlp prints one JSON object per
  // entry line. Tolerate both that and a single playlist JSON with entries[].
  const parsedEntries: any[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    try {
      const obj = JSON.parse(t);
      if (Array.isArray(obj.entries)) parsedEntries.push(...obj.entries);
      else parsedEntries.push(obj);
    } catch { /* skip non-JSON */ }
  }
  for (const entry of parsedEntries) {
    if (entry.uploader || entry.channel) uploader = entry.uploader || entry.channel || uploader;
    const bvid = String(entry.id || "").match(/BV[a-zA-Z0-9]{10,}/)?.[0] || "";
    if (bvid) {
      videos.push({ title: entry.title || "未命名", bvid, duration: Number(entry.duration) || undefined });
    }
  }
  return { uploader, videos };
}

/** Mux DASH video+audio into a fragmented MP4 via ffmpeg, streaming to res. */
function muxDash(res: Response, videoUrl: string, audioUrl: string): void {
  const ffmpeg = resolveFfmpegPath();
  const headersArg =
    "Referer: https://www.bilibili.com\r\nUser-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36\r\n";
  const args = [
    "-hide_banner", "-loglevel", "error",
    "-headers", headersArg,
    "-i", videoUrl,
    "-headers", headersArg,
    "-i", audioUrl,
    "-map", "0:v:0", "-map", "1:a:0",
    "-c", "copy",
    "-movflags", "+frag_keyframe+empty_moov+default_base_moof",
    "-f", "mp4",
    "pipe:1",
  ];
  const p = spawn(ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  p.stderr.on("data", (c) => { stderr += c.toString(); });
  p.on("error", (e) => {
    console.error("[download] ffmpeg spawn error", e.message);
    if (!res.headersSent) res.status(500).json({ success: false, error: "ffmpeg 不可用，请确认服务器已安装 ffmpeg" });
    else res.end();
  });
  p.on("close", (code) => {
    if (code !== 0) console.error("[download] ffmpeg exit", code, stderr.slice(-400));
    res.end();
  });
  res.on("close", () => { p.kill(); });
  let muxedBytes = 0;
  p.stdout.on("data", (c: Buffer) => {
    muxedBytes += c.length;
    if (muxedBytes > MAX_VIDEO_DOWNLOAD_BYTES) {
      console.warn(`[download] DASH mux exceeded ${MAX_VIDEO_DOWNLOAD_BYTES} bytes, aborting`);
      p.kill("SIGKILL");
      res.destroy();
      return;
    }
    res.write(c);
  });
}

let ffmpegAvailable: boolean | null = null;
async function isFfmpegAvailable(): Promise<boolean> {
  if (ffmpegAvailable !== null) return ffmpegAvailable;
  try {
    await execFileAsync(resolveFfmpegPath(), ["-version"], { timeout: 5000 });
    ffmpegAvailable = true;
  } catch {
    ffmpegAvailable = false;
  }
  return ffmpegAvailable;
}

interface PodcastMeta {
  title: string;
  artist: string;
  coverUrl?: string;
}

/** Download a podcast episode's audio and embed ID3 tags (title / podcast / cover). */
function streamPodcastAudio(res: Response, audioUrl: string, meta: PodcastMeta): void {
  const ffmpeg = resolveFfmpegPath();
  const args = [
    "-hide_banner", "-loglevel", "error",
    "-user_agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "-i", audioUrl,
  ];
  if (meta.coverUrl) args.push("-i", meta.coverUrl);
  args.push(
    "-map", "0:a:0",
    "-c:a", "libmp3lame", "-b:a", "128k",
    "-id3v2_version", "3",
    "-metadata", `title=${meta.title}`,
    "-metadata", `artist=${meta.artist}`,
    "-metadata", `album=${meta.artist}`,
  );
  if (meta.coverUrl) {
    args.push(
      "-map", "1:v:0",
      "-c:v", "mjpeg",
      "-disposition:v", "attached_pic",
      "-metadata:s:v", "title=Album cover",
      "-metadata:s:v", "comment=Cover (front)",
    );
  }
  args.push("-f", "mp3", "pipe:1");

  const p = spawn(ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  p.stderr.on("data", (c: Buffer) => { stderr += c.toString(); });
  p.on("error", (e: Error) => {
    console.error("[download] ffmpeg spawn error", e.message);
    if (!res.headersSent) res.status(500).json({ success: false, error: "ffmpeg 不可用" });
    else res.end();
  });
  p.on("close", (code) => {
    if (code !== 0) console.error("[download] ffmpeg exit", code, stderr.slice(-400));
    res.end();
  });
  res.on("close", () => { p.kill(); });
  p.stdout.pipe(res);
}

export function createDownloadRouter(db: Database.Database): Router {
  const router = Router();

  // List all pages (分P) of a Bilibili video so the UI can offer page + quality selection.
  router.get("/api/download/bilibili/pages", async (req: Request, res: Response) => {
    const userId = requireUser(req, res);
    if (!userId) return;

    const raw = String(req.query.bvid || "").trim();
    const bvid = raw.match(/BV[a-zA-Z0-9]{10,}/)?.[0] || "";
    if (!bvid) { res.status(400).json({ success: false, error: "缺少 bvid" }); return; }

    try {
      const config = getDecryptedConfig(db, userId);
      const sessdata = extractSessdata(config.yt_dlp_cookies || "");
      const info = await fetchVideoInfo(bvid, sessdata);
      const pages = await fetchPageList(bvid, sessdata);
      const list = pages.length ? pages : [{ cid: info.cid, page: 1, part: info.title, duration: info.duration }];
      res.json({ success: true, title: info.title, author: info.author, pic: info.pic, pages: list });
    } catch (err: any) {
      console.error("[download/pages] failed", err.message);
      if (!res.headersSent) res.status(500).json({ success: false, error: err.message || "获取分P列表失败" });
    }
  });

  // Download a Xiaoyuzhou podcast episode's audio (proxy the CDN stream).
  router.get("/api/download/xiaoyuzhou", async (req: Request, res: Response) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    if (!enforceRateLimit(req, res, "download-xiaoyuzhou", 20, 10 * 60 * 1000, String(userId))) return;

    const raw = String(req.query.url || req.query.id || "").trim();
    if (!raw) { res.status(400).json({ success: false, error: "缺少播客链接" }); return; }

    try {
      let episodeId = raw;
      if (isXiaoyuzhouUrl(raw)) episodeId = await extractEpisodeId(raw);
      const episode = await fetchEpisodeInfo(episodeId, raw);
      if (!episode.audioUrl) { res.status(400).json({ success: false, error: "未能获取到音频链接" }); return; }
      const direct = await getDirectAudioUrl(episode.audioUrl);
      const artist = episode.podcastName || episode.author || "小宇宙播客";

      // Prefer embedding ID3 metadata (title / podcast / cover) via ffmpeg;
      // fall back to proxying the raw CDN stream when ffmpeg is unavailable.
      if (await isFfmpegAvailable()) {
        res.setHeader("Content-Type", "audio/mpeg");
        res.setHeader("Content-Disposition", contentDisposition(`${slugify(episode.title)}.mp3`));
        streamPodcastAudio(res, direct, { title: episode.title, artist, coverUrl: episode.coverUrl || "" });
        return;
      }

      const ext = /\.mp3$/i.test(direct) ? "mp3" : /\.m4a$/i.test(direct) ? "m4a" : "mp3";
      const filename = `${slugify(episode.title)}.${ext}`;
      res.setHeader("Content-Type", ext === "m4a" ? "audio/mp4" : "audio/mpeg");
      res.setHeader("Content-Disposition", contentDisposition(filename));

      const xyzHeaders: Record<string, string> = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Referer": "https://www.xiaoyuzhou.fm/",
      };
      proxyStream(req, res, direct, xyzHeaders, "xiaoyuzhou");
    } catch (err: any) {
      console.error("[download/xiaoyuzhou] failed", err.message);
      if (!res.headersSent) res.status(500).json({ success: false, error: `下载失败: ${err.message}` });
    }
  });

  // List all videos from an uploader's space (yt-dlp flat playlist).
  router.get("/api/download/uploader", async (req: Request, res: Response) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    if (!enforceRateLimit(req, res, "download-uploader", 6, 10 * 60 * 1000, String(userId))) return;

    const raw = String(req.query.url || req.query.uid || "").trim();
    if (!raw) { res.status(400).json({ success: false, error: "缺少博主空间链接或 UID" }); return; }

    let url = raw;
    const uidMatch = raw.match(/^(?:UID|uid)?\s*(\d+)$/);
    if (uidMatch) {
      url = `https://space.bilibili.com/${uidMatch[1]}/video`;
    } else {
      // Strict hostname check: the old regex test would accept tricks like
      // http://space.bilibili.com@169.254.169.254/ (userinfo + metadata IP).
      let parsed: URL;
      try { parsed = new URL(raw); } catch {
        res.status(400).json({ success: false, error: "请输入博主空间链接（如 https://space.bilibili.com/UID）" });
        return;
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        res.status(400).json({ success: false, error: "仅支持 http/https 链接" });
        return;
      }
      if (parsed.hostname.toLowerCase() !== "space.bilibili.com") {
        res.status(400).json({ success: false, error: "请输入博主空间链接（如 https://space.bilibili.com/UID）" });
        return;
      }
      // Rebuild from parsed parts so userinfo/path tricks are dropped.
      const cleanPath = parsed.pathname.replace(/\/+$/, "") || "";
      const base = `${parsed.protocol}//${parsed.hostname}${cleanPath}`;
      url = /\/video$/i.test(cleanPath) ? base : `${base}/video`;
    }
    try {
      await assertSafePublicUrl(url);
    } catch (err: any) {
      res.status(400).json({ success: false, error: err?.message || "链接不安全" });
      return;
    }

    try {
      const config = getDecryptedConfig(db, userId);
      const cookies = config.yt_dlp_cookies || "";
      const { uploader, videos } = await listUploaderVideos(url, cookies);
      if (!videos.length) {
        res.status(400).json({
          success: false,
          error: "未能获取到视频列表。B站空间列表需要登录 cookies，请到设置页一键提取 B站 cookies 后重试。",
        });
        return;
      }
      res.json({ success: true, uploader, url, total: videos.length, videos });
    } catch (err: any) {
      console.error("[uploader] failed", err.message);
      if (!res.headersSent) res.status(500).json({ success: false, error: err.message || "获取视频列表失败" });
    }
  });

  // Stream a Bilibili video inline (seekable, Range-capable) for the <video> player.
  router.get("/api/stream/bilibili", async (req: Request, res: Response) => {
    const userId = requireUser(req, res);
    if (!userId) return;

    const raw = String(req.query.bvid || "").trim();
    const bvid = raw.match(/BV[a-zA-Z0-9]{10,}/)?.[0] || "";
    if (!bvid) { res.status(400).json({ success: false, error: "缺少 bvid" }); return; }

    try {
      const config = getDecryptedConfig(db, userId);
      const sessdata = extractSessdata(config.yt_dlp_cookies || "");
      const info = await fetchVideoInfo(bvid, sessdata);
      const cidParam = parseInt(String(req.query.cid || ""), 10);
      const cid = Number.isFinite(cidParam) && cidParam > 0 ? cidParam : info.cid;

      const stream = await resolveCombinedStream(bvid, cid, sessdata);
      if (!stream) {
        res.status(400).json({ success: false, error: "该视频暂不支持在线播放（可能需登录或仅提供 DASH 流），可改用下载" });
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      proxyStream(req, res, stream.url, BILI_HEADERS, "B站", "video/mp4");
    } catch (err: any) {
      console.error("[stream] failed", err.message);
      if (!res.headersSent) res.status(500).json({ success: false, error: err.message || "获取视频流失败" });
    }
  });

  router.get("/api/download/bilibili", async (req: Request, res: Response) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    if (!enforceRateLimit(req, res, "download-bili", 20, 10 * 60 * 1000, String(userId))) return;

    const raw = String(req.query.bvid || req.query.url || "").trim();
    if (!raw) { res.status(400).json({ success: false, error: "缺少 bvid 或 url" }); return; }

    let bvid = raw;
    const bvMatch = raw.match(/BV[a-zA-Z0-9]{10,}/);
    if (bvMatch) {
      bvid = bvMatch[0];
    } else if (/bilibili\.com|b23\.tv/i.test(raw)) {
      try { bvid = await extractVideoId(raw); } catch (e: any) { res.status(400).json({ success: false, error: e?.message || "无法解析链接" }); return; }
    } else {
      res.status(400).json({ success: false, error: "仅支持 B 站视频链接或 BV 号" });
      return;
    }

    try {
      const config = getDecryptedConfig(db, userId);
      // yt_dlp_cookies is a Netscape/header-style cookie dump; pull SESSDATA
      // out of it so we can attach it to the view/playurl requests — that both
      // lifts the quality cap and gets past B站风控 HTML challenges.
      const sessdata = extractSessdata(config.yt_dlp_cookies || "");
      const info = await fetchVideoInfo(bvid, sessdata);

      // Optional page (cid) for multi-part (分P) videos; defaults to the first page.
      const cidParam = parseInt(String(req.query.cid || ""), 10);
      const cid = Number.isFinite(cidParam) && cidParam > 0 ? cidParam : info.cid;
      const audioOnly = req.query.audio === "1" || req.query.audio === "true";

      // qn param: 112=1080p, 116=1080p60, 120=4K (needs membership). Default 116.
      const qn = parseInt(String(req.query.qn || "116"), 10);
      const validQn = [32, 64, 80, 112, 116, 120].includes(qn) ? qn : 116;

      // "仅音频" mode: stream the best DASH audio track as m4a.
      if (audioOnly) {
        const audioUrl = await resolveAudioStream(bvid, cid, sessdata);
        if (!audioUrl) {
          res.status(400).json({ success: false, error: "未能获取到音频流（可能需登录）" });
          return;
        }
        res.setHeader("Content-Type", "audio/mp4");
        res.setHeader("Content-Disposition", contentDisposition(`${slugify(info.title)}.m4a`));
        proxyStream(req, res, audioUrl);
        return;
      }

      const streams = await resolveStreams(bvid, cid, sessdata, validQn);
      if (!streams) {
        res.status(400).json({ success: false, error: "未能获取到可下载的视频流（可能需登录或该视频不可下载）" });
        return;
      }

      const filename = `${slugify(info.title)}.mp4`;
      res.setHeader("Content-Type", "video/mp4");
      res.setHeader("Content-Disposition", contentDisposition(filename));
      if (streams.height) res.setHeader("X-Video-Height", String(streams.height));

      if (streams.kind === "durl") {
        if (streams.size && streams.size > MAX_VIDEO_DOWNLOAD_BYTES) {
          res.status(413).json({ success: false, error: `视频过大（${Math.ceil(streams.size / 1024 / 1024)}MB），超出下载限制` });
          return;
        }
        proxyStream(req, res, streams.url);
      } else {
        muxDash(res, streams.videoUrl, streams.audioUrl);
      }
    } catch (err: any) {
      console.error("[download] failed", err.message);
      if (!res.headersSent) res.status(500).json({ success: false, error: `下载失败: ${err.message}` });
    }
  });

  return router;
}
