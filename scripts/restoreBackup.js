/**
 * Disaster recovery: load an HMS backup into a database.
 *
 *   BACKUP_ENCRYPTION_KEY=... node scripts/restoreBackup.js <file.hmsbak> --uri <mongodb-uri> [--force]
 *   node scripts/restoreBackup.js <file.hmsbak> --verify      — check the file only, write nothing
 *
 * - The whole file is decrypted and checked BEFORE the first document is
 *   written; a damaged or altered file, or the wrong key, writes nothing.
 * - Refuses a database that already holds data unless --force, and even then
 *   never overwrites a document that is already there.
 * - Indexes are not in the backup: Mongoose builds them from the schemas when
 *   the API first starts against the restored database.
 *
 * The passphrase comes from the environment only, never an argument.
 */
import process from "node:process";
import mongoose from "mongoose";
import dotenv from "dotenv";

import {
  verifyBackup,
  restoreBackup,
} from "../src/modules/backup/backup.restore.js";

dotenv.config();

const args = process.argv.slice(2);
const file = args.find(
  (a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--uri",
);
const uriIdx = args.indexOf("--uri");
const uri = uriIdx !== -1 ? args[uriIdx + 1] : null;
const passphrase = process.env.BACKUP_ENCRYPTION_KEY;

function fail(message) {
  console.error(`\nRestore refused: ${message}`);
  process.exit(1);
}

if (!file)
  fail(
    "usage: node scripts/restoreBackup.js <file.hmsbak> --uri <mongodb-uri> [--force] | --verify",
  );
if (!passphrase)
  fail(
    "set BACKUP_ENCRYPTION_KEY to the passphrase the backup was written with.",
  );

try {
  if (args.includes("--verify")) {
    const manifest = await verifyBackup(file, passphrase);
    const documents = manifest.collections.reduce((n, c) => n + c.count, 0);
    console.log(
      `\nIntact. Exported ${manifest.exportedAt}: ${manifest.collections.length} collections, ${documents} documents.`,
    );
    process.exit(0);
  }
  // Explicit on purpose: MONGODB_URI in .env is usually the live database.
  if (!uri)
    fail(
      "name the target with --uri. It is not read from .env, which usually points at the live database.",
    );

  await mongoose.connect(uri);
  console.log(
    `\nTarget: ${mongoose.connection.host}/${mongoose.connection.db.databaseName}`,
  );
  const { manifest, collections } = await restoreBackup({
    db: mongoose.connection.db,
    filePath: file,
    passphrase,
    force: args.includes("--force"),
    log: (line) => console.log(line),
  });
  const inserted = collections.reduce((n, c) => n + c.inserted, 0);
  const kept = collections.reduce((n, c) => n + c.duplicates, 0);
  console.log(
    `\nRestored ${inserted} documents across ${collections.length} collections from the backup of ${manifest.exportedAt}` +
      `${kept ? ` (${kept} already present, left untouched)` : ""}.` +
      "\nPoint the API's MONGODB_URI at this database and start it; indexes are built on boot.",
  );
} catch (err) {
  fail(err.message);
} finally {
  await mongoose.disconnect().catch(() => {});
}
