/**
 * Alibaba Cloud DashScope ASR adapter.
 *
 * Two call styles, picked automatically from the configured model + whether a
 * public origin is available:
 *
 *  - Async file transcription (录音文件识别): the whole Paraformer / Qwen-Audio-
 *    ASR-Filetrans / Qwen3-ASR-Filetrans family shares one contract — submit →
 *    poll → download result JSON. Native sentence/word timestamps (ms), handles
 *    long audio (≤12h) in one task. Requires a PUBLIC file URL, so the mp3 is
 *    served from BiliStudy's own origin via a token-gated temp route
 *    (PUBLIC_BASE_URL). The downloadable result schema is identical across the
 *    family, so one parser covers them all.
 *
 *  - Qwen3-ASR-Flash: OpenAI-compatible chat/completions with an inline base64
 *    Data URI (≤10MB encoded, ≤5min audio). No public URL needed, so it works
 *    in local dev and is the automatic fallback when PUBLIC_BASE_URL is unset.
 *    Returns plain text (no timestamps) — same as the previous SiliconFlow path.
 *    Filetrans models are NOT valid here, so the fallback forces qwen3-asr-flash.
 */
import fs from "fs";
import https from "https";
import http from "http";
import { URL } from "url";
import { isSafeUpstreamUrl, isSafePublicHttpUrl } from "../common/urlSafety";
import { registerTempAudio, unregisterTempAudio } from "./asrTempStore";
import type { WhisperConfig, TranscribedSegment } from "./transcribe";

/** Qwen3-ASR-Flash caps a single request at 5 minutes of audio. */
export const QWEN_ASR_MAX_SECONDS = 300;
const QWEN_ASR_MAX_BASE64_BYTES = 10 * 1024 * 1024;
const PARAFORMER_POLL_TIMEOUT_MS = Math.max(60000, parseInt(process.env.ALIYUN_ASR_POLL_TIMEOUT_MS || String(10 * 60 * 1000), 10));

/** Whether a configured base URL points at Alibaba DashScope / Bailian. */
export function isAliyunAsr(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host.includes("dashscope") || host.includes("aliyuncs") || host.includes("maas");
  } catch {
    return false;
  }
}

/** protocol://host[:port] — native (/api/v1) and compatible (/compatible-mode/v1) roots derive from it. */
export function aliyunOrigin(baseUrl: string): string {
  return new URL(baseUrl).origin;
}

/**
 * Whether a model uses the async submit→poll→download file-transcription API.
 * Covers Paraformer and the whole *-filetrans family (qwen-audio-3.1-asr-flash-
 * filetrans, qwen3-asr-flash-filetrans, …). The sync qwen3-asr-flash / whisper
 * models do NOT match and go through the base64 / multipart paths instead.
 */
export function isAliyunFileTransModel(model: string): boolean {
  return /paraformer|filetrans/i.test(String(model || ""));
}

/**
 * Build the submit-task `parameters` object for the async file-transcription
 * family. `parameters` is mandatory (an empty {} is valid; omitting it fails the
 * task). channel_id / language_hints / diarization_enabled are shared, but
 * timestamp_alignment_enabled and disfluency_removal_enabled are Paraformer-only
 * — Qwen-Audio-ASR-Filetrans has timestamps fixed on and rejects unknown flags,
 * so they are added for Paraformer alone.
 */
export function buildFileTransParameters(model: string): Record<string, unknown> {
  const params: Record<string, unknown> = {
    channel_id: [0],
    language_hints: ["zh", "en"],
    diarization_enabled: false,
  };
  if (/paraformer/i.test(String(model || ""))) {
    params.timestamp_alignment_enabled = true;
    params.disfluency_removal_enabled = false;
  }
  return params;
}

/**
 * Model to use on the synchronous base64 chat/completions fallback. Filetrans
 * models are async-only and invalid here, so they fall back to qwen3-asr-flash;
 * a configured sync Qwen-ASR model is passed through, anything else defaults.
 */
export function pickQwenFlashModel(model: string): string {
  const m = String(model || "");
  if (isAliyunFileTransModel(m)) return "qwen3-asr-flash";
  return /qwen.*asr/i.test(m) ? m : "qwen3-asr-flash";
}

/**
 * Public origin used to host temp audio for Paraformer ("" when unset/unsafe).
 * Prefers PUBLIC_BASE_URL, then falls back to BASE_URL when it is a public host
 * (so a production deploy behind its own domain needs no extra env). Loopback /
 * private origins are rejected — Paraformer cannot reach them, and we fall back
 * to Qwen3-ASR-Flash base64 instead.
 */
