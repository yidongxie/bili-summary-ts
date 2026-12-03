/** Audio download (yt-dlp via ffmpeg fallback) + OpenAI-compatible Whisper transcription */

import fs from 'fs';
import os from 'os';
import path from 'path';
import https from 'https';
import http from 'http';
import { URL } from 'url';
import { spawn } from 'child_process';
import { isSafeUpstreamUrl, isSafePublicHttpUrl, assertSafePublicUrl } from '../common/urlSafety';
import {
  isAliyunAsr,
  isAliyunFileTransModel,
  getPublicBaseUrl,
  transcribeAliyunFile,
  transcribeQwenFlashFile,
  QWEN_ASR_MAX_SECONDS,
} from './aliyunAsr';
import { BILI_BANNED_HINT, getBiliCookieHeader, isBiliBanned, refreshBiliFingerprint } from '../bilibili/cookies';
// Resolve a working ffmpeg binary path. Order of preference:
//   1. FFMPEG_PATH env var (set by the deploy script to a static binary)
//   2. @ffmpeg-installer/ffmpeg npm bundle (no postinstall network needed)
//   3. ffmpeg-static npm bundle
//   4. 'ffmpeg' on PATH
let ffmpegBinary: string = 'ffmpeg';
if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
  ffmpegBinary = process.env.FFMPEG_PATH;
} else {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { path: installerPath } = require('@ffmpeg-installer/ffmpeg');
    if (typeof installerPath === 'string' && installerPath) ffmpegBinary = installerPath;
  } catch {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const staticPath = require('ffmpeg-static');
      if (typeof staticPath === 'string' && staticPath) ffmpegBinary = staticPath;
    } catch {
      // Fall back to PATH lookup.
    }
  }
}

export interface WhisperConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

export interface TranscribedSegment {
  from: number;
  to: number;
  content: string;
}

const BILI_HEADERS_FOR_MEDIA: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Referer: 'https://www.bilibili.com',
};

const MAX_AUDIO_DOWNLOAD_BYTES = parseInt(process.env.MAX_AUDIO_DOWNLOAD_BYTES || String(200 * 1024 * 1024), 10);
const MAX_TRANSCRIBE_UPLOAD_BYTES = parseInt(process.env.MAX_TRANSCRIBE_UPLOAD_BYTES || String(50 * 1024 * 1024), 10);
// Audio longer than this is split into chunks of this many seconds and the
// chunks are transcribed in parallel, then merged with correct time offsets.
// Kept small (5 min) so even a typical 10-20 min video is split into several
// concurrent requests instead of one long sequential upload — the single
// biggest speedup for cloud ASR (SiliconFlow etc.), where per-request network
// + queue latency dominates. Override via env if your provider caps length.
const MAX_TRANSCRIBE_DURATION_SECONDS = parseInt(process.env.MAX_TRANSCRIBE_DURATION_SECONDS || "300", 10);
// Number of audio chunks transcribed in parallel. With 5-min chunks a 20-min
// video becomes 4 concurrent requests (~4x faster than one sequential call).
// Bounded to stay under provider RPM limits; 429/5xx are retried with backoff.
const MAX_CONCURRENT_TRANSCRIBE = Math.max(1, parseInt(process.env.MAX_CONCURRENT_TRANSCRIBE || "4", 10));
// Hard cap so a hung ffmpeg cannot occupy a task slot forever.
const FFMPEG_TIMEOUT_MS = Math.max(60000, parseInt(process.env.FFMPEG_TIMEOUT_MS || String(10 * 60 * 1000), 10));

function assertUploadSize(filePath: string) {
  const size = fs.statSync(filePath).size;
  if (size > MAX_TRANSCRIBE_UPLOAD_BYTES) {
    throw new Error(`转写文件过大（${Math.ceil(size / 1024 / 1024)}MB），请使用更短的音频`);
  }
}

function requestJson<T>(url: string, headers: Record<string, string>, timeout = 15000): Promise<T> {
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
          if (/html/i.test(contentType) || /^\s*<!doctype/i.test(body)) {
            console.error(`[transcribe] non-JSON response status=${res.statusCode} type=${contentType} body=${body.slice(0, 120).replace(/\s+/g, ' ')}`);
            reject(new Error(res.statusCode === 412
              ? 'B站接口触发风控（HTTP 412）。请在设置页配置 B 站 Cookies 后重试，或稍后再试。'
              : `B站接口返回了 HTML 而非 JSON（HTTP ${res.statusCode}）。请稍后重试，或在设置页配置 B 站 Cookies。`));
            return;
          }
          reject(new Error(`JSON parse: ${e}`));
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
  });
}

