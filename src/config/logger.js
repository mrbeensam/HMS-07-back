import pino from "pino";
import { env } from "./env.js";
import { REDACT_PATHS, REDACT_CENSOR } from "./logRedaction.js";

/**
 * The one logger for the process. The audit trail in Mongo is the real record;
 * nothing patient-identifying belongs here.
 */
const logger = pino({
  level: env.isProd ? "info" : "debug",
  redact: { paths: [...REDACT_PATHS], censor: REDACT_CENSOR },
  ...(env.isProd
    ? {}
    : {
        transport: {
          target: "pino-pretty",
          options: {
            colorize: true,
            translateTime: "HH:MM:ss",
            ignore: "pid,hostname",
          },
        },
      }),
});

export { logger };
