import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * One bed movement. Admission, transfer, discharge.
 *
 * Kept as a history rather than only a current bed, because "which bed was this
 * patient in on Tuesday night" is a question that gets asked — for infection
 * tracing, for billing a room charge, and after an incident.
 */
const BedMovementSchema = new mongoose.Schema(
  {
    bedId: { type: mongoose.Schema.Types.ObjectId, ref: "Bed", required: true },
    bedNumber: { type: String, default: "" },
    wardId: { type: mongoose.Schema.Types.ObjectId, ref: "Ward", default: null },
    wardName: { type: String, default: "" },
    roomNumber: { type: String, default: "" },

    from: { type: Date, required: true },
    to: { type: Date, default: null },

    reason: { type: String, default: "" },
    movedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    movedByName: { type: String, default: "" },
  },
  { _id: true },
);

/**
 * An inpatient stay.
 *
 * IP-03 is the rule this model is shaped around: bed status follows the
 * patient automatically. Admission occupies, transfer moves, discharge frees.
 * Nothing here writes a bed's status directly — `bedService` does, and only
 * ever as a consequence of one of those three events.
 */
const AdmissionSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },
    admissionNumber: { type: String, required: true, index: true },

    patientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    /** The consultant responsible. Changes on handover between teams. */
    doctorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    departmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Department",
      default: null,
      index: true,
    },
    /** The consultation that recommended admission (OP-04), where there was one. */
    consultationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Consultation",
      default: null,
    },

    // ---- Current location. Derived from the movement history. -------------
    bedId: { type: mongoose.Schema.Types.ObjectId, ref: "Bed", default: null, index: true },
    wardId: { type: mongoose.Schema.Types.ObjectId, ref: "Ward", default: null, index: true },
    roomId: { type: mongoose.Schema.Types.ObjectId, ref: "Room", default: null },

    bedMovements: { type: [BedMovementSchema], default: [] },

    // ---- IP-01: why they are here -----------------------------------------
    reason: { type: String, required: true },
    provisionalDiagnosis: { type: String, default: "" },
    expectedStayDays: { type: Number, default: null },

    admittedAt: { type: Date, default: Date.now, index: true },
    admittedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    admittedByName: { type: String, default: "" },

    admissionType: {
      type: String,
      enum: ["planned", "emergency", "transfer_in", "day_care"],
      default: "planned",
    },

    status: {
      type: String,
      enum: ["admitted", "discharged", "transferred_out", "lama", "deceased"],
      default: "admitted",
      index: true,
    },

    // ---- IP-05: discharge requires all three ------------------------------
    /**
     * A discharge without a summary is a patient sent home with nothing for
     * the next clinician to read. The service refuses to complete one without
     * all three of these.
     */
    dischargeSummary: { type: String, default: "" },
    dischargeMedication: { type: String, default: "" },
    followUpInstructions: { type: String, default: "" },
    dischargeDiagnosis: { type: String, default: "" },

    dischargedAt: { type: Date, default: null, index: true },
    dischargedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    dischargedByName: { type: String, default: "" },
    dischargeType: {
      type: String,
      enum: ["", "routine", "against_advice", "referred", "absconded", "deceased"],
      default: "",
    },

    /**
     * Nursing assignment for the current shift (NU-01).
     * Reassigned each shift rather than held for the whole stay.
     */
    assignedNurseId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },

    /**
     * NEWS2 Scale 2 must be PRESCRIBED, never inferred. It belongs to the
     * patient's respiratory physiology, and applying it by guess scores a
     * deteriorating patient as well.
     */
    useNews2Scale2: { type: Boolean, default: false },
    scale2OrderedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },

    /** Denormalised from the latest observation so the ward board is one query. */
    latestNews2Score: { type: Number, default: null },
    latestNews2Band: { type: String, default: "" },
    latestObservationAt: { type: Date, default: null },

    ...softDeleteFields,
  },
  { timestamps: true },
);

AdmissionSchema.index(
  { hospitalId: 1, admissionNumber: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
// The ward list, and the ICU list.
AdmissionSchema.index({ hospitalId: 1, status: 1, wardId: 1 });
// A nurse's assigned patients for this shift.
AdmissionSchema.index({ hospitalId: 1, assignedNurseId: 1, status: 1 });
// The patient's admission history.
AdmissionSchema.index({ hospitalId: 1, patientId: 1, admittedAt: -1 });
// Admissions and discharges in a date range: the admissions and bed-occupancy reports.
AdmissionSchema.index({ hospitalId: 1, admittedAt: 1 });
AdmissionSchema.index({ hospitalId: 1, dischargedAt: 1 });
// Which recommendations (US-17) have already become admissions.
AdmissionSchema.index({ hospitalId: 1, consultationId: 1 });

/**
 * One patient cannot be admitted twice at once.
 *
 * A partial unique index rather than a service check alone: two admission
 * requests arriving together would both pass a `findOne` and both write, and
 * the patient would occupy two beds.
 */
AdmissionSchema.index(
  { hospitalId: 1, patientId: 1 },
  { unique: true, partialFilterExpression: { status: "admitted", isDeleted: false } },
);

AdmissionSchema.pre("deleteOne", function refuse(next) {
  next(new Error("Clinical history is append-only. An admission cannot be deleted."));
});
AdmissionSchema.pre("findOneAndDelete", function refuse(next) {
  next(new Error("Clinical history is append-only. An admission cannot be deleted."));
});

/** Whole days, counting the day of admission. Used for the room charge. */
AdmissionSchema.methods.lengthOfStayDays = function lengthOfStay(asOf = new Date()) {
  const end = this.dischargedAt || asOf;
  const ms = end.getTime() - this.admittedAt.getTime();
  return Math.max(1, Math.ceil(ms / 86400000));
};

const AdmissionModel = mongoose.model("Admission", AdmissionSchema);

export { AdmissionModel };
