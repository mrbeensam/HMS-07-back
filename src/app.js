import express from "express";
import helmet from "helmet";
import cors from "cors";
import rateLimit from "express-rate-limit";
import pinoHttp from "pino-http";
import mongoose from "mongoose";

import { env } from "./config/env.js";
import { logger } from "./config/logger.js";
import { parseAllowlist, isOriginAllowed } from "./config/corsPolicy.js";
import { AppError } from "./utils/AppError.js";
import { requestContextProvider } from "./middlewares/requestContextProvider.js";
import { errorHandler } from "./middlewares/errorHandler.js";
import { notFoundHandler } from "./middlewares/notFoundHandler.js";
import routes from "./routes/index.js";

const app = express();

app.disable("x-powered-by");

// exact proxy hop count: too many lets a caller forge X-Forwarded-For past every
// per-IP limiter; too few makes every request look like the proxy itself
app.set("trust proxy", env.TRUST_PROXY_HOPS);

// pinned: "simple" keeps `?search[$ne]=x` a literal key rather than an operator
// object, so a query string cannot start a NoSQL injection
app.set("query parser", "simple");

app.use(
  helmet({
    // the API answers JSON and downloads only, so deny everything: a response
    // rendered as HTML by mistake can then neither run script nor be framed
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
      },
    },
    // only where TLS is real: from a non-prod host on a shared domain this would
    // pin HTTPS on hosts that never asked for it
    strictTransportSecurity: env.isProd
      ? { maxAge: 31_536_000, includeSubDomains: true }
      : false,
  }),
);

const allowlist = parseAllowlist(env.CORS_ORIGIN);

app.use(
  cors({
    origin(origin, cb) {
      if (isOriginAllowed(origin, { allowlist, isProd: env.isProd }))
        return cb(null, true);
      // a 403 in the error envelope, not a 500
      return cb(
        new AppError("This origin is not allowed to call the API", 403, {
          code: "CORS_ORIGIN_DENIED",
        }),
      );
    },
    credentials: true,
  }),
);

app.use(express.json({ limit: "2mb" }));
// parsed flat, so `a[b][$gt]=` stays a string key rather than a nested operator
// object
app.use(express.urlencoded({ extended: false, limit: "100kb" }));

app.use(requestContextProvider);

// redaction lives on the root logger (config/logRedaction.js): pino-http ignores
// a `redact` option when handed an existing logger
app.use(
  pinoHttp({
    logger,
    genReqId: (req) => req.id,
    // successful reads log at debug to keep poll traffic out of the way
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

// no public `/uploads` mount: uploaded documents are patient data and must be
// read through an authenticated, tenant-scoped route
app.get("/health", (_req, res) => {
  const dbState = mongoose.connection.readyState;
  const healthy = dbState === 1;
  res.status(healthy ? 200 : 503).json({
    success: healthy,
    data: {
      status: healthy ? "ok" : "degraded",
      db:
        ["disconnected", "connected", "connecting", "disconnecting"][dbState] ??
        "unknown",
      uptimeSeconds: Math.round(process.uptime()),
      version: "1.0.0",
    },
  });
});

app.use("/api/v1", routes);

app.use(notFoundHandler);
app.use(errorHandler);

export { app };
