import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export const SEAL_KEY_BYTES = 32;

export type Sealer = {
  seal(text: string): string;
  // Null for anything this key did not seal, or that was changed since.
  open(sealed: string): string | null;
};

const IV_BYTES = 12;
const TAG_BYTES = 16;

// AES-256-GCM. A sealed value is the nonce, the tag, and the ciphertext, in base64.
export function createSealer(key: Buffer): Sealer {
  if (key.byteLength !== SEAL_KEY_BYTES) throw new Error(`a seal key is ${SEAL_KEY_BYTES} bytes`);
  return {
    seal(text) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
    },
    open(sealed) {
      const bytes = Buffer.from(sealed, "base64");
      if (bytes.byteLength < IV_BYTES + TAG_BYTES) return null;
      const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, IV_BYTES));
      decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
      try {
        const body = bytes.subarray(IV_BYTES + TAG_BYTES);
        return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
      } catch {
        return null;
      }
    },
  };
}
