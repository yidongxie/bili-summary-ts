/** Async task queue for summarize jobs + SSE progress */

import { Router, Request, Response } from "express";
import Database from "better-sqlite3";
import crypto from "crypto";
import { extractVideoId as extractBilibiliVideoId, fetchVideoInfo as fetchBilibiliVideoInfo, segmentsToParagraphs, fetchPageList, isBilibiliUrl } from "../bilibili/api";
import { isXiaoyuzhouUrl, extractEpisodeId, fetchEpisodeInfo } from "../xiaoyuzhou/api";
import { isYtDlpAvailable, extractVideoInfo as extractWithYtDlp, extractVideoStreamUrl, isUrlSupported, getPlatformName, validateUrl } from "../common/YtDlpExtractor";
import { transcribeBilibiliAudio, transcribeAudioUrl, transcribeLocalMedia } from "../whisper/transcribe";
import { summarizeText, suggestTags, generateChapters, SummaryMode } from "../llm/summarize";
import { enforceRateLimit } from "../common/rateLimit";
import { isPrivateEndpoint, assertSafePublicUrl } from "../common/urlSafety";
import { getDecryptedConfig } from "./configStore";
import { downloadWithDouyinDownloader, isDouyinDownloaderAvailable, cleanupDouyinMedia } from "../common/DouyinDownloaderFallback";
import { formatDuration, dateKeyTz } from "../common/date";
import { extractSessdata, resolveVideoStreamUrl } from "../routes/download";
import { getVisionConfig, extractKeyframes, analyzeFrames, cleanupFrames } from "../vision/analyze";

const MAX_DAILY_SUMMARIES = parseInt(process.env.MAX_DAILY_SUMMARIES || "10", 10);
const MAX_SUBTITLE_CHARS = parseInt(process.env.MAX_SUBTITLE_CHARS || "60000", 10);
const MAX_CONCURRENT_TASKS = Math.max(1, parseInt(process.env.MAX_CONCURRENT_TASKS || "2", 10));
const MAX_PENDING_TASKS_PER_USER = Math.max(1, parseInt(process.env.MAX_PENDING_TASKS_PER_USER || "5", 10));
const MAX_MEDIA_DURATION_SECONDS = Math.max(60, parseInt(process.env.MAX_MEDIA_DURATION_SECONDS || "10800", 10));
const TASK_TIMEOUT_MS = Math.max(60000, parseInt(process.env.TASK_TIMEOUT_MS || String(30 * 60 * 1000), 10));

const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();

interface Task {
  id: string;
  userId: number;
  userEmail: string;
  status: "pending" | "running" | "done" | "error";
  progress: string;
  result?: any;
  error?: string;
  createdAt: number;
  url: string;
  body: any;
  // All live SSE connections for this task — multiple tabs may subscribe at once.
  subscribers: Set<Response>;
  charged?: boolean; // whether this task consumed a daily-usage quota
  cancelled?: boolean; // set by the cancel endpoint; pipeline aborts at next checkpoint
}

const tasks = new Map<string, Task>();
const userTasks = new Map<number, string[]>(); // userId -> taskIds
const queuedTaskIds: string[] = [];
let activeTaskCount = 0;

function startQueuedTasks(db: Database.Database) {
  while (activeTaskCount < MAX_CONCURRENT_TASKS && queuedTaskIds.length > 0) {
    const id = queuedTaskIds.shift()!;
    const task = tasks.get(id);
    if (!task || task.status !== "pending") continue;
    activeTaskCount += 1;
    setImmediate(async () => {
      try {
        await runTask(db, task, task.url, task.body);
      } finally {
        activeTaskCount = Math.max(0, activeTaskCount - 1);
        startQueuedTasks(db);
      }
    });
  }
}

function enqueueTask(db: Database.Database, task: Task) {
  queuedTaskIds.push(task.id);
  startQueuedTasks(db);
}

function loadPersistedTask(db: Database.Database, id: string): Task | null {
  const row = db.prepare("SELECT * FROM summary_tasks WHERE id = ?").get(id) as any;
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    userEmail: row.user_email,
    status: row.status,
    progress: row.progress,
    charged: !!row.charged,
    result: row.result_json ? JSON.parse(row.result_json) : undefined,
    error: row.error || undefined,
    createdAt: row.created_at,
    url: "",
    body: {},
    subscribers: new Set(),
  };
}

function updateProgress(db: Database.Database, task: Task, progress: string) {
  if (task.cancelled) throw new Error("任务已取消");
  task.progress = progress;
  // Narrow write: only progress and updated_at
  db.prepare("UPDATE summary_tasks SET progress = ?, updated_at = ? WHERE id = ?").run(progress, Date.now(), task.id);
  sendSSE(task, "status", { status: task.status, progress: task.progress });
}

function failTask(db: Database.Database, task: Task, error: string) {
  task.error = error;
  task.status = "error";
  task.progress = "";
  db.prepare("UPDATE summary_tasks SET status = 'error', progress = '', error = ?, updated_at = ? WHERE id = ?").run(error, Date.now(), task.id);
  sendSSE(task, "error", { error: task.error });
}

