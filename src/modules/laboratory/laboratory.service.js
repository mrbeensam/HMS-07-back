import { LabTestModel, LabOrderModel } from "./laboratory.model.js";
import { STANDARD_LAB_TESTS } from "./labCatalog.js";
import { interpretResults, exactAgeYears, checkTestDefinition } from "./labRanges.js";
import {
  STAGE_LABELS,
  STAGE_TIMESTAMP,
  DEFAULT_TARGET_MINUTES,
  canAdvance,
  canCancel,
  canRejectSample,
  resultsEditable,
  compareQueue,
  turnaround,
} from "./labStages.js";
import { notifyOrderingDoctor } from "./labEscalation.js";
import { PatientModel } from "../patient/patient.model.js";
import { findPatientIds } from "../patient/patient.service.js";
import { ConsultationModel } from "../consultation/consultation.model.js";
import { AdmissionModel } from "../admission/admission.model.js";
import { nextFormattedId } from "../common/counter.model.js";
import { AppError } from "../../utils/AppError.js";
import { requireHospital } from "../common/shared-crud/resourceRepositoryHelpers.js";

/** Everything the lab still has to do something about. */
export const ACTIVE_STATUSES = Object.freeze([
  "requested",
  "sample_collected",
  "in_progress",
  "completed",
]);

export const PATIENT_BANNER_FIELDS =
  "patientId firstName lastName gender dateOfBirth approximateAgeYears approximateAgeMonths bloodGroup allergies allergiesRecorded status isMlc";

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const QUEUE_LIMIT = 500;
/**
 * What a queue row shows. Not the frozen test definition, the results or the
 * stage history, which are most of an order's size and none of its row.
 */
const QUEUE_FIELDS =
  "orderNumber patientId testName testCode sampleType urgency status sampleId requestedAt reportedAt targetMinutes doctorName hasCritical sampleRejections";

