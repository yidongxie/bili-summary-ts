import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeText, buildChatRequestBody, LlmConfig } from "../src/llm/summarize";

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

test("DeepSeek requests disable thinking so max_tokens pays for the answer, not the chain of thought", () => {
  const msgs = [{ role: "user", content: "hi" }];
  // V4.1-Flash thinks by default and max_tokens covers reasoning + answer, which
  // is how a 2400 budget returned an empty article with HTTP 200.
  const ds = buildChatRequestBody({ apiKey: "k", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-v4-flash" }, msgs, 8000, 0.1);
  assert.deepEqual(ds.thinking, { type: "disabled" });
  assert.equal(ds.max_tokens, 8000);
  assert.equal(ds.stream, undefined);

  const byModel = buildChatRequestBody({ apiKey: "k", baseUrl: "https://api.siliconflow.cn/v1", model: "deepseek-ai/DeepSeek-V3" }, msgs, 400, 0.1);
  assert.deepEqual(byModel.thinking, { type: "disabled" });

  const stream = buildChatRequestBody({ apiKey: "k", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-v4-flash" }, msgs, 4000, 0.1, true);
  assert.equal(stream.stream, true);

  // Other OpenAI-compatible providers reject unknown params — never send it there.
  const other = buildChatRequestBody({ apiKey: "k", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" }, msgs, 900, 0.1);
  assert.equal("thinking" in other, false);
  const badUrl = buildChatRequestBody({ apiKey: "k", baseUrl: "not a url", model: "qwen-plus" }, msgs, 900, 0.1);
  assert.equal("thinking" in badUrl, false);
});