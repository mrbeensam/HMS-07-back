import {
  ObservationModel,
  NursingNoteModel,
  MedicationAdministrationModel,
  HandoverModel,
} from "./nursing.model.js";
import { calculateNews2, compareToPrevious, RISK_BANDS } from "./news2.js";
import { buildDayRound } from "./drugRound.js";
import { AdmissionModel } from "../admission/admission.model.js";
import { PrescriptionModel } from "../prescription/prescription.model.js";
import { PatientModel } from "../patient/patient.model.js";
import { UserModel } from "../user/user.model.js";
import { hospitalTimezone } from "../roster/roster.service.js";
import { toInstant, todayIn, toWallTime } from "../../utils/hospitalTime.js";
import { AppError } from "../../utils/AppError.js";
import { isDuplicateClientOp } from "../common/clientOp.js";
import { resolveTakenAt, lateMinutes, lateSyncNote, LATE_SYNC_MINUTES } from "./offlineWrites.js";
import {
  runPagedQuery,
  requireHospital,
} from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * Nursing: observations, notes, the drug round and shift handover.
 *
 * The load-bearing piece is `recordObservation`. Everything else here is
 * careful bookkeeping; that one decides whether a deteriorating patient is
 * noticed.
 */

/** Which shift a wall-clock time falls in. Used to label notes and handovers. */
export function shiftFor(wallTime) {
  const hour = Number(String(wallTime || "").slice(0, 2));
  if (!Number.isFinite(hour)) return "";
  if (hour >= 7 && hour < 14) return "morning";
  if (hour >= 14 && hour < 21) return "evening";
  return "night";
}

