/**
 * Runs the backup now (also used by scheduled CI/cron jobs; see docs/BACKUPS.md).
 *
 *   npm run backup                   — to the configured destination (Drive or BACKUP_DIR)
 *   npm run backup -- --out <dir>    — just write the encrypted file into <dir>
 *
 * Key comes from env only, never argv, to keep it out of shell history and CI logs.
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import mongoose from "mongoose";

const { env } = await import("../src/config/env.js");
const { runBackup, backupFileName } =
  await import("../src/modules/backup/backup.service.js");
const { writeBackup } = await import("../src/modules/backup/backup.export.js");

const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const out = outIdx !== -1 ? args[outIdx + 1] : null;

await mongoose.connect(env.MONGODB_URI);
try {
  if (out) {
    if (!env.BACKUP_ENCRYPTION_KEY)
      throw new Error("Set BACKUP_ENCRYPTION_KEY first.");
    await fs.promises.mkdir(out, { recursive: true });
    const filePath = path.join(out, backupFileName());
    const { collections } = await writeBackup({
      db: mongoose.connection.db,
      filePath,
      passphrase: env.BACKUP_ENCRYPTION_KEY,
    });
    const documents = collections.reduce((n, c) => n + c.count, 0);
    console.log(
      `Wrote ${filePath}: ${collections.length} collections, ${documents} documents.`,
    );
  } else {
    console.log(await runBackup());
  }
} catch (err) {
  console.error(`Backup failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
