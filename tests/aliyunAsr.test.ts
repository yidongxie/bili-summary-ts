import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isAliyunAsr,
  aliyunOrigin,
  parseParaformerResult,
  parseQwenFlashContent,
  getPublicBaseUrl,
  isAliyunFileTransModel,
  buildFileTransParameters,
  pickQwenFlashModel,
  describeFileTransFailure,
} from "../src/whisper/aliyunAsr";

test("isAliyunAsr detects DashScope / Bailian endpoints", () => {
  assert.equal(isAliyunAsr("https://dashscope.aliyuncs.com/api/v1"), true);
  assert.equal(isAliyunAsr("https://dashscope.aliyuncs.com/compatible-mode/v1"), true);
  assert.equal(isAliyunAsr("https://ws123.cn-beijing.maas.aliyuncs.com/api/v1"), true);
  assert.equal(isAliyunAsr("https://api.siliconflow.cn/v1"), false);
  assert.equal(isAliyunAsr("https://api.openai.com/v1"), false);
  assert.equal(isAliyunAsr("http://192.168.1.10:8000/v1"), false);
  assert.equal(isAliyunAsr("not a url"), false);
  assert.equal(isAliyunAsr(""), false);
});

test("aliyunOrigin strips the path so native + compatible roots derive correctly", () => {
  assert.equal(aliyunOrigin("https://dashscope.aliyuncs.com/api/v1"), "https://dashscope.aliyuncs.com");
  assert.equal(aliyunOrigin("https://dashscope.aliyuncs.com/compatible-mode/v1"), "https://dashscope.aliyuncs.com");
  assert.equal(aliyunOrigin("https://ws123.cn-beijing.maas.aliyuncs.com/api/v1/"), "https://ws123.cn-beijing.maas.aliyuncs.com");
});

test("parseParaformerResult converts ms sentence timestamps to seconds", () => {
  const json = {
    file_url: "https://example.com/a.mp3",
    properties: { audio_format: "mp3", channels: [0], original_duration_in_milliseconds: 3834 },
    transcripts: [
      {
        channel_id: 0,
        text: "Hello world, 这里是阿里巴巴语音实验室。",
        sentences: [
          { begin_time: 100, end_time: 3820, text: "Hello world, 这里是阿里巴巴语音实验室。", sentence_id: 1 },
        ],
      },
    ],
  };
  const r = parseParaformerResult(json);
  assert.equal(r.text, "Hello world, 这里是阿里巴巴语音实验室。");
  assert.equal(r.segments.length, 1);
  assert.equal(r.segments[0].from, 0.1);
  assert.equal(r.segments[0].to, 3.82);
  assert.equal(r.segments[0].content, "Hello world, 这里是阿里巴巴语音实验室。");
});

test("parseParaformerResult merges multiple sentences in time order", () => {
  const json = {
    transcripts: [
      {
        text: "第二句。第一句。",
        sentences: [
          { begin_time: 5000, end_time: 8000, text: "第二句。" },
          { begin_time: 0, end_time: 4000, text: "第一句。" },
        ],
      },
    ],
  };
  const r = parseParaformerResult(json);
  assert.deepEqual(r.segments.map((s) => s.content), ["第一句。", "第二句。"]);
  assert.equal(r.segments[0].from, 0);
  assert.equal(r.segments[1].to, 8);
});

test("parseParaformerResult tolerates empty / malformed payloads", () => {
  assert.deepEqual(parseParaformerResult({}), { text: "", segments: [] });
  assert.deepEqual(parseParaformerResult({ transcripts: [] }), { text: "", segments: [] });
  assert.deepEqual(parseParaformerResult(null), { text: "", segments: [] });
  const noText = parseParaformerResult({ transcripts: [{ sentences: [{ begin_time: 0, end_time: 1000, text: "只有句子" }] }] });
  assert.equal(noText.text, "只有句子");
  assert.equal(noText.segments.length, 1);
});

test("parseQwenFlashContent reads string and array message content", () => {
  assert.equal(parseQwenFlashContent({ choices: [{ message: { content: " 你好世界 " } }] }), "你好世界");
  assert.equal(parseQwenFlashContent({ choices: [{ message: { content: [{ text: "a" }, { text: "b" }] } }] }), "ab");
  assert.equal(parseQwenFlashContent({ choices: [] }), "");
  assert.equal(parseQwenFlashContent({}), "");
  assert.equal(parseQwenFlashContent(null), "");
});

test("getPublicBaseUrl prefers PUBLIC_BASE_URL, falls back to public BASE_URL, rejects loopback", () => {
  const savedPub = process.env.PUBLIC_BASE_URL;
  const savedBase = process.env.BASE_URL;
  try {
    process.env.PUBLIC_BASE_URL = "https://xydong.site/";
    process.env.BASE_URL = "http://127.0.0.1:8080";
    assert.equal(getPublicBaseUrl(), "https://xydong.site");

    delete process.env.PUBLIC_BASE_URL;
    process.env.BASE_URL = "https://xydong.site";
    assert.equal(getPublicBaseUrl(), "https://xydong.site");

    process.env.BASE_URL = "http://127.0.0.1:8080";
    assert.equal(getPublicBaseUrl(), "");

    process.env.BASE_URL = "http://192.168.3.222:8080";
    assert.equal(getPublicBaseUrl(), "");
  } finally {
    if (savedPub === undefined) delete process.env.PUBLIC_BASE_URL; else process.env.PUBLIC_BASE_URL = savedPub;
    if (savedBase === undefined) delete process.env.BASE_URL; else process.env.BASE_URL = savedBase;
  }
});

