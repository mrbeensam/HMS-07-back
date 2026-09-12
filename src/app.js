import express from "express";
import helmet from "helmet";
import cors from "cors";
import rateLimit from "express-rate-limit";
import pinoHttp from "pino-http";
import path from "node:path";
import mongoose from "mongoose";

import { env } from "./config/env.js";
import { logger } from "./config/logger.js";
import { requestContextProvider } from "./middlewares/requestContextProvider.js";
import { errorHandler } from "./middlewares/errorHandler.js";
import { notFoundHandler } from "./middlewares/notFoundHandler.js";
import routes from "./routes/index.js";

const app = express();

app.disable("x-powered-by");
// Exactly one hop: the reverse proxy in front of us. Trusting every hop would
// let a caller forge X-Forwarded-For and defeat the per-IP rate limiter.
app.set("trust proxy", 1);

app.use(helmet());

const allowlist = env.CORS_ORIGIN
  ? env.CORS_ORIGIN.split(",").map((o) => o.trim()).filter(Boolean)
  : [];

app.use(
  cors({
    origin(origin, cb) {
      // No Origin header: same-origin, curl, or a native app. Always allowed —
      // CORS is a browser control and these are not browsers.
      if (!origin) return cb(null, true);
      if (allowlist.includes(origin)) return cb(null, true);
      // An empty allowlist in production denies everything rather than
      // defaulting open. Misconfiguration should fail loudly, not silently
      // expose the API to any origin.
      if (!env.isProd && allowlist.length === 0) return cb(null, true);
      return cb(new Error("Not allowed by CORS"));
    },
    credentials: true,
  }),
);

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

app.use(requestContextProvider);

app.use(
  pinoHttp({
    logger,
    genReqId: (req) => req.id,
    redact: {
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        "req.body.password",
        "req.body.newPassword",
        "req.body.currentPassword",
        "res.headers['set-cookie']",
      ],
      censor: "[redacted]",
    },
    // A hospital runs hundreds of polls a minute. Successful reads log at
    // debug; anything that failed keeps its full line.
    customLogLevel(_req, res, err) {
      if (err || res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      return "debug";
    },
  }),
);

app.use(
  rateLimit({
    windowMs: 60_000,
    limit: 600,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    handler: (_req, res) =>
      res.status(429).json({
        success: false,
        error: {
          code: "TOO_MANY_REQUESTS",
          message: "Too many requests. Slow down and try again shortly.",
        },
      }),
  }),
);

app.use("/uploads", express.static(path.resolve(env.UPLOAD_DIR)));

app.get("/health", (_req, res) => {
  const dbState = mongoose.connection.readyState;
  const healthy = dbState === 1;
  res.status(healthy ? 200 : 503).json({
    success: healthy,
    data: {
      status: healthy ? "ok" : "degraded",
      db: ["disconnected", "connected", "connecting", "disconnecting"][dbState] ?? "unknown",
      uptimeSeconds: Math.round(process.uptime()),
      version: "1.0.0",
      environment: env.NODE_ENV,
    },
  });
});

app.use("/api/v1", routes);

app.use(notFoundHandler);
app.use(errorHandler);

export { app };
