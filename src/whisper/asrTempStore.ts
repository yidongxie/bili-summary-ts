/**
 * Short-lived registry of audio files exposed to Alibaba DashScope Paraformer.
 *
 * Paraformer 录音文件识别 only accepts a *public* file URL (no base64 / binary
 * upload), so BiliStudy temporarily serves the converted mp3 from its own origin
 * at an unguessable, token-gated path. Entries expire fast and are removed as
 * soon as the transcription finishes.
 */
import crypto from "crypto";

interface TempAudioEntry {
  filePath: string;
  expiresAt: number;
}

const store = new Map<string, TempAudioEntry>();
const DEFAULT_TTL_MS = 10 * 60 * 1000;

function sweep(now = Date.now()): void {
  for (const [token, entry] of store) {
    if (now > entry.expiresAt) store.delete(token);
  }
}

/** Register a file and return a 48-hex-char unguessable token. */
export function registerTempAudio(filePath: string, ttlMs = DEFAULT_TTL_MS): string {
  sweep();
  const token = crypto.randomBytes(24).toString("hex");
  store.set(token, { filePath, expiresAt: Date.now() + ttlMs });
  return token;
}

/** Look up a live entry (null when missing or expired). */
export function getTempAudio(token: string): TempAudioEntry | null {
  const entry = store.get(token);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    store.delete(token);
    return null;
  }
  return entry;
}

export function unregisterTempAudio(token: string): void {
  store.delete(token);
}