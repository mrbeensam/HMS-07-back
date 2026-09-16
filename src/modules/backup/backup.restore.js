import fs from "node:fs";
import crypto from "node:crypto";
import zlib from "node:zlib";
import readline from "node:readline";
import { EJSON } from "bson";

import {
  HEADER_BYTES,
  TAG_BYTES,
  deriveKey,
  parseHeader,
} from "./backup.format.js";

/**
 * Backup restore in two passes: verify the whole file first (GCM only authenticates at the end),
 * then insert, so a tampered file never half-restores.
 */
async function openPlaintext(filePath, passphrase) {
  const { size } = await fs.promises.stat(filePath);
  if (size < HEADER_BYTES + TAG_BYTES)
    throw new Error("Not an HMS backup file.");

  const handle = await fs.promises.open(filePath, "r");
  const head = Buffer.alloc(HEADER_BYTES);
  const tag = Buffer.alloc(TAG_BYTES);
  try {
    await handle.read(head, 0, HEADER_BYTES, 0);
    await handle.read(tag, 0, TAG_BYTES, size - TAG_BYTES);
  } finally {
    await handle.close();
  }

  const { salt, iv } = parseHeader(head);
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    deriveKey(passphrase, salt),
    iv,
  );
  decipher.setAuthTag(tag);

  const source = fs.createReadStream(filePath, {
    start: HEADER_BYTES,
    end: size - TAG_BYTES - 1,
  });
  const gunzip = zlib.createGunzip();
  const lines = readline.createInterface({
    input: gunzip,
    crlfDelay: Infinity,
  });
  const destroy = () => {
    lines.close();
    source.destroy();
    decipher.destroy();
    gunzip.destroy();
  };
  // Bad key/tampering errors on the decipher, truncation on gunzip; the line reader would just
  // stop, so the failure is raced against reading.
  const failed = new Promise((_, reject) => {
    const refuse = (err) => {
      destroy();
      reject(
        /authenticate|bad decrypt|unexpected end|incorrect header|invalid/i.test(
          String(err?.message),
        )
          ? new Error(
              "The backup could not be decrypted: the key is wrong, or the file has been damaged or altered.",
            )
          : err,
      );
    };
    source.on("error", refuse);
    decipher.on("error", refuse);
    gunzip.on("error", refuse);
  });
  failed.catch(() => {});
  source.pipe(decipher).pipe(gunzip);
  return { lines, failed, destroy };
}

/**
 * Every line, in order. Rejects if the file does not authenticate.
 * The decipher checks the tag before gunzip can end, so a completed read is authenticated.
 */
async function eachLine(filePath, passphrase, onLine) {
  const { lines, failed, destroy } = await openPlaintext(filePath, passphrase);
  const reading = (async () => {
    for await (const line of lines) {
      if (line.trim()) await onLine(line);
    }
  })();
  try {
    await Promise.race([reading, failed]);
  } catch (err) {
    destroy();
    throw err;
  }
}

/** Pass one: authenticate, parse and check per-collection counts against the manifest. */
export async function verifyBackup(filePath, passphrase) {
  let header = null;
  let manifest = null;
  const counted = new Map();
  await eachLine(filePath, passphrase, (line) => {
    if (line.startsWith('{"type":"header"')) header = JSON.parse(line);
    else if (line.startsWith('{"type":"manifest"')) manifest = JSON.parse(line);
    else {
      const { c } = JSON.parse(line);
      counted.set(c, (counted.get(c) ?? 0) + 1);
    }
  });
  if (!header || header.app !== "hms")
    throw new Error("Not an HMS backup file.");
  if (!manifest)
    throw new Error(
      "The backup is incomplete: it has no manifest, so the export did not finish.",
    );
  for (const { name, count } of manifest.collections) {
    if ((counted.get(name) ?? 0) !== count) {
      throw new Error(
        `The backup is inconsistent: ${name} should hold ${count} documents and holds ${counted.get(name) ?? 0}.`,
      );
    }
  }
  return manifest;
}

/**
 * Restores a backup into `db`. Refuses a non-empty database unless `force`;
 * with `force`, existing _ids are kept and counted as duplicates, never overwritten.
 */
export async function restoreBackup({
  db,
  filePath,
  passphrase,
  force = false,
  log = () => {},
}) {
  if (!force) {
    const existing = [];
    for (const c of await db
      .listCollections({}, { nameOnly: true })
      .toArray()) {
      if (c.name.startsWith("system.")) continue;
      const n = await db.collection(c.name).estimatedDocumentCount();
      if (n > 0) existing.push(`${c.name} (${n})`);
    }
    if (existing.length) {
      throw new Error(
        `The target database is not empty: ${existing.slice(0, 5).join(", ")}${existing.length > 5 ? ", …" : ""}. Restore into an empty database, or pass --force to add to this one.`,
      );
    }
  }

  const manifest = await verifyBackup(filePath, passphrase);
  log(
    `Verified: ${manifest.collections.length} collections exported ${manifest.exportedAt}`,
  );

  const results = new Map(
    manifest.collections.map((c) => [
      c.name,
      { name: c.name, expected: c.count, inserted: 0, duplicates: 0 },
    ]),
  );
  let current = null;
  let batch = [];

  const flush = async () => {
    if (!batch.length) return;
    const tally = results.get(current);
    try {
      const r = await db
        .collection(current)
        .insertMany(batch, { ordered: false });
      tally.inserted += r.insertedCount;
    } catch (err) {
      const writeErrors = err?.writeErrors ?? [];
      const duplicates = writeErrors.filter(
        (e) => (e.code ?? e.err?.code) === 11000,
      ).length;
      if (duplicates !== writeErrors.length || !writeErrors.length) throw err;
      tally.inserted += err.result?.insertedCount ?? batch.length - duplicates;
      tally.duplicates += duplicates;
    }
    batch = [];
  };

  await eachLine(filePath, passphrase, async (line) => {
    if (line.startsWith('{"type":')) return;
    const { c, d } = EJSON.parse(line, { relaxed: false });
    if (c !== current) {
      await flush();
      if (current) log(`  ${current}: ${results.get(current).inserted}`);
      current = c;
    }
    batch.push(d);
    if (batch.length >= 1000) await flush();
  });
  await flush();
  if (current) log(`  ${current}: ${results.get(current).inserted}`);

  const summary = [...results.values()];
  const short = summary.filter((r) => r.inserted + r.duplicates !== r.expected);
  if (short.length) {
    throw new Error(
      `Restore finished with missing documents: ${short.map((r) => `${r.name} ${r.inserted + r.duplicates}/${r.expected}`).join(", ")}`,
    );
  }
  return { manifest, collections: summary };
}
