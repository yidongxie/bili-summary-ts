/** AES-256-GCM encryption for sensitive config fields */

import crypto from "crypto";

function getKey(): Buffer {
  const raw = process.env.ENCRYPTION_KEY;
  if (!raw) throw new Error("ENCRYPTION_KEY environment variable is required");
  // Accept hex (64 chars = 256 bits) or raw string
  return raw.length === 64 && /^[0-9a-f]{64}$/i.test(raw)
    ? Buffer.from(raw, "hex")
    : crypto.createHash("sha256").update(raw).digest();
}

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;

export function encrypt(plaintext: string): string {
  if (!plaintext) return "";
  const key = getKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf-8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return iv.toString("hex") + ":" + tag.toString("hex") + ":" + encrypted.toString("hex");
}

export function decrypt(ciphertext: string): string {
  if (!ciphertext) return "";
  const key = getKey();
  const parts = ciphertext.split(":");
  if (parts.length !== 3) return "";
  const iv = Buffer.from(parts[0], "hex");
  const tag = Buffer.from(parts[1], "hex");
  const encrypted = Buffer.from(parts[2], "hex");
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  try {
    return decipher.update(encrypted) + decipher.final("utf-8");
 } catch {
   // Almost always means ENCRYPTION_KEY changed (or the row is corrupted).
   // Returning "" keeps the app usable; the loud log makes the root cause
   // diagnosable instead of silently wiping every stored credential.
   console.error(
     "[crypto] decrypt failed — ENCRYPTION_KEY may have changed; stored secrets are unreadable:",
     ciphertext.slice(0, 30)
   );
   return "";
 }
}