interface PlayUrlResponse {
  code: number;
  message: string;
  data: {
    dash?: {
      audio?: Array<{ id: number; baseUrl: string; base_url?: string; bandwidth: number }>;
    };
    durl?: Array<{ url: string; size: number }>;
  };
}

/** Get a direct audio (or fallback combined) stream URL from Bilibili. */
async function getAudioStreamUrl(bvid: string, cid: number, sessdata?: string): Promise<string> {
  const url = `https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&qn=64&fnval=4048&fnver=0&fourk=1`;
  const buildHeaders = async (): Promise<Record<string, string>> => {
    const cookie = await getBiliCookieHeader(sessdata);
    return cookie ? { ...BILI_HEADERS_FOR_MEDIA, Cookie: cookie } : { ...BILI_HEADERS_FOR_MEDIA };
  };

  // fnval=16 = request DASH; 4048 enables most formats
  let res = await requestJson<PlayUrlResponse>(url, await buildHeaders());
  if (isBiliBanned(res.code, res.message)) {
    await refreshBiliFingerprint();
    res = await requestJson<PlayUrlResponse>(url, await buildHeaders());
  }
  if (res.code !== 0) {
    throw new Error(isBiliBanned(res.code, res.message) ? BILI_BANNED_HINT : `playurl error: ${res.message}`);
  }
  const audio = res.data.dash?.audio;
  if (audio && audio.length) {
    // pick smallest bandwidth (cheapest, fastest) - quality irrelevant for ASR
    const pick = [...audio].sort((a, b) => a.bandwidth - b.bandwidth)[0];
    return pick.baseUrl || pick.base_url || '';
  }
  if (res.data.durl && res.data.durl.length) {
    return res.data.durl[0].url; // MP4 fallback (no separate audio track)
  }
  throw new Error('未获取到可用的 B 站音频流');
}

/** Download stream to a local file (handles redirect, requires Bilibili Referer). */
function downloadToFile(url: string, dest: string, redirects = 5): Promise<void> {
  return new Promise((resolve, reject) => {
    const headers = { ...BILI_HEADERS_FOR_MEDIA };
    const parsed = new URL(url);
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.get(url, { headers, timeout: 60000 }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        if (!isSafePublicHttpUrl(next)) {
          reject(new Error('下载重定向到不安全的地址'));
          return;
        }
        downloadToFile(next, dest, redirects - 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`download HTTP ${res.statusCode}`));
        return;
      }
      const contentLength = Number(res.headers['content-length'] || 0);
      if (contentLength > MAX_AUDIO_DOWNLOAD_BYTES) {
        res.resume();
        reject(new Error(`音频文件过大（${Math.ceil(contentLength / 1024 / 1024)}MB）`));
        return;
      }
      let downloaded = 0;
      const out = fs.createWriteStream(dest);
      res.on('data', (chunk: Buffer) => {
        downloaded += chunk.length;
        if (downloaded > MAX_AUDIO_DOWNLOAD_BYTES) {
          req.destroy(new Error('音频文件超过大小限制'));
          out.destroy();
          try { fs.unlinkSync(dest); } catch {}
        }
      });
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve()));
      out.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('download timeout')); });
  });
}

/** Run ffmpeg to convert any input audio/video into a 16k mono mp3 (small + Whisper-friendly). */
function ffmpegToMp3(input: string, output: string): Promise<void> {
  // -threads 0 lets ffmpeg use all cores for decoding (lame MP3 encoding stays
  // single-threaded, but the decode/decimate pass benefits).
  return runFfmpeg(['-y', '-threads', '0', '-i', input, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '48k', output]);
}

/** Generic ffmpeg wrapper that resolves on exit 0 and rejects otherwise. */
function runFfmpeg(args: string[], timeoutMs = FFMPEG_TIMEOUT_MS): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegBinary, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    const timer = setTimeout(() => {
      try { p.kill('SIGKILL'); } catch { /* already gone */ }
      reject(new Error(`ffmpeg timeout after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    timer.unref?.();
    p.stderr.on('data', (c) => { stderr += c.toString(); });
    p.on('error', (e) => { clearTimeout(timer); reject(new Error(`ffmpeg spawn: ${e.message}`)); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exit ${code}: ${stderr.slice(-500)}`));
    });
  });
}

