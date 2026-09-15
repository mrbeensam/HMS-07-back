/**
 * Stamps a department on bills generated before bills carried one.
 *
 *   node scripts/backfillBillDepartments.js          # the database in MONGODB_URI
 *   node scripts/backfillBillDepartments.js --perf   # the local performance database
 *
 * Idempotent: bills that already have a department are skipped, so it is safe
 * to run after every deploy. See src/modules/billing/billDepartment.js for the
 * rule and why the field exists.
 */
import mongoose from "mongoose";

const perf = process.argv.includes("--perf");

let stop = async () => {};
if (perf) {
  // The perf database only: startPerfReplSet refuses any non-local URI, and
  // pinEnv sets the environment before the app's config can read a real one.
  const { startPerfReplSet, pinEnv } = await import("./perfDb.js");
  const db = await startPerfReplSet();
  pinEnv(db.uri);
  stop = db.stop;
}

const { connectDb } = await import("../src/config/db.js");
const { backfillBillDepartments } = await import("../src/modules/billing/billDepartment.js");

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
