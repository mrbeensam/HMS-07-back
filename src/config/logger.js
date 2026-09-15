import pino from "pino";
import { env } from "./env.js";
import { REDACT_PATHS, REDACT_CENSOR } from "./logRedaction.js";

/**
 * One logger for the process.
 *
 * In a hospital deployment the log is a clinical-safety artefact as much as an
 * ops one — it is how you reconstruct who saw what and when. The audit trail
 * (immutable, in Mongo) is the real record; this is the operational companion.
 * Nothing patient-identifying should be logged here on purpose.
 */
const logger = pino({
  level: env.isProd ? "info" : "debug",
  redact: { paths: [...REDACT_PATHS], censor: REDACT_CENSOR },
  ...(env.isProd
    ? {}
    : {
        transport: {
          target: "pino-pretty",
          options: { colorize: true, translateTime: "HH:MM:ss", ignore: "pid,hostname" },
        },
      }),
});

export { logger };