/** Probe an audio file's duration in seconds (0 on failure). */
function getAudioDuration(filePath: string): Promise<number> {
  return new Promise((resolve) => {
    // `ffmpeg -i file` (no output) reads only the container header and exits
    // immediately, printing "Duration:" to stderr. Previously we used
    // `-f null -` which DECODED the entire file just to get the duration.
    const p = spawn(ffmpegBinary, ['-i', filePath], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* gone */ } }, 30000);
    timer.unref?.();
    p.stderr.on('data', (c) => { stderr += c.toString(); });
    p.on('close', () => {
      clearTimeout(timer);
      const m = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      if (m) resolve(parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseFloat(m[3]));
      else resolve(0);
    });
    p.on('error', () => { clearTimeout(timer); resolve(0); });
  });
}

/** Split an audio file into fixed-length chunks (stream copy, no re-encode). */
async function splitAudio(input: string, outDir: string, chunkSeconds: number): Promise<Array<{ file: string; start: number }>> {
  const pattern = path.join(outDir, 'chunk_%03d.mp3');
  await runFfmpeg(['-y', '-i', input, '-f', 'segment', '-segment_time', String(chunkSeconds), '-reset_timestamps', '1', '-c', 'copy', pattern]);
  const files = fs.readdirSync(outDir).filter((f) => /^chunk_\d+\.mp3$/.test(f)).sort();
  // Accumulate each chunk's REAL duration for its start offset. The segment
  // muxer cuts on frame boundaries, so chunks are ~chunkSeconds ± one frame;
  // using i*chunkSeconds would drift across many small chunks. Probing the
  // header is cheap and keeps merged timestamps accurate.
  const out: Array<{ file: string; start: number }> = [];
  let start = 0;
  for (const f of files) {
    const file = path.join(outDir, f);
    out.push({ file, start });
    const d = await getAudioDuration(file);
    start += d > 0 ? d : chunkSeconds;
  }
  return out;
}

interface WordTimestamp { word: string; start: number; end: number; }

/** Group word-level timestamps into sentence segments (split on 。！？.!?）. */
function wordsToSegments(words: WordTimestamp[]): TranscribedSegment[] {
  const out: TranscribedSegment[] = [];
  let cur: { from: number; to: number; parts: string[] } | null = null;
  for (const w of words) {
    const word = String(w.word || '').trim();
    if (!word) continue;
    if (!cur) cur = { from: Number(w.start) || 0, to: Number(w.end) || 0, parts: [] };
    cur.to = Number(w.end) || cur.to;
    cur.parts.push(word);
    if (/[。！？.!?]$/.test(word)) {
      out.push({ from: cur.from, to: cur.to, content: cur.parts.join(' ') });
      cur = null;
    }
  }
  if (cur && cur.parts.length) out.push({ from: cur.from, to: cur.to, content: cur.parts.join(' ') });
  return out;
}

/**
 * Normalise an OpenAI-compatible transcription response into segments.
 * Tolerates several shapes: segments[], timestamped_segments[], words[].
 */
function parseTranscription(json: any): { text: string; segments?: TranscribedSegment[] } {
  const text = String(json.text || '').trim();
  const direct = json.segments || json.timestamped_segments || json.segments_with_timestamps || json.transcript_segments;
  if (Array.isArray(direct)) {
    const segs = direct
      .map((s: any) => ({
        from: Number(s.start) || 0,
        to: Number(s.end) || Number(s.start) || 0,
        content: String(s.text || s.content || '').trim(),
      }))
      .filter((s: TranscribedSegment) => s.content);
    if (segs.length) return { text, segments: segs };
  }
  const words = json.words || json.word_timestamps || json.timestamped_words;
  if (Array.isArray(words) && words.length) {
    const segs = wordsToSegments(words);
    if (segs.length) return { text, segments: segs };
  }
  return { text };
}

