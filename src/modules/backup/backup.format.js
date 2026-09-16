import crypto from "node:crypto";

/**
 * Backup file format: "HMSBAK1\n" | salt(16) | iv(12) | AES-256-GCM(gzip(EJSON lines)) | tag(16).
 * GCM so tampered files are refused; key from scrypt(BACKUP_ENCRYPTION_KEY, per-file salt).
 */
export const MAGIC = Buffer.from("HMSBAK1\n", "latin1");
export const SALT_BYTES = 16;
export const IV_BYTES = 12;
export const TAG_BYTES = 16;
export const HEADER_BYTES = MAGIC.length + SALT_BYTES + IV_BYTES;
export const FILE_EXTENSION = ".hmsbak";

/** Collections never written: live refresh tokens are directly replayable. */
export const EXCLUDED_COLLECTIONS = new Set(["sessions"]);

const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

export function deriveKey(passphrase, salt) {
  if (!passphrase || String(passphrase).length < 16) {
    throw new Error("The backup passphrase must be at least 16 characters.");
  }
  return crypto.scryptSync(String(passphrase), salt, 32, SCRYPT);
}

export function newHeader() {
  const salt = crypto.randomBytes(SALT_BYTES);
  const iv = crypto.randomBytes(IV_BYTES);
  return { salt, iv, bytes: Buffer.concat([MAGIC, salt, iv]) };
}

export function parseHeader(bytes) {
  if (
    bytes.length < HEADER_BYTES ||
    !bytes.subarray(0, MAGIC.length).equals(MAGIC)
  ) {
    throw new Error("Not an HMS backup file.");
  }
  return {
    salt: bytes.subarray(MAGIC.length, MAGIC.length + SALT_BYTES),
    iv: bytes.subarray(MAGIC.length + SALT_BYTES, HEADER_BYTES),
  };
}
