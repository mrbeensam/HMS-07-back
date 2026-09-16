import fs from "node:fs";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { EJSON } from "bson";

import { EXCLUDED_COLLECTIONS, deriveKey, newHeader } from "./backup.format.js";

/**
 * Streams every collection of `db` into an encrypted backup file.
 *
 * Collection by collection through a cursor, compressed and encrypted on the
 * way out, so memory stays flat however large the hospital's history is.
 *
 * Not a point-in-time snapshot: collections are read one after another from a
 * live database, so a bill written mid-export can appear without the payment
 * written a moment later. Each document restores intact; take an Atlas
 * snapshot as well when cross-collection consistency matters (docs/BACKUPS.md).
 *
 * @returns {{ collections: { name: string, count: number }[], exportedAt: string }}
 */
export async function writeBackup({ db, filePath, passphrase, now = new Date() }) {
  const header = newHeader();
  const key = deriveKey(passphrase, header.salt);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, header.iv);

  const names = (await db.listCollections({}, { nameOnly: true }).toArray())
    .map((c) => c.name)
    .filter((n) => !n.startsWith("system.") && !EXCLUDED_COLLECTIONS.has(n))
    .sort();

  const exportedAt = now.toISOString();
  const collections = [];

  async function* lines() {
    yield `${JSON.stringify({ type: "header", app: "hms", format: 1, exportedAt })}\n`;
    for (const name of names) {
      let count = 0;
      for await (const doc of db.collection(name).find({}, { batchSize: 1000 })) {
        yield `${EJSON.stringify({ c: name, d: doc }, { relaxed: false })}\n`;
        count += 1;
      }
      collections.push({ name, count });
    }
    // Counted from what was actually written, so a restore can prove it got everything.
    yield `${JSON.stringify({ type: "manifest", exportedAt, collections })}\n`;
  }

  // The GCM tag exists only once the cipher has finished, so it is appended by
  // a pass-through that writes it as its last chunk.
  const appendTag = new Transform({
    transform(chunk, _encoding, callback) {
      callback(null, chunk);
    },
    flush(callback) {
      callback(null, cipher.getAuthTag());
    },
  });

  await fs.promises.writeFile(filePath, header.bytes);
  await pipeline(
    Readable.from(lines()),
    zlib.createGzip({ level: 6 }),
    cipher,
    appendTag,
    fs.createWriteStream(filePath, { flags: "a" }),
  );

  return { collections, exportedAt };
}