function completeTask(db: Database.Database, task: Task, result: any) {
  if (task.cancelled) return; // never resurrect a cancelled task
  task.status = "done";
  task.result = result;
  task.progress = "完成";
  db.prepare(
    "UPDATE summary_tasks SET status = 'done', progress = '完成', result_json = ?, updated_at = ? WHERE id = ?"
  ).run(JSON.stringify(result), Date.now(), task.id);
  sendSSE(task, "complete", result);
}

function getOrCreateTaskId(db: Database.Database, userId: number, userEmail: string, url: string, body: any, charged: boolean): string {
  const id = crypto.randomUUID();
  const task: Task = {
    id,
    userId,
    userEmail,
    status: "pending",
    progress: "排队中…",
    createdAt: Date.now(),
    url,
    body,
    subscribers: new Set(),
    charged,
  };
  tasks.set(id, task);
  if (!userTasks.has(userId)) userTasks.set(userId, []);
  const list = userTasks.get(userId)!;
  while (list.length >= 10) {
    const old = list[0];
    const oldTask = tasks.get(old);
    if (oldTask && (oldTask.status === "pending" || oldTask.status === "running")) break;
    list.shift();
    tasks.delete(old);
    db.prepare("DELETE FROM summary_tasks WHERE id = ? AND status IN ('done', 'error')").run(old);
  }
  list.push(id);
  db.prepare(
    "INSERT INTO summary_tasks (id, user_id, user_email, status, progress, charged, created_at, updated_at) VALUES (?, ?, ?, 'pending', '排队中…', ?, ?, ?)"
  ).run(id, userId, userEmail, charged ? 1 : 0, task.createdAt, Date.now());
  return id;
}

function countActiveUserTasks(userId: number): number {
  let count = 0;
  for (const task of tasks.values()) {
    if (task.userId === userId && (task.status === "pending" || task.status === "running")) count += 1;
  }
  return count;
}

function chargeDailyUsage(db: Database.Database, userId: number, userEmail: string): { ok: boolean; charged: boolean } {
  if (ADMIN_EMAIL && userEmail === ADMIN_EMAIL) return { ok: true, charged: false };
  const today = dateKeyTz();
  const row = db
    .prepare("SELECT summarize_count FROM daily_usage WHERE user_id = ? AND date = ?")
    .get(userId, today) as { summarize_count?: number } | undefined;
  if ((row?.summarize_count || 0) >= MAX_DAILY_SUMMARIES) return { ok: false, charged: false };
  db.prepare(
    `INSERT INTO daily_usage (user_id, date, summarize_count) VALUES (?, ?, 1)
     ON CONFLICT(user_id, date) DO UPDATE SET summarize_count = summarize_count + 1`
  ).run(userId, today);
  return { ok: true, charged: true };
}

function refundDailyUsage(db: Database.Database, userId: number, chargedAt: number) {
  // Refund against the day the task was charged (derived from createdAt) so a
  // cancel or restart that crosses midnight still hits the right row.
  const date = dateKeyTz(chargedAt);
  db.prepare(
    `UPDATE daily_usage SET summarize_count = MAX(0, summarize_count - 1) WHERE user_id = ? AND date = ?`
  ).run(userId, date);
}

function assertDurationWithinLimit(duration: number | undefined, label = "内容") {
  if (duration && duration > MAX_MEDIA_DURATION_SECONDS) {
    throw new Error(`${label}时长超过限制（最长 ${Math.floor(MAX_MEDIA_DURATION_SECONDS / 60)} 分钟）`);
  }
}

function sendSSE(task: Task, event: string, data: any) {
  if (!task.subscribers.size) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of [...task.subscribers]) {
    if (res.writableEnded) { task.subscribers.delete(res); continue; }
    try {
      res.write(payload);
    } catch {
      task.subscribers.delete(res);
    }
  }
}

