/**
 * Run the backup now.
 *
 *   npm run backup                   — to the configured destination (Drive or BACKUP_DIR)
 *   npm run backup -- --out <dir>    — just write the encrypted file into <dir>
 *
 * Reads MONGODB_URI and BACKUP_ENCRYPTION_KEY from the environment (or .env).
 * The passphrase is deliberately not accepted as an argument: arguments end up
 * in shell history and CI logs.
 *
 * This is also how a host that sleeps gets its nightly backup: a GitHub
 * Actions schedule (or a Render cron job) runs this script. See docs/BACKUPS.md.
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import mongoose from "mongoose";

const { env } = await import("../src/config/env.js");
const { runBackup, backupFileName } = await import("../src/modules/backup/backup.service.js");
const { writeBackup } = await import("../src/modules/backup/backup.export.js");

const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const out = outIdx !== -1 ? args[outIdx + 1] : null;

await mongoose.connect(env.MONGODB_URI);
try {
  if (out) {
    if (!env.BACKUP_ENCRYPTION_KEY) throw new Error("Set BACKUP_ENCRYPTION_KEY first.");
    await fs.promises.mkdir(out, { recursive: true });
    const filePath = path.join(out, backupFileName());
    const { collections } = await writeBackup({ db: mongoose.connection.db, filePath, passphrase: env.BACKUP_ENCRYPTION_KEY });
    const documents = collections.reduce((n, c) => n + c.count, 0);
    console.log(`Wrote ${filePath}: ${collections.length} collections, ${documents} documents.`);
  } else {
    console.log(await runBackup());
  }
} catch (err) {
  console.error(`Backup failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