function agoText(date, now = Date.now()) {
  const minutes = Math.round((now - new Date(date).getTime()) / 60000);
  if (minutes < 60) return `${Math.max(1, minutes)} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  return `${hours} hour${hours === 1 ? "" : "s"} ago`;
}

class LaboratoryService {
  // =========================================================================
  // The catalogue
  // =========================================================================

  async listTests({ hospitalId, search, category, includeInactive = false }) {
    requireHospital(hospitalId, "laboratoryService.listTests");
    const query = { hospitalId, isDeleted: false };
    if (!includeInactive) query.isActive = true;
    if (category) query.category = category;
    if (search) {
      const rx = new RegExp(escapeRegex(search), "i");
      query.$or = [{ name: rx }, { code: rx }, { category: rx }];
    }
    return await LabTestModel.find(query).sort({ category: 1, name: 1 }).limit(300);
  }

  async createTest(hospitalId, data) {
    requireHospital(hospitalId, "laboratoryService.createTest");
    const problems = checkTestDefinition(data);
    if (problems.length) {
      throw new AppError("This test definition has problems", 400, {
        code: "INVALID_TEST_DEFINITION",
        details: { problems },
      });
    }
    try {
      return await LabTestModel.create({ ...data, hospitalId });
    } catch (err) {
      if (err?.code === 11000) {
        throw new AppError(`A test with code ${data.code} already exists`, 409, {
          code: "TEST_CODE_TAKEN",
        });
      }
      throw err;
    }
  }

  async updateTest(hospitalId, id, patch) {
    requireHospital(hospitalId, "laboratoryService.updateTest");
    const test = await LabTestModel.findOne({ _id: id, hospitalId, isDeleted: false });
    if (!test) throw new AppError("Test not found", 404);

    const merged = { ...test.toObject(), ...patch };
    const problems = checkTestDefinition(merged);
    if (problems.length) {
      throw new AppError("This test definition has problems", 400, {
        code: "INVALID_TEST_DEFINITION",
        details: { problems },
      });
    }
    // Orders already placed keep the definition they were placed against —
    // see LabOrderSchema.parameters. This change applies from the next order.
    Object.assign(test, patch);
    await test.save();
    return test;
  }

  /** Idempotent: adds the standard tests this hospital does not have yet. */
  async loadStandardCatalogue(hospitalId) {
    requireHospital(hospitalId, "laboratoryService.loadStandardCatalogue");
    const existing = await LabTestModel.find({ hospitalId, isDeleted: false }).select("code");
    const have = new Set(existing.map((t) => t.code));
    const missing = STANDARD_LAB_TESTS.filter((t) => !have.has(t.code));
    if (missing.length) {
      await LabTestModel.insertMany(missing.map((t) => ({ ...t, hospitalId })), { ordered: false });
    }
    return { added: missing.map((t) => t.code), skipped: [...have] };
  }

  // =========================================================================
  // LB-01: ordering
  // =========================================================================

  /**
   * A doctor orders one or more tests for a patient.
   *
   * "No free-typing of patient identity": the patient is an id taken from the
   * record the doctor is in. There is no name field on this request to get
   * wrong, and the consultation or admission it hangs off must belong to the
   * same patient.
   *
   * The duplicate check is a pause, not a refusal. Repeat haemoglobins after a
   * bleed are right; a second HbA1c four hours after the first is a wasted
   * venepuncture and a charge the patient pays. The doctor is shown the
   * earlier order and can proceed.
   */
  async order(actor, data) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "laboratoryService.order");

    const patient = await PatientModel.findOne({
      _id: data.patientId,
      hospitalId,
      isDeleted: false,
    });
    if (!patient) throw new AppError("Patient not found", 404);

    let departmentId = null;
    if (data.consultationId) {
      const consultation = await ConsultationModel.findOne({
        _id: data.consultationId,
        hospitalId,
        isDeleted: false,
      });
      if (!consultation) throw new AppError("Consultation not found", 404);
      if (String(consultation.patientId) !== String(data.patientId)) {
        throw new AppError("That consultation belongs to a different patient", 409, {
          code: "PATIENT_MISMATCH",
        });
      }
      departmentId = consultation.departmentId || null;
    }

    if (data.admissionId) {
      const admission = await AdmissionModel.findOne({
        _id: data.admissionId,
        hospitalId,
        isDeleted: false,
      });
      if (!admission) throw new AppError("Admission not found", 404);
      if (String(admission.patientId) !== String(data.patientId)) {
        throw new AppError("That admission belongs to a different patient", 409, {
          code: "PATIENT_MISMATCH",
        });
      }
      departmentId = departmentId || admission.departmentId || null;
    }

    /**
     * The ordering doctor's own department when nothing else supplies one.
     *
     * An order placed from the patient's record has no consultation or
     * admission to take a department from. Without this fallback it carried
     * none, and level-2 escalation — "every doctor in the ordering department"
     * — then reached nobody new: a critical result widened to exactly the one
     * doctor who had already not answered.
     */
    departmentId = departmentId || actor.departmentId || null;

    const testIds = [...new Set(data.testIds.map(String))];
    const tests = await LabTestModel.find({ _id: { $in: testIds }, hospitalId, isDeleted: false });
    if (tests.length !== testIds.length) {
      throw new AppError("One of those tests is not in the catalogue", 404, { code: "TEST_NOT_FOUND" });
    }
    const inactive = tests.filter((t) => !t.isActive);
    if (inactive.length) {
      throw new AppError(
        `${inactive.map((t) => t.name).join(", ")} is not currently offered by the laboratory`,
        409,
        { code: "TEST_INACTIVE" },
      );
    }

    const now = Date.now();
    if (!data.acknowledgeDuplicates) {
      const widest = Math.max(0, ...tests.map((t) => t.duplicateWindowHours ?? 24));
      const recent = widest
        ? await LabOrderModel.find({
            hospitalId,
            patientId: data.patientId,
            testId: { $in: testIds },
            status: { $ne: "cancelled" },
            isDeleted: false,
            requestedAt: { $gte: new Date(now - widest * 3600000) },
          }).sort({ requestedAt: -1 })
        : [];

      const duplicates = [];
      for (const test of tests) {
        const windowHours = test.duplicateWindowHours ?? 24;
        if (windowHours <= 0) continue;
        const match = recent.find(
          (o) =>
            String(o.testId) === String(test._id) &&
            o.requestedAt.getTime() >= now - windowHours * 3600000,
        );
        if (match) {
          duplicates.push({
            testName: test.name,
            orderNumber: match.orderNumber,
            status: match.status,
            statusLabel: STAGE_LABELS[match.status],
            requestedAt: match.requestedAt,
            doctorName: match.doctorName,
            reportedAt: match.reportedAt,
            ago: agoText(match.requestedAt, now),
          });
        }
      }

      if (duplicates.length) {
        const first = duplicates[0];
        throw new AppError(
          duplicates.length === 1
            ? `${first.testName} was already ordered for this patient ${first.ago} (${first.statusLabel.toLowerCase()}). Order it again only if a repeat is clinically needed.`
            : `${duplicates.map((d) => d.testName).join(", ")} were already ordered for this patient recently. Order again only if repeats are clinically needed.`,
          409,
          { code: "DUPLICATE_ORDER", details: { duplicates } },
        );
      }
    }

    const urgency = data.urgency || "routine";
    const groupNumber = await nextFormattedId(hospitalId, "lab_group", "LRQ");
    const requestedAt = new Date(now);

    const docs = [];
    // In the order the doctor chose them, not the order the database returned.
    for (const id of testIds) {
      const test = tests.find((t) => String(t._id) === id);
      const orderNumber = await nextFormattedId(hospitalId, "lab_order", "LAB");
      docs.push({
        hospitalId,
        orderNumber,
        groupNumber,
        patientId: patient._id,
        doctorId: actor.id,
        doctorName: actor.name,
        departmentId,
        consultationId: data.consultationId || null,
        admissionId: data.admissionId || null,
        testId: test._id,
        testCode: test.code,
        testName: test.name,
        category: test.category,
        sampleType: test.sampleType,
        container: test.container,
        preparation: test.preparation,
        parameters: test.toObject().parameters,
        clinicalIndication: data.clinicalIndication.trim(),
        urgency,
        targetMinutes: test.targetMinutes?.[urgency] ?? DEFAULT_TARGET_MINUTES[urgency],
        duplicateAcknowledged: Boolean(data.acknowledgeDuplicates),
        price: test.price || 0,
        status: "requested",
        requestedAt,
        stageHistory: [
          { from: "", to: "requested", at: requestedAt, by: actor.id, byName: actor.name },
        ],
      });
    }

    const orders = await LabOrderModel.insertMany(docs);
    return { groupNumber, orders };
  }

  /** A doctor withdraws an order before it has a result. */
  async cancel(actor, id, reason) {
    const order = await this.#load(actor.hospitalId, id);
    if (!canCancel(order.status)) {
      throw new AppError(
        order.status === "cancelled"
          ? "This test is already cancelled"
          : "A test with a result cannot be cancelled. The result stays on the record.",
        409,
        { code: "CANNOT_CANCEL", details: { status: order.status } },
      );
    }
    const now = new Date();
    const updated = await LabOrderModel.findOneAndUpdate(
      { _id: order._id, hospitalId: actor.hospitalId, status: order.status },
      {
        $set: {
          status: "cancelled",
          cancelledAt: now,
          cancelledBy: actor.id,
          cancelledByName: actor.name,
          cancelReason: reason.trim(),
        },
        $push: {
          stageHistory: {
            from: order.status,
            to: "cancelled",
            at: now,
            by: actor.id,
            byName: actor.name,
            note: reason.trim(),
          },
        },
      },
      { new: true },
    );
    if (!updated) this.#conflict();
    return updated;
  }

  // =========================================================================
  // LB-02: the queue
  // =========================================================================

  async queue({ hospitalId, status, urgency, search, now = new Date() }) {
    requireHospital(hospitalId, "laboratoryService.queue");
    const query = { hospitalId, isDeleted: false };
    query.status = status ? status : { $in: ACTIVE_STATUSES };
    if (urgency) query.urgency = urgency;

    if (search) {
      const rx = new RegExp(escapeRegex(search.trim()), "i");
      const patientIds = await findPatientIds(hospitalId, search, 100);
      query.$or = [
        { orderNumber: rx },
        { sampleId: rx },
        { testName: rx },
        { patientId: { $in: patientIds } },
      ];
    }

    /**
     * Ordered and cut by the database, in the order the queue is worked.
     *
     * This used to take 500 active orders in whatever order the index returned
     * them and sort those. With thousands active — a busy morning, plus samples
     * never collected — the STAT troponin could be order 501 and simply absent.
     * Now each tier is read oldest-first from the queue index until 500 rows.
     */
    const rows = [];
    const read = async (filter) => {
      if (rows.length >= QUEUE_LIMIT) return [];
      return await LabOrderModel.find(filter)
        .select(QUEUE_FIELDS)
        .populate("patientId", PATIENT_BANNER_FIELDS)
        .sort({ requestedAt: 1 })
        .limit(QUEUE_LIMIT - rows.length)
        .lean();
    };

    /**
     * One exception to urgency-then-age: a COMPLETED test holding a critical
     * value goes to the very top. It is a result nobody but the lab knows
     * about yet, and "completed but not reported" is the worst place in the
     * whole lifecycle for a potassium of 7 to sit.
     */
    const criticalFirst = !status || status === "completed";
    if (criticalFirst) {
      rows.push(...(await read({ ...query, status: "completed", hasCritical: true })).sort(compareQueue));
    }
    const notCritical = criticalFirst ? { $nor: [{ status: "completed", hasCritical: true }] } : {};
    for (const level of urgency ? [urgency] : ["stat", "urgent", "routine"]) {
      rows.push(...(await read({ ...query, ...notCritical, urgency: level })));
    }

    return rows.map((order) => ({ order, turnaround: turnaround(order, now) }));
  }

  async getById(hospitalId, id) {
    requireHospital(hospitalId, "laboratoryService.getById");
    const order = await LabOrderModel.findOne({ _id: id, hospitalId, isDeleted: false })
      .populate("patientId", PATIENT_BANNER_FIELDS)
      .populate("consultationId", "consultationNumber");
    if (!order) throw new AppError("Laboratory order not found", 404);

    // MR-03: "prior results for the same test".
    const prior = await LabOrderModel.find({
      hospitalId,
      patientId: order.patientId._id,
      testCode: order.testCode,
      status: "reported",
      _id: { $ne: order._id },
      isDeleted: false,
    })
      .sort({ reportedAt: -1 })
      .limit(5);

    return { order, prior };
  }

  // =========================================================================
  // LB-03: stages
  // =========================================================================

  async advance(actor, id, to, note = "") {
    const hospitalId = actor.hospitalId;
    const order = await this.#load(hospitalId, id);

    const check = canAdvance(order.status, to);
    if (!check.ok) throw new AppError(check.message, 409, { code: check.code });

    const now = new Date();
    const set = { status: to, [STAGE_TIMESTAMP[to]]: now };

    if (to === "sample_collected") {
      // Issued at collection, not at order: the accession number is the label
      // on a tube that exists. A number issued for a sample never taken is a
      // label that can end up on the wrong one.
      set.sampleId = await nextFormattedId(hospitalId, "lab_sample", "SMP");
      set.sampleCollectedByName = actor.name;
    }

    if (to === "completed") {
      if (order.results.length === 0) {
        throw new AppError("Enter the results before completing the test", 409, {
          code: "NO_RESULTS",
        });
      }
      const entered = new Set(order.results.map((r) => r.code));
      const missing = order.parameters
        .filter((p) => p.required !== false && !entered.has(p.code))
        .map((p) => p.name);
      if (missing.length) {
        throw new AppError(`Still to enter: ${missing.join(", ")}`, 409, {
          code: "RESULTS_INCOMPLETE",
          details: { missing },
        });
      }
      // Flow 3 step 6: the technician is recorded.
      set.performedBy = actor.id;
      set.performedByName = actor.name;
    }

    if (to === "reported") {
      set.reportedBy = actor.id;
      set.reportedByName = actor.name;
      if (order.hasCritical) {
        set["critical.status"] = "unacknowledged";
        set["critical.raisedAt"] = now;
        set["critical.escalationLevel"] = 1;
        set["critical.lastEscalatedAt"] = now;
        set["critical.escalations"] = [
          { level: 1, at: now, notified: [`${order.doctorName} (ordering doctor)`] },
        ];
      }
    }

    const updated = await LabOrderModel.findOneAndUpdate(
      // Conditional on the status we checked. Two technicians pressing the
      // same button get one transition and one clear conflict.
      { _id: order._id, hospitalId, status: order.status, isDeleted: false },
      {
        $set: set,
        $push: {
          stageHistory: {
            from: order.status,
            to,
            at: now,
            by: actor.id,
            byName: actor.name,
            note: note || "",
          },
        },
      },
      { new: true },
    );
    if (!updated) this.#conflict();

    if (to === "reported" && updated.hasCritical) notifyOrderingDoctor(updated);
    return updated;
  }

  /**
   * The one step back: the sample is unusable and must be taken again.
   *
   * Any results entered from it are discarded — they came from a bad sample
   * and must not be mistaken for the patient's. The rejection, its reason and
   * the old accession number stay on the order.
   */
  async rejectSample(actor, id, reason) {
    const hospitalId = actor.hospitalId;
    const order = await this.#load(hospitalId, id);
    if (!canRejectSample(order.status)) {
      throw new AppError(
        order.status === "requested"
          ? "No sample has been collected yet"
          : "This test already has a completed result. A completed or reported test cannot go back.",
        409,
        { code: "CANNOT_REJECT_SAMPLE", details: { status: order.status } },
      );
    }

    const now = new Date();
    const discarded = order.results.length;
    const note = discarded
      ? `Sample rejected: ${reason.trim()} (${discarded} entered result${discarded === 1 ? "" : "s"} discarded)`
      : `Sample rejected: ${reason.trim()}`;

    const updated = await LabOrderModel.findOneAndUpdate(
      { _id: order._id, hospitalId, status: order.status, isDeleted: false },
      {
        $set: {
          status: "requested",
          sampleId: "",
          sampleCollectedAt: null,
          sampleCollectedByName: "",
          startedAt: null,
          results: [],
          hasCritical: false,
          abnormalCount: 0,
          significantDeltas: [],
          resultsEnteredAt: null,
          labComment: "",
        },
        $push: {
          sampleRejections: {
            reason: reason.trim(),
            fromStatus: order.status,
            sampleId: order.sampleId,
            at: now,
            by: actor.id,
            byName: actor.name,
          },
          stageHistory: {
            from: order.status,
            to: "requested",
            at: now,
            by: actor.id,
            byName: actor.name,
            note,
          },
        },
      },
      { new: true },
    );
    if (!updated) this.#conflict();
    return updated;
  }

  // =========================================================================
  // LB-04: results
  // =========================================================================

  /**
   * Save results, flagged against the patient's own ranges.
   *
   * The client may show flags as values are typed, but the flags STORED are
   * the ones computed here, from the order's frozen definition and the
   * patient's sex and age at collection. A browser cannot mark a critical
   * potassium as normal.
   *
   * Invalid values refuse the whole save rather than storing the readable
   * ones. A half-saved panel where "K: 6,8" was dropped looks complete to the
   * next person who opens it.
   */
  async saveResults(actor, id, { values, labComment }) {
    const hospitalId = actor.hospitalId;
    const order = await this.#load(hospitalId, id);

    if (!resultsEditable(order.status)) {
      const message =
        order.status === "reported"
          ? "A reported result is final and cannot be changed."
          : order.status === "completed"
            ? "Completed results are frozen. If they are wrong, report them with a comment — or, before reporting, reject the sample."
            : order.status === "cancelled"
              ? "This test was cancelled."
              : "Mark the test in progress before entering results.";
      throw new AppError(message, 409, { code: "RESULTS_LOCKED", details: { status: order.status } });
    }

    const patient = await PatientModel.findOne({ _id: order.patientId, hospitalId });
    if (!patient) throw new AppError("Patient not found", 404);

    const plain = order.toObject();
    const ageYears = exactAgeYears(patient, order.sampleCollectedAt || order.requestedAt);
    const previous = await this.#previousValues(order);

    const interpretation = interpretResults({
      parameters: plain.parameters,
      values: values || {},
      patient: { gender: patient.gender, ageYears },
      previous,
    });

    if (interpretation.invalid.length) {
      throw new AppError(
        `Not saved. ${interpretation.invalid.map((i) => `${i.name}: ${i.reason}`).join(" ")}`,
        400,
        { code: "INVALID_RESULTS", details: { invalid: interpretation.invalid } },
      );
    }

    const now = new Date();
    const updated = await LabOrderModel.findOneAndUpdate(
      { _id: order._id, hospitalId, status: "in_progress", isDeleted: false },
      {
        $set: {
          results: interpretation.results.map((r) => ({
            code: r.code,
            name: r.name,
            unit: r.unit,
            type: plain.parameters.find((p) => p.code === r.code)?.type || "numeric",
            value: r.value,
            valueText: r.valueText,
            qualifier: r.qualifier,
            flag: r.flag,
            isCritical: r.isCritical,
            isAbnormal: r.isAbnormal,
            rangeLow: r.range?.low ?? null,
            rangeHigh: r.range?.high ?? null,
            rangeText: r.range?.text ?? "",
            rangeBasis: r.range?.basis ?? "",
            rangeNote: r.rangeNote || "",
            criticalLow: r.criticalLow,
            criticalHigh: r.criticalHigh,
            delta: r.delta
              ? { ...r.delta, previousAt: r.delta.previousAt || null }
              : { previousValue: null, previousAt: null, change: null, percent: null, direction: "", significant: false },
          })),
          patientSex: patient.gender,
          patientAgeYears: ageYears === null ? null : Math.round(ageYears * 100) / 100,
          labComment: (labComment ?? order.labComment ?? "").trim(),
          hasCritical: interpretation.hasCritical,
          abnormalCount: interpretation.abnormalCount,
          significantDeltas: interpretation.significantDeltas,
          resultsEnteredAt: now,
        },
      },
      { new: true },
    );
    if (!updated) this.#conflict();

    return { order: updated, interpretation };
  }

  // =========================================================================
  // LB-05: critical results and the doctor's review
  // =========================================================================

  /**
   * A clinician takes responsibility for a critical result.
   *
   * A sentence is required. "Seen" is not an action, and the acknowledgement is
   * what an investigation will read to find out what happened next.
   */
  async acknowledgeCritical(actor, id, note) {
    const hospitalId = actor.hospitalId;
    const order = await this.#load(hospitalId, id);

    if (order.critical.status === "none") {
      throw new AppError("This result has no critical value to acknowledge", 409, {
        code: "NOT_CRITICAL",
      });
    }
    if (order.critical.status === "acknowledged") {
      throw new AppError(
        `Already acknowledged by ${order.critical.acknowledgedByName}`,
        409,
        { code: "ALREADY_ACKNOWLEDGED" },
      );
    }

    const now = new Date();
    const updated = await LabOrderModel.findOneAndUpdate(
      { _id: order._id, hospitalId, "critical.status": "unacknowledged" },
      {
        $set: {
          "critical.status": "acknowledged",
          "critical.acknowledgedBy": actor.id,
          "critical.acknowledgedByName": actor.name,
          "critical.acknowledgedAt": now,
          "critical.acknowledgementNote": note.trim(),
          reviewedAt: now,
          reviewedByName: actor.name,
        },
      },
      { new: true },
    );
    if (!updated) this.#conflict();
    return updated;
  }

  /** The lab records who it telephoned, and whether they read the value back. */
  async recordCommunication(actor, id, body) {
    const hospitalId = actor.hospitalId;
    const order = await this.#load(hospitalId, id);
    if (order.status !== "reported" || order.critical.status === "none") {
      throw new AppError("Only a reported critical result is telephoned", 409, {
        code: "NOT_CRITICAL",
      });
    }
    return await LabOrderModel.findOneAndUpdate(
      { _id: order._id, hospitalId },
      {
        $push: {
          "critical.communications": {
            to: body.to.trim(),
            method: body.method || "phone",
            readBack: Boolean(body.readBack),
            note: (body.note || "").trim(),
            at: new Date(),
            by: actor.id,
            byName: actor.name,
          },
        },
      },
      { new: true },
    );
  }

  /** The ordering doctor has seen an abnormal (non-critical) result. */
  async markReviewed(actor, id) {
    const hospitalId = actor.hospitalId;
    const order = await this.#load(hospitalId, id);
    if (order.status !== "reported") {
      throw new AppError("Only a reported result can be reviewed", 409, { code: "NOT_REPORTED" });
    }
    if (order.critical.status === "unacknowledged") {
      throw new AppError("A critical result is acknowledged with a note, not just marked reviewed", 409, {
        code: "CRITICAL_NEEDS_ACKNOWLEDGEMENT",
      });
    }
    if (order.reviewedAt) return order;
    return await LabOrderModel.findOneAndUpdate(
      { _id: order._id, hospitalId, reviewedAt: null },
      { $set: { reviewedAt: new Date(), reviewedByName: actor.name } },
      { new: true },
    );
  }

  /**
   * The doctor's results inbox.
   *
   * Bucketed, not just listed: an unacknowledged critical result and a normal
   * TSH from last week are not the same kind of row, and a single
   * newest-first list puts them one above the other.
   */
  async inbox(actor, { scope = "mine", patientId } = {}) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "laboratoryService.inbox");

    const base = { hospitalId, isDeleted: false, status: { $ne: "cancelled" } };
    if (scope === "mine") base.doctorId = actor.id;
    if (patientId) base.patientId = patientId;

    // Every row but the frozen test definition. The inbox shows results, not the
    // entry form; the definition was most of a 300-row inbox's size, and an
    // order opened from here is loaded in full by getById.
    const [critical, rows] = await Promise.all([
      // Every unacknowledged critical in the hospital, not only this doctor's.
      // Escalation widens the audience to every doctor; they must be able to
      // see what they are being told about.
      LabOrderModel.find({ hospitalId, isDeleted: false, "critical.status": "unacknowledged" })
        .select("-parameters")
        .populate("patientId", PATIENT_BANNER_FIELDS)
        .sort({ "critical.raisedAt": 1 })
        .limit(100)
        .lean(),
      LabOrderModel.find(base)
        .select("-parameters")
        .populate("patientId", PATIENT_BANNER_FIELDS)
        .sort({ requestedAt: -1 })
        .limit(200)
        .lean(),
    ]);

    const reported = rows.filter((o) => o.status === "reported" && o.critical.status !== "unacknowledged");
    return {
      critical,
      needsReview: reported.filter((o) => o.abnormalCount > 0 && !o.reviewedAt),
      reported: reported.filter((o) => !(o.abnormalCount > 0 && !o.reviewedAt)),
      pending: rows.filter((o) => ACTIVE_STATUSES.includes(o.status)),
    };
  }

  /** LB-05: what the record shows. Reported results only. */
  async forPatient(hospitalId, patientId, { limit = 100 } = {}) {
    requireHospital(hospitalId, "laboratoryService.forPatient");
    const [reported, pending] = await Promise.all([
      LabOrderModel.find({ hospitalId, patientId, status: "reported", isDeleted: false })
        .sort({ reportedAt: -1 })
        .limit(limit)
        .lean(),
      LabOrderModel.find({
        hospitalId,
        patientId,
        status: { $in: ACTIVE_STATUSES },
        isDeleted: false,
      })
        .sort({ requestedAt: -1 })
        .limit(50)
        .lean(),
    ]);
    return { reported, pending };
  }

  async pendingCount(hospitalId) {
    requireHospital(hospitalId, "laboratoryService.pendingCount");
    const [pending, criticalOpen] = await Promise.all([
      LabOrderModel.countDocuments({ hospitalId, isDeleted: false, status: { $in: ACTIVE_STATUSES } }),
      LabOrderModel.countDocuments({ hospitalId, isDeleted: false, "critical.status": "unacknowledged" }),
    ]);
    return { pending, criticalOpen };
  }

  // =========================================================================

  async #load(hospitalId, id) {
    requireHospital(hospitalId, "laboratoryService.load");
    const order = await LabOrderModel.findOne({ _id: id, hospitalId, isDeleted: false });
    if (!order) throw new AppError("Laboratory order not found", 404);
    return order;
  }

  async #previousValues(order) {
    const last = await LabOrderModel.findOne({
      hospitalId: order.hospitalId,
      patientId: order.patientId,
      testCode: order.testCode,
      status: "reported",
      _id: { $ne: order._id },
      isDeleted: false,
    })
      .sort({ reportedAt: -1 })
      .lean();
    if (!last) return {};
    const map = {};
    for (const r of last.results || []) {
      map[r.code] = { value: r.value, qualifier: r.qualifier, at: last.reportedAt };
    }
    return map;
  }

  #conflict() {
    throw new AppError("Someone else changed this test a moment ago. Reload it and try again.", 409, {
      code: "STAGE_CONFLICT",
    });
  }
}

export const laboratoryService = new LaboratoryService();
