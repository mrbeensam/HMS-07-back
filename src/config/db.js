import mongoose from "mongoose";
import { env } from "./env.js";
import { logger } from "./logger.js";

let transactionsSupported = false;

/**
 * Whether this deployment supports multi-document transactions (replica set or
 * sharded); services fall back to sequential writes with cleanup when it cannot.
 */
export function txSupported() {
  return transactionsSupported;
}

export async function connectDb(uri = env.MONGODB_URI) {
  mongoose.set("strictQuery", true);

  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 10_000,
  });

  try {
    const info = await mongoose.connection.db.admin().command({ hello: 1 });
    transactionsSupported = Boolean(info.setName || info.msg === "isdbgrid");
  } catch {
    transactionsSupported = false;
  }

  logger.info(
    { transactions: transactionsSupported },
    transactionsSupported
      ? "MongoDB connected (replica set — transactions enabled)"
      : "MongoDB connected (standalone — transactions unavailable, using fallback writes)",
  );

  await ensureIndexes();

  return mongoose.connection;
}

/**
 * Build every registered model's indexes before the server accepts traffic:
 * mongoose builds them lazily, so unique constraints would not exist until then.
 */
export async function ensureIndexes() {
  const models = Object.values(mongoose.models);
  const results = await Promise.allSettled(models.map((m) => m.init()));

  const failed = results
    .map((r, i) =>
      r.status === "rejected"
        ? { model: models[i].modelName, reason: r.reason }
        : null,
    )
    .filter(Boolean);

  if (failed.length) {
    // log loudly but keep booting: one bad index should not take the API offline
    for (const f of failed) {
      logger.error(
        { err: f.reason, model: f.model },
        "Index build FAILED — uniqueness not enforced",
      );
    }
  }

  logger.debug(
    { models: models.length, failed: failed.length },
    "Indexes ready",
  );
  return { total: models.length, failed: failed.length };
}

export async function disconnectDb() {
  await mongoose.disconnect();
}
