import { test } from "node:test";
import assert from "node:assert/strict";
import { providerSupportsWordTimestamps, isRetryableTranscribeError } from "../src/whisper/transcribe";

test("SiliconFlow hosted ASR is treated as text-only (no word timestamps)", () => {
  assert.equal(providerSupportsWordTimestamps("https://api.siliconflow.cn/v1"), false);
  assert.equal(providerSupportsWordTimestamps("https://api.siliconflow.com/v1/"), false);
});

test("OpenAI and self-hosted FunASR support word timestamps", () => {
  assert.equal(providerSupportsWordTimestamps("https://api.openai.com/v1"), true);
  assert.equal(providerSupportsWordTimestamps("http://127.0.0.1:8000/v1"), true);
  assert.equal(providerSupportsWordTimestamps("http://192.168.1.10:8000/v1"), true);
});

test("malformed baseUrl falls back to assuming timestamp support", () => {
  assert.equal(providerSupportsWordTimestamps("not-a-url"), true);
  assert.equal(providerSupportsWordTimestamps(""), true);
});

test("rate-limit and transient 5xx / network errors are retryable", () => {
  for (const m of [
    "Whisper HTTP 429: rate limited",
    "Whisper HTTP 500: internal",
    "Whisper HTTP 502: bad gateway",
    "Whisper HTTP 503: unavailable",
    "Whisper HTTP 504: gateway timeout",
    "Whisper timeout",
    "read ECONNRESET",
    "socket hang up",
  ]) {
    assert.equal(isRetryableTranscribeError(m), true, m);
  }
});

test("client errors (bad param / auth) are NOT retryable", () => {
  for (const m of [
    "Whisper HTTP 400: invalid model",
    "Whisper HTTP 401: unauthorized",
    "Whisper HTTP 422: unsupported granularity",
    "缺少 Whisper API Key",
  ]) {
    assert.equal(isRetryableTranscribeError(m), false, m);
  }
});