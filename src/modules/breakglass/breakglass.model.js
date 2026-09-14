import mongoose from "mongoose";

const ObjectId = mongoose.Schema.Types.ObjectId;

export const BREAK_GLASS_MINUTES = 60;

export const BREAK_GLASS_CATEGORIES = Object.freeze({
  emergency_treatment: "Emergency treatment",
  patient_unconscious: "Patient unconscious or unable to consent",
  continuity_of_care: "Continuity of care — not on the treating team record",
  other: "Other",
});

/**
 * Emergency access to a restricted record.
 *
 * ---------------------------------------------------------------------------
 * What a grant is, and is not
 * ---------------------------------------------------------------------------
 * It is permission to open ONE patient's record, for a LIMITED time, at the
 * user's OWN scope. A nurse who breaks the glass gets the nursing view of that
 * patient, not a doctor's; a pharmacist gets the pharmacy view. It never
 * elevates a role — it only lifts the restriction on one patient.
 *
 * It is not quiet. Every grant is an audit entry flagged `breakGlass`, every
 * record view under it is flagged too, and every grant sits in a review queue
 * until someone with oversight decides whether it was appropriate.
 */
const BreakGlassGrantSchema = new mongoose.Schema(
  {
    hospitalId: { type: ObjectId, ref: "Hospital", required: true, index: true },
    userId: { type: ObjectId, ref: "User", required: true },
    userName: { type: String, default: "" },
    userRole: { type: String, default: "" },
    patientId: { type: ObjectId, ref: "Patient", required: true, index: true },

    category: { type: String, enum: Object.keys(BREAK_GLASS_CATEGORIES), required: true },
    reason: { type: String, required: true },

    grantedAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    viewCount: { type: Number, default: 0 },

    review: {
      status: { type: String, enum: ["pending", "appropriate", "inappropriate"], default: "pending", index: true },
      reviewedBy: { type: ObjectId, ref: "User", default: null },
      reviewedByName: { type: String, default: "" },
      reviewedAt: { type: Date, default: null },
      note: { type: String, default: "" },
    },
  },
  { timestamps: true },
);

BreakGlassGrantSchema.index({ hospitalId: 1, userId: 1, patientId: 1, expiresAt: -1 });

BreakGlassGrantSchema.pre(["deleteOne", "deleteMany", "findOneAndDelete"], function refuse(next) {
  next(new Error("A break-the-glass grant is part of the audit trail and cannot be deleted."));
});

const BreakGlassGrantModel = mongoose.model("BreakGlassGrant", BreakGlassGrantSchema);

export { BreakGlassGrantModel };
