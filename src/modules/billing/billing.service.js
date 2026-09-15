import mongoose from "mongoose";

import { BillModel, PaymentModel, ServiceTariffModel, BillingSettingsModel } from "./billing.model.js";
import { toPaise, lineTotals, computeTotals, amountInWords } from "./money.js";
import { bedDays } from "./bedDays.js";
import {
  PAYABLE_STATUSES,
  statusAfterPayments,
  validatePayment,
  validateDiscountRequest,
  finaliseProblems,
  ageDays,
  agingBucket,
} from "./billRules.js";
import { ConsultationModel } from "../consultation/consultation.model.js";
import { LabOrderModel } from "../laboratory/laboratory.model.js";
import { PrescriptionModel } from "../prescription/prescription.model.js";
import { DispensingModel } from "../pharmacy/pharmacy.model.js";
import { InventoryItemModel } from "../inventory/inventory.model.js";
import { runAtomically } from "../inventory/inventory.service.js";
import { AdmissionModel } from "../admission/admission.model.js";
import { BedModel } from "../ward/ward.model.js";
import { PatientModel } from "../patient/patient.model.js";
import { findPatientIds } from "../patient/patient.service.js";
import { departmentForBill } from "./billDepartment.js";
import { HospitalModel } from "../hospital/hospital.model.js";
import { hospitalTimezone } from "../roster/roster.service.js";
import { nextFormattedId } from "../common/counter.model.js";
import { toCalendarDate, todayIn, toInstant } from "../../utils/hospitalTime.js";
import { AppError } from "../../utils/AppError.js";
import { requireHospital, runPagedQuery, escapeRegex } from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * Billing — BL-01 to BL-05.
 *
 * ---------------------------------------------------------------------------
 * "Charges compile from source records"
 * ---------------------------------------------------------------------------
 * Nobody types a consultation fee, a bed charge, a test price or a medicine
 * amount into a bill. Each comes from the record that produced it — a signed
 * consultation and its department's fee, the admission's bed movements and each
 * bed's daily charge, a reported lab order and the price frozen on it, a
 * dispensing record and the prices frozen there — and carries a `sourceKey`
 * naming that record. A unique index on the key across live bills means a
 * charge can be on one bill, never two.
 *
 * What billing staff DO add is a procedure from the tariff, priced by
 * administration. The counter chooses; it does not price.
 *
 * ---------------------------------------------------------------------------
 * What billing never sees
 * ---------------------------------------------------------------------------
 * Section 6.6: "Read clinical notes, diagnoses or lab results ✗". A bill line
 * says "Renal function test", never the clinical indication or the potassium;
 * "Consultation — General Medicine", never the diagnosis. The patient on a
 * bill is identified without the allergy band the clinical banner carries.
 */

const OPD_CONSULTATION_TYPES = ["opd", "follow_up", "emergency", "teleconsult"];
const OUTSTANDING_ROWS = 1000;
export const BILL_PATIENT_FIELDS = "patientId firstName lastName gender dateOfBirth approximateAgeYears approximateAgeMonths mobile";

const fullName = (u) => (u?.firstName ? `${u.firstName} ${u.lastName || ""}`.trim() : "");

class BillingService {
  // =========================================================================
  // Settings and tariff
  // =========================================================================

  async settings(hospitalId) {
    requireHospital(hospitalId, "billingService.settings");
    return await BillingSettingsModel.findOneAndUpdate(
      { hospitalId },
      { $setOnInsert: { hospitalId } },
      { upsert: true, new: true },
    );
  }

  async updateSettings(hospitalId, data) {
    const settings = await this.settings(hospitalId);
    if (data.taxRates) settings.taxRates = { ...settings.taxRates.toObject(), ...data.taxRates };
    if (data.receiptFooter !== undefined) settings.receiptFooter = data.receiptFooter;
    await settings.save();
    return settings;
  }

  async listTariff(hospitalId, { includeInactive = false } = {}) {
    requireHospital(hospitalId, "billingService.listTariff");
    const query = { hospitalId };
    if (!includeInactive) query.isActive = true;
    return await ServiceTariffModel.find(query).sort({ category: 1, name: 1 });
  }

  async createTariff(hospitalId, data) {
    requireHospital(hospitalId, "billingService.createTariff");
    try {
      return await ServiceTariffModel.create({
        hospitalId,
        code: data.code,
        name: data.name,
        category: data.category,
        pricePaise: toPaise(data.price),
        taxRate: data.taxRate ?? 0,
      });
    } catch (err) {
      if (err?.code === 11000) throw new AppError(`Tariff code ${data.code} is already used`, 409, { code: "TARIFF_EXISTS" });
      throw err;
    }
  }

