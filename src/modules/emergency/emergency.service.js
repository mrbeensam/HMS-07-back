import { EmergencyVisitModel } from "./emergency.model.js";
import { computeEsi, compareBoard, ESI_TARGET_MINUTES } from "./esi.js";
import { PatientModel } from "../patient/patient.model.js";
import { HospitalModel } from "../hospital/hospital.model.js";
import { UserModel } from "../user/user.model.js";
import { AdmissionModel } from "../admission/admission.model.js";
import { consultationService } from "../consultation/consultation.service.js";
import { exactAgeYears } from "../laboratory/labRanges.js";
import { nextSequence, nextFormattedId } from "../common/counter.model.js";
import { AppError } from "../../utils/AppError.js";
import { logger } from "../../config/logger.js";
import { requireHospital } from "../common/shared-crud/resourceRepositoryHelpers.js";

const ACTIVE = ["expected", "waiting_triage", "triaged", "in_treatment"];
export const ED_PATIENT_FIELDS =
  "patientId firstName lastName gender dateOfBirth approximateAgeYears approximateAgeMonths bloodGroup allergies allergiesRecorded status isMlc accessRestricted";

const minutesSince = (from, now) => (from ? Math.max(0, Math.round((now - new Date(from).getTime()) / 60000)) : null);

