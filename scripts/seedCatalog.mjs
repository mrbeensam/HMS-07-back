/**
 * Load the standard laboratory catalogue into every approved hospital that
 * does not have it yet.
 *
 *   npm run seed:catalog
 *
 * Idempotent: tests a hospital already has — by code — are left untouched, so
 * a laboratory's own edited reference ranges are never overwritten. New
 * hospitals can also load it themselves from the laboratory settings, through
 * POST /laboratory/tests/load-standard.
 */
import mongoose from "mongoose";

import { connectDb } from "../src/config/db.js";
import { logger } from "../src/config/logger.js";
import { HospitalModel } from "../src/modules/hospital/hospital.model.js";
import { laboratoryService } from "../src/modules/laboratory/laboratory.service.js";

async function main() {
  await connectDb();

  const hospitals = await HospitalModel.find({ isDeleted: { $ne: true } }).select("_id name code");
  for (const hospital of hospitals) {
    const { added } = await laboratoryService.loadStandardCatalogue(hospital._id);
    logger.info(
      { hospital: hospital.code, added: added.length },
      added.length
        ? `${hospital.name}: added ${added.join(", ")}`
        : `${hospital.name}: catalogue already complete`,
    );
  }
}

main()
  .catch((err) => {
    logger.fatal(err, "Catalogue seed failed");
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