  async updateTariff(hospitalId, id, data) {
    const tariff = await ServiceTariffModel.findOne({ _id: id, hospitalId });
    if (!tariff) throw new AppError("Tariff item not found", 404);
    if (data.name !== undefined) tariff.name = data.name;
    if (data.price !== undefined) tariff.pricePaise = toPaise(data.price);
    if (data.taxRate !== undefined) tariff.taxRate = data.taxRate;
    if (data.isActive !== undefined) tariff.isActive = data.isActive;
    await tariff.save();
    return tariff;
  }

  // =========================================================================
  // BL-01: compiling charges
  // =========================================================================

  /**
   * Every charge for this patient and scope that is not already on a live bill.
   *
   * `warnings` are things billing should know and cannot fix: an unsigned
   * consultation that is not billable yet, a department with no fee set.
   */
  async compile(hospitalId, { patientId, billType, admissionId = null }) {
    requireHospital(hospitalId, "billingService.compile");
    const timeZone = await hospitalTimezone(hospitalId);
    const { taxRates } = await this.settings(hospitalId);
    const candidates = [];
    const warnings = [];

    const add = (line) => {
      const { amountPaise, taxPaise } = lineTotals(line);
      candidates.push({ ...line, amountPaise, taxPaise, unpriced: line.unitPricePaise === null });
    };

    // ---- Scope ------------------------------------------------------------
    let admission = null;
    if (billType === "ipd") {
      admission = await AdmissionModel.findOne({ _id: admissionId, hospitalId, patientId, isDeleted: false });
      if (!admission) throw new AppError("Admission not found for this patient", 404);
    }

    const prescriptionIds = (
      await PrescriptionModel.find({
        hospitalId,
        patientId,
        isDeleted: false,
        admissionId: billType === "ipd" ? admission._id : null,
      }).select("_id")
    ).map((p) => p._id);

    // ---- Consultations (OPD only) -----------------------------------------
    if (billType === "opd") {
      const consultations = await ConsultationModel.find({
        hospitalId,
        patientId,
        isDeleted: false,
        admissionId: null,
        type: { $in: OPD_CONSULTATION_TYPES },
      })
        .select("consultationNumber departmentId doctorId signedAt createdAt type")
        .populate("departmentId", "name consultationFee")
        .populate("doctorId", "firstName lastName");

      for (const c of consultations) {
        const date = toCalendarDate(c.signedAt || c.createdAt, timeZone);
        if (!c.signedAt) {
          warnings.push(`The consultation on ${date} is not signed yet, so it is not billed.`);
          continue;
        }
        const fee = c.departmentId?.consultationFee ?? 0;
        if (!fee) warnings.push(`${c.departmentId?.name ?? "The department"} has no consultation fee set; the consultation on ${date} is charged at zero.`);
        add({
          sourceKey: `consultation:${c._id}`,
          category: "consultation",
          sourceType: "consultation",
          sourceId: c._id,
          description: `Consultation — ${c.departmentId?.name ?? "OPD"}`,
          detail: `Dr ${fullName(c.doctorId)} · ${c.consultationNumber}`,
          serviceDate: date,
          quantity: 1,
          unit: "visit",
          unitPricePaise: toPaise(fee),
          taxRate: taxRates.consultation,
        });
      }
    }

    // ---- Room and bed (IPD only) ------------------------------------------
    if (billType === "ipd") {
      const { rows } = bedDays({
        movements: admission.bedMovements,
        timeZone,
        endedAt: admission.dischargedAt,
      });
      const beds = await BedModel.find({ _id: { $in: rows.map((r) => r.bedId).filter(Boolean) }, hospitalId })
        .populate("roomId", "dailyCharge number")
        .populate("wardId", "dailyCharge name");
      const bedById = new Map(beds.map((b) => [String(b._id), b]));

      for (const r of rows) {
        if (r.days === 0) continue;
        const bed = bedById.get(r.bedId);
        // The most specific price wins: the bed, then its room, then its ward.
        const daily = bed?.dailyCharge || bed?.roomId?.dailyCharge || bed?.wardId?.dailyCharge || 0;
        if (!daily) warnings.push(`No daily charge is set for bed ${r.bedNumber} (${r.wardName}); it is charged at zero.`);
        add({
          sourceKey: `bed:${admission._id}:${r.movementId}`,
          category: "room",
          sourceType: "bed",
          sourceId: admission._id,
          description: `Bed ${r.bedNumber} — ${r.wardName}`,
          detail: `${r.fromDate} to ${r.toDate}${admission.status === "admitted" ? " (still admitted)" : ""}`,
          serviceDate: r.fromDate,
          quantity: r.days,
          unit: "day",
          unitPricePaise: toPaise(daily),
          taxRate: taxRates.room,
        });
      }
    }

    // ---- Laboratory --------------------------------------------------------
    // Reported only. A test cancelled, or rejected and never run, is not a charge.
    const labs = await LabOrderModel.find({
      hospitalId,
      patientId,
      status: "reported",
      isDeleted: false,
      admissionId: billType === "ipd" ? admission._id : null,
    }).select("orderNumber testName reportedAt price");
    for (const o of labs) {
      add({
        sourceKey: `lab:${o._id}`,
        category: "laboratory",
        sourceType: "lab",
        sourceId: o._id,
        description: o.testName,
        detail: o.orderNumber,
        serviceDate: toCalendarDate(o.reportedAt, timeZone),
        quantity: 1,
        unit: "test",
        unitPricePaise: toPaise(o.price ?? 0),
        taxRate: taxRates.laboratory,
      });
    }

    // ---- Pharmacy ----------------------------------------------------------
    const dispensings = await DispensingModel.find({ hospitalId, patientId, prescriptionId: { $in: prescriptionIds } });
    const unpricedItemIds = dispensings.flatMap((d) => d.lines.filter((l) => l.unitPrice == null).map((l) => l.itemId));
    const currentPrices = new Map(
      (await InventoryItemModel.find({ _id: { $in: unpricedItemIds }, hospitalId }).select("unitPrice unit")).map((i) => [String(i._id), i]),
    );
    for (const d of dispensings) {
      for (const l of d.lines) {
        // The price frozen at dispensing. If there was none, today's price — and
        // if there is still none, the line is unpriced and the bill cannot be
        // finalised until administration sets one.
        const price = l.unitPrice ?? currentPrices.get(String(l.itemId))?.unitPrice ?? null;
        add({
          sourceKey: `dispense:${d._id}:${l._id}`,
          category: "pharmacy",
          sourceType: "dispensing",
          sourceId: d._id,
          description: `${l.medicineName}${l.strength ? ` ${l.strength}` : ""}`,
          detail: `${d.dispenseNumber} · batch ${l.batches.map((b) => b.batchNumber).join(", ")}`,
          serviceDate: toCalendarDate(d.dispensedAt, timeZone),
          quantity: l.quantity,
          unit: "unit",
          unitPricePaise: price === null ? null : toPaise(price),
          taxRate: taxRates.pharmacy,
        });
      }
    }

    // ---- Exclude what is already on a live bill ---------------------------
    const keys = candidates.map((c) => c.sourceKey);
    const onBills = keys.length
      ? await BillModel.find({ hospitalId, isVoid: false, "lines.sourceKey": { $in: keys } }).select("lines.sourceKey")
      : [];
    const billed = new Set(onBills.flatMap((b) => b.lines.map((l) => l.sourceKey)));

    return {
      admission,
      lines: candidates.filter((c) => !billed.has(c.sourceKey)),
      warnings,
    };
  }

