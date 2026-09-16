import mongoose from "mongoose";

/**
 * AD-04 audit trail: logins, writes and record views. Immutable: no repository mutations,
 * no routes, and the hooks below refuse any update or delete.
 */
const AuditLogSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },

    // Denormalised so entries keep the name and role the user had at the time.
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    userName: { type: String, default: "" },
    userRole: { type: String, default: "" },
    employeeId: { type: String, default: "" },

    /** Dotted verb: "auth.login", "patient.create", "record.view". */
    action: { type: String, required: true, index: true },

    entityType: { type: String, default: "", index: true },
    entityId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
      index: true,
    },

    /** Set whenever the entry concerns a patient, even if the entity is something else. */
    patientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Patient",
      default: null,
      index: true,
    },

    /** One plain sentence for the auditor. */
    description: { type: String, default: "" },

    outcome: {
      type: String,
      enum: ["success", "failure", "denied"],
      default: "success",
      index: true,
    },

    /** Access taken outside the user's normal rights. */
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
    versionKey: false,
  },
);

// Auditor queries: by time window, user, patient and action.
AuditLogSchema.index({ hospitalId: 1, createdAt: -1 });
AuditLogSchema.index({ hospitalId: 1, userId: 1, createdAt: -1 });
AuditLogSchema.index({ hospitalId: 1, patientId: 1, createdAt: -1 });
AuditLogSchema.index({ hospitalId: 1, action: 1, createdAt: -1 });
// Tenant-scoped filters (outcome, break-glass, entity type), newest first.
AuditLogSchema.index({ hospitalId: 1, outcome: 1, createdAt: -1 });
AuditLogSchema.index({ hospitalId: 1, breakGlass: 1, createdAt: -1 });
AuditLogSchema.index({ hospitalId: 1, entityType: 1, createdAt: -1 });

function refuseMutation(next) {
  next(
    new Error("Audit entries are immutable and cannot be modified or deleted"),
  );
}

// Refuse every query-level write, including the replace forms.
for (const op of [
  "updateOne",
  "updateMany",
  "findOneAndUpdate",
  "replaceOne",
  "findOneAndReplace",
  "deleteOne",
  "deleteMany",
  "findOneAndDelete",
]) {
  AuditLogSchema.pre(op, { query: true, document: false }, function pre(next) {
    refuseMutation(next);
  });
}

// Document-level forms, including save() on a loaded entry, which query hooks never see.
AuditLogSchema.pre(
  ["deleteOne", "updateOne"],
  { document: true, query: false },
  function pre(next) {
    refuseMutation(next);
  },
);
AuditLogSchema.pre("save", function pre(next) {
  if (!this.isNew) return refuseMutation(next);
  next();
});

// `bulkWrite` bypasses other middleware; allow inserts only.
AuditLogSchema.pre("bulkWrite", function pre(next, ops) {
  if ((ops || []).some((op) => !op.insertOne)) return refuseMutation(next);
  next();
});

const AuditLogModel = mongoose.model("AuditLog", AuditLogSchema);

export { AuditLogModel };
