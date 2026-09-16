import crypto from "node:crypto";

/**
 * The backup file format.
 *
 *   "HMSBAK1\n" | salt (16) | iv (12) | AES-256-GCM( gzip( lines ) ) | tag (16)
 *
 * The lines are canonical Extended JSON, one document per line, tagged with
 * its collection — the same types mongoimport preserves (ObjectId, Date,
 * Decimal) — bracketed by a header line and a manifest line of counts.
 *
 * Encrypted because a full backup is every patient record the hospital holds,
 * and every password hash; a copy that is merely hard to find is not
 * protected. GCM rather than CBC so a damaged or altered file is refused
 * outright instead of restoring garbage — see backup.restore.js, which checks
 * the whole file before writing a single document.
 *
 * The key is derived from a passphrase (BACKUP_ENCRYPTION_KEY) with scrypt and
 * a per-file salt, so the same passphrase never produces the same key twice
 * and the passphrase is never stored beside the data.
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
  if (bytes.length < HEADER_BYTES || !bytes.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error("Not an HMS backup file.");
  }
  return {
    salt: bytes.subarray(MAGIC.length, MAGIC.length + SALT_BYTES),
    iv: bytes.subarray(MAGIC.length + SALT_BYTES, HEADER_BYTES),
  };
}