class EmergencyService {
  /**
   * An arrival — or an ambulance on its way.
   *
   * An unidentified patient is registered with a placeholder name carrying the
   * visit number, so two unidentified men brought in the same night are never
   * the same record. The duplicate check is deliberately NOT run: its whole
   * purpose is to match on identity, and there is none yet.
   */
  async register(actor, data) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "emergencyService.register");

    const visitNumber = await nextFormattedId(hospitalId, "ed_visit", "ED");
    let patient;

    if (data.patientId) {
      patient = await PatientModel.findOne({ _id: data.patientId, hospitalId, isDeleted: false });
      if (!patient) throw new AppError("Patient not found", 404);
      const open = await EmergencyVisitModel.findOne({ hospitalId, patientId: patient._id, status: { $in: ACTIVE } });
      if (open) {
        throw new AppError(`${patient.firstName} is already in the department as ${open.visitNumber}.`, 409, {
          code: "ALREADY_IN_ED",
          details: { visitId: String(open._id), visitNumber: open.visitNumber },
        });
      }
    } else {
      const hospital = await HospitalModel.findById(hospitalId).select("code");
      const seq = await nextSequence(hospitalId, "patient");
      patient = await PatientModel.create({
        hospitalId,
        patientId: `${hospital?.code || "HMS"}-P${String(seq).padStart(6, "0")}`,
        firstName: "Unidentified",
        lastName: visitNumber,
        gender: data.unidentified.gender,
        approximateAgeYears: data.unidentified.approximateAgeYears ?? null,
        ageIsApproximate: true,
        // Not a real number. Kept obviously fake so nobody rings it.
        mobile: "0000000000",
        status: "arrived",
        registeredBy: actor.id,
        registeredByName: actor.name,
      });
    }

    if (data.isMlc && !patient.isMlc) {
      await PatientModel.updateOne({ _id: patient._id }, { $set: { isMlc: true } });
    }

    const expected = Boolean(data.expected);
    const visit = await EmergencyVisitModel.create({
      hospitalId,
      visitNumber,
      patientId: patient._id,
      unidentified: !data.patientId,
      arrivalMode: data.arrivalMode,
      arrivedAt: expected ? null : new Date(),
      expectedAt: expected ? data.expectedAt ?? null : null,
      broughtBy: data.broughtBy || "",
      ambulance: data.ambulance || {},
      referredFrom: data.referredFrom || "",
      chiefComplaint: data.chiefComplaint.trim(),
      isMlc: Boolean(data.isMlc),
      status: expected ? "expected" : "waiting_triage",
      registeredBy: actor.id,
      registeredByName: actor.name,
    });
    return visit;
  }

  async #load(hospitalId, id) {
    requireHospital(hospitalId, "emergencyService.load");
    const visit = await EmergencyVisitModel.findOne({ _id: id, hospitalId });
    if (!visit) throw new AppError("Emergency attendance not found", 404);
    return visit;
  }

  #requireActive(visit) {
    if (!ACTIVE.includes(visit.status)) {
      throw new AppError("This attendance is closed.", 409, { code: "VISIT_CLOSED", details: { status: visit.status } });
    }
  }

  /** The pre-alerted ambulance is at the door. The clock starts now. */
  async arrive(actor, id) {
    const visit = await this.#load(actor.hospitalId, id);
    if (visit.status !== "expected") {
      throw new AppError("This patient has already arrived.", 409, { code: "ALREADY_ARRIVED" });
    }
    visit.status = "waiting_triage";
    visit.arrivedAt = new Date();
    await visit.save();
    return visit;
  }

  /**
   * Triage, or re-triage.
   *
   * The level in force is the nurse's. If it differs from what the algorithm
   * computed, a reason is required and both levels are kept — an override
   * without the suggestion beside it cannot be reviewed.
   */
  async triage(actor, id, { answers = {}, vitals = {}, esiLevel, overrideReason }) {
    const visit = await this.#load(actor.hospitalId, id);
    this.#requireActive(visit);
    if (visit.status === "expected") {
      throw new AppError("Mark the patient arrived before triage.", 409, { code: "NOT_ARRIVED" });
    }

    const patient = await PatientModel.findById(visit.patientId);
    const suggestion = computeEsi({ ...answers, painScore: vitals.painScore, vitals, ageYears: exactAgeYears(patient) });
    const level = esiLevel ?? suggestion.level;
    const overridden = level !== suggestion.level;
    if (overridden && String(overrideReason || "").trim().length < 10) {
      throw new AppError(
        `The algorithm suggests ESI ${suggestion.level}. Say why this patient is ESI ${level} instead.`,
        400,
        { code: "OVERRIDE_REASON_REQUIRED", details: { suggestion } },
      );
    }

    const entry = {
      esiLevel: level,
      suggestedLevel: suggestion.level,
      overridden,
      overrideReason: overridden ? overrideReason.trim() : "",
      decisionPoint: suggestion.decisionPoint,
      reasons: suggestion.reasons,
      answers: {
        lifeSavingIntervention: Boolean(answers.lifeSavingIntervention),
        highRisk: Boolean(answers.highRisk),
        alteredMentalStatus: Boolean(answers.alteredMentalStatus),
        severePainOrDistress: Boolean(answers.severePainOrDistress),
        expectedResources: answers.expectedResources || [],
      },
      vitals,
      triagedAt: new Date(),
      triagedBy: actor.id,
      triagedByName: actor.name,
    };
    visit.triage = entry;
    visit.triageHistory.push(entry);
    if (visit.status === "waiting_triage") visit.status = "triaged";
    await visit.save();
    return { visit, suggestion };
  }

  async assignDoctor(actor, id, doctorId) {
    const visit = await this.#load(actor.hospitalId, id);
    this.#requireActive(visit);
    const doctor = await UserModel.findOne({ _id: doctorId, hospitalId: actor.hospitalId, role: "doctor", isActive: true, isDeleted: false });
    if (!doctor) throw new AppError("Doctor not found", 404);
    visit.assignedDoctorId = doctor._id;
    visit.assignedDoctorName = `${doctor.firstName} ${doctor.lastName || ""}`.trim();
    await visit.save();
    return visit;
  }

  /**
   * A doctor takes the patient. Records door-to-doctor time and opens an
   * emergency consultation, so the notes, prescriptions and tests that follow
   * attach to the same record as everything else.
   */
  async startTreatment(actor, id) {
    const visit = await this.#load(actor.hospitalId, id);
    this.#requireActive(visit);
    if (visit.status === "expected") throw new AppError("Mark the patient arrived first.", 409, { code: "NOT_ARRIVED" });

    visit.assignedDoctorId = actor.id;
    visit.assignedDoctorName = actor.name;
    visit.seenByDoctorAt = visit.seenByDoctorAt || new Date();
    visit.status = "in_treatment";

    if (!visit.consultationId) {
      try {
        const consultation = await consultationService.open(actor, { patientId: visit.patientId, type: "emergency" });
        visit.consultationId = consultation._id;
      } catch (err) {
        // Treatment is never held up by paperwork. The doctor can open the note from the record.
        logger.warn({ err: err.message, visit: visit.visitNumber }, "Could not open an emergency consultation");
      }
    }
    await visit.save();
    return visit;
  }

  async dispose(actor, id, { type, note, admissionId }) {
    const visit = await this.#load(actor.hospitalId, id);
    this.#requireActive(visit);
    if (type === "admitted") {
      const admission = admissionId
        ? await AdmissionModel.findOne({ _id: admissionId, hospitalId: actor.hospitalId, patientId: visit.patientId })
        : await AdmissionModel.findOne({ hospitalId: actor.hospitalId, patientId: visit.patientId, status: "admitted" });
      if (!admission) {
        throw new AppError("Admit the patient to a bed first; the disposition then records that admission.", 409, {
          code: "NO_ADMISSION",
        });
      }
      admissionId = admission._id;
    }
    visit.status = "disposed";
    visit.disposition = { type, at: new Date(), byName: actor.name, note: (note || "").trim(), admissionId: admissionId || null };
    await visit.save();
    return visit;
  }

  /** Left before a doctor saw them. A number the department is judged on, so it is recorded, not deleted. */
  async leftWithoutBeingSeen(actor, id, note) {
    const visit = await this.#load(actor.hospitalId, id);
    this.#requireActive(visit);
    if (visit.seenByDoctorAt) {
      throw new AppError("A doctor has seen this patient — record a disposition instead.", 409, { code: "ALREADY_SEEN" });
    }
    visit.status = "left_without_being_seen";
    visit.disposition = { type: null, at: new Date(), byName: actor.name, note: (note || "").trim(), admissionId: null };
    await visit.save();
    return visit;
  }

  async getById(hospitalId, id) {
    requireHospital(hospitalId, "emergencyService.getById");
    const visit = await EmergencyVisitModel.findOne({ _id: id, hospitalId }).populate("patientId", ED_PATIENT_FIELDS);
    if (!visit) throw new AppError("Emergency attendance not found", 404);
    return visit;
  }

  /** The department board. */
  async board(hospitalId, now = new Date()) {
    requireHospital(hospitalId, "emergencyService.board");
    const visits = await EmergencyVisitModel.find({ hospitalId, status: { $in: ACTIVE } })
      .populate("patientId", ED_PATIENT_FIELDS)
      .limit(300);

    const t = now.getTime();
    const rows = visits.map((v) => {
      const level = v.triage?.esiLevel ?? null;
      const wait = minutesSince(v.arrivedAt, t);
      const target = level ? ESI_TARGET_MINUTES[level] : null;
      return {
        visit: v,
        esiLevel: level,
        arrivedAt: v.arrivedAt,
        waitMinutes: wait,
        targetMinutes: target,
        // Over target means still not seen by a doctor past the level's target.
        overTarget: Boolean(level && !v.seenByDoctorAt && wait !== null && wait > target),
        doorToTriageMinutes: v.triageHistory[0] ? Math.round((new Date(v.triageHistory[0].triagedAt) - new Date(v.arrivedAt)) / 60000) : null,
      };
    });

    return {
      expected: rows.filter((r) => r.visit.status === "expected").sort((a, b) => new Date(a.visit.expectedAt ?? 0) - new Date(b.visit.expectedAt ?? 0)),
      active: rows.filter((r) => r.visit.status !== "expected").sort(compareBoard),
    };
  }
}

export const emergencyService = new EmergencyService();
