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

// The exact number of proxies in front of the API — one on Render, its load
// balancer. `req.ip` is then the address that proxy saw. Too many hops and a
// caller can forge X-Forwarded-For, walking through every per-IP limiter and
// writing any address they like into the audit trail; too few and every
// request appears to come from the proxy, so one lockout is everyone's.
app.set("trust proxy", env.TRUST_PROXY_HOPS);

// Pinned rather than left to the default. "simple" parses `?search[$ne]=x` as
// the literal key "search[$ne]", never as `{ search: { $ne: "x" } }` — an
// operator object built from a query string is how a NoSQL injection starts,
// and a later change of default must not quietly bring it back.
app.set("query parser", "simple");

app.use(
  helmet({
    // The API answers JSON and downloads, never pages. A policy that allows
    // nothing means a response somehow rendered as HTML — an error body, a
    // mis-typed download — cannot run script or be framed.
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
      },
    },
    // Only where TLS is real. From a developer's http://localhost it is noise,
    // and from a non-production host on a shared domain it would pin HTTPS on
    // hosts that never asked for it.
    strictTransportSecurity: env.isProd
      ? { maxAge: 31_536_000, includeSubDomains: true }
      : false,
  }),
);

const allowlist = parseAllowlist(env.CORS_ORIGIN);

app.use(
  cors({
    origin(origin, cb) {
      if (isOriginAllowed(origin, { allowlist, isProd: env.isProd })) return cb(null, true);
      // A 403 with the error envelope, not a 500 that pages someone about a
      // browser tab on the wrong domain.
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
// JSON is the only body this API reads. Form bodies are parsed flat and small,
// so `a[b][$gt]=` stays a string key rather than a nested operator object.
app.use(express.urlencoded({ extended: false, limit: "100kb" }));

app.use(requestContextProvider);

// Redaction lives on the root logger (config/logRedaction.js): pino-http
// ignores a `redact` option when handed an existing logger.
app.use(
  pinoHttp({
    logger,
    genReqId: (req) => req.id,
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

// There is no public `/uploads` mount. It served the upload directory to
// anyone, with no authentication and no tenant check, at guessable-by-listing
// paths — and the documents it exists for are identity papers, consent forms
// and scanned reports. A file route, when one is needed, must go through the
// tenant gate like every other read of patient data.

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
    },
  });
});

app.use("/api/v1", routes);

app.use(notFoundHandler);
app.use(errorHandler);

export { app };
