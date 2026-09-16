import { BillModel } from "./billing.model.js";
import { AdmissionModel } from "../admission/admission.model.js";
import { ConsultationModel } from "../consultation/consultation.model.js";

/**
 * A bill's department: IPD from its admission, OPD from its consultation, else null.
 * Stored at generation because computing it per report run was too slow.
 */
export async function departmentForBill(
  hospitalId,
  { billType, admissionId, lines = [] },
) {
  if (billType === "ipd" && admissionId) {
    const admission = await AdmissionModel.findOne({
      _id: admissionId,
      hospitalId,
    })
      .select("departmentId")
      .lean();
    return admission?.departmentId ?? null;
  }
  const consultationId = lines.find(
    (l) => l.sourceType === "consultation" && l.sourceId,
  )?.sourceId;
  if (!consultationId) return null;
  const consultation = await ConsultationModel.findOne({
    _id: consultationId,
    hospitalId,
  })
    .select("departmentId")
    .lean();
  return consultation?.departmentId ?? null;
}

/**
 * Stamps departmentId on bills lacking one, in-database via $lookup/$merge; idempotent.
 * Only writes departmentId, which the finalised-bill guard does not protect.
 */
export async function backfillBillDepartments() {
  const bills = BillModel.collection.collectionName;
  const stamp = (from, localField) => [
    {
      $lookup: {
        from,
        localField,
        foreignField: "_id",
        pipeline: [{ $project: { departmentId: 1, hospitalId: 1 } }],
        as: "source",
      },
    },
    { $unwind: "$source" },
    // Only from a record in the bill's own hospital.
    {
      $match: {
        $expr: {
          $and: [
            { $eq: ["$source.hospitalId", "$hospitalId"] },
            { $ne: ["$source.departmentId", null] },
          ],
        },
      },
    },
    { $project: { departmentId: "$source.departmentId" } },
    {
      $merge: {
        into: bills,
        on: "_id",
        whenMatched: "merge",
        whenNotMatched: "discard",
      },
    },
  ];

  const before = await BillModel.countDocuments({ departmentId: null });
  await BillModel.aggregate([
    {
      $match: {
        departmentId: null,
        billType: "ipd",
        admissionId: { $ne: null },
      },
    },
    ...stamp(AdmissionModel.collection.collectionName, "admissionId"),
  ]);
  await BillModel.aggregate([
    {
      $match: {
        departmentId: null,
        billType: "opd",
        "lines.sourceType": "consultation",
      },
    },
    {
      $addFields: {
        consultationId: {
          $first: {
            $map: {
              input: {
                $filter: {
                  input: "$lines",
                  cond: { $eq: ["$$this.sourceType", "consultation"] },
                },
              },
              in: "$$this.sourceId",
            },
          },
        },
      },
    },
    ...stamp(ConsultationModel.collection.collectionName, "consultationId"),
  ]);
  const after = await BillModel.countDocuments({ departmentId: null });
  return { stamped: before - after, withoutDepartment: after };
}
