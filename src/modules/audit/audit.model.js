import mongoose from "mongoose";

/**
 * The audit trail.
 *
 * AD-04: every login, create, edit and record view is logged with user, action
 * and timestamp, and entries are immutable.
 *
 * Logging *views* — not just writes — is the part that matters. An access
 * control model nobody can inspect is a claim, not a control. When a consultant
 * asks who opened their patient's record at 02:40, the answer has to be a
 * specific person from a specific machine.
 *
 * Immutability is enforced three ways: no update or delete method exists on the
 * repository, the pre-hooks below reject any that are attempted through the
 * model directly, and no route is mounted that could reach one.
 */
const AuditLogSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },

    // Denormalised on purpose. A deactivated user's name must still read
    // correctly on a three-year-old entry, and joining User at read time would
    // show their *current* role rather than the one they acted with.
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    userName: { type: String, default: "" },
    userRole: { type: String, default: "" },
    employeeId: { type: String, default: "" },

    /** Dotted verb: "auth.login", "patient.create", "record.view". */
    action: { type: String, required: true, index: true },

    entityType: { type: String, default: "", index: true },
    entityId: { type: mongoose.Schema.Types.ObjectId, default: null, index: true },

    /**
     * Set whenever the entry concerns a patient, even when the entity is
     * something else (a prescription, a bill). It is what makes "show me
     * everyone who touched this patient's record" a single indexed query.
     */
    patientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Patient",
      default: null,
      index: true,
    },

    /** One human sentence. Written for the person auditing, not for a developer. */
    description: { type: String, default: "" },

    outcome: {
      type: String,
      enum: ["success", "failure", "denied"],
      default: "success",
      index: true,
    },

    /**
     * Access taken outside the user's normal rights. Indexed and flagged
     * because these are the entries an auditor reads first.
     */
    breakGlass: { type: Boolean, default: false, index: true },
    reason: { type: String, default: "" },

    requestId: { type: String, default: "" },
    ip: { type: String, default: "" },
    userAgent: { type: String, default: "" },

    /** Small, non-clinical context. Never the record contents themselves. */
    metadata: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    // Nothing in this collection is ever versioned, because nothing is ever
    // modified.
    versionKey: false,
  },
);

// The three queries an auditor actually runs: what did this person do, who
// touched this patient, what happened in this window.
AuditLogSchema.index({ hospitalId: 1, createdAt: -1 });
AuditLogSchema.index({ hospitalId: 1, userId: 1, createdAt: -1 });
AuditLogSchema.index({ hospitalId: 1, patientId: 1, createdAt: -1 });
AuditLogSchema.index({ hospitalId: 1, action: 1, createdAt: -1 });

function refuseMutation(next) {
  next(new Error("Audit entries are immutable and cannot be modified or deleted"));
}

// Belt and braces. The repository exposes no mutation, but a future caller
// reaching for the model directly gets an error rather than a silent rewrite of
// the record that exists to be trustworthy.
AuditLogSchema.pre("updateOne", function pre(next) {
  refuseMutation(next);
});
AuditLogSchema.pre("updateMany", function pre(next) {
  refuseMutation(next);
});
AuditLogSchema.pre("findOneAndUpdate", function pre(next) {
  refuseMutation(next);
});
AuditLogSchema.pre("deleteOne", function pre(next) {
  refuseMutation(next);
});
AuditLogSchema.pre("deleteMany", function pre(next) {
  refuseMutation(next);
});
AuditLogSchema.pre("findOneAndDelete", function pre(next) {
  refuseMutation(next);
});

const AuditLogModel = mongoose.model("AuditLog", AuditLogSchema);

export { AuditLogModel };