/** Upload to an OpenAI-compatible /audio/transcriptions endpoint. */
function postMultipartRaw(
  filePath: string,
  config: WhisperConfig,
  withWordTimestamps: boolean,
): Promise<{ text: string; segments?: TranscribedSegment[] }> {
  return new Promise((resolve, reject) => {
    if (!isSafeUpstreamUrl(config.baseUrl)) {
      reject(new Error('不允许连接到该地址'));
      return;
    }
    const base = config.baseUrl.replace(/\/+$/, '');
    const url = new URL(base + '/audio/transcriptions');
    const boundary = '----BiliStudyBoundary' + Math.random().toString(16).slice(2);
    const filename = path.basename(filePath);
    const fileSize = fs.statSync(filePath).size;
    const header = (name: string, value: string) =>
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf-8');
    const head = Buffer.concat([
      header('model', config.model),
      header('response_format', 'verbose_json'),
      // Word-level timestamps give us per-sentence timing. Some endpoints
      // reject this param, so the wrapper retries without it on a 4xx.
      ...(withWordTimestamps ? [header('timestamp_granularities[]', 'word'), header('timestamp_granularities[]', 'segment')] : []),
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: audio/mpeg\r\n\r\n`,
        'utf-8',
      ),
    ]);
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf-8');
    const mod = url.protocol === 'https:' ? https : http;
    // 清理 API Key，移除换行和无效字符
    const cleanApiKey = (config.apiKey || '').replace(/[\r\n\s]+/g, '').trim();
    const req = mod.request(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': head.length + fileSize + tail.length,
          Authorization: `Bearer ${cleanApiKey}`,
        },
        timeout: 600000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf-8');
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(`Whisper HTTP ${res.statusCode}: ${text.slice(0, 400)}`));
            return;
          }
          try {
            resolve(parseTranscription(JSON.parse(text)));
          } catch (e) {
            reject(new Error(`Whisper JSON parse: ${e}`));
          }
        });
      },
    );
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Whisper timeout')); });
    // Stream the file instead of buffering it: 50MB chunks × 3 concurrent
    // requests used to add ~600MB of heap and trip pm2's 1G restart.
    req.write(head);
    const stream = fs.createReadStream(filePath);
    stream.pipe(req, { end: false });
    stream.on('end', () => req.end(tail));
    stream.on('error', (e) => { req.destroy(); reject(e); });
  });
}

/**
 * Whether an endpoint can return word/segment timestamps. SiliconFlow's hosted
 * ASR (SenseVoiceSmall / TeleSpeechASR) returns plain text only — asking it for
 * `timestamp_granularities[]` just re-runs the whole transcription for nothing,
 * doubling latency. Self-hosted FunASR and OpenAI do support timestamps.
 */
export function providerSupportsWordTimestamps(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host.includes('siliconflow') || host.includes('silicon-flow')) return false;
    return true;
  } catch {
    return true;
  }
}

/** Transcribe errors worth retrying: rate limits, transient 5xx, network blips. */
export function isRetryableTranscribeError(message: string): boolean {
  return /HTTP (429|500|502|503|504)|timeout|ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up|network|fetch failed/i.test(message);
}

/** Retry a transcription call on transient failures with exponential backoff. */
export async function withTranscribeRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastErr: any;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e: any) {
      lastErr = e;
      const msg = String(e?.message || '');
      if (i === attempts - 1 || !isRetryableTranscribeError(msg)) throw e;
      const backoff = 1000 * Math.pow(2, i); // 1s, 2s
      await new Promise((r) => setTimeout(r, backoff));
    }
  }
  throw lastErr;
}

/**
 * Transcribe, preferring the fast path (verbose_json alone, which most
 * endpoints answer with segment timestamps directly) and only paying for
 * word-level alignment when the provider actually supports it and no segments
 * came back. SiliconFlow's hosted API never returns timestamps, so we skip the
 * redundant second pass entirely.
 */
export async function postMultipartTranscribe(
  filePath: string,
  config: WhisperConfig,
): Promise<{ text: string; segments?: TranscribedSegment[] }> {
  // Fast path: plain verbose_json usually yields segment timestamps directly.
  const plain = await postMultipartRaw(filePath, config, false);
  if (plain.segments?.length) return plain;
  // Providers that only return text (e.g. SiliconFlow hosted) gain nothing from
  // a second word-timestamp pass — keep the text-only result and save the time.
  if (!providerSupportsWordTimestamps(config.baseUrl)) return plain;
  // Slow path: no segments — ask for word-level timestamps and group them.
  try {
    return await postMultipartRaw(filePath, config, true);
  } catch (e: any) {
    if (/HTTP 400|HTTP 422/.test(String(e?.message || ''))) {
      return plain; // endpoint rejects the granularity param; keep the text-only result
    }
    throw e;
  }
}

/** Run `fn` over `items` with bounded concurrency, preserving order. */
async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Alibaba DashScope transcription. The async file-transcription family
 * (Paraformer / qwen-audio-3.1-asr-flash-filetrans / *-filetrans) handles the
 * whole file in one task with native timestamps when a public origin is
 * available. Otherwise Qwen3-ASR-Flash runs on ≤5min base64 chunks in parallel —
 * no public URL needed, so it also works in local dev (text-only, like
 * SiliconFlow was). A failed async task falls back to the same chunked path so
 * one bad file still produces a summary. Filetrans models are async-only, so the
 * fallback forces qwen3-asr-flash rather than sending the filetrans name to
 * chat/completions.
 */
async function transcribeAliyunSmart(
  filePath: string,
  config: WhisperConfig,
  duration: number,
): Promise<{ text: string; segments?: TranscribedSegment[] }> {
  const publicBase = getPublicBaseUrl();
  const wantsFileTrans = isAliyunFileTransModel(config.model);

  if (wantsFileTrans && publicBase) {
    // The async family accepts long audio (≤2GB / ≤12h) in a single task — no
    // chunking, and the 50MB OpenAI upload cap does not apply.
    try {
      const r = await withTranscribeRetry(() => transcribeAliyunFile(filePath, config, publicBase));
      if (r.text.trim()) return r;
      console.warn('[transcribe] 阿里云录音文件转写返回空文本，回退到 Qwen3-ASR-Flash base64 分片');
    } catch (err: any) {
      const msg = String(err?.message || '');
      // Credential / URL-safety failures would fail the base64 path too.
      if (/HTTP 40[13]|InvalidApiKey|不允许连接/.test(msg)) throw err;
      console.warn(`[transcribe] 阿里云录音文件转写失败，回退到 Qwen3-ASR-Flash base64 分片（无时间戳）: ${msg}`);
    }
  } else if (wantsFileTrans) {
    console.warn('[transcribe] 阿里云录音文件转写（Paraformer / *-filetrans）需要公网音频地址（PUBLIC_BASE_URL / BASE_URL 未配置为公网域名），自动回退到 Qwen3-ASR-Flash base64（无时间戳）');
  }

  const chunkSeconds = Math.min(MAX_TRANSCRIBE_DURATION_SECONDS, QWEN_ASR_MAX_SECONDS);
  if (duration <= chunkSeconds) {
    assertUploadSize(filePath);
    return withTranscribeRetry(() => transcribeQwenFlashFile(filePath, config));
  }

  const chunksDir = path.join(path.dirname(filePath), 'chunks');
  fs.mkdirSync(chunksDir, { recursive: true });
  const chunks = await splitAudio(filePath, chunksDir, chunkSeconds);
  const results = await mapWithConcurrency(chunks, MAX_CONCURRENT_TRANSCRIBE, async (chunk) => {
    assertUploadSize(chunk.file);
    return await withTranscribeRetry(() => transcribeQwenFlashFile(chunk.file, config));
  });
  try { fs.rmSync(chunksDir, { recursive: true, force: true }); } catch { /* ignore */ }
  return { text: results.map((r) => r.text).join('\n'), segments: [] };
}

/**
 * Transcribe a 16k-mono mp3, splitting long audio into chunks and merging the
 * results with correct time offsets so 1-3h podcasts work even when the ASR
 * provider caps single-request length. Chunks are transcribed in parallel.
 */
async function transcribeFileSmart(
  filePath: string,
  config: WhisperConfig,
): Promise<{ text: string; segments?: TranscribedSegment[] }> {
  const duration = await getAudioDuration(filePath);
  if (isAliyunAsr(config.baseUrl)) {
    return transcribeAliyunSmart(filePath, config, duration);
  }
  if (duration <= MAX_TRANSCRIBE_DURATION_SECONDS) {
    assertUploadSize(filePath);
    return withTranscribeRetry(() => postMultipartTranscribe(filePath, config));
  }

  const chunksDir = path.join(path.dirname(filePath), 'chunks');
  fs.mkdirSync(chunksDir, { recursive: true });
  const chunks = await splitAudio(filePath, chunksDir, MAX_TRANSCRIBE_DURATION_SECONDS);

  const results = await mapWithConcurrency(chunks, MAX_CONCURRENT_TRANSCRIBE, async (chunk) => {
    assertUploadSize(chunk.file);
    return { chunk, r: await withTranscribeRetry(() => postMultipartTranscribe(chunk.file, config)) };
  });

  const segments: TranscribedSegment[] = [];
  const texts: string[] = [];
  for (const { chunk, r } of results) {
    texts.push(r.text);
    if (r.segments?.length) {
      for (const s of r.segments) {
        segments.push({ from: s.from + chunk.start, to: s.to + chunk.start, content: s.content });
      }
    }
  }
  try { fs.rmSync(chunksDir, { recursive: true, force: true }); } catch { /* ignore */ }
  return { text: texts.join('\n'), segments };
}

export interface AudioTranscribeResult {
  text: string;
  segments: TranscribedSegment[];
}

/** Download a generic audio file from any URL (with custom headers support) */
async function downloadGenericAudio(url: string, dest: string, headers?: Record<string, string>, redirects = 5): Promise<void> {
  // Second-order SSRF guard: the URL comes from extractors, every redirect hop
  // is re-validated because each recursive call runs this check again.
  await assertSafePublicUrl(url);
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.get(url, { headers: headers || {}, timeout: 120000 }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        downloadGenericAudio(next, dest, headers, redirects - 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`download HTTP ${res.statusCode}`));
        return;
      }
      const contentLength = Number(res.headers['content-length'] || 0);
      if (contentLength > MAX_AUDIO_DOWNLOAD_BYTES) {
        res.resume();
        reject(new Error(`音频文件过大（${Math.ceil(contentLength / 1024 / 1024)}MB）`));
        return;
      }
      let downloaded = 0;
      const out = fs.createWriteStream(dest);
      res.on('data', (chunk: Buffer) => {
        downloaded += chunk.length;
        if (downloaded > MAX_AUDIO_DOWNLOAD_BYTES) {
          req.destroy(new Error('音频文件超过大小限制'));
          out.destroy();
          try { fs.unlinkSync(dest); } catch {}
        }
      });
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve()));
      out.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('download timeout')); });
  });
}


/** End-to-end: convert a local media file, send to whisper, return segments. */
export async function transcribeLocalMedia(
  mediaPath: string,
  whisper: WhisperConfig,
): Promise<AudioTranscribeResult> {
  if (!whisper.apiKey) throw new Error('缺少 Whisper API Key');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bilistudy-local-'));
  const mp3File = path.join(tmpDir, 'audio.mp3');
  try {
    await ffmpegToMp3(mediaPath, mp3File);
    const result = await transcribeFileSmart(mp3File, whisper);
    return { text: result.text, segments: result.segments || [] };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/** End-to-end: pull bilibili audio, convert, send to whisper, return segments. */
export async function transcribeBilibiliAudio(
  bvid: string,
  cid: number,
  whisper: WhisperConfig,
  sessdata?: string,
): Promise<AudioTranscribeResult> {
  if (!whisper.apiKey) throw new Error('缺少 Whisper API Key');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bilistudy-'));
  const rawFile = path.join(tmpDir, 'audio.bin');
  const mp3File = path.join(tmpDir, 'audio.mp3');
  try {
    const streamUrl = await getAudioStreamUrl(bvid, cid, sessdata);
    await downloadToFile(streamUrl, rawFile);
    await ffmpegToMp3(rawFile, mp3File);
    const result = await transcribeFileSmart(mp3File, whisper);
    return { text: result.text, segments: result.segments || [] };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/** End-to-end: download generic audio file, convert, send to whisper, return segments. */
export async function transcribeAudioUrl(
  audioUrl: string,
  whisper: WhisperConfig,
  headers?: Record<string, string>,
): Promise<AudioTranscribeResult> {
  if (!whisper.apiKey) throw new Error('缺少 Whisper API Key');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bilistudy-podcast-'));
  const rawFile = path.join(tmpDir, 'audio.bin');
  const mp3File = path.join(tmpDir, 'audio.mp3');
  try {
    await downloadGenericAudio(audioUrl, rawFile, headers);
    await ffmpegToMp3(rawFile, mp3File);
    const result = await transcribeFileSmart(mp3File, whisper);
    return { text: result.text, segments: result.segments || [] };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