class NursingService {
  /**
   * NU-02 and NU-03: record vitals, score them, and escalate.
   *
   * -----------------------------------------------------------------------
   * The decision this method makes for the nurse
   * -----------------------------------------------------------------------
   * Escalation is derived from the score, not asked for. A nurse recording
   * observations at 3am on a ward of twenty-eight patients should not also have
   * to decide whether this set crosses a threshold — that is precisely the
   * judgement that erodes with fatigue, and precisely what a scoring system is
   * for. If NEWS2 says medium or above, or any single parameter scores 3, or
   * the score has risen by 2 since last time, this observation is flagged and
   * lands on the escalation board whether or not anyone ticked a box.
   *
   * The nurse can add clinical concern on top. They cannot take it away.
   */
  async recordObservation(actor, data) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "nursingService.recordObservation");

    // A replay of a set this server already has — the device lost the
    // response, not the observation. Answered from the stored record, before
    // anything below can score or escalate it a second time.
    if (data.clientOpId) {
      const existing = await this.#existingOp(ObservationModel, actor, data.clientOpId);
      if (existing) return this.#replayedObservation(existing);
    }

    const admission = data.admissionId
      ? await AdmissionModel.findOne({
          _id: data.admissionId,
          hospitalId,
          isDeleted: false,
        })
      : null;

    if (data.admissionId && !admission) throw new AppError("Admission not found", 404);
    if (admission && admission.status !== "admitted") {
      throw new AppError("This patient has been discharged", 409, { code: "NOT_ADMITTED" });
    }

    const patientId = admission ? admission.patientId : data.patientId;
    if (!patientId) throw new AppError("A patient is required", 400);
    // Without an admission the id is only what the client sent, and the
    // escalation board populates it: another hospital's patient would appear,
    // by name, on this ward's screen.
    if (!admission && !(await PatientModel.exists({ _id: patientId, hospitalId, isDeleted: false }))) {
      throw new AppError("Patient not found", 404);
    }

    /**
     * Scale 2 comes from the admission, never from the request body.
     *
     * If the client could send it, a nurse's screen could apply the CO2-retainer
     * scale to a patient who is not one — which scores a falling saturation as
     * normal. It is a prescribing decision and it lives on the admission.
     */
    const useScale2 = Boolean(admission?.useNews2Scale2);

    const score = calculateNews2({
      respiratoryRate: data.respiratoryRate,
      spo2: data.spo2,
      onOxygen: data.onOxygen,
      systolic: data.systolic,
      pulse: data.pulse,
      consciousness: data.consciousness,
      temperatureC: data.temperatureC,
      useScale2,
    });

    // When the set was TAKEN. Usually now; for a set charted offline, the time
    // on the device when the nurse saved it.
    const now = new Date();
    const takenAt = resolveTakenAt(data.takenAt, now, admission?.admittedAt);

    // The previous COMPLETE score on this admission — a trend against a partial
    // set is not a trend. "Previous" means taken before this one: a set synced
    // late must be compared with what came before it, not with a reading taken
    // after it that happened to arrive first.
    const previous = admission
      ? await ObservationModel.findOne({
          hospitalId,
          admissionId: admission._id,
          news2Complete: true,
          isDeleted: false,
          recordedAt: { $lt: takenAt },
        }).sort({ recordedAt: -1 })
      : null;

    const trend = previous
      ? compareToPrevious(score, { complete: true, total: previous.news2Total })
      : null;

    const decided = decideEscalation({ score, trend, nurseConcern: data.clinicalConcern });
    const late = lateMinutes(takenAt, now);
    const escalation =
      decided.required && late >= LATE_SYNC_MINUTES
        ? { ...decided, reason: `${lateSyncNote(late)} ${decided.reason}` }
        : decided;

    const observation = await this.#createOnce(ObservationModel, {
      hospitalId,
      patientId,
      admissionId: admission?._id || null,

      respiratoryRate: numberOrNull(data.respiratoryRate),
      spo2: numberOrNull(data.spo2),
      onOxygen: data.onOxygen === undefined || data.onOxygen === null ? null : Boolean(data.onOxygen),
      oxygenLitresPerMin: numberOrNull(data.oxygenLitresPerMin),
      oxygenDevice: data.oxygenDevice || "",
      systolic: numberOrNull(data.systolic),
      diastolic: numberOrNull(data.diastolic),
      pulse: numberOrNull(data.pulse),
      consciousness: data.consciousness || "",
      temperatureC: numberOrNull(data.temperatureC),
      painScore: numberOrNull(data.painScore),
      bloodSugar: numberOrNull(data.bloodSugar),
      weightKg: numberOrNull(data.weightKg),
      urineOutputMl: numberOrNull(data.urineOutputMl),

      news2Total: score.complete ? score.total : null,
      news2Band: score.complete ? score.band.key : "",
      news2Scale: score.scale,
      news2Complete: score.complete,
      news2Missing: score.missing,
      news2Parameters: score.parameters,
      redFlagParameters: score.redFlagParameters,

      deltaFromPrevious: trend ? trend.delta : null,
      significantRise: Boolean(trend?.significantRise),

      escalationRequired: escalation.required,
      escalationReason: escalation.reason,
      escalatedAt: escalation.required ? now : null,

      recordedAt: takenAt,
      recordedBy: actor.id,
      recordedByName: actor.name,
      source: admission ? "ward" : data.source || "opd",
      clientOpId: data.clientOpId || null,
    });
    // Two copies of the same queued set raced past the check above; the index
    // kept one, and this is it.
    if (observation.$locals.replayed) return this.#replayedObservation(observation);

    /**
     * Denormalise onto the admission so the ward board is one query.
     *
     * Only for a COMPLETE score. Writing a partial total here would put a
     * reassuring "2" on the board for a patient whose respiratory rate nobody
     * managed to count.
     *
     * And only when this set is the newest. A set charted offline at 03:10 and
     * synced at 03:50 must not replace a 03:40 score already on the board.
     */
    const newest = !admission?.latestObservationAt || takenAt >= admission.latestObservationAt;
    if (admission && newest && score.complete) {
      admission.latestNews2Score = score.total;
      admission.latestNews2Band = score.band.key;
      admission.latestObservationAt = takenAt;
      await admission.save();
    } else if (admission && newest) {
      admission.latestObservationAt = takenAt;
      await admission.save();
    }

    return { observation, score, trend, escalation };
  }

  /**
   * The write this device already made, if any.
   *
   * An operation id belongs to the person who charted it. The same id from a
   * different user is not a replay — it is a collision or a forgery — and is
   * refused rather than answered with someone else's observation.
   */
  async #existingOp(model, actor, clientOpId) {
    const existing = await model.findOne({ hospitalId: actor.hospitalId, clientOpId });
    if (existing && String(existing.recordedBy) !== String(actor.id)) {
      throw new AppError("This operation id belongs to another user's entry.", 409, { code: "CLIENT_OP_CONFLICT" });
    }
    return existing;
  }

  /** Create, or return the copy a concurrent replay already stored. */
  async #createOnce(model, doc) {
    try {
      return await model.create(doc);
    } catch (err) {
      if (doc.clientOpId && isDuplicateClientOp(err)) {
        const existing = await model.findOne({ hospitalId: doc.hospitalId, clientOpId: doc.clientOpId });
        if (existing) {
          existing.$locals.replayed = true;
          return existing;
        }
      }
      throw err;
    }
  }

  #replayedObservation(observation) {
    return {
      observation,
      escalation: { required: observation.escalationRequired, reason: observation.escalationReason },
      replayed: true,
    };
  }

  /** NU-03: the ward's outstanding escalations. */
  async openEscalations(hospitalId, { wardId } = {}) {
    requireHospital(hospitalId, "nursingService.openEscalations");

    const query = {
      hospitalId,
      escalationRequired: true,
      acknowledgedAt: null,
      isDeleted: false,
    };

    if (wardId) {
      const admissions = await AdmissionModel.find({
        hospitalId,
        wardId,
        status: "admitted",
        isDeleted: false,
      }).select("_id");
      query.admissionId = { $in: admissions.map((a) => a._id) };
    }

    return await ObservationModel.find(query)
      .sort({ news2Total: -1, escalatedAt: 1 })
      .limit(100)
      .populate("patientId", "patientId firstName lastName gender dateOfBirth status")
      .populate({ path: "admissionId", select: "admissionNumber wardId bedId", populate: [
        { path: "wardId", select: "name" },
        { path: "bedId", select: "number" },
      ] });
  }

  /**
   * Acknowledge an escalation.
   *
   * Deliberately requires a note. "Reviewed" with nothing after it is the entry
   * that turns up in every serious incident report, and asking for one sentence
   * is the smallest possible version of making someone actually look.
   */
  async acknowledgeEscalation(actor, observationId, note) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "nursingService.acknowledgeEscalation");

    if (!String(note || "").trim()) {
      throw new AppError("Say what you found and what you are doing about it", 400, {
        code: "ACKNOWLEDGEMENT_EMPTY",
      });
    }

    const observation = await ObservationModel.findOneAndUpdate(
      { _id: observationId, hospitalId, escalationRequired: true, acknowledgedAt: null, isDeleted: false },
      {
        acknowledgedBy: actor.id,
        acknowledgedByName: actor.name,
        acknowledgedAt: new Date(),
        acknowledgementNote: String(note).trim(),
      },
      { new: true },
    );

    if (!observation) {
      throw new AppError("That escalation is not open, or has already been acknowledged", 404);
    }
    return observation;
  }

  /** The observation chart. Newest first — the current state is the question. */
  async observationsFor({ hospitalId, admissionId, patientId, page, limit }) {
    requireHospital(hospitalId, "nursingService.observationsFor");
    const query = { hospitalId, isDeleted: false };
    if (admissionId) query.admissionId = admissionId;
    else if (patientId) query.patientId = patientId;
    else throw new AppError("An admission or a patient is required", 400);

    return await runPagedQuery({
      model: ObservationModel,
      query,
      page,
      limit: limit || 50,
      sortBy: "recordedAt",
      sortDir: "desc",
    });
  }

  async addNote(actor, data) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "nursingService.addNote");

    if (data.clientOpId) {
      const existing = await this.#existingOp(NursingNoteModel, actor, data.clientOpId);
      if (existing) return { note: existing, replayed: true };
    }

    const admission = await AdmissionModel.findOne({
      _id: data.admissionId,
      hospitalId,
      isDeleted: false,
    });
    if (!admission) throw new AppError("Admission not found", 404);
    if (data.correctsNoteId && !(await NursingNoteModel.exists({ _id: data.correctsNoteId, hospitalId, isDeleted: false }))) {
      throw new AppError("The note being corrected was not found", 404);
    }

    const tz = await hospitalTimezone(hospitalId);
    const takenAt = resolveTakenAt(data.takenAt, new Date(), admission.admittedAt);

    const note = await this.#createOnce(NursingNoteModel, {
      hospitalId,
      admissionId: admission._id,
      patientId: admission.patientId,
      category: data.category || "general",
      note: data.note.trim(),
      correctsNoteId: data.correctsNoteId || null,
      // The shift the note was written in, not the one it synced in: a night
      // note arriving after 07:00 still belongs to the night.
      shift: shiftFor(toWallTime(takenAt, tz)),
      recordedAt: takenAt,
      recordedBy: actor.id,
      recordedByName: actor.name,
      recordedByRole: actor.role,
      clientOpId: data.clientOpId || null,
    });
    return { note, replayed: Boolean(note.$locals.replayed) };
  }

  async notesFor({ hospitalId, admissionId, page, limit }) {
    requireHospital(hospitalId, "nursingService.notesFor");
    return await runPagedQuery({
      model: NursingNoteModel,
      query: { hospitalId, admissionId, isDeleted: false },
      page,
      limit: limit || 50,
      sortBy: "recordedAt",
      sortDir: "desc",
    });
  }

  /** Who, and where. The header every bedside view needs. */
  async admissionHeader({ hospitalId, admissionId }) {
    requireHospital(hospitalId, "nursingService.admissionHeader");
    return await AdmissionModel.findOne({ _id: admissionId, hospitalId, isDeleted: false })
      .populate(
        "patientId",
        "patientId firstName lastName allergies allergiesRecorded gender dateOfBirth approximateAgeYears approximateAgeMonths bloodGroup status isMlc",
      )
      .populate("wardId", "name code type")
      .populate("bedId", "number")
      .populate("doctorId", "firstName lastName designation")
      .populate("assignedNurseId", "firstName lastName");
  }

  /**
   * NU-04: the drug round for one day.
   *
   * Every scheduled dose of every active prescription, each carrying whatever
   * has already been recorded against it. A slot with nothing recorded and a
   * time that has passed is OVERDUE and says so — an absence on a paper chart
   * looks identical to a dose that was never due, and that ambiguity is how
   * missed doses survive a shift change.
   */
  async drugRound({ hospitalId, admissionId, date }) {
    requireHospital(hospitalId, "nursingService.drugRound");

    const admission = await AdmissionModel.findOne({
      _id: admissionId,
      hospitalId,
      isDeleted: false,
    })
      .populate(
        "patientId",
        "patientId firstName lastName allergies allergiesRecorded gender dateOfBirth approximateAgeYears approximateAgeMonths bloodGroup status isMlc",
      )
      // Ward and bed are populated because the bedside chart's header is "who,
      // and where" — an admission that cannot say which bed it is in is no use
      // to someone standing on the ward looking for the patient.
      .populate("wardId", "name code type")
      .populate("bedId", "number")
      .populate("doctorId", "firstName lastName designation")
      .populate("assignedNurseId", "firstName lastName");
    if (!admission) throw new AppError("Admission not found", 404);

    const tz = await hospitalTimezone(hospitalId);
    const day = date || todayIn(tz);

    // Only what the round is built from. A long-stay patient's full prescription
    // history, hydrated with every safety alert, was most of the bedside chart's time.
    const prescriptions = await PrescriptionModel.find({
      hospitalId,
      patientId: admission.patientId?._id || admission.patientId,
      status: { $ne: "cancelled" },
      isDeleted: false,
    })
      .select("prescriptionNumber lines")
      .sort({ createdAt: -1 })
      .lean();

    const slots = buildDayRound({ prescriptions, date: day });

    // One query for the whole day rather than one per slot.
    const dayStart = toInstant(day, "00:00", tz);
    const dayEnd = new Date(dayStart.getTime() + 86400000);
    const recorded = await MedicationAdministrationModel.find({
      hospitalId,
      admissionId: admission._id,
      dueAt: { $gte: dayStart, $lt: dayEnd },
      isDeleted: false,
    });

    const byKey = new Map();
    for (const r of recorded) {
      byKey.set(`${r.prescriptionItemId}|${r.dueAt.toISOString()}`, r);
    }

    const now = Date.now();
    const rows = slots.map((slot) => {
      const dueAt = slot.time ? toInstant(slot.date, slot.time, tz) : null;
      const existing = dueAt ? byKey.get(`${slot.prescriptionItemId}|${dueAt.toISOString()}`) : null;

      return {
        ...slot,
        dueAt,
        administration: existing
          ? {
              id: String(existing._id),
              status: existing.status,
              reason: existing.reason,
              administeredAt: existing.administeredAt,
              administeredBy: existing.administeredByName,
              witnessedBy: existing.witnessedByName,
              note: existing.note,
            }
          : null,
        /**
         * A grace period, because a round takes time to walk. Thirty minutes
         * late is a nurse halfway down the ward; two hours late is a missed
         * dose, and only the second should be shouting.
         */
        overdue: Boolean(dueAt && !existing && now - dueAt.getTime() > 30 * 60000),
        minutesLate: dueAt && !existing ? Math.max(0, Math.round((now - dueAt.getTime()) / 60000)) : 0,
      };
    });

    return { admission, date: day, timezone: tz, slots: rows };
  }

  /**
   * NU-04: record one administration, or one omission.
   *
   * The unique index on (prescriptionItemId, dueAt) is what actually stops a
   * double dose at shift change; this method turns that database error into a
   * sentence a nurse can act on.
   */
  async administer(actor, data) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "nursingService.administer");

    const admission = await AdmissionModel.findOne({
      _id: data.admissionId,
      hospitalId,
      status: "admitted",
      isDeleted: false,
    });
    if (!admission) throw new AppError("Admission not found, or the patient is discharged", 404);

    const prescription = await PrescriptionModel.findOne({
      _id: data.prescriptionId,
      hospitalId,
      isDeleted: false,
    });
    if (!prescription) throw new AppError("Prescription not found", 404);

    const item = prescription.lines.id(data.prescriptionItemId);
    if (!item) throw new AppError("That medicine is not on this prescription", 404);
    if (item.status === "cancelled") {
      throw new AppError("That medicine has been cancelled", 409, { code: "ITEM_CANCELLED" });
    }
    if (data.witnessedBy && !(await UserModel.exists({ _id: data.witnessedBy, hospitalId, isDeleted: false }))) {
      throw new AppError("Witness not found", 404);
    }

    // Anything other than a plain administration needs a reason. "Omitted" with
    // no reason tells the next shift nothing about whether to give it now.
    if (data.status !== "given" && !String(data.reason || "").trim()) {
      throw new AppError(
        `Say why the dose was ${data.status === "refused" ? "refused" : "not given"} — the next shift has to decide what to do about it.`,
        400,
        { code: "OMISSION_REASON_REQUIRED" },
      );
    }

    const tz = await hospitalTimezone(hospitalId);
    const dueAt = data.dueAt
      ? new Date(data.dueAt)
      : data.dueDate && data.dueTime
        ? toInstant(data.dueDate, data.dueTime, tz)
        : new Date();

    try {
      return await MedicationAdministrationModel.create({
        hospitalId,
        admissionId: admission._id,
        patientId: admission.patientId,
        prescriptionId: prescription._id,
        prescriptionItemId: item._id,
        drugName: item.medicineName,
        dose: item.dose,
        route: item.route || "oral",
        dueAt,
        status: data.status,
        reason: String(data.reason || "").trim(),
        administeredAt: data.status === "given" ? new Date() : null,
        administeredBy: actor.id,
        administeredByName: actor.name,
        witnessedBy: data.witnessedBy || null,
        witnessedByName: data.witnessedByName || "",
        note: data.note || "",
      });
    } catch (err) {
      if (err?.code === 11000) {
        const existing = await MedicationAdministrationModel.findOne({
          hospitalId,
          prescriptionItemId: item._id,
          dueAt,
          isDeleted: false,
        });
        throw new AppError(
          `${item.medicineName} for this round is already signed as ${existing?.status || "given"}${
            existing?.administeredByName ? ` by ${existing.administeredByName}` : ""
          }. Do not give it again.`,
          409,
          {
            code: "ALREADY_ADMINISTERED",
            details: {
              status: existing?.status,
              administeredBy: existing?.administeredByName,
              administeredAt: existing?.administeredAt,
            },
          },
        );
      }
      throw err;
    }
  }

  /**
   * NU-05: SBAR handover.
   *
   * The NEWS2 score is snapshotted rather than looked up on read, so the
   * incoming shift sees where the patient was AT HANDOVER. Reading it live
   * would show today's number against yesterday's assessment.
   */
  async submitHandover(actor, data) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "nursingService.submitHandover");

    const admission = await AdmissionModel.findOne({
      _id: data.admissionId,
      hospitalId,
      status: "admitted",
      isDeleted: false,
    });
    if (!admission) throw new AppError("Admission not found, or the patient is discharged", 404);

    return await HandoverModel.create({
      hospitalId,
      admissionId: admission._id,
      patientId: admission.patientId,
      fromShift: data.fromShift,
      toShift: data.toShift,
      situation: data.situation.trim(),
      background: data.background.trim(),
      assessment: data.assessment.trim(),
      recommendation: data.recommendation.trim(),
      outstandingTasks: (data.outstandingTasks || []).map((t) => String(t).trim()).filter(Boolean),
      alerts: (data.alerts || []).map((a) => String(a).trim()).filter(Boolean),
      news2AtHandover: admission.latestNews2Score,
      news2BandAtHandover: admission.latestNews2Band || "",
      givenBy: actor.id,
      givenByName: actor.name,
      givenAt: new Date(),
    });
  }

  async acknowledgeHandover(actor, handoverId) {
    const handover = await HandoverModel.findOneAndUpdate(
      { _id: handoverId, hospitalId: actor.hospitalId, receivedAt: null, isDeleted: false },
      { receivedBy: actor.id, receivedByName: actor.name, receivedAt: new Date() },
      { new: true },
    );
    if (!handover) throw new AppError("That handover has already been received", 404);
    return handover;
  }

  async handoversFor({ hospitalId, admissionId, limit = 20 }) {
    requireHospital(hospitalId, "nursingService.handoversFor");
    return await HandoverModel.find({ hospitalId, admissionId, isDeleted: false })
      .sort({ givenAt: -1 })
      .limit(Math.min(100, limit));
  }

  /**
   * The ward round view for one patient: where they are, how they are trending,
   * what is outstanding.
   *
   * One endpoint rather than five, because the ICU workspace (IP-04) renders all
   * of it at once and five round trips on a tablet over hospital wifi is a blank
   * screen for four seconds.
   */
  async bedside({ hospitalId, admissionId, actor }) {
    requireHospital(hospitalId, "nursingService.bedside");

    const [observations, notes, handovers, round] = await Promise.all([
      ObservationModel.find({ hospitalId, admissionId, isDeleted: false })
        .sort({ recordedAt: -1 })
        .limit(12),
      NursingNoteModel.find({ hospitalId, admissionId, isDeleted: false })
        .sort({ recordedAt: -1 })
        .limit(10),
      this.handoversFor({ hospitalId, admissionId, limit: 3 }),
      this.drugRound({ hospitalId, admissionId }).catch(() => null),
    ]);

    const latest = observations.find((o) => o.news2Complete) || null;
    // `drugRound` already loaded it fully populated. The fallback is only
    // reached when the round threw — a patient with no prescription still
    // needs a header saying who and where they are.
    const admission = round?.admission || (await this.admissionHeader({ hospitalId, admissionId }));
    // Otherwise an admission this hospital does not have answers 200 with an
    // empty chart, as though the patient simply had no observations yet.
    if (!admission) throw new AppError("Admission not found", 404);

    return {
      admission,
      observations,
      notes,
      handovers,
      round,
      current: latest
        ? {
            total: latest.news2Total,
            band: RISK_BANDS[latest.news2Band] || null,
            recordedAt: latest.recordedAt,
            redFlagParameters: latest.redFlagParameters,
          }
        : null,
      actorRole: actor?.role,
    };
  }
}

