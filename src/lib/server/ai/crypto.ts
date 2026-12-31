// Users' AI keys at rest: Fernet tokens, so values copied from the old database
// decrypt unchanged. Fernet: 0x80 | big-endian seconds (8) | IV (16) | AES-128-CBC with PKCS#7 | HMAC-SHA256 over all
// of that, base64url with padding. The key is derived from a secret as the old app did (see env.fieldEncryptionKey).
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "../env.ts";

const VERSION = 0x80;

function keys(secret: string) {
  const digest = createHash("sha256").update(`llm-api-key:${secret}`, "utf8").digest();
  return { signing: digest.subarray(0, 16), encryption: digest.subarray(16, 32) };
}

function toBase64Url(bytes: Buffer): string {
  return bytes.toString("base64").replaceAll("+", "-").replaceAll("/", "_");
}

/**
 * Encrypts `plain` for storage; empty stays empty. `time` (seconds) and `iv` exist for recorded test vectors only.
 */
export function encryptSecret(
  plain: string,
  { secret = env.fieldEncryptionKey, time, iv }: { secret?: string; time?: number; iv?: Buffer } = {},
): string {
  if (!plain) return "";
  const { signing, encryption } = keys(secret);
  const vector = iv ?? randomBytes(16);
  const cipher = createCipheriv("aes-128-cbc", encryption, vector);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const stamp = Buffer.alloc(8);
  stamp.writeBigUInt64BE(BigInt(time ?? Math.floor(Date.now() / 1000)));
  const message = Buffer.concat([Buffer.from([VERSION]), stamp, vector, body]);
  const mac = createHmac("sha256", signing).update(message).digest();
  return toBase64Url(Buffer.concat([message, mac]));
}

/** The plain text of a Fernet token, or null when it is not one made with `secret`. */
function open(token: string, secret: string): string | null {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(token)) return null;
  const data = Buffer.from(token, "base64url");
  if (data.length < 1 + 8 + 16 + 16 + 32 || data[0] !== VERSION) return null;
  const { signing, encryption } = keys(secret);
  const message = data.subarray(0, data.length - 32);
  const mac = createHmac("sha256", signing).update(message).digest();
  if (!timingSafeEqual(mac, data.subarray(data.length - 32))) return null;
  try {
    const decipher = createDecipheriv("aes-128-cbc", encryption, message.subarray(9, 25));
    return Buffer.concat([decipher.update(message.subarray(25)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/**
 * The stored value as plain text, read as the old app read it: empty stays empty; a Fernet-looking value that does
 * not decrypt (the secret changed) reads as "" so the user enters the key again; anything else that does not decrypt
 * is a value from before encryption and is returned as it is.
 */
export function decryptSecret(stored: string, { secret = env.fieldEncryptionKey }: { secret?: string } = {}): string {
  if (!stored) return "";
  const plain = open(stored, secret);
  if (plain !== null) return plain;
  return stored.startsWith("gAAAAA") ? "" : stored;
}
