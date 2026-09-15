import mongoose from "mongoose";

const ObjectId = mongoose.Schema.Types.ObjectId;

export const ARRIVAL_MODES = Object.freeze(["walk_in", "ambulance", "police", "referral", "other"]);
export const ED_STATUSES = Object.freeze([
  "expected",
  "waiting_triage",
  "triaged",
  "in_treatment",
  "disposed",
  "left_without_being_seen",
]);
export const DISPOSITIONS = Object.freeze([
  "admitted",
  "discharged",
  "referred",
  "left_against_advice",
  "absconded",
  "deceased",
]);

const TriageSchema = new mongoose.Schema(
  {
    /** The level in force. */
    esiLevel: { type: Number, min: 1, max: 5, required: true },
    /** What the ESI algorithm computed from the answers. */
    suggestedLevel: { type: Number, min: 1, max: 5, required: true },
    overridden: { type: Boolean, default: false },
    /** Required by the service whenever the nurse's level differs from the suggestion. */
    overrideReason: { type: String, default: "" },
    decisionPoint: { type: String, enum: ["A", "B", "C", "D"], required: true },
    reasons: { type: [String], default: [] },
    answers: {
      lifeSavingIntervention: Boolean,
      highRisk: Boolean,
      alteredMentalStatus: Boolean,
      severePainOrDistress: Boolean,
      expectedResources: [String],
    },
    vitals: {
      pulse: Number,
      respiratoryRate: Number,
      spo2: Number,
      systolic: Number,
      temperatureC: Number,
      painScore: Number,
    },
    triagedAt: { type: Date, required: true },
    triagedBy: { type: ObjectId, ref: "User", required: true },
    triagedByName: { type: String, default: "" },
  },
  { _id: false },
);

/**
 * One emergency department attendance.
 *
 * The specification has no emergency department. A hospital system without one
 * forces the most time-critical patients through the OPD appointment flow — a
 * booking, a slot, a queue by token number — which is exactly the wrong shape
 * for a patient who arrived by ambulance. So this is its own record, with its
 * own clock that starts at the door.
 */
const EmergencyVisitSchema = new mongoose.Schema(
  {
    hospitalId: { type: ObjectId, ref: "Hospital", required: true, index: true },
    visitNumber: { type: String, required: true },
    patientId: { type: ObjectId, ref: "Patient", required: true, index: true },
    /** Brought in without identification. Registered with a placeholder name, to be corrected. */
    unidentified: { type: Boolean, default: false },

    arrivalMode: { type: String, enum: ARRIVAL_MODES, default: "walk_in" },
    /** The clock starts here — door time, not registration time. */
    arrivedAt: { type: Date, default: null, index: true },
    /** For an ambulance pre-alert: when it is expected. */
    expectedAt: { type: Date, default: null },
    broughtBy: { type: String, default: "" },
    ambulance: {
      service: { type: String, default: "" },
      vehicleNumber: { type: String, default: "" },
      crew: { type: String, default: "" },
      preAlertNote: { type: String, default: "" },
    },
    referredFrom: { type: String, default: "" },

    chiefComplaint: { type: String, required: true },
    isMlc: { type: Boolean, default: false },

    status: { type: String, enum: ED_STATUSES, default: "waiting_triage", index: true },

    triage: { type: TriageSchema, default: null },
    /** Every triage, including re-triage. The first one is the one audited for time-to-triage. */
    triageHistory: { type: [TriageSchema], default: [] },

    assignedDoctorId: { type: ObjectId, ref: "User", default: null, index: true },
    assignedDoctorName: { type: String, default: "" },
    seenByDoctorAt: { type: Date, default: null },
    consultationId: { type: ObjectId, ref: "Consultation", default: null },

    disposition: {
      type: { type: String, enum: [...DISPOSITIONS, null], default: null },
      at: { type: Date, default: null },
      byName: { type: String, default: "" },
      note: { type: String, default: "" },
      admissionId: { type: ObjectId, ref: "Admission", default: null },
    },

    registeredBy: { type: ObjectId, ref: "User", required: true },
    registeredByName: { type: String, default: "" },
  },
  { timestamps: true },
);

EmergencyVisitSchema.index({ hospitalId: 1, visitNumber: 1 }, { unique: true });
EmergencyVisitSchema.index({ hospitalId: 1, status: 1, "triage.esiLevel": 1, arrivedAt: 1 });
// Arrivals in a date range: the emergency report.
EmergencyVisitSchema.index({ hospitalId: 1, arrivedAt: 1 });

EmergencyVisitSchema.pre(["deleteOne", "deleteMany", "findOneAndDelete"], function refuse(next) {
  next(new Error("Clinical history is append-only. An emergency attendance cannot be deleted."));
});

const EmergencyVisitModel = mongoose.model("EmergencyVisit", EmergencyVisitSchema);

export { EmergencyVisitModel };