export function getPublicBaseUrl(): string {
  for (const candidate of [process.env.PUBLIC_BASE_URL, process.env.BASE_URL]) {
    const raw = String(candidate || "").trim().replace(/\/+$/, "");
    if (raw && isSafePublicHttpUrl(raw)) return raw;
  }
  return "";
}

/** Parse the downloadable file-transcription result JSON into timed segments (ms → s).
 *  The schema (transcripts[].sentences[].begin_time/end_time) is shared by Paraformer
 *  and the Qwen-Audio-ASR-Filetrans / Qwen3-ASR-Filetrans family. */
export function parseParaformerResult(json: any): { text: string; segments: TranscribedSegment[] } {
  const transcripts = Array.isArray(json?.transcripts) ? json.transcripts : [];
  const segments: TranscribedSegment[] = [];
  const texts: string[] = [];
  for (const t of transcripts) {
    const channelText = String(t?.text ?? "").trim();
    if (channelText) texts.push(channelText);
    const sentences = Array.isArray(t?.sentences) ? t.sentences : [];
    for (const s of sentences) {
      const content = String(s?.text ?? "").trim();
      if (!content) continue;
      const from = Number(s?.begin_time) || 0;
      const to = Number(s?.end_time) || from;
      segments.push({ from: from / 1000, to: to / 1000, content });
    }
  }
  segments.sort((a, b) => a.from - b.from);
  const text = texts.length ? texts.join("\n") : segments.map((s) => s.content).join("\n");
  return { text, segments };
}

/** Extract the transcript text from a Qwen3-ASR-Flash chat/completions response. */
export function parseQwenFlashContent(json: any): string {
  const content = json?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content.map((c: any) => (typeof c === "string" ? c : String(c?.text ?? ""))).join("").trim();
  }
  return "";
}

/**
 * Reason text for a failed async task. DashScope puts the explanation either on
 * the task (output.code/message) or on the subtask (results[].code/message);
 * without it the user only sees `subtask_status: "FAILED"` and no cause.
 */
export function describeFileTransFailure(output: any): string {
  const out = output || {};
  const results = Array.isArray(out.results) ? out.results : [];
  const failed = results.find((r: any) => r?.subtask_status === "FAILED") || results[0];
  const parts: string[] = [];
  for (const v of [out.code, out.message, failed?.code, failed?.message]) {
    const s = String(v ?? "").trim();
    if (s && !parts.includes(s)) parts.push(s);
  }
  const detail = parts.length ? parts.join(" ") : JSON.stringify(results.length ? results : out);
  return detail.slice(0, 300);
}

function cleanKey(apiKey: string): string {
  return String(apiKey || "").replace(/[\r\n\s]+/g, "").trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

interface RawResponse { status: number; text: string; }

function aliyunRequest(
  method: "GET" | "POST",
  url: string,
  headers: Record<string, string>,
  body?: string,
  timeout = 60000,
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    if (!isSafeUpstreamUrl(url)) {
      reject(new Error("不允许连接到该地址"));
      return;
    }
    const parsed = new URL(url);
    const mod = parsed.protocol === "https:" ? https : http;
    const req = mod.request(parsed, { method, headers, timeout }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode || 0, text: Buffer.concat(chunks).toString("utf-8") }));
    });
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(); reject(new Error("timeout")); });
    if (body) req.write(body);
    req.end();
  });
}

