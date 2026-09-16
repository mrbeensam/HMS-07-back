import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import mongoose from "mongoose";

import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { send } from "../../utils/emailService.js";
import { writeBackup } from "./backup.export.js";
import { FILE_EXTENSION } from "./backup.format.js";
import { isDriveConfigured, uploadBackupToDrive } from "./googleDrive.js";

/**
 * The nightly full-database backup (US-47 "data loss risk is minimised").
 *
 * Follows the reference project's shape — export, send to Google Drive, prune
 * past the retention window, alert on failure — with two differences a
 * hospital needs:
 *
 *   - The file is encrypted before it leaves the process (backup.format.js).
 *     There is no unencrypted path: without BACKUP_ENCRYPTION_KEY the backup
 *     refuses to run and says so.
 *   - It is never emailed. An attachment of every patient record is a data
 *     breach with a subject line. Email carries failure alerts only.
 *
 * Destinations: Google Drive when configured, otherwise BACKUP_DIR (a mounted
 * disk, or the GitHub Actions workspace — see docs/BACKUPS.md).
 */

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;

async function pruneDirectory(dir, retentionDays) {
  const cutoff = Date.now() - retentionDays * 86400000;
  const removed = [];
  for (const name of await fs.promises.readdir(dir)) {
    if (!name.startsWith("hms-backup-") || !name.endsWith(FILE_EXTENSION)) continue;
    const full = path.join(dir, name);
    if ((await fs.promises.stat(full)).mtimeMs < cutoff) {
      await fs.promises.rm(full, { force: true });
      removed.push(name);
    }
  }
  return removed;
}

export function backupFileName(now = new Date()) {
  return `hms-backup-${now.toISOString().slice(0, 19).replace(/[:T]/g, "-")}${FILE_EXTENSION}`;
}

export async function runBackup({ db = mongoose.connection.db, now = new Date() } = {}) {
  const started = Date.now();
  let tmpDir = null;
  try {
    if (!env.BACKUP_ENCRYPTION_KEY) {
      throw new Error(
        "BACKUP_ENCRYPTION_KEY is not set. A backup holds every patient record and is never written unencrypted.",
      );
    }
    if (!isDriveConfigured() && !env.BACKUP_DIR) {
      throw new Error("No backup destination: set the GOOGLE_DRIVE_* variables or BACKUP_DIR.");
    }
    if (!db) throw new Error("Database connection not ready");

    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "hms-backup-"));
    const fileName = backupFileName(now);
    const filePath = path.join(tmpDir, fileName);
    const { collections } = await writeBackup({ db, filePath, passphrase: env.BACKUP_ENCRYPTION_KEY, now });
    const { size } = await fs.promises.stat(filePath);

    let destination;
    let pruned = [];
    if (isDriveConfigured()) {
      ({ pruned } = await uploadBackupToDrive({ filePath, fileName }));
      destination = `Google Drive › ${env.BACKUP_DRIVE_FOLDER}`;
    } else {
      await fs.promises.mkdir(env.BACKUP_DIR, { recursive: true });
      await fs.promises.copyFile(filePath, path.join(env.BACKUP_DIR, fileName));
      pruned = await pruneDirectory(env.BACKUP_DIR, env.BACKUP_RETENTION_DAYS);
      destination = path.resolve(env.BACKUP_DIR);
    }

    const summary = {
      fileName,
      size: mb(size),
      collections: collections.length,
      documents: collections.reduce((n, c) => n + c.count, 0),
      destination,
      pruned: pruned.length,
      tookMs: Date.now() - started,
    };
    logger.info(summary, "Database backup completed");
    return summary;
  } catch (err) {
    logger.error({ err }, "Database backup FAILED");
    const to = env.BACKUP_EMAIL || env.PLATFORM_ADMIN_EMAIL;
    if (to) {
      await send({
        to,
        subject: "HMS nightly backup FAILED",
        text: `The database backup failed at ${new Date().toISOString()}.\n\nError: ${err.message}\n\nNo backup was written for this run. Check the API logs on Render, and run \`npm run backup\` by hand once the cause is fixed.`,
      });
    }
    throw err;
  } finally {
    if (tmpDir) await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