function numberOrNull(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Whether this observation escalates, and why.
 *
 * Exported for the tests, because the branches here are the safety behaviour —
 * they decide what reaches the escalation board, and a regression in them is
 * silent.
 */
export function decideEscalation({ score, trend, nurseConcern }) {
  const reasons = [];

  if (score.complete) {
    const band = score.band.key;
    if (band === "high" || band === "medium" || band === "lowMedium") {
      reasons.push(`NEWS2 ${score.total} — ${score.band.label}. ${score.band.response}`);
    }
    if (trend?.significantRise) {
      reasons.push(
        `Score has risen by ${trend.delta} since the last observation. A patient going the wrong way needs review before the absolute number is alarming.`,
      );
    }
  } else {
    /**
     * An incomplete set with a red-flag parameter escalates anyway.
     *
     * The total is unknown, but a respiratory rate of 6 does not become less
     * urgent because nobody recorded a temperature. Waiting for the full set
     * would hold back the exact observation that most needed passing on.
     */
    if (score.redFlagParameters.length > 0) {
      reasons.push(
        `Incomplete observations, but ${score.redFlagParameters.join(" and ")} is severely abnormal. Complete the set and review.`,
      );
    }
  }

  // A nurse who is worried is a valid escalation on its own. Every early-warning
  // system that ignored this has had to add it back after an inquest.
  if (String(nurseConcern || "").trim()) {
    reasons.push(`Nursing concern: ${String(nurseConcern).trim()}`);
  }

  return { required: reasons.length > 0, reason: reasons.join(" ") };
}

export const nursingService = new NursingService();
