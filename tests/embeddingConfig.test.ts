import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { createDb } from "../src/db/schema";
import { saveConfig } from "../src/db/configStore";
import { encrypt } from "../src/db/crypto";
import { getEmbeddingConfig } from "../src/llm/embedding";

process.env.ENCRYPTION_KEY = "0".repeat(64);

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bilistudy-emb-"));
  const db = createDb(dir);
  const info = db.prepare("INSERT INTO users (email, display_name) VALUES (?, ?)").run("u@b.com", "u");
  return { db, dir, uid: Number(info.lastInsertRowid) };
}

function cleanup(db: any, dir: string) {
  try { db.close(); } catch { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

function withEnv(vars: Record<string, string | undefined>, fn: () => void) {
  const saved: Record<string, string | undefined> = {};
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try { fn(); } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

const NO_EMB = { EMBEDDING_API_KEY: undefined, EMBEDDING_BASE_URL: undefined, EMBEDDING_MODEL: undefined, WHISPER_API_KEY: undefined, WHISPER_BASE_URL: undefined, ADMIN_EMAIL: undefined };

test("embeddings use the dedicated SiliconFlow key when ASR is Alibaba", () => {
  const { db, dir, uid } = makeDb();
  saveConfig(db, uid, { whisper_api_key: "sk-dashscope", whisper_base_url: "https://dashscope.aliyuncs.com/api/v1", whisper_model: "paraformer-v2", embedding_model: "BAAI/bge-m3" });
  withEnv({ ...NO_EMB, EMBEDDING_API_KEY: "sk-siliconflow" }, () => {
    const c = getEmbeddingConfig(db, uid);
    assert.ok(c);
    assert.equal(c!.apiKey, "sk-siliconflow");
    assert.equal(c!.baseUrl, "https://api.siliconflow.cn/v1");
    assert.equal(c!.model, "BAAI/bge-m3");
  });
  cleanup(db, dir);
});

test("Alibaba ASR key is never reused for embeddings (null without a dedicated key)", () => {
  const { db, dir, uid } = makeDb();
  saveConfig(db, uid, { whisper_api_key: "sk-dashscope", whisper_base_url: "https://dashscope.aliyuncs.com/api/v1", whisper_model: "paraformer-v2" });
  withEnv(NO_EMB, () => {
    assert.equal(getEmbeddingConfig(db, uid), null);
  });
  cleanup(db, dir);
});

test("legacy SiliconFlow Whisper credential still drives embeddings", () => {
  const { db, dir, uid } = makeDb();
  saveConfig(db, uid, { whisper_api_key: "sk-sf", whisper_base_url: "https://api.siliconflow.cn/v1", whisper_model: "FunAudioLLM/SenseVoiceSmall", embedding_model: "BAAI/bge-m3" });
  withEnv(NO_EMB, () => {
    const c = getEmbeddingConfig(db, uid);
    assert.ok(c);
    assert.equal(c!.apiKey, "sk-sf");
    assert.equal(c!.baseUrl, "https://api.siliconflow.cn/v1");
  });
  cleanup(db, dir);
});

test("dedicated EMBEDDING_BASE_URL / EMBEDDING_MODEL are honored", () => {
  const { db, dir, uid } = makeDb();
  saveConfig(db, uid, { whisper_api_key: "sk-dashscope", whisper_base_url: "https://dashscope.aliyuncs.com/api/v1" });
  withEnv({ ...NO_EMB, EMBEDDING_API_KEY: "sk-emb", EMBEDDING_BASE_URL: "https://emb.example.com/v1/", EMBEDDING_MODEL: "text-embedding-v3" }, () => {
    const c = getEmbeddingConfig(db, uid);
    assert.ok(c);
    assert.equal(c!.apiKey, "sk-emb");
    assert.equal(c!.baseUrl, "https://emb.example.com/v1");
    assert.equal(c!.model, "text-embedding-v3");
  });
  cleanup(db, dir);
});

test("preserved embedding credential survives the ASR move to Alibaba maas", () => {
  const { db, dir, uid } = makeDb();
  saveConfig(db, uid, { whisper_api_key: "sk-ws-maas", whisper_base_url: "https://llm-x.cn-beijing.maas.aliyuncs.com/api/v1", whisper_model: "qwen-audio-3.1-asr-flash-filetrans" });
  db.prepare("UPDATE user_configs SET embedding_api_key_enc = ? WHERE user_id = ?").run(encrypt("sk-sf-preserved"), uid);
  withEnv(NO_EMB, () => {
    const c = getEmbeddingConfig(db, uid);
    assert.ok(c);
    assert.equal(c!.apiKey, "sk-sf-preserved");
    assert.equal(c!.baseUrl, "https://api.siliconflow.cn/v1");
    assert.equal(c!.model, "BAAI/bge-m3");
  });
  cleanup(db, dir);
});