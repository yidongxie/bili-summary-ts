import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeText, LlmConfig } from "../src/llm/summarize";

const noKey: LlmConfig = { apiKey: "", baseUrl: "", model: "" };

test("speechless transcripts get a clear reason instead of an invented summary", async () => {
  // A music-only video can transcribe to a single "." — the model must not be
  // asked to summarize that (it fabricates an empty shell of notes).
  for (const t of ["", "   ", ".", "。", "…", ". . .", "♪♪"]) {
    const r = await summarizeText(t, noKey, "brief");
    assert.match(r, /未识别到语音内容/);
  }
});

test("real speech still goes to the model (loopback endpoint is rejected, not short-circuited)", async () => {
  await assert.rejects(() =>
    summarizeText("这是一段真实的讲解内容，包含足够的文字。", { apiKey: "k", baseUrl: "https://127.0.0.1:9/v1", model: "m" }, "brief")
  );
});