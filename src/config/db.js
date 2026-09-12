import mongoose from "mongoose";
import { env } from "./env.js";
import { logger } from "./logger.js";

let transactionsSupported = false;

/**
 * Does this deployment support multi-document transactions?
 *
 * Admission, discharge, dispensing and billing each write several collections
 * that must move together — a bed marked Occupied against an admission that
 * failed to save is a patient the ward cannot find. Where transactions are
 * available we use them; where they are not (a standalone mongod on a dev
 * laptop) the services fall back to sequential writes with compensating
 * cleanup, and say so in the log rather than pretending.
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
 * Build every registered model's indexes before the server accepts traffic.
 *
 * Mongoose creates indexes lazily and in the background, so without this a
 * process can start serving while its unique constraints do not yet exist. The
 * consequences here are not cosmetic: the uniqueness of a patient ID, an
 * employee ID and a hospital-scoped email are all enforced by index alone, and
 * two requests arriving in that window are both accepted.
 *
 * The sequence counter made this visible — twenty-five concurrent allocations
 * against a not-yet-built unique index produced several counter documents, each
 * incrementing on its own, and handed the same number to two callers. In
 * production that is two patients sharing a hospital number.
 *
 * Index creation is idempotent, so the cost after the first boot is a round
 * trip per model.
 */
export async function ensureIndexes() {
  const models = Object.values(mongoose.models);
  const results = await Promise.allSettled(models.map((m) => m.init()));

  const failed = results
    .map((r, i) => (r.status === "rejected" ? { model: models[i].modelName, reason: r.reason } : null))
    .filter(Boolean);

  if (failed.length) {
    // Worth shouting about: the process is running without a constraint it
    // believes it has. It is not worth refusing to start, because an index
    // conflict on one collection should not take a hospital offline.
    for (const f of failed) {
      logger.error({ err: f.reason, model: f.model }, "Index build FAILED — uniqueness not enforced");
    }
  }

  logger.debug({ models: models.length, failed: failed.length }, "Indexes ready");
  return { total: models.length, failed: failed.length };
}

export async function disconnectDb() {
  await mongoose.disconnect();
}
