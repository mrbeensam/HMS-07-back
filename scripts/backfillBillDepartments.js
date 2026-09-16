/**
 * Stamps a department on bills that lack one. Idempotent; see billing/billDepartment.js.
 *
 *   node scripts/backfillBillDepartments.js          # the database in MONGODB_URI
 *   node scripts/backfillBillDepartments.js --perf   # the local performance database
 */
import mongoose from "mongoose";

const perf = process.argv.includes("--perf");

let stop = async () => {};
if (perf) {
  // Local only: pinEnv sets env before app config loads, so a real URI cannot be used.
  const { startPerfReplSet, pinEnv } = await import("./perfDb.js");
  const db = await startPerfReplSet();
  pinEnv(db.uri);
  stop = db.stop;
}

const { connectDb } = await import("../src/config/db.js");
const { backfillBillDepartments } =
  await import("../src/modules/billing/billDepartment.js");

try {
  await connectDb();
  const started = Date.now();
  const result = await backfillBillDepartments();
  console.log(
    `Stamped ${result.stamped} bill(s) with a department in ${Math.round((Date.now() - started) / 100) / 10}s; ` +
      `${result.withoutDepartment} have none (pharmacy or laboratory charges only).`,
  );
} finally {
  await mongoose.disconnect().catch(() => {});
  await stop();
}
