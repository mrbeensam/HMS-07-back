import cron from "node-cron";
import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { runBackup } from "./backup.service.js";

const DEFAULT_SCHEDULE = "0 21 * * *";

/**
 * Nightly backup at 21:00 UTC (02:30 IST) unless BACKUP_CRON is set; only with a passphrase.
 * Fires only while the process is up; a malformed BACKUP_CRON falls back rather than crash startup.
 */
export function startBackupCron() {
  if (!env.BACKUP_ENCRYPTION_KEY) {
    logger.info(
      "Nightly backup not scheduled: BACKUP_ENCRYPTION_KEY is not set",
    );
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