function parseJson(text: string, label: string): any {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label}响应解析失败: ${text.slice(0, 160)}`);
  }
}

async function submitFileTrans(origin: string, apiKey: string, fileUrl: string, model: string): Promise<string> {
  const url = `${origin}/api/v1/services/audio/asr/transcription`;
  const body = JSON.stringify({
    model,
    input: { file_urls: [fileUrl] },
    parameters: buildFileTransParameters(model),
  });
  const res = await aliyunRequest("POST", url, {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    "X-DashScope-Async": "enable",
  }, body, 60000);
  if (res.status >= 400) throw new Error(`阿里云 ASR 提交失败 HTTP ${res.status}: ${res.text.slice(0, 300)}`);
  const json = parseJson(res.text, "阿里云 ASR 提交");
  const taskId = json?.output?.task_id;
  if (!taskId) throw new Error(`阿里云 ASR 未返回 task_id: ${res.text.slice(0, 200)}`);
  return String(taskId);
}

/** Poll until SUCCEEDED/FAILED. GET is the documented curl method; fall back to POST on 405. */
async function pollFileTrans(origin: string, apiKey: string, taskId: string): Promise<any> {
  const url = `${origin}/api/v1/tasks/${taskId}`;
  const deadline = Date.now() + PARAFORMER_POLL_TIMEOUT_MS;
  let interval = 2000;
  while (Date.now() < deadline) {
    let res = await aliyunRequest("GET", url, {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    }, undefined, 30000);
    if (res.status === 405) {
      res = await aliyunRequest("POST", url, {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "X-DashScope-Async": "enable",
      }, "{}", 30000);
    }
    if (res.status >= 400) throw new Error(`阿里云 ASR 查询失败 HTTP ${res.status}: ${res.text.slice(0, 300)}`);
    const json = parseJson(res.text, "阿里云 ASR 查询");
    const status = String(json?.output?.task_status || "");
    if (status === "SUCCEEDED") return json.output;
    if (status === "FAILED" || status === "UNKNOWN" || status === "CANCELED") {
      throw new Error(`阿里云 ASR 任务失败 (${status}): ${describeFileTransFailure(json?.output)}`);
    }
    await sleep(interval);
    interval = Math.min(Math.round(interval * 1.5), 10000);
  }
  throw new Error("阿里云 ASR 任务超时（排队过久），请稍后重试");
}

async function downloadResultJson(url: string): Promise<any> {
  const res = await aliyunRequest("GET", url, {}, undefined, 60000);
  if (res.status >= 400) throw new Error(`下载阿里云转写结果失败 HTTP ${res.status}`);
  return parseJson(res.text, "阿里云转写结果");
}

/**
 * Whole-file async transcription with native timestamps, for the Paraformer /
 * *-filetrans family. The mp3 is served from `publicBaseUrl` at a token-gated
 * temp path for the duration of the task. The configured model is passed through
 * so qwen-audio-3.1-asr-flash-filetrans (and friends) run under their own name.
 */
export async function transcribeAliyunFile(
  filePath: string,
  config: WhisperConfig,
  publicBaseUrl: string,
): Promise<{ text: string; segments: TranscribedSegment[] }> {
  const origin = aliyunOrigin(config.baseUrl);
  const apiKey = cleanKey(config.apiKey);
  const model = isAliyunFileTransModel(config.model) ? config.model : "paraformer-v2";
  const token = registerTempAudio(filePath);
  try {
    const fileUrl = `${publicBaseUrl.replace(/\/+$/, "")}/asr-audio/${token}`;
    const taskId = await submitFileTrans(origin, apiKey, fileUrl, model);
    const output = await pollFileTrans(origin, apiKey, taskId);
    const results = Array.isArray(output?.results) ? output.results : [];
    const ok = results.find((r: any) => r?.transcription_url && r?.subtask_status !== "FAILED");
    if (!ok) throw new Error(`阿里云 ASR 转写失败: ${describeFileTransFailure(output)}`);
    const json = await downloadResultJson(String(ok.transcription_url));
    return parseParaformerResult(json);
  } finally {
    unregisterTempAudio(token);
  }
}

/** Single ≤5min Qwen3-ASR-Flash request via inline base64 (no public URL needed). */
export async function transcribeQwenFlashFile(
  filePath: string,
  config: WhisperConfig,
): Promise<{ text: string; segments?: TranscribedSegment[] }> {
  const origin = aliyunOrigin(config.baseUrl);
  const apiKey = cleanKey(config.apiKey);
  const model = pickQwenFlashModel(config.model);
  const b64 = fs.readFileSync(filePath).toString("base64");
  if (b64.length > QWEN_ASR_MAX_BASE64_BYTES) {
    throw new Error(`音频过大（编码后 ${Math.ceil(b64.length / 1024 / 1024)}MB），超过阿里云 Qwen-ASR 10MB 限制，请缩短分片`);
  }
  const url = `${origin}/compatible-mode/v1/chat/completions`;
  const body = JSON.stringify({
    model,
    messages: [{ role: "user", content: [{ type: "input_audio", input_audio: { data: `data:audio/mpeg;base64,${b64}` } }] }],
    stream: false,
    asr_options: { enable_itn: true },
  });
  const res = await aliyunRequest("POST", url, {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  }, body, 120000);
  if (res.status >= 400) throw new Error(`阿里云 Qwen-ASR HTTP ${res.status}: ${res.text.slice(0, 300)}`);
  const json = parseJson(res.text, "阿里云 Qwen-ASR");
  return { text: parseQwenFlashContent(json) };
}