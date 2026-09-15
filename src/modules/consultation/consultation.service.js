import { ConsultationModel } from "./consultation.model.js";
import { PatientModel } from "../patient/patient.model.js";
import { AppointmentModel } from "../appointment/appointment.model.js";
import { AdmissionModel } from "../admission/admission.model.js";
import { appointmentService } from "../appointment/appointment.service.js";
import { nextSequence } from "../common/counter.model.js";
import { AppError } from "../../utils/AppError.js";
import {
  runPagedQuery,
  requireHospital,
} from "../common/shared-crud/resourceRepositoryHelpers.js";

/** Fields a draft consultation accepts. Nothing else is writable, ever. */
const EDITABLE = [
  "chiefComplaint",
  "historyOfPresentIllness",
  "examination",
  "vitals",
  "diagnoses",
  "treatmentPlan",
  "advice",
  "followUpDate",
  "followUpNote",
  "admissionRecommended",
  "admissionReason",
];

class ConsultationService {
  /**
   * Open a consultation.
   *
   * Starts as a DRAFT. A doctor mid-consultation is interrupted constantly, and
   * losing a half-written note is worse than allowing a mutable window before
   * signing. Nothing downstream — no prescription, no lab request — can attach
   * to an unsigned consultation, so the window costs nothing clinically.
   *
   * Re-opening the same appointment returns the existing draft rather than
   * making a second one. Two consultations for one visit is how a record ends
   * up with the history in one and the diagnosis in the other.
   */
  async open(actor, { patientId, appointmentId, admissionId, type }) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "consultationService.open");

    const patient = await PatientModel.findOne({
      _id: patientId,
      hospitalId,
      isDeleted: false,
    });
    if (!patient) throw new AppError("Patient not found", 404);

    // Both are stored on the note and followed later. Checked against this
    // hospital, or a note could be filed against another hospital's visit.
    if (appointmentId && !(await AppointmentModel.exists({ _id: appointmentId, hospitalId, isDeleted: false }))) {
      throw new AppError("Appointment not found", 404);
    }
    if (admissionId && !(await AdmissionModel.exists({ _id: admissionId, hospitalId, isDeleted: false }))) {
      throw new AppError("Admission not found", 404);
    }

    if (appointmentId) {
      const existing = await ConsultationModel.findOne({
        hospitalId,
        appointmentId,
        isDeleted: false,
      });
      if (existing) return existing;
    }

    const seq = await nextSequence(hospitalId, "consultation");
    const consultation = await ConsultationModel.create({
      hospitalId,
      consultationNumber: `C${String(seq).padStart(6, "0")}`,
      patientId,
      doctorId: actor.id,
      departmentId: actor.departmentId || null,
      appointmentId: appointmentId || null,
      admissionId: admissionId || null,
      type: type || (admissionId ? "ward_round" : "opd"),
    });

    // Flow 1 step 5-6: the patient moves to In Consultation and leaves the
    // waiting queue. Driven from here rather than by the front desk, because
    // the doctor opening the note is the moment it actually happens.
    if (appointmentId) {
      const appointment = await AppointmentModel.findOne({
        _id: appointmentId,
        hospitalId,
        isDeleted: false,
      });
      if (appointment && appointment.status === "arrived") {
        await appointmentService.startConsultation(actor, appointmentId);
      }
    }

    return consultation;
  }

  async getById(id, hospitalId) {
    requireHospital(hospitalId, "consultationService.getById");
    const consultation = await ConsultationModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    })
      .populate("patientId")
      .populate("doctorId", "firstName lastName designation specialization registrationNumber")
      .populate("departmentId", "name code");
    if (!consultation) throw new AppError("Consultation not found", 404);
    return consultation;
  }

  /**
   * Update a draft.
   *
   * Refuses outright once signed. OP-06 is not a soft rule — a saved
   * consultation becomes part of the permanent record, and the question anyone
   * asks of it afterwards is what the clinician knew at the time. An edit
   * destroys the only evidence of that.
   */
  async updateDraft(actor, id, patch) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "consultationService.updateDraft");

    const consultation = await ConsultationModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    });
    if (!consultation) throw new AppError("Consultation not found", 404);

    if (consultation.signedAt) {
      throw new AppError(
        "This consultation is signed. Add an addendum to record a correction.",
        409,
        { code: "CONSULTATION_SIGNED", details: { signedAt: consultation.signedAt } },
      );
    }

    // Section 6.2: a doctor cannot change another doctor's clinical entries.
    if (String(consultation.doctorId) !== String(actor.id)) {
      throw new AppError("This is another doctor's consultation", 403, {
        code: "NOT_YOUR_CONSULTATION",
      });
    }

    for (const field of EDITABLE) {
      if (patch[field] !== undefined) consultation[field] = patch[field];
    }
    await consultation.save();
    return consultation;
  }

  /**
   * Sign it. The record locks here.
   *
   * A consultation with nothing in it is not a consultation — signing an empty
   * note would put a permanent, unamendable blank in the patient's history.
   */
  async sign(actor, id) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "consultationService.sign");

    const consultation = await ConsultationModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    });
    if (!consultation) throw new AppError("Consultation not found", 404);

    if (consultation.signedAt) {
      throw new AppError("This consultation is already signed", 409, {
        code: "ALREADY_SIGNED",
      });
    }
    if (String(consultation.doctorId) !== String(actor.id)) {
      throw new AppError("Only the doctor who recorded it can sign it", 403, {
        code: "NOT_YOUR_CONSULTATION",
      });
    }

    const hasContent =
      consultation.chiefComplaint?.trim() ||
      consultation.examination?.trim() ||
      consultation.diagnoses?.length > 0 ||
      consultation.treatmentPlan?.trim();
    if (!hasContent) {
      throw new AppError(
        "Record at least a complaint, an examination or a diagnosis before signing.",
        400,
        { code: "CONSULTATION_EMPTY" },
      );
    }

    consultation.signedAt = new Date();
    consultation.signedBy = actor.id;
    consultation.signedByName = actor.name;
    await consultation.save();

    // Flow 1 step 9: the visit closes when the note is signed.
    if (consultation.appointmentId) {
      const appointment = await AppointmentModel.findOne({
        _id: consultation.appointmentId,
        hospitalId,
        isDeleted: false,
      });
      if (appointment && appointment.status === "in_consultation") {
        await appointmentService.complete(actor, consultation.appointmentId, consultation._id);
      }
    }

    return consultation;
  }

  /**
   * OP-06: a correction is a new note, never an edit.
   *
   * Deliberately available to any clinician who may record consultations, not
   * only the original author — a colleague who spots an error on a ward round
   * at 2am must be able to say so, and the addendum carries their name.
   */
  async addAddendum(actor, id, { text, reason }) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "consultationService.addAddendum");

    const consultation = await ConsultationModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    });
    if (!consultation) throw new AppError("Consultation not found", 404);

    if (!consultation.signedAt) {
      throw new AppError(
        "This consultation is still a draft — edit it directly rather than adding a note.",
        409,
        { code: "NOT_SIGNED" },
      );
    }

    consultation.addenda.push({
      text,
      reason: reason || "clarification",
      authorId: actor.id,
      authorName: actor.name,
      createdAt: new Date(),
    });
    await consultation.save();

    return consultation;
  }

  async list({ hospitalId, page, limit, patientId, doctorId, from, to, signed }) {
    requireHospital(hospitalId, "consultationService.list");
    const query = { hospitalId, isDeleted: false };
    if (patientId) query.patientId = patientId;
    if (doctorId) query.doctorId = doctorId;
    if (signed === true) query.signedAt = { $ne: null };
    if (signed === false) query.signedAt = null;
    if (from || to) {
      query.createdAt = {};
      if (from) query.createdAt.$gte = from;
      if (to) query.createdAt.$lte = to;
    }

    return await runPagedQuery({
      model: ConsultationModel,
      query,
      page,
      limit,
      sortBy: "createdAt",
      sortDir: "desc",
      populate: [
        { path: "doctorId", select: "firstName lastName designation specialization" },
        { path: "departmentId", select: "name code" },
      ],
    });
  }

  /** A doctor's unfinished notes. Nobody should go home with one open. */
  async myDrafts(actor) {
    requireHospital(actor.hospitalId, "consultationService.myDrafts");
    return await ConsultationModel.find({
      hospitalId: actor.hospitalId,
      doctorId: actor.id,
      signedAt: null,
      isDeleted: false,
    })
      .populate("patientId", "patientId firstName lastName")
      .sort({ createdAt: -1 })
      .limit(50);
  }
}

export const consultationService = new ConsultationService();
export { EDITABLE };