export function createTaskRouter(db: Database.Database): Router {
  const router = Router();

  // SSE endpoint
  router.get("/api/tasks/:id/events", (req: Request, res: Response) => {
    let task = tasks.get(req.params.id);
    if (!task) {
      const persisted = loadPersistedTask(db, req.params.id);
      if (persisted) {
        // Only cache non-terminal tasks in memory to avoid stale res references
        if (persisted.status === "pending" || persisted.status === "running") {
          tasks.set(persisted.id, persisted);
        }
        task = persisted;
      }
    }
    if (!task) {
      res.status(404).json({ success: false, error: "任务不存在" });
      return;
    }
    const userId = req.user?.id;
    if (!userId || task.userId !== userId) {
      res.status(403).json({ success: false, error: "无权访问此任务" });
      return;
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    task.subscribers.add(res);

    // Send current state
    sendSSE(task, "status", { status: task.status, progress: task.progress });

    // If already done or error, send result and close
    if (task.status === "done" || task.status === "error") {
      if (task.status === "done") sendSSE(task, "complete", task.result);
      else sendSSE(task, "error", { error: task.error });
      task.subscribers.delete(res);
      res.end();
      return;
    }

    const heartbeat = setInterval(() => {
      if (res.writableEnded) {
        clearInterval(heartbeat);
        task.subscribers.delete(res);
        return;
      }
      try { res.write(`: heartbeat\n\n`); } catch { clearInterval(heartbeat); task.subscribers.delete(res); }
    }, 25000);

    req.on("close", () => {
      clearInterval(heartbeat);
      task.subscribers.delete(res);
    });
  });

  // Polling endpoint for mini programs (no SSE support)
  router.get("/api/tasks/:id/poll", (req: Request, res: Response) => {
    let task = tasks.get(req.params.id);
    if (!task) {
      const persisted = loadPersistedTask(db, req.params.id);
      if (persisted) task = persisted;
    }
    if (!task) { res.status(404).json({ success: false, error: "任务不存在" }); return; }

    const userId = req.user?.id;
    if (!userId || task.userId !== userId) {
      res.status(403).json({ success: false, error: "无权访问此任务" });
      return;
    }

    const row = db.prepare("SELECT status, progress, result_json, error FROM summary_tasks WHERE id = ?").get(task.id) as any;
    if (row?.status === "done") {
      res.json({ status: "done", ...JSON.parse(row.result_json || "{}") });
    } else if (row?.status === "error") {
      res.json({ status: "error", error: row.error || "任务失败" });
    } else {
      res.json({ status: row?.status || "pending", progress: row?.progress || "处理中…" });
    }
  });

  // Cancel a pending/running task (also refunds the daily quota when charged)
  router.post("/api/tasks/:id/cancel", (req: Request, res: Response) => {
    const userId = req.user?.id;
    if (!userId) { res.status(401).json({ success: false, error: "请先登录" }); return; }
    let task = tasks.get(req.params.id);
    if (!task) {
      const persisted = loadPersistedTask(db, req.params.id);
      if (persisted && persisted.userId === userId) task = persisted;
    }
    if (!task || task.userId !== userId) {
      res.status(404).json({ success: false, error: "任务不存在" });
      return;
    }
    if (task.status === "done" || task.status === "error") {
      res.json({ success: true, status: task.status });
      return;
    }
    task.cancelled = true;
    if (task.status === "pending") {
      const idx = queuedTaskIds.indexOf(task.id);
      if (idx >= 0) queuedTaskIds.splice(idx, 1);
    }
    if (task.charged) refundDailyUsage(db, task.userId, task.createdAt);
    failTask(db, task, "任务已取消");
    res.json({ success: true });
  });

  // Submit task
  router.post("/api/tasks/summarize", async (req: Request, res: Response) => {
    const userId = req.user?.id;
    const userEmail = req.user?.email || "";
    if (!userId) {
      res.status(401).json({ success: false, error: "请先登录" });
      return;
    }

    if (!enforceRateLimit(req, res, "task", 20, 60 * 60 * 1000, String(userId))) return;

    const url = String(req.body.url || "").trim();
    if (!url) { res.json({ success: false, error: "请输入视频链接" }); return; }

    const submitted = submitSummaryTask(db, userId, userEmail, url, req.body);
    if (!submitted.ok) {
      res.status(429).json({ success: false, error: submitted.error });
      return;
    }

    res.json({ success: true, task_id: submitted.task_id });
  });

  return router;
}

/** Submit a summarize task programmatically (shared by the HTTP route and MCP). */
export function submitSummaryTask(
  db: Database.Database,
  userId: number,
  userEmail: string,
  url: string,
  body: any,
): { ok: boolean; error?: string; task_id?: string } {
  if (countActiveUserTasks(userId) >= MAX_PENDING_TASKS_PER_USER) {
    return { ok: false, error: `排队任务过多，请等待当前任务完成后再提交` };
  }
  const charge = chargeDailyUsage(db, userId, userEmail);
  if (!charge.ok) {
    return { ok: false, error: `今日总结次数已达上限（${MAX_DAILY_SUMMARIES} 次）` };
  }
  const taskId = getOrCreateTaskId(db, userId, userEmail, url, body, charge.charged);
  const task = tasks.get(taskId)!;
  enqueueTask(db, task);
  return { ok: true, task_id: taskId };
}

/** Read a task's status/result from the DB (polling; also used by MCP). */
export function getSummaryTask(
  db: Database.Database,
  taskId: string,
  userId: number,
): { status: string; result?: any; error?: string; progress?: string } | null {
  const row = db.prepare("SELECT status, progress, result_json, error FROM summary_tasks WHERE id = ? AND user_id = ?").get(taskId, userId) as any;
  if (!row) return null;
  if (row.status === "done") return { status: "done", result: JSON.parse(row.result_json || "{}") };
  if (row.status === "error") return { status: "error", error: row.error || "任务失败" };
  return { status: row.status || "pending", progress: row.progress || "" };
}

/** Get whisper config with admin fallback */
function getWhisperConfig(db: Database.Database, userEmail: string, body: any, config: any) {
  let whisperApiKey = String(body.whisper_api_key || config.whisper_api_key || "").trim();
  let whisperBaseUrl = String(body.whisper_base_url || config.whisper_base_url || "https://dashscope.aliyuncs.com/api/v1").trim();
  let whisperModel = String(body.whisper_model || config.whisper_model || "qwen-audio-3.1-asr-flash-filetrans").trim();

  if (!whisperApiKey && ADMIN_EMAIL && userEmail !== ADMIN_EMAIL) {
    const adminRow = db
      .prepare("SELECT id FROM users WHERE email = ?")
      .get(ADMIN_EMAIL) as { id?: number } | undefined;
    if (adminRow?.id) {
      const adminConfig = getDecryptedConfig(db, adminRow.id);
      if (adminConfig.whisper_api_key) {
        whisperApiKey = adminConfig.whisper_api_key;
        // Always use the admin's baseUrl/model with the admin's key, so the key
        // can never be sent to a user-controlled endpoint.
        whisperBaseUrl = adminConfig.whisper_base_url || whisperBaseUrl;
        whisperModel = adminConfig.whisper_model || whisperModel;
      }
    }
  }

  // Final fallback: a server-managed key from the environment, paired with a
  // trusted base URL/model so the internal key can't leak to user endpoints.
  if (!whisperApiKey) {
    const envKey = String(process.env.WHISPER_API_KEY || "").replace(/[\r\n\s]+/g, "").trim();
    if (envKey) {
      whisperApiKey = envKey;
      whisperBaseUrl = String(process.env.WHISPER_BASE_URL || "https://dashscope.aliyuncs.com/api/v1").trim();
      whisperModel = String(process.env.WHISPER_MODEL || "qwen-audio-3.1-asr-flash-filetrans").trim();
    }
  }

  // Self-hosted ASR (e.g. local FunASR) needs no API key — send a dummy one so
  // the request still goes out; the local server ignores Authorization.
  if (!whisperApiKey && isPrivateEndpoint(whisperBaseUrl)) {
    whisperApiKey = "local";
  }

  return { apiKey: whisperApiKey, baseUrl: whisperBaseUrl, model: whisperModel };
}

/** Process Bilibili video */
async function processBilibili(
  db: Database.Database,
  task: Task,
  url: string,
  whisperConfig: { apiKey: string; baseUrl: string; model: string },
  llmConfig: { apiKey: string; baseUrl: string; model: string },
  mode: SummaryMode
) {
  const videoId = await extractBilibiliVideoId(url);
  // Reuse the user's B站 cookies for every metadata/stream request — without
  // SESSDATA the API can answer with an HTML risk-control page (HTTP 412).
  const sessdata = extractSessdata(getDecryptedConfig(db, task.userId).yt_dlp_cookies || "");

  updateProgress(db, task, "获取视频元数据…");
  const info = await fetchBilibiliVideoInfo(videoId, sessdata);
  assertDurationWithinLimit(info.duration, "视频");
  const bvid = info.bvid;
  const cid = info.cid;

  const pages = await fetchPageList(bvid, sessdata);
  const correctCid = pages.length && pages[0].cid ? pages[0].cid : cid;
  if (correctCid !== cid) console.log("[cid] pagelist cid=%d differs from view cid=%d, using pagelist", correctCid, cid);

  if (!whisperConfig.apiKey) {
    throw new Error("请先在设置中填写 Whisper API Key");
  }
  if (!correctCid) {
    throw new Error("无法获取视频音频信息，请稍后重试");
  }

  updateProgress(db, task, "语音转写中…");
  const whisperResult = await transcribeBilibiliAudio(bvid, correctCid, whisperConfig, sessdata);
  let subtitles = whisperResult.segments?.length
    ? whisperResult.segments
    : whisperResult.text ? [{ from: 0, to: info.duration, content: whisperResult.text }] : [];

  if (!subtitles.length) {
    throw new Error("未能获取转写内容，请稍后重试");
  }

  let transcript = segmentsToParagraphs(subtitles).map((p: any) => p.content).join("\n\n");
  let transcriptTruncated = false;
  let originalTranscriptLength = transcript.length;

  if (transcript.length > MAX_SUBTITLE_CHARS) {
    transcriptTruncated = true;
    const head = Math.floor(MAX_SUBTITLE_CHARS * 0.7);
    const tail = MAX_SUBTITLE_CHARS - head;
    transcript =
      transcript.slice(0, head) +
      `\n\n[字幕过长，中间部分已省略 / Subtitle truncated, middle omitted]\n\n` +
      transcript.slice(-tail);
    updateProgress(db, task, `字幕过长（${originalTranscriptLength} 字），已自动截取前后共 ${MAX_SUBTITLE_CHARS} 字进行总结…`);
  }

  if (!transcript) {
    throw new Error("未能获取转写内容，请稍后重试");
  }

  updateProgress(db, task, "AI 总结中…");
  let summary = await summarizeText(transcript, llmConfig, mode, {
    title: info.title,
    author: info.author,
    duration: formatDuration(info.duration),
  }, subtitles);

  // Visual understanding (opt-in via vision_model config). Only Bilibili for
  // now — we already resolve its video stream. Failures are non-fatal.
  const visionConfig = getVisionConfig(db, task.userId);
  if (visionConfig) {
    try {
      const videoUrl = await resolveVideoStreamUrl(bvid, correctCid, sessdata);
      if (videoUrl) {
        updateProgress(db, task, "分析视频画面…");
        const frames = await extractKeyframes(videoUrl, info.duration, 5, {
          Referer: "https://www.bilibili.com",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        });
        try {
          const visual = await analyzeFrames(frames, visionConfig, { title: info.title, author: info.author });
          if (visual.trim()) summary += `\n\n## 画面内容\n${visual.trim()}`;
        } finally {
          cleanupFrames(frames);
        }
      }
    } catch (err: any) {
      console.warn("[vision] analyze failed:", err?.message || err);
    }
  }

  if (transcriptTruncated) summary += `\n\n> 字幕过长（${originalTranscriptLength} 字），本总结基于截取后的 ${MAX_SUBTITLE_CHARS} 字内容生成。`;

  updateProgress(db, task, "生成标签…");
  const suggestedTags = await suggestTags(info.title, info.author, summary, llmConfig);

  const subtitleSegments = subtitles
    .filter((s: any) => s.content?.trim())
    .map((s: any) => ({ from: s.from, to: s.to, content: s.content.trim() }));

  const chapters = await generateChapters(subtitles, llmConfig, info.duration);

  return {
    type: "bilibili" as const,
    video: { title: info.title, author: info.author, duration: info.duration, bvid, link: `https://www.bilibili.com/video/${bvid}`, pic: info.pic },
    subtitle_count: subtitles.length,
    transcript_source: "whisper" as const,
    subtitle_segments: subtitleSegments,
    chapters,
    transcript,
    summary,
    mode,
    suggested_tags: suggestedTags,
  };
}

/** Process Xiaoyuzhou podcast */
async function processXiaoyuzhou(
  db: Database.Database,
  task: Task,
  url: string,
  whisperConfig: { apiKey: string; baseUrl: string; model: string },
  llmConfig: { apiKey: string; baseUrl: string; model: string },
  mode: SummaryMode
) {
  const episodeId = await extractEpisodeId(url);

  updateProgress(db, task, "获取播客元数据…");
  const episode = await fetchEpisodeInfo(episodeId, url);
  assertDurationWithinLimit(episode.duration, "播客");

  if (!whisperConfig.apiKey) {
    throw new Error("请先在设置中填写 Whisper API Key");
  }
  if (!episode.audioUrl) {
    throw new Error("无法获取播客音频链接");
  }
  // Second-order SSRF guard: the audio URL comes from a third-party page.
  await assertSafePublicUrl(episode.audioUrl);

  updateProgress(db, task, "语音转写中…");
  const whisperResult = await transcribeAudioUrl(episode.audioUrl, whisperConfig);
  let subtitles = whisperResult.segments?.length
    ? whisperResult.segments
    : whisperResult.text ? [{ from: 0, to: episode.duration || 0, content: whisperResult.text }] : [];

  if (!subtitles.length) {
    throw new Error("未能获取转写内容，请稍后重试");
  }

  let transcript = segmentsToParagraphs(subtitles).map((p: any) => p.content).join("\n\n");
  let transcriptTruncated = false;
  let originalTranscriptLength = transcript.length;

  if (transcript.length > MAX_SUBTITLE_CHARS) {
    transcriptTruncated = true;
    const head = Math.floor(MAX_SUBTITLE_CHARS * 0.7);
    const tail = MAX_SUBTITLE_CHARS - head;
    transcript =
      transcript.slice(0, head) +
      `\n\n[内容过长，中间部分已省略 / Content truncated, middle omitted]\n\n` +
      transcript.slice(-tail);
    updateProgress(db, task, `内容过长（${originalTranscriptLength} 字），已自动截取前后共 ${MAX_SUBTITLE_CHARS} 字进行总结…`);
  }

  if (!transcript) {
    throw new Error("未能获取转写内容，请稍后重试");
  }

  updateProgress(db, task, "AI 总结中…");
  let summary = await summarizeText(transcript, llmConfig, mode, {
    title: episode.title,
    author: episode.author,
    duration: formatDuration(episode.duration || 0),
  }, subtitles);
  if (transcriptTruncated) summary += `\n\n> 内容过长（${originalTranscriptLength} 字），本总结基于截取后的 ${MAX_SUBTITLE_CHARS} 字内容生成。`;

  updateProgress(db, task, "生成标签…");
  const suggestedTags = await suggestTags(episode.title, episode.author, summary, llmConfig);

  const subtitleSegments = subtitles
    .filter((s: any) => s.content?.trim())
    .map((s: any) => ({ from: s.from, to: s.to, content: s.content.trim() }));

  const chapters = await generateChapters(subtitles, llmConfig, episode.duration);

  return {
    type: "xiaoyuzhou" as const,
    podcast: { title: episode.title, author: episode.author, podcastName: episode.podcastName, duration: episode.duration, id: episodeId, link: episode.episodeUrl, cover: episode.coverUrl, audioUrl: episode.audioUrl },
    subtitle_count: subtitles.length,
    transcript_source: "whisper" as const,
    subtitle_segments: subtitleSegments,
    chapters,
    transcript,
    summary,
    mode,
    suggested_tags: suggestedTags,
  };
}

/**
 * 使用 yt-dlp 处理通用视频（支持抖音、小红书、YouTube 等 1000+ 网站）
 */
async function processWithYtDlp(
  db: Database.Database,
  task: Task,
  url: string,
  whisperConfig: { apiKey: string; baseUrl: string; model: string },
  llmConfig: { apiKey: string; baseUrl: string; model: string },
  mode: SummaryMode,
  ytDlpCookies = ""
) {
  if (!whisperConfig.apiKey) {
    throw new Error("请先在设置中填写 Whisper API Key");
  }

  // 验证 URL 格式并清理
  const validation = validateUrl(url);
  if (!validation.valid) {
    throw new Error(validation.message || "链接格式不正确");
  }

  // 使用清理后的 URL
  const cleanedUrl = validation.cleanedUrl || url;

  updateProgress(db, task, "正在获取视频信息…");
  let videoInfo;
  try {
    videoInfo = await extractWithYtDlp(cleanedUrl, ytDlpCookies);
  } catch (error: any) {
    // 给出更友好的错误提示
    let message = error.message || "视频提取失败";
    if (/unsupported.*url/i.test(message) || /generic.*information/i.test(message)) {
      message = "无法识别此链接，请使用手机端分享的链接（不要使用网页版链接）";
    } else if (/network|connect|timed?out/i.test(message)) {
      message = "网络连接超时，请检查网络或稍后重试";
    }
    throw new Error(message);
  }

  assertDurationWithinLimit(videoInfo.duration, "视频");

  if (!videoInfo.audioUrl) {
    throw new Error(`无法获取 ${getPlatformName(videoInfo.platform)} 视频音频链接，请尝试其他平台或稍后重试`);
  }
  // Second-order SSRF guard: extractor output may point anywhere.
  await assertSafePublicUrl(videoInfo.audioUrl);

  updateProgress(db, task, "语音转写中…");
  const whisperResult = await transcribeAudioUrl(videoInfo.audioUrl, whisperConfig);
  let subtitles = whisperResult.segments?.length
    ? whisperResult.segments
    : whisperResult.text ? [{ from: 0, to: videoInfo.duration || 0, content: whisperResult.text }] : [];

  if (!subtitles.length) {
    throw new Error("未能获取转写内容，请稍后重试");
  }

  let transcript = segmentsToParagraphs(subtitles).map((p: any) => p.content).join("\n\n");
  let transcriptTruncated = false;
  let originalTranscriptLength = transcript.length;

  if (transcript.length > MAX_SUBTITLE_CHARS) {
    transcriptTruncated = true;
    const head = Math.floor(MAX_SUBTITLE_CHARS * 0.7);
    const tail = MAX_SUBTITLE_CHARS - head;
    transcript =
      transcript.slice(0, head) +
      `\n\n[内容过长，中间部分已省略 / Content truncated, middle omitted]\n\n` +
      transcript.slice(-tail);
    updateProgress(db, task, `内容过长（${originalTranscriptLength} 字），已自动截取前后共 ${MAX_SUBTITLE_CHARS} 字进行总结…`);
  }

  if (!transcript) {
    throw new Error("未能获取转写内容，请稍后重试");
  }

  updateProgress(db, task, "AI 总结中…");
  let summary = await summarizeText(transcript, llmConfig, mode, {
    title: videoInfo.title,
    author: videoInfo.author,
    duration: formatDuration(videoInfo.duration || 0),
  }, subtitles);

  // Visual understanding (opt-in) for yt-dlp platforms (douyin/xiaohongshu/YouTube…).
  const visionConfig = getVisionConfig(db, task.userId);
  if (visionConfig) {
    try {
      const videoUrl = await extractVideoStreamUrl(cleanedUrl, ytDlpCookies);
      if (videoUrl) {
        updateProgress(db, task, "分析视频画面…");
        const frames = await extractKeyframes(videoUrl, videoInfo.duration || 0, 5);
        try {
          const visual = await analyzeFrames(frames, visionConfig, { title: videoInfo.title, author: videoInfo.author });
          if (visual.trim()) summary += `\n\n## 画面内容\n${visual.trim()}`;
        } finally {
          cleanupFrames(frames);
        }
      }
    } catch (err: any) {
      console.warn("[vision] analyze failed:", err?.message || err);
    }
  }

  if (transcriptTruncated) summary += `\n\n> 内容过长（${originalTranscriptLength} 字），本总结基于截取后的 ${MAX_SUBTITLE_CHARS} 字内容生成。`;

  updateProgress(db, task, "生成标签…");
  const suggestedTags = await suggestTags(videoInfo.title, videoInfo.author, summary, llmConfig);

  const subtitleSegments = subtitles
    .filter((s: any) => s.content?.trim())
    .map((s: any) => ({ from: s.from, to: s.to, content: s.content.trim() }));

  const chapters = await generateChapters(subtitles, llmConfig, videoInfo.duration);

  // 返回类型根据平台判断
  const type = videoInfo.platform as any;
  const isAudio = /xiaoyuzhou|podcast|fm/i.test(videoInfo.platform);

  if (isAudio) {
    return {
      type: "xiaoyuzhou" as const,
      podcast: {
        title: videoInfo.title,
        author: videoInfo.author,
        podcastName: getPlatformName(videoInfo.platform),
        duration: videoInfo.duration || 0,
        id: url,
        link: videoInfo.webpageUrl,
        cover: videoInfo.coverUrl,
        audioUrl: videoInfo.audioUrl,
      },
      subtitle_count: subtitles.length,
      transcript_source: "whisper" as const,
      subtitle_segments: subtitleSegments,
      chapters,
      transcript,
      summary,
      mode,
      suggested_tags: suggestedTags,
    };
  }

  return {
    type,
    video: {
      title: videoInfo.title,
      author: videoInfo.author,
      duration: videoInfo.duration || 0,
      // Never expose the signed upstream audio URL (or any server path) as bvid.
      bvid: "",
      link: videoInfo.webpageUrl,
      pic: videoInfo.coverUrl,
    },
    subtitle_count: subtitles.length,
    transcript_source: "whisper" as const,
    subtitle_segments: subtitleSegments,
    chapters,
    transcript,
    summary,
    mode,
    suggested_tags: suggestedTags,
  };
}

async function processWithDouyinDownloader(
  db: Database.Database,
  task: Task,
  url: string,
  whisperConfig: { apiKey: string; baseUrl: string; model: string },
  llmConfig: { apiKey: string; baseUrl: string; model: string },
  mode: SummaryMode
) {
  if (!whisperConfig.apiKey) throw new Error("请先在设置中填写 Whisper API Key");

  updateProgress(db, task, "抖音专用解析中…");
  const media = await downloadWithDouyinDownloader(url);
  try {
    updateProgress(db, task, "语音转写中…");
    const whisperResult = await transcribeLocalMedia(media.filePath, whisperConfig);
    const subtitles = whisperResult.segments?.length
      ? whisperResult.segments
      : whisperResult.text ? [{ from: 0, to: 0, content: whisperResult.text }] : [];
    if (!subtitles.length) throw new Error("未能获取转写内容，请稍后重试");

    let transcript = segmentsToParagraphs(subtitles).map((p: any) => p.content).join("\n\n");
    let transcriptTruncated = false;
    const originalTranscriptLength = transcript.length;
    if (transcript.length > MAX_SUBTITLE_CHARS) {
      transcriptTruncated = true;
      const head = Math.floor(MAX_SUBTITLE_CHARS * 0.7);
      const tail = MAX_SUBTITLE_CHARS - head;
      transcript = transcript.slice(0, head) + `\n\n[内容过长，中间部分已省略 / Content truncated, middle omitted]\n\n` + transcript.slice(-tail);
      updateProgress(db, task, `内容过长（${originalTranscriptLength} 字），已自动截取前后共 ${MAX_SUBTITLE_CHARS} 字进行总结…`);
    }

    updateProgress(db, task, "AI 总结中…");
    let summary = await summarizeText(transcript, llmConfig, mode, {
      title: media.title,
      author: media.author,
      duration: '未知',
    }, subtitles);

    // Visual understanding (opt-in) from the locally-downloaded douyin file.
    const visionConfig = getVisionConfig(db, task.userId);
    if (visionConfig && media.filePath) {
      try {
        updateProgress(db, task, "分析视频画面…");
        const frames = await extractKeyframes(media.filePath, 0, 5);
        try {
          const visual = await analyzeFrames(frames, visionConfig, { title: media.title, author: media.author });
          if (visual.trim()) summary += `\n\n## 画面内容\n${visual.trim()}`;
        } finally {
          cleanupFrames(frames);
        }
      } catch (err: any) {
        console.warn("[vision] analyze failed:", err?.message || err);
      }
    }

    if (transcriptTruncated) summary += `\n\n> 内容过长（${originalTranscriptLength} 字），本总结基于截取后的 ${MAX_SUBTITLE_CHARS} 字内容生成。`;

    updateProgress(db, task, "生成标签…");
    const suggestedTags = await suggestTags(media.title, media.author, summary, llmConfig);
    const subtitleSegments = subtitles
      .filter((seg: any) => seg.content?.trim())
      .map((seg: any) => ({ from: seg.from, to: seg.to, content: seg.content.trim() }));

    const chapters = await generateChapters(subtitles, llmConfig, 0);

    return {
      type: "douyin" as const,
      video: {
        title: media.title,
        author: media.author,
        duration: 0,
        // Never expose server-local paths (or signed media URLs) as bvid.
        bvid: "",
        link: media.webpageUrl,
        pic: "",
      },
      subtitle_count: subtitles.length,
      transcript_source: "whisper" as const,
      subtitle_segments: subtitleSegments,
      chapters,
      transcript,
      summary,
      mode,
      suggested_tags: suggestedTags,
    };
  } finally {
    // The downloaded file can be large; remove it and its per-video folder
    // whether the pipeline succeeded or not.
    cleanupDouyinMedia(media.filePath);
  }
}

async function runTask(
  db: Database.Database,
  task: Task,
  url: string,
  body: any
) {
  try {
    task.status = "running";
    db.prepare("UPDATE summary_tasks SET status = 'running', updated_at = ? WHERE id = ?").run(Date.now(), task.id);
    updateProgress(db, task, "获取信息…");

    // Watchdog: a hung upstream (ffmpeg, socket, LLM stream) must never pin a
    // task slot forever. The underlying pipeline is not abortable mid-flight,
    // so on timeout we mark the task failed and let the orphan settle silently.
    let timer: NodeJS.Timeout | undefined;
    const watchdog = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`任务超时（超过 ${Math.round(TASK_TIMEOUT_MS / 60000)} 分钟），已自动终止`)),
        TASK_TIMEOUT_MS,
      );
      timer.unref?.();
    });
    try {
      const result = await Promise.race([processTask(db, task, url, body), watchdog]);
      if (!task.cancelled) completeTask(db, task, result);
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch (err: any) {
    console.error("[task]", err);
    // When cancelled, the cancel endpoint already set the terminal state.
    if (!task.cancelled) {
      if (task.charged) refundDailyUsage(db, task.userId, task.createdAt);
      failTask(db, task, err.message || String(err));
    }
  } finally {
    // If SSE subscribers are still connected, close every one of them.
    setTimeout(() => {
      for (const res of [...task.subscribers]) {
        try { res.end(); } catch { /* ignore */ }
        task.subscribers.delete(res);
      }
    }, 500);
  }
}