  /**
   * The generate-bill screen's preview for one patient: unbilled OPD charges,
   * and each admission with its running or final charges.
   */
  async preview(hospitalId, patientId) {
    const patient = await PatientModel.findOne({ _id: patientId, hospitalId, isDeleted: false }).select(BILL_PATIENT_FIELDS);
    if (!patient) throw new AppError("Patient not found", 404);

    const opd = await this.compile(hospitalId, { patientId, billType: "opd" });
    const admissions = await AdmissionModel.find({ hospitalId, patientId, isDeleted: false })
      .select("admissionNumber status admittedAt dischargedAt")
      .sort({ admittedAt: -1 })
      .limit(10);
    const ipd = [];
    for (const a of admissions) {
      const c = await this.compile(hospitalId, { patientId, billType: "ipd", admissionId: a._id });
      if (c.lines.length || a.status === "admitted") ipd.push({ admission: a, ...c });
    }
    const drafts = await BillModel.find({ hospitalId, patientId, status: "draft" }).select("billNumber billType admissionId totalPaise");
    return { patient, opd, ipd, drafts };
  }

  // =========================================================================
  // BL-02: the bill
  // =========================================================================

  async generate(actor, { patientId, billType, admissionId, notes }) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "billingService.generate");

    const patient = await PatientModel.findOne({ _id: patientId, hospitalId, isDeleted: false });
    if (!patient) throw new AppError("Patient not found", 404);

    const scope = { hospitalId, patientId, billType, admissionId: billType === "ipd" ? admissionId : null };
    const existingDraft = await BillModel.findOne({ ...scope, status: "draft" });
    if (existingDraft) {
      throw new AppError(`Draft ${existingDraft.billNumber} is already open for these charges. Refresh it instead.`, 409, {
        code: "DRAFT_EXISTS",
        details: { billId: String(existingDraft._id), billNumber: existingDraft.billNumber },
      });
    }

    const { admission, lines, warnings } = await this.compile(hospitalId, { patientId, billType, admissionId });

    // BL-02: "a completed admission". While the patient is in the bed the room
    // charge is still growing; a final bill written now would be wrong tomorrow.
    if (billType === "ipd" && admission.status === "admitted") {
      throw new AppError("The patient is still admitted and charges are still accruing. Generate the final bill after discharge.", 409, {
        code: "ADMISSION_NOT_COMPLETE",
      });
    }
    if (lines.length === 0) {
      throw new AppError("There are no unbilled charges for this patient.", 409, { code: "NOTHING_TO_BILL" });
    }

    const billNumber = await nextFormattedId(hospitalId, "bill", "BIL");
    const totals = computeTotals(lines, 0);
    try {
      const bill = await BillModel.create({
        ...scope,
        departmentId: await departmentForBill(hospitalId, { billType, admissionId: scope.admissionId, lines }),
        billNumber,
        status: "draft",
        lines,
        ...totals,
        balanceDuePaise: totals.totalPaise,
        notes: notes || "",
        createdBy: actor.id,
        createdByName: actor.name,
      });
      return { bill, warnings };
    } catch (err) {
      if (err?.code === 11000) {
        throw new AppError("Some of these charges were added to another bill a moment ago. Reload and try again.", 409, {
          code: "CHARGES_ALREADY_BILLED",
        });
      }
      throw err;
    }
  }

  async getById(hospitalId, id) {
    requireHospital(hospitalId, "billingService.getById");
    const bill = await BillModel.findOne({ _id: id, hospitalId }).populate("patientId", BILL_PATIENT_FIELDS);
    if (!bill) throw new AppError("Bill not found", 404);
    const payments = await PaymentModel.find({ hospitalId, billId: bill._id }).sort({ receivedAt: 1 });
    return { bill, payments };
  }

  async list({ hospitalId, status, patientId, search, page, limit }) {
    requireHospital(hospitalId, "billingService.list");
    const query = { hospitalId };
    if (status) query.status = status;
    if (patientId) query.patientId = patientId;
    if (search) {
      const term = search.trim();
      const patientIds = await findPatientIds(hospitalId, term, 100);
      // A bill number from its start, as printed ("BIL-0004"), or the bare
      // number ("4" is BIL-000004) — an index lookup either way, where a
      // "contains" match read every bill in the hospital.
      const billNumber = /^\d{1,6}$/.test(term)
        ? `BIL-${term.padStart(6, "0")}`
        : new RegExp(`^${escapeRegex(term.toUpperCase())}`);
      query.$or = [{ billNumber }, { patientId: { $in: patientIds } }];
    }
    return await runPagedQuery({
      model: BillModel,
      query,
      page,
      limit,
      sortBy: "createdAt",
      sortDir: "desc",
      // A row needs the line count, not the lines: `lines._id` keeps the array's length.
      select: "billNumber billType patientId status totalPaise amountPaidPaise balanceDuePaise discount.status createdAt finalisedAt lines._id",
      populate: [{ path: "patientId", select: BILL_PATIENT_FIELDS }],
      lean: true,
    });
  }

  /** Recompute totals. Any change to the charges re-opens an approved discount. */
  #recompute(bill, { chargesChanged = false } = {}) {
    if (chargesChanged && bill.discount?.status === "approved") {
      // An approval was for a bill that no longer exists. The approver decides again.
      bill.discount.status = "pending";
      bill.discount.decisionNote = "Charges changed after approval — needs a fresh decision.";
    }
    const discount = bill.discount?.status === "approved" ? bill.discount.amountPaise : 0;
    const totals = computeTotals(bill.lines, discount);
    Object.assign(bill, totals);
    bill.balanceDuePaise = totals.totalPaise;
  }

  async #loadDraft(hospitalId, id) {
    requireHospital(hospitalId, "billingService.loadDraft");
    const bill = await BillModel.findOne({ _id: id, hospitalId });
    if (!bill) throw new AppError("Bill not found", 404);
    if (bill.status !== "draft") {
      throw new AppError(
        bill.status === "cancelled"
          ? "This draft was cancelled."
          : "A finalised bill accepts payment but not changes to its charges.",
        409,
        { code: "BILL_NOT_DRAFT", details: { status: bill.status } },
      );
    }
    return bill;
  }

  async #save(bill) {
    try {
      await bill.save();
      return bill;
    } catch (err) {
      if (err?.code === 11000) {
        throw new AppError("Some of these charges were added to another bill a moment ago. Reload and try again.", 409, {
          code: "CHARGES_ALREADY_BILLED",
        });
      }
      throw err;
    }
  }

  /** Pull in charges that appeared since the draft was made — a lab test reported this afternoon. */
  async refresh(actor, id) {
    const bill = await this.#loadDraft(actor.hospitalId, id);

    // A medicine that was unpriced when this draft was made may have been
    // priced since. Without this, the draft could never be finalised: its line
    // would stay unpriced for ever, and new compiles skip charges already on it.
    const repriced = await this.#repriceUnpriced(actor.hospitalId, bill);

    const { lines, warnings } = await this.compile(actor.hospitalId, {
      patientId: bill.patientId,
      billType: bill.billType,
      admissionId: bill.admissionId,
    });
    if (lines.length) bill.lines.push(...lines);
    // A draft generated before its consultation charge arrived had no
    // department; the charge that arrives now gives it one.
    if (lines.length && !bill.departmentId) {
      bill.departmentId = await departmentForBill(actor.hospitalId, {
        billType: bill.billType,
        admissionId: bill.admissionId,
        lines: bill.lines,
      });
    }
    if (lines.length || repriced) {
      this.#recompute(bill, { chargesChanged: true });
      await this.#save(bill);
    }
    return { bill, added: lines.length, repriced, warnings };
  }

  async #repriceUnpriced(hospitalId, bill) {
    const unpriced = bill.lines.filter((l) => l.unpriced && l.sourceType === "dispensing");
    if (!unpriced.length) return 0;

    const dispensings = await DispensingModel.find({ _id: { $in: unpriced.map((l) => l.sourceId) }, hospitalId });
    const itemIds = dispensings.flatMap((d) => d.lines.map((l) => l.itemId));
    const items = new Map((await InventoryItemModel.find({ _id: { $in: itemIds }, hospitalId }).select("unitPrice")).map((i) => [String(i._id), i]));
    const { taxRates } = await this.settings(hospitalId);

    let count = 0;
    for (const line of unpriced) {
      const [, dispensingId, dispensedLineId] = line.sourceKey.split(":");
      const source = dispensings.find((d) => String(d._id) === dispensingId)?.lines.id(dispensedLineId);
      const price = source ? items.get(String(source.itemId))?.unitPrice : null;
      if (price === null || price === undefined) continue;
      const unitPricePaise = toPaise(price);
      const { amountPaise, taxPaise } = lineTotals({ quantity: line.quantity, unitPricePaise, taxRate: taxRates.pharmacy });
      Object.assign(line, { unitPricePaise, amountPaise, taxPaise, taxRate: taxRates.pharmacy, unpriced: false });
      count += 1;
    }
    return count;
  }

  async addService(actor, id, { tariffId, quantity = 1, serviceDate }) {
    const bill = await this.#loadDraft(actor.hospitalId, id);
    const tariff = await ServiceTariffModel.findOne({ _id: tariffId, hospitalId: actor.hospitalId, isActive: true });
    if (!tariff) throw new AppError("That service is not in the tariff", 404);

    const { amountPaise, taxPaise } = lineTotals({ quantity, unitPricePaise: tariff.pricePaise, taxRate: tariff.taxRate });
    bill.lines.push({
      sourceKey: `service:${new mongoose.Types.ObjectId()}`,
      category: "procedure",
      sourceType: "service",
      sourceId: tariff._id,
      description: tariff.name,
      detail: tariff.code,
      serviceDate: serviceDate || todayIn(await hospitalTimezone(actor.hospitalId)),
      quantity,
      unit: "each",
      unitPricePaise: tariff.pricePaise,
      amountPaise,
      taxRate: tariff.taxRate,
      taxPaise,
      addedByName: actor.name,
    });
    this.#recompute(bill, { chargesChanged: true });
    return await this.#save(bill);
  }

  /**
   * Take a charge off a draft — to bill it separately, or because it was
   * compiled onto the wrong visit. The charge is released, not lost: it will be
   * compiled onto the next bill, and the removal and its reason stay here.
   */
  async removeLine(actor, id, lineId, reason) {
    const bill = await this.#loadDraft(actor.hospitalId, id);
    const line = bill.lines.id(lineId);
    if (!line) throw new AppError("That charge is not on this bill", 404);
    bill.removedLines.push({
      sourceKey: line.sourceKey,
      description: line.description,
      amountPaise: line.amountPaise,
      reason: reason.trim(),
      byName: actor.name,
      at: new Date(),
    });
    line.deleteOne();
    this.#recompute(bill, { chargesChanged: true });
    return await this.#save(bill);
  }

  async requestDiscount(actor, id, { amount, reason }) {
    const bill = await this.#loadDraft(actor.hospitalId, id);
    const amountPaise = toPaise(amount);
    const problems = validateDiscountRequest({ amountPaise, subtotalPaise: bill.subtotalPaise, reason });
    if (problems.length) {
      throw new AppError(problems.map((p) => p.message).join(" "), 400, { code: problems[0].code, details: { problems } });
    }
    bill.discount = {
      status: "pending",
      amountPaise,
      reason: reason.trim(),
      requestedBy: actor.id,
      requestedByName: actor.name,
      requestedAt: new Date(),
      decidedBy: null,
      decidedByName: "",
      decidedAt: null,
      decisionNote: "",
    };
    this.#recompute(bill);
    return await this.#save(bill);
  }

  /** The approval. Never by the person who asked. */
  async decideDiscount(actor, id, { approve, note }) {
    const bill = await this.#loadDraft(actor.hospitalId, id);
    if (bill.discount.status !== "pending") {
      throw new AppError("There is no discount waiting for a decision on this bill.", 409, { code: "NO_PENDING_DISCOUNT" });
    }
    if (String(bill.discount.requestedBy) === String(actor.id)) {
      throw new AppError("A discount cannot be approved by the person who requested it.", 403, { code: "SELF_APPROVAL" });
    }
    bill.discount.status = approve ? "approved" : "rejected";
    bill.discount.decidedBy = actor.id;
    bill.discount.decidedByName = actor.name;
    bill.discount.decidedAt = new Date();
    bill.discount.decisionNote = (note || "").trim();
    this.#recompute(bill);
    return await this.#save(bill);
  }

  /** BL-02: the draft becomes a bill. From here its charges are fixed. */
  async finalise(actor, id) {
    const bill = await this.#loadDraft(actor.hospitalId, id);
    const problems = finaliseProblems(bill);
    if (problems.length) {
      throw new AppError(problems.map((p) => p.message).join(" "), 409, { code: problems[0].code, details: { problems } });
    }

    this.#recompute(bill);
    const now = new Date();
    const status = bill.totalPaise === 0 ? "paid" : "finalised";
    const updated = await BillModel.findOneAndUpdate(
      { _id: bill._id, hospitalId: actor.hospitalId, status: "draft" },
      {
        $set: {
          status,
          subtotalPaise: bill.subtotalPaise,
          discountPaise: bill.discountPaise,
          taxPaise: bill.taxPaise,
          totalPaise: bill.totalPaise,
          amountPaidPaise: 0,
          balanceDuePaise: bill.totalPaise,
          finalisedAt: now,
          finalisedBy: actor.id,
          finalisedByName: actor.name,
          ...(status === "paid" ? { paidAt: now } : {}),
        },
      },
      { new: true },
    );
    if (!updated) throw new AppError("This bill changed a moment ago. Reload it.", 409, { code: "BILL_CONFLICT" });

    // Mirror onto the sources, for anyone reading them directly. The unique
    // index on source keys remains the control; these flags are a convenience.
    const labIds = updated.lines.filter((l) => l.sourceType === "lab").map((l) => l.sourceId);
    const dispensingIds = updated.lines.filter((l) => l.sourceType === "dispensing").map((l) => l.sourceId);
    // Scoped to the hospital even though the ids come from this bill's own
    // lines: a write keyed only on ids trusts every path that ever put an id on
    // a line, and the tenant tripwire exists because that trust fails quietly.
    const hospitalId = actor.hospitalId;
    await Promise.all([
      labIds.length ? LabOrderModel.updateMany({ _id: { $in: labIds }, hospitalId }, { $set: { billed: true } }) : null,
      dispensingIds.length
        ? DispensingModel.updateMany({ _id: { $in: dispensingIds }, hospitalId }, { $set: { billed: true, billId: updated._id } })
        : null,
    ]);
    return updated;
  }

  async cancelDraft(actor, id, reason) {
    await this.#loadDraft(actor.hospitalId, id);
    const updated = await BillModel.findOneAndUpdate(
      { _id: id, hospitalId: actor.hospitalId, status: "draft" },
      {
        $set: {
          status: "cancelled",
          isVoid: true,
          cancelledAt: new Date(),
          cancelledByName: actor.name,
          cancelReason: reason.trim(),
        },
      },
      { new: true },
    );
    if (!updated) throw new AppError("This bill changed a moment ago. Reload it.", 409, { code: "BILL_CONFLICT" });
    return updated;
  }

  // =========================================================================
  // BL-03 / BL-04: payments and receipts
  // =========================================================================

  /**
   * Record a payment.
   *
   * The balance is decremented by a conditional update that only matches while
   * the balance still covers the amount — two clerks taking the last ₹500 at
   * once get one receipt and one refusal, never a bill paid twice.
   */
  async recordPayment(actor, billId, data) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "billingService.recordPayment");

    const bill = await BillModel.findOne({ _id: billId, hospitalId });
    if (!bill) throw new AppError("Bill not found", 404);
    if (!PAYABLE_STATUSES.includes(bill.status)) {
      throw new AppError(
        bill.status === "draft"
          ? "Finalise the bill before taking payment — a draft's charges can still change."
          : bill.status === "paid"
            ? "This bill is already paid in full."
            : "This bill cannot take payment.",
        409,
        { code: "BILL_NOT_PAYABLE", details: { status: bill.status } },
      );
    }

    const amountPaise = toPaise(data.amount);
    const problems = validatePayment({
      method: data.method,
      amountPaise,
      balancePaise: bill.balanceDuePaise,
      reference: data.reference,
      bankName: data.bankName,
      chequeDate: data.chequeDate,
    });
    if (problems.length) {
      const overpayment = problems.some((p) => p.code === "OVERPAYMENT");
      throw new AppError(problems.map((p) => p.message).join(" "), overpayment ? 409 : 400, {
        code: problems[0].code,
        details: { problems },
      });
    }

    const receiptNumber = await nextFormattedId(hospitalId, "receipt", "RCP");
    const now = new Date();

    return await runAtomically(async (session, onRollback) => {
      const updated = await BillModel.findOneAndUpdate(
        { _id: bill._id, hospitalId, status: { $in: PAYABLE_STATUSES }, balanceDuePaise: { $gte: amountPaise } },
        { $inc: { amountPaidPaise: amountPaise, balanceDuePaise: -amountPaise } },
        { new: true, ...(session ? { session } : {}) },
      );
      if (!updated) {
        throw new AppError("The balance changed a moment ago — another payment was recorded. Reload the bill.", 409, {
          code: "BALANCE_CHANGED",
        });
      }
      onRollback(() =>
        BillModel.updateOne({ _id: bill._id }, { $inc: { amountPaidPaise: -amountPaise, balanceDuePaise: amountPaise } }),
      );

      const status = statusAfterPayments({ totalPaise: updated.totalPaise, paidPaise: updated.amountPaidPaise });
      const final = await BillModel.findOneAndUpdate(
        { _id: bill._id },
        { $set: { status, paidAt: status === "paid" ? now : null } },
        { new: true, ...(session ? { session } : {}) },
      );
      onRollback(() => BillModel.updateOne({ _id: bill._id }, { $set: { status: bill.status, paidAt: bill.paidAt } }));

      const [payment] = await PaymentModel.create(
        [
          {
            hospitalId,
            receiptNumber,
            billId: bill._id,
            billNumber: bill.billNumber,
            patientId: bill.patientId,
            amountPaise,
            method: data.method,
            reference: (data.reference || "").trim(),
            bankName: (data.bankName || "").trim(),
            chequeDate: data.chequeDate || "",
            note: (data.note || "").trim(),
            receivedAt: now,
            receivedBy: actor.id,
            receivedByName: actor.name,
          },
        ],
        session ? { session } : {},
      );
      return { payment, bill: final };
    });
  }

  /** A bounced cheque, a mistaken entry. Voided, never deleted; the balance comes back. */
  async voidPayment(actor, paymentId, reason) {
    const hospitalId = actor.hospitalId;
    const payment = await PaymentModel.findOne({ _id: paymentId, hospitalId });
    if (!payment) throw new AppError("Payment not found", 404);
    if (payment.isVoid) throw new AppError("This payment is already void.", 409, { code: "ALREADY_VOID" });

    return await runAtomically(async (session) => {
      payment.isVoid = true;
      payment.voidedAt = new Date();
      payment.voidedByName = actor.name;
      payment.voidReason = reason.trim();
      await payment.save(session ? { session } : {});

      const restored = await BillModel.findOneAndUpdate(
        { _id: payment.billId, hospitalId },
        { $inc: { amountPaidPaise: -payment.amountPaise, balanceDuePaise: payment.amountPaise } },
        { new: true, ...(session ? { session } : {}) },
      );
      const status = statusAfterPayments({ totalPaise: restored.totalPaise, paidPaise: restored.amountPaidPaise });
      const bill = await BillModel.findOneAndUpdate(
        { _id: payment.billId },
        { $set: { status, paidAt: status === "paid" ? restored.paidAt : null } },
        { new: true, ...(session ? { session } : {}) },
      );
      return { payment, bill };
    });
  }

  /** BL-04: everything a printed receipt carries. */
  async receipt(hospitalId, paymentId) {
    requireHospital(hospitalId, "billingService.receipt");
    const payment = await PaymentModel.findOne({ _id: paymentId, hospitalId });
    if (!payment) throw new AppError("Receipt not found", 404);
    const [bill, patient, hospital, settings] = await Promise.all([
      BillModel.findOne({ _id: payment.billId, hospitalId }).select("billNumber billType totalPaise amountPaidPaise balanceDuePaise status finalisedAt"),
      PatientModel.findOne({ _id: payment.patientId, hospitalId }).select(BILL_PATIENT_FIELDS),
      HospitalModel.findById(hospitalId).select("name address phone email gstin registrationNumber"),
      this.settings(hospitalId),
    ]);
    return { payment, bill, patient, hospital, footer: settings.receiptFooter, amountInWords: amountInWords(payment.amountPaise) };
  }

  // =========================================================================
  // BL-05: outstanding
  // =========================================================================

  /**
   * The oldest thousand unpaid bills, and totals over ALL of them.
   *
   * The totals used to be summed from the thousand rows, so a hospital with
   * more outstanding bills than that was shown an outstanding figure — and
   * ageing buckets — that silently left the rest out. They are now one
   * aggregation over every payable bill, bucketed exactly as `agingBucket`
   * does.
   */
  async outstanding(hospitalId, now = new Date()) {
    requireHospital(hospitalId, "billingService.outstanding");
    const match = {
      hospitalId: new mongoose.Types.ObjectId(String(hospitalId)),
      status: { $in: PAYABLE_STATUSES },
      balanceDuePaise: { $gt: 0 },
    };
    const days = { $max: [0, { $floor: { $divide: [{ $subtract: [now, "$finalisedAt"] }, 86_400_000] } }] };

    const [bills, groups] = await Promise.all([
      BillModel.find(match)
        // A row needs the line count, not the lines: `lines._id` keeps the array's length.
        .select("billNumber billType patientId status totalPaise amountPaidPaise balanceDuePaise discount.status createdAt finalisedAt lines._id")
        .populate("patientId", BILL_PATIENT_FIELDS)
        .sort({ finalisedAt: 1 })
        .limit(OUTSTANDING_ROWS)
        .lean(),
      BillModel.aggregate([
        { $match: match },
        {
          $group: {
            _id: {
              $switch: {
                branches: [
                  { case: { $lte: [days, 30] }, then: "0_30" },
                  { case: { $lte: [days, 60] }, then: "31_60" },
                  { case: { $lte: [days, 90] }, then: "61_90" },
                ],
                default: "90_plus",
              },
            },
            amount: { $sum: "$balanceDuePaise" },
            count: { $sum: 1 },
          },
        },
      ]),
    ]);

    const buckets = { "0_30": 0, "31_60": 0, "61_90": 0, "90_plus": 0 };
    for (const g of groups) buckets[g._id] = g.amount;
    const rows = bills.map((bill) => {
      const age = ageDays(bill.finalisedAt, now);
      return { bill, ageDays: age, bucket: agingBucket(age) };
    });
    const billCount = groups.reduce((n, g) => n + g.count, 0);
    return {
      rows,
      totalPaise: groups.reduce((n, g) => n + g.amount, 0),
      buckets,
      billCount,
      truncated: billCount > rows.length,
    };
  }

  async dashboard(hospitalId) {
    requireHospital(hospitalId, "billingService.dashboard");
    const tz = await hospitalTimezone(hospitalId);
    const startOfToday = toInstant(todayIn(tz), "00:00", tz);
    const [drafts, outstandingAgg, collectedAgg] = await Promise.all([
      BillModel.countDocuments({ hospitalId, status: "draft" }),
      BillModel.aggregate([
        { $match: { hospitalId: new mongoose.Types.ObjectId(String(hospitalId)), status: { $in: PAYABLE_STATUSES } } },
        { $group: { _id: null, count: { $sum: 1 }, balance: { $sum: "$balanceDuePaise" } } },
      ]),
      PaymentModel.aggregate([
        { $match: { hospitalId: new mongoose.Types.ObjectId(String(hospitalId)), isVoid: false, receivedAt: { $gte: startOfToday } } },
        { $group: { _id: null, total: { $sum: "$amountPaise" } } },
      ]),
    ]);
    return {
      draftBills: drafts,
      outstandingBills: outstandingAgg[0]?.count ?? 0,
      outstandingPaise: outstandingAgg[0]?.balance ?? 0,
      collectedTodayPaise: collectedAgg[0]?.total ?? 0,
    };
  }
}

export const billingService = new BillingService();
