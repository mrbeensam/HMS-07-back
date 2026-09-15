import { BillModel } from "./billing.model.js";
import { AdmissionModel } from "../admission/admission.model.js";
import { ConsultationModel } from "../consultation/consultation.model.js";

/**
 * Which department a bill belongs to.
 *
 * The billing report's department filter has always meant "bills for
 * admissions to, or consultations in, this department": an inpatient bill is
 * its admission's department, an outpatient bill its consultation's. A bill
 * with neither — pharmacy or laboratory charges alone — belongs to no
 * department and is counted only in the hospital-wide report, as before.
 *
 * Worked out once, when the bill is generated, and stored on it. Worked out on
 * every report run instead, it cost two lookups per bill: ten seconds for a
 * year of one department's bills.
 */
export async function departmentForBill(hospitalId, { billType, admissionId, lines = [] }) {
  if (billType === "ipd" && admissionId) {
    const admission = await AdmissionModel.findOne({ _id: admissionId, hospitalId }).select("departmentId").lean();
    return admission?.departmentId ?? null;
  }
  const consultationId = lines.find((l) => l.sourceType === "consultation" && l.sourceId)?.sourceId;
  if (!consultationId) return null;
  const consultation = await ConsultationModel.findOne({ _id: consultationId, hospitalId }).select("departmentId").lean();
  return consultation?.departmentId ?? null;
}

/**
 * Stamps every bill that has no department yet, by the same rule.
 *
 * For bills generated before the field existed. Runs inside the database —
 * a lookup and a $merge back into the bills — so it does not pull a hospital's
 * bills through the API, and is safe to run again: a stamped bill is skipped.
 * It writes only `departmentId`, which the finalised-bill guard does not
 * protect, because it changes nothing the bill charged.
 */
export async function backfillBillDepartments() {
  const bills = BillModel.collection.collectionName;
  const stamp = (from, localField) => [
    { $lookup: { from, localField, foreignField: "_id", pipeline: [{ $project: { departmentId: 1, hospitalId: 1 } }], as: "source" } },
    { $unwind: "$source" },
    // Only from a record in the bill's own hospital.
    { $match: { $expr: { $and: [{ $eq: ["$source.hospitalId", "$hospitalId"] }, { $ne: ["$source.departmentId", null] }] } } },
    { $project: { departmentId: "$source.departmentId" } },
    { $merge: { into: bills, on: "_id", whenMatched: "merge", whenNotMatched: "discard" } },
  ];

  const before = await BillModel.countDocuments({ departmentId: null });
  await BillModel.aggregate([
    { $match: { departmentId: null, billType: "ipd", admissionId: { $ne: null } } },
    ...stamp(AdmissionModel.collection.collectionName, "admissionId"),
  ]);
  await BillModel.aggregate([
    { $match: { departmentId: null, billType: "opd", "lines.sourceType": "consultation" } },
    {
      $addFields: {
        consultationId: {
          $first: {
            $map: { input: { $filter: { input: "$lines", cond: { $eq: ["$$this.sourceType", "consultation"] } } }, in: "$$this.sourceId" },
          },
        },
      },
    },
    ...stamp(ConsultationModel.collection.collectionName, "consultationId"),
  ]);
  const after = await BillModel.countDocuments({ departmentId: null });
  return { stamped: before - after, withoutDepartment: after };
}
