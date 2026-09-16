import cron from "node-cron";
import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { runBackup } from "./backup.service.js";

const DEFAULT_SCHEDULE = "0 21 * * *";

/**
 * Nightly backup, 21:00 UTC (02:30 in India) unless BACKUP_CRON says otherwise.
 *
 * Only scheduled when a passphrase is configured: a server without one has
 * nowhere safe to write, and a job that fails every night teaches people to
 * ignore the alert. `node-cron` only fires while the process is up, so a host
 * that sleeps should run `npm run backup` from a scheduler instead
 * (docs/BACKUPS.md).
 *
 * A malformed expression falls back to the default rather than throwing out
 * of startup and crash-looping the API.
 */
export function startBackupCron() {
  if (!env.BACKUP_ENCRYPTION_KEY) {
    logger.info("Nightly backup not scheduled: BACKUP_ENCRYPTION_KEY is not set");
    return null;
  }
  const run = () => runBackup().catch(() => {}); // runBackup logs and alerts itself
  for (const schedule of [env.BACKUP_CRON, DEFAULT_SCHEDULE]) {
    try {
      const task = cron.schedule(schedule, run, { timezone: "UTC" });
      logger.info({ schedule }, "Nightly database backup scheduled");
      return task;
    } catch (err) {
      logger.error({ err, schedule }, "Invalid BACKUP_CRON expression");
    }
  }
  return null;
}
