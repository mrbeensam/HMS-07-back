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

  return mongoose.connection;
}

export async function disconnectDb() {
  await mongoose.disconnect();
}