test("isAliyunFileTransModel routes Paraformer and the *-filetrans family to the async path", () => {
  assert.equal(isAliyunFileTransModel("qwen-audio-3.1-asr-flash-filetrans"), true);
  assert.equal(isAliyunFileTransModel("qwen-audio-3.0-asr-flash-filetrans"), true);
  assert.equal(isAliyunFileTransModel("qwen3-asr-flash-filetrans"), true);
  assert.equal(isAliyunFileTransModel("paraformer-v2"), true);
  assert.equal(isAliyunFileTransModel("paraformer-8k-v2"), true);
  // Sync / non-Alibaba models must NOT take the async file-transcription path.
  assert.equal(isAliyunFileTransModel("qwen3-asr-flash"), false);
  assert.equal(isAliyunFileTransModel("qwen-audio-3.1-asr-flash"), false);
  assert.equal(isAliyunFileTransModel("whisper-1"), false);
  assert.equal(isAliyunFileTransModel(""), false);
});

test("buildFileTransParameters omits Paraformer-only flags for qwen-filetrans", () => {
  const qwen = buildFileTransParameters("qwen-audio-3.1-asr-flash-filetrans") as any;
  assert.deepEqual(qwen.channel_id, [0]);
  assert.deepEqual(qwen.language_hints, ["zh", "en"]);
  assert.equal(qwen.diarization_enabled, false);
  // timestamps are fixed on for qwen-filetrans; these Paraformer-only keys must be absent
  assert.equal("timestamp_alignment_enabled" in qwen, false);
  assert.equal("disfluency_removal_enabled" in qwen, false);

  const para = buildFileTransParameters("paraformer-v2") as any;
  assert.equal(para.timestamp_alignment_enabled, true);
  assert.equal(para.disfluency_removal_enabled, false);
  assert.equal(para.diarization_enabled, false);
});

test("pickQwenFlashModel never sends a filetrans model to chat/completions", () => {
  // The base64 fallback is sync-only; filetrans names are invalid there.
  assert.equal(pickQwenFlashModel("qwen-audio-3.1-asr-flash-filetrans"), "qwen3-asr-flash");
  assert.equal(pickQwenFlashModel("paraformer-v2"), "qwen3-asr-flash");
  assert.equal(pickQwenFlashModel("qwen3-asr-flash"), "qwen3-asr-flash");
  assert.equal(pickQwenFlashModel("whisper-1"), "qwen3-asr-flash");
  assert.equal(pickQwenFlashModel(""), "qwen3-asr-flash");
});

test("parseParaformerResult handles the qwen-filetrans result JSON (ms timestamps + words)", () => {
  // Verbatim shape from the Qwen-Audio-ASR-Filetrans HTTP API reference.
  const json = {
    file_url: "https://example.com/a.wav",
    properties: { audio_format: "pcm_s16le", channels: [0], original_sampling_rate: 16000, original_duration_in_milliseconds: 6228 },
    transcripts: [
      {
        channel_id: 0,
        content_duration_in_milliseconds: 6050,
        text: "请把漆远项目的报告发给罗科，下周我们要上线玄枢系统。",
        sentences: [
          {
            begin_time: 160, end_time: 6210, sentence_id: 1,
            text: "请把漆远项目的报告发给罗科，下周我们要上线玄枢系统。",
            words: [{ begin_time: 160, end_time: 600, text: "请把", punctuation: "" }],
          },
        ],
      },
    ],
  };
  const r = parseParaformerResult(json);
  assert.equal(r.text, "请把漆远项目的报告发给罗科，下周我们要上线玄枢系统。");
  assert.equal(r.segments.length, 1);
  assert.equal(r.segments[0].from, 0.16);
  assert.equal(r.segments[0].to, 6.21);
});

test("describeFileTransFailure surfaces the subtask reason instead of a bare FAILED", () => {
  // Verbatim shape from a live maas task whose audio URL 404'd: the cause sits on
  // the task output, results[] only repeats subtask_status.
  const live = describeFileTransFailure({
    task_status: "FAILED",
    code: "FILE_DOWNLOAD_FAILED",
    message: "FILE_DOWNLOAD_FAILED",
    file_url: "https://xydong.site/asr-audio/4b16d18f",
    subtask_status: "FAILED",
    results: [{ file_url: "https://xydong.site/asr-audio/4b16d18f", subtask_status: "FAILED", results: [] }],
  });
  assert.equal(live, "FILE_DOWNLOAD_FAILED");

  const subtask = describeFileTransFailure({
    task_status: "FAILED",
    results: [{ subtask_status: "FAILED", code: "AUDIO_DECODE_ERROR", message: "unsupported audio format" }],
  });
  assert.match(subtask, /AUDIO_DECODE_ERROR/);
  assert.match(subtask, /unsupported audio format/);

  // No reason anywhere: still show the raw payload rather than an empty string.
  const bare = describeFileTransFailure({ results: [{ subtask_status: "FAILED", results: [] }] });
  assert.match(bare, /FAILED/);
  assert.equal(describeFileTransFailure(null).length > 0, true);
});