async function processTask(
  db: Database.Database,
  task: Task,
  url: string,
  body: any
): Promise<any> {
  if (task.cancelled) throw new Error("任务已取消");
  const config = getDecryptedConfig(db, task.userId);
    let apiKey = String(body.api_key || config.api_key || "").trim();
    let model = String(body.model || config.deepseek_model || "deepseek-v4-flash").trim();
    let baseUrl = String(body.base_url || config.deepseek_base_url || "https://api.deepseek.com/v1").trim();
    const mode = (String(body.mode || "brief").trim() || "brief") as SummaryMode;

    // Fall back to the admin's full config (key + baseUrl + model) so an admin
    // key is never sent to a user-controlled baseUrl.
    if (!apiKey && ADMIN_EMAIL && task.userEmail !== ADMIN_EMAIL) {
      const adminRow = db
        .prepare("SELECT id FROM users WHERE email = ?")
        .get(ADMIN_EMAIL) as { id?: number } | undefined;
      if (adminRow?.id) {
        const adminConfig = getDecryptedConfig(db, adminRow.id);
        if (adminConfig.api_key) {
          apiKey = adminConfig.api_key;
          model = adminConfig.deepseek_model || model;
          baseUrl = adminConfig.deepseek_base_url || baseUrl;
        }
      }
    }

    if (!apiKey) {
      // Throw so runTask's catch performs the failTask + quota refund. Calling
      // failTask here and returning undefined would make runTask treat it as a
      // success and bind undefined into completeTask.
      throw new Error("请先在设置中填写 API Key");
    }

    const llmConfig = { apiKey, baseUrl, model };
    const whisperConfig = getWhisperConfig(db, task.userEmail, body, config);

    // 第一步：清理 URL（从分享文本中提取纯 URL）
    const validation = validateUrl(url);
    const cleanedUrl = validation.cleanedUrl || url;

    // SSRF 防护：拒绝内网/本地/云元数据地址，避免 yt-dlp 被用来探测内部网络。
    await assertSafePublicUrl(cleanedUrl);

    // Determine platform and process accordingly
    let result;
    const hasYtDlp = await isYtDlpAvailable();

    // 平台检测顺序：小宇宙 → B站（原生提取更稳定）→ 其他平台（yt-dlp）
    if (isXiaoyuzhouUrl(cleanedUrl)) {
      result = await processXiaoyuzhou(db, task, cleanedUrl, whisperConfig, llmConfig, mode);
    } else if (isBilibiliUrl(cleanedUrl)) {
      // B站优先使用原生提取器（更稳定）
      result = await processBilibili(db, task, cleanedUrl, whisperConfig, llmConfig, mode);
    } else if (hasYtDlp && isUrlSupported(cleanedUrl)) {
      try {
        result = await processWithYtDlp(db, task, cleanedUrl, whisperConfig, llmConfig, mode, config.yt_dlp_cookies);
      } catch (err: any) {
        if (/douyin|iesdouyin/i.test(cleanedUrl) && isDouyinDownloaderAvailable()) {
          console.warn("[douyin-fallback] yt-dlp failed, trying douyin-downloader:", err.message);
          result = await processWithDouyinDownloader(db, task, cleanedUrl, whisperConfig, llmConfig, mode);
        } else {
          throw err;
        }
      }
    } else if (hasYtDlp) {
      try {
        result = await processWithYtDlp(db, task, cleanedUrl, whisperConfig, llmConfig, mode, config.yt_dlp_cookies);
      } catch (err: any) {
        if (/douyin|iesdouyin/i.test(cleanedUrl) && isDouyinDownloaderAvailable()) {
          console.warn("[douyin-fallback] yt-dlp failed, trying douyin-downloader:", err.message);
          result = await processWithDouyinDownloader(db, task, cleanedUrl, whisperConfig, llmConfig, mode);
        } else {
          throw err;
        }
      }
    } else if (/douyin|iesdouyin/i.test(cleanedUrl) && isDouyinDownloaderAvailable()) {
      result = await processWithDouyinDownloader(db, task, cleanedUrl, whisperConfig, llmConfig, mode);
    } else {
      // 没有 yt-dlp，默认尝试使用 Bilibili 原生提取器
      result = await processBilibili(db, task, cleanedUrl, whisperConfig, llmConfig, mode);
    }

    return result;
}
