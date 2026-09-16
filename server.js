import http from "node:http";
import fs from "node:fs";
import path from "node:path";

import { app } from "./src/app.js";
import { env } from "./src/config/env.js";
import { logger } from "./src/config/logger.js";
import { connectDb } from "./src/config/db.js";
import { initSocket } from "./src/config/socket.js";
import {
  startEscalationTimer,
  stopEscalationTimer,
} from "./src/modules/laboratory/labEscalation.js";
import { startBackupCron } from "./src/modules/backup/backup.cron.js";

async function main() {
  fs.mkdirSync(path.resolve(env.UPLOAD_DIR), { recursive: true });

  await connectDb();

  const server = http.createServer(app);
  initSocket(server);

  server.listen(env.PORT, () => {
    logger.info(`HMS API listening on :${env.PORT} (${env.NODE_ENV})`);
  });

  // Unacknowledged critical lab results widen their audience on a timer. Also
  // swept on every queue and inbox read — see labEscalation.js for why a timer
  // alone is not enough on a host that sleeps idle processes.
  startEscalationTimer();

  // US-47: nightly encrypted backup, when a passphrase is configured.
  const backupTask = startBackupCron();

  const shutdown = (signal) => {
    logger.info(`${signal} received — shutting down`);
    stopEscalationTimer();
    backupTask?.stop();
    server.close(() => process.exit(0));
    // A request still streaming a PDF export should not hold the process open
    // forever, but it should get a moment to finish.
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

process.on("unhandledRejection", (reason) => {
  logger.error({ reason }, "Unhandled promise rejection");
});

process.on("uncaughtException", (err) => {
  logger.fatal(err, "Uncaught exception — exiting");
  // Give pino's transport worker a tick to flush before the process dies,
  // otherwise the line explaining the crash is the one line that never lands.
  setTimeout(() => process.exit(1), 100);
});

main().catch((err) => {
  logger.fatal(err, "Failed to start");
  setTimeout(() => process.exit(1), 100);
});
