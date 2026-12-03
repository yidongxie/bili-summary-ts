/**
 * Public, token-gated temporary audio endpoint for Alibaba DashScope Paraformer.
 *
 * Paraformer fetches the audio from a public URL, so the converted mp3 is served
 * here at an unguessable 48-hex token for a few minutes. No session auth (the
 * caller is Alibaba's backend); protection is the unguessable token + short TTL
 * + per-IP rate limit + fixed content type. Entries are removed once transcription
 * finishes (see asrTempStore).
 */
import { Router, Request, Response } from "express";
import fs from "fs";
import { getTempAudio } from "../whisper/asrTempStore";
import { enforceRateLimit } from "../common/rateLimit";

export function createAsrAudioRouter(): Router {
  const router = Router();

  router.get("/asr-audio/:token", (req: Request, res: Response) => {
    if (!enforceRateLimit(req, res, "asr-audio", 120, 60 * 1000)) return;
    const token = String(req.params.token || "");
    if (!/^[a-f0-9]{48}$/.test(token)) { res.status(404).end(); return; }
    const entry = getTempAudio(token);
    if (!entry) { res.status(404).end(); return; }
    let size: number;
    try {
      size = fs.statSync(entry.filePath).size;
    } catch {
      res.status(404).end();
      return;
    }
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Content-Length", String(size));
    res.setHeader("Content-Disposition", "inline");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Robots-Tag", "noindex");
    const stream = fs.createReadStream(entry.filePath);
    stream.on("error", () => { try { res.destroy(); } catch { /* already closed */ } });
    stream.pipe(res);
  });

  return router;
}