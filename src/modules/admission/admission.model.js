import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

/** One bed movement; the history serves infection tracing, room billing and incident review. */
const BedMovementSchema = new mongoose.Schema(
  {
    bedId: { type: mongoose.Schema.Types.ObjectId, ref: "Bed", required: true },
    bedNumber: { type: String, default: "" },
    wardId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Ward",
      default: null,
    },
    wardName: { type: String, default: "" },
    roomNumber: { type: String, default: "" },

    from: { type: Date, required: true },
    to: { type: Date, default: null },

    reason: { type: String, default: "" },
    movedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    movedByName: { type: String, default: "" },
  },
  { _id: true },
);

/** An inpatient stay. Bed status follows admission, transfer and discharge via `bedService` (IP-03). */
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
    bedId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Bed",
      default: null,
      index: true,
    },
    wardId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Ward",
      default: null,
      index: true,
    },
    roomId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Room",
      default: null,
    },

    bedMovements: { type: [BedMovementSchema], default: [] },

    // ---- IP-01: why they are here -----------------------------------------
    reason: { type: String, required: true },
    provisionalDiagnosis: { type: String, default: "" },
    expectedStayDays: { type: Number, default: null },

    admittedAt: { type: Date, default: Date.now, index: true },
    admittedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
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
    /** The service requires summary, medication and follow-up to discharge. */
    dischargeSummary: { type: String, default: "" },
    dischargeMedication: { type: String, default: "" },
    followUpInstructions: { type: String, default: "" },
    dischargeDiagnosis: { type: String, default: "" },

    dischargedAt: { type: Date, default: null, index: true },
    dischargedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    dischargedByName: { type: String, default: "" },
    dischargeType: {
      type: String,
      enum: [
        "",
        "routine",
        "against_advice",
        "referred",
        "absconded",
        "deceased",
      ],
      default: "",
    },

    /** Nurse for the current shift (NU-01); reassigned each shift. */
    assignedNurseId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },

    /** NEWS2 Scale 2 must be explicitly ordered, never inferred. */
    useNews2Scale2: { type: Boolean, default: false },
    scale2OrderedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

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

/** One active admission per patient; a unique index because concurrent service checks both pass. */
AdmissionSchema.index(
  { hospitalId: 1, patientId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "admitted", isDeleted: false },
  },
);

AdmissionSchema.pre("deleteOne", function refuse(next) {
  next(
    new Error(
      "Clinical history is append-only. An admission cannot be deleted.",
    ),
  );
});
AdmissionSchema.pre("findOneAndDelete", function refuse(next) {
  next(
    new Error(
      "Clinical history is append-only. An admission cannot be deleted.",
    ),
  );
});

/** Whole days, counting the day of admission. Used for the room charge. */
AdmissionSchema.methods.lengthOfStayDays = function lengthOfStay(
  asOf = new Date(),
) {
  const end = this.dischargedAt || asOf;
  const ms = end.getTime() - this.admittedAt.getTime();
  return Math.max(1, Math.ceil(ms / 86400000));
};

const AdmissionModel = mongoose.model("Admission", AdmissionSchema);

export { AdmissionModel };
