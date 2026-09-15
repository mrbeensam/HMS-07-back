import { DispensingModel } from "./pharmacy.model.js";
import {
  allergyFingerprint,
  remainingForLine,
  applyDispense,
  prescriptionStatusFrom,
  allergyConflicts,
} from "./dispenseRules.js";
import { PrescriptionModel } from "../prescription/prescription.model.js";
import { MedicineModel } from "../medicine/medicine.model.js";
import {
  InventoryItemModel,
  StockBatchModel,
  StockMovementModel,
} from "../inventory/inventory.model.js";
import { inventoryService, runAtomically } from "../inventory/inventory.service.js";
import {
  availability,
  usableBatches,
  planFefo,
  checkAllocations,
  expiryStatus,
  isExpired,
} from "../inventory/stockRules.js";
import { checkDrugAllergy, checkAllergyStatus } from "../safety/safetyEngine.js";
import { hospitalTimezone } from "../roster/roster.service.js";
import { nextFormattedId } from "../common/counter.model.js";
import { todayIn, addDays } from "../../utils/hospitalTime.js";
import { AppError } from "../../utils/AppError.js";
import { requireHospital, escapeRegex } from "../common/shared-crud/resourceRepositoryHelpers.js";
import { findPatientIds } from "../patient/patient.service.js";

const QUEUE_STATUSES = ["pending_dispensing", "partially_dispensed"];
const QUEUE_LIMIT = 300;
const STATUS_RANK = { out_of_stock: 2, low_stock: 1, in_stock: 0 };

const PATIENT_FIELDS =
  "patientId firstName lastName gender dateOfBirth approximateAgeYears approximateAgeMonths bloodGroup allergies allergiesRecorded status isMlc";

const fullName = (u) => (u?.firstName ? `${u.firstName} ${u.lastName || ""}`.trim() : "");

class PharmacyService {
  /**
   * PH-01: prescriptions waiting to be filled.
   *
   * Each row carries two things the pharmacist needs BEFORE opening it:
   * whether the stock is there (PH-02), and whether the patient's allergy list
   * has changed since the prescription was written. The second is the one that
   * matters most — a prescription written against "no known allergies" and an
   * allergy recorded the next morning is exactly the case the counter check
   * exists for.
   */
  async queue({ hospitalId, urgency, search }) {
    requireHospital(hospitalId, "pharmacyService.queue");
    const query = { hospitalId, isDeleted: false, status: { $in: QUEUE_STATUSES } };

    if (search) {
      const rx = new RegExp(escapeRegex(search.trim()), "i");
      const patientIds = await findPatientIds(hospitalId, search, 100);
      query.$or = [{ prescriptionNumber: rx }, { patientId: { $in: patientIds } }];
    }

    /**
     * Most urgent first, oldest first — read in that order and cut at 300.
     *
     * This used to take 300 waiting prescriptions in index order and sort
     * those. Prescriptions nobody collects stay waiting, so after a year there
     * are tens of thousands, and the 300 taken were the oldest routine ones:
     * this morning's STAT was not on the screen at all.
     */
    const prescriptions = [];
    for (const level of urgency ? [urgency] : ["stat", "urgent", "routine"]) {
      if (prescriptions.length >= QUEUE_LIMIT) break;
      prescriptions.push(
        ...(await PrescriptionModel.find({ ...query, urgency: level })
          .populate("patientId", PATIENT_FIELDS)
          .populate("doctorId", "firstName lastName designation")
          .sort({ createdAt: 1 })
          .limit(QUEUE_LIMIT - prescriptions.length)
          .lean()),
      );
    }

    const medicineIds = [...new Set(prescriptions.flatMap((p) => p.lines.map((l) => String(l.medicineId))))];
    // `$type` states what the medicine index's partial filter requires, so the
    // planner can use it instead of reading every stock item in the hospital.
    const items = await InventoryItemModel.find({ hospitalId, medicineId: { $in: medicineIds, $type: "objectId" }, isDeleted: false }).lean();
    const itemByMedicine = new Map(items.map((i) => [String(i.medicineId), i]));
    const { summary } = await inventoryService.stockSummary(hospitalId, { itemIds: items.map((i) => i._id) });

    return prescriptions.map((rx) => {
      let worst = "in_stock";
      const lineStock = [];
      for (const line of rx.lines) {
        const remaining = remainingForLine(line);
        if (remaining === 0) continue;
        const item = itemByMedicine.get(String(line.medicineId));
        const pharmacy = item ? summary.get(String(item._id))?.byLocation.pharmacy : null;
        const a = item
          ? availability({
              usable: pharmacy?.usable ?? 0,
              needed: remaining ?? 0,
              reorderLevel: item.reorderLevel,
              expiredQuantity: pharmacy?.expired ?? 0,
            })
          : { status: "out_of_stock", label: "Not stocked", note: "" };
        if (STATUS_RANK[a.status] > STATUS_RANK[worst]) worst = a.status;
        lineStock.push({ medicineName: line.medicineName, status: a.status });
      }

      const patient = rx.patientId;
      const current = allergyFingerprint(patient?.allergies || [], patient?.allergiesRecorded);
      const written = allergyFingerprint(rx.allergySnapshot || [], rx.allergiesWereRecorded);

      return {
        prescription: rx,
        stockStatus: worst,
        lineStock,
        allergiesChangedSinceWritten: current !== written,
      };
    });
  }

  /**
   * Everything the dispensing screen shows, computed from live data.
   *
   * PH-02 availability against pharmacy stock, PH-03 the allergy list as it is
   * NOW with a fingerprint the dispense must echo, PH-04 every batch with its
   * expiry and whether it may be selected, and the suggested first-expiry-first
   * allocation.
   */
  async context(hospitalId, prescriptionId, session = null) {
    requireHospital(hospitalId, "pharmacyService.context");

    const rx = await PrescriptionModel.findOne({ _id: prescriptionId, hospitalId, isDeleted: false })
      .populate("patientId", PATIENT_FIELDS)
      .populate("doctorId", "firstName lastName designation registrationNumber")
      .session(session);
    if (!rx) throw new AppError("Prescription not found", 404);

    const patient = rx.patientId;
    const today = todayIn(await hospitalTimezone(hospitalId));

    const medicineIds = rx.lines.map((l) => l.medicineId);
    const [medicines, items] = await Promise.all([
      MedicineModel.find({ _id: { $in: medicineIds }, hospitalId }).lean(),
      InventoryItemModel.find({ hospitalId, medicineId: { $in: medicineIds, $type: "objectId" }, isDeleted: false }),
    ]);
    const medicineById = new Map(medicines.map((m) => [String(m._id), m]));
    const itemByMedicine = new Map(items.map((i) => [String(i.medicineId), i]));
    const batches = await inventoryService.pharmacyBatches(
      hospitalId,
      items.map((i) => i._id),
      session,
    );

    const allergies = patient?.allergies || [];
    const lines = rx.lines.map((line) => {
      const item = itemByMedicine.get(String(line.medicineId)) || null;
      const itemBatches = item ? batches.filter((b) => String(b.itemId) === String(item._id)) : [];
      const usable = usableBatches(itemBatches, today);
      const usableQty = usable.reduce((n, b) => n + b.quantityOnHand, 0);
      const expiredQty = itemBatches
        .filter((b) => isExpired(b.expiryDate, today))
        .reduce((n, b) => n + b.quantityOnHand, 0);
      const remaining = remainingForLine(line);

      const stock = item
        ? availability({ usable: usableQty, needed: remaining ?? 0, reorderLevel: item.reorderLevel, expiredQuantity: expiredQty })
        : { status: "out_of_stock", label: "Not stocked", note: "This medicine has no stock item yet." };

      /**
       * A batch that expires before the course ends.
       *
       * Not refused — the patient may finish the course before the date — but
       * shown, because a 30-day course handed over from a batch expiring in a
       * week has the patient taking expired tablets for the last three weeks.
       */
      const courseEnds = line.durationDays ? addDays(today, line.durationDays) : null;

      const medicine = medicineById.get(String(line.medicineId));
      return {
        line,
        item,
        remaining,
        stock,
        usableQuantity: usableQty,
        suggested: item && remaining ? planFefo(itemBatches, remaining, today) : { allocations: [], shortBy: remaining ?? 0 },
        batches: itemBatches.map((b) => {
          const exp = expiryStatus(b.expiryDate, today);
          return {
            batch: b,
            expiry: exp,
            selectable: exp.status !== "expired" && b.quantityOnHand > 0,
            expiresBeforeCourseEnds: Boolean(courseEnds && exp.status !== "expired" && b.expiryDate < courseEnds),
          };
        }),
        currentAlerts: medicine ? checkDrugAllergy(medicine, allergies) : [],
      };
    });

    const conflicts = allergyConflicts(
      lines.map((l) => ({ ...l.line.toObject(), currentAlerts: l.currentAlerts })),
    );

    const fingerprint = allergyFingerprint(allergies, patient?.allergiesRecorded);
    return {
      prescription: rx,
      patient,
      today,
      lines,
      conflicts,
      allergyFingerprint: fingerprint,
      allergiesChangedSinceWritten:
        fingerprint !== allergyFingerprint(rx.allergySnapshot || [], rx.allergiesWereRecorded),
      allergyStatusAlert: checkAllergyStatus({ allergiesRecorded: patient?.allergiesRecorded }),
      dispensable: QUEUE_STATUSES.includes(rx.status),
    };
  }

  /**
   * PH-03 to PH-06: hand the medicine over.
   *
   * Refused, each with its own code and sentence:
   *  - without an allergy acknowledgement;
   *  - when the allergy list changed after the screen was loaded;
   *  - for a line whose serious allergy alert the prescriber never saw;
   *  - from an expired batch, another item's batch, or more than a batch holds;
   *  - for more than the prescribed course.
   *
   * Then, as one unit: stock deducted by conditional update, the prescription
   * advanced, the dispensing record written with its batches and the
   * acknowledgement, and the ledger entries last.
   */
  async dispense(actor, prescriptionId, data) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "pharmacyService.dispense");

    if (data.allergiesAcknowledged !== true) {
      throw new AppError("Confirm you have checked the patient's allergies before dispensing.", 400, {
        code: "ALLERGY_NOT_ACKNOWLEDGED",
      });
    }

    const ctx = await this.context(hospitalId, prescriptionId);
    const rx = ctx.prescription;

    if (!ctx.dispensable) {
      throw new AppError(
        rx.status === "cancelled"
          ? "This prescription was cancelled by the prescriber."
          : "This prescription has already been fully dispensed.",
        409,
        { code: "NOT_DISPENSABLE", details: { status: rx.status } },
      );
    }

    if (data.allergyFingerprint !== ctx.allergyFingerprint) {
      throw new AppError(
        "The patient's allergy list changed after you opened this prescription. Review the allergies again before dispensing.",
        409,
        {
          code: "ALLERGIES_CHANGED",
          details: {
            allergies: (ctx.patient?.allergies || []).map((a) => ({ substance: a.substance, severity: a.severity })),
            allergyFingerprint: ctx.allergyFingerprint,
          },
        },
      );
    }

    const lineIds = data.lines.map((l) => String(l.lineId));
    if (new Set(lineIds).size !== lineIds.length) {
      throw new AppError("Each medicine can appear once in a dispense.", 400, { code: "DUPLICATE_LINE" });
    }

    const plan = [];
    for (const requested of data.lines) {
      const entry = ctx.lines.find((l) => String(l.line._id) === String(requested.lineId));
      if (!entry) throw new AppError("That medicine is not on this prescription.", 404, { code: "LINE_NOT_FOUND" });
      const { line, item } = entry;

      const blocked = ctx.conflicts.blocked.filter((c) => c.lineId === String(line._id));
      if (blocked.length) {
        const doctor = fullName(rx.doctorId) || "The prescriber";
        throw new AppError(
          `${line.medicineName}: ${blocked.map((b) => b.substance).join(", ")} allergy was not considered when this was prescribed. ${doctor} must review it before it is dispensed.`,
          409,
          { code: "ALLERGY_CONFLICT", details: { blocked } },
        );
      }

      if (!item) {
        throw new AppError(`${line.medicineName} has no stock item. It cannot be dispensed until the store adds it.`, 409, {
          code: "NOT_STOCKED",
        });
      }

      const quantity = requested.allocations.reduce((n, a) => n + a.quantity, 0);
      const progress = applyDispense(line, quantity);
      if (progress.error) throw new AppError(progress.error.message, 409, { code: progress.error.code });

      const errors = checkAllocations({
        batches: entry.batches.map((b) => b.batch),
        allocations: requested.allocations,
        today: ctx.today,
        itemId: item._id,
        location: "pharmacy",
      });
      if (errors.length) {
        throw new AppError(`${line.medicineName}: ${errors.map((e) => e.message).join(" ")}`, 409, {
          code: errors[0].code,
          details: { errors },
        });
      }

      plan.push({ entry, requested, quantity, progress });
    }

    const dispenseNumber = await nextFormattedId(hospitalId, "dispense", "DSP");
    const now = new Date();

    const result = await runAtomically(async (session, onRollback) => {
      // 1. Stock, by conditional update.
      const deductions = [];
      for (const p of plan) {
        for (const a of p.requested.allocations) {
          const batch = p.entry.batches.find((b) => String(b.batch._id) === String(a.batchId)).batch;
          const updated = await inventoryService.deduct({
            hospitalId,
            batchId: batch._id,
            quantity: a.quantity,
            today: ctx.today,
            session,
          });
          onRollback(() =>
            StockBatchModel.updateOne({ _id: batch._id }, { $inc: { quantityOnHand: a.quantity } }),
          );
          deductions.push({ p, batch, quantity: a.quantity, balanceAfter: updated.quantityOnHand });
        }
      }

      // 2. The prescription, conditional on nobody having dispensed from it
      //    since the context was read.
      const lines = rx.toObject().lines.map((l) => {
        const p = plan.find((x) => String(x.entry.line._id) === String(l._id));
        return p ? { ...l, dispensedQuantity: p.progress.dispensedQuantity, status: p.progress.status } : l;
      });
      const status = prescriptionStatusFrom(lines);
      const updatedRx = await PrescriptionModel.findOneAndUpdate(
        { _id: rx._id, hospitalId, updatedAt: rx.updatedAt },
        { $set: { lines, status, ...(status === "dispensed" ? { dispensedAt: now } : {}) } },
        { new: true, ...(session ? { session } : {}) },
      );
      if (!updatedRx) {
        throw new AppError("Someone dispensed from this prescription a moment ago. Reload it.", 409, {
          code: "DISPENSE_CONFLICT",
        });
      }
      onRollback(() =>
        PrescriptionModel.updateOne({ _id: rx._id }, { $set: { lines: rx.toObject().lines, status: rx.status, dispensedAt: rx.dispensedAt } }),
      );

      // 3. The dispensing record.
      const dispensedLines = plan.map((p) => {
        const unitPrice = p.entry.item.unitPrice;
        return {
          prescriptionLineId: p.entry.line._id,
          medicineId: p.entry.line.medicineId,
          itemId: p.entry.item._id,
          medicineName: p.entry.line.medicineName,
          strength: p.entry.line.strength,
          quantity: p.quantity,
          batches: p.requested.allocations.map((a) => {
            const b = p.entry.batches.find((x) => String(x.batch._id) === String(a.batchId)).batch;
            return { batchId: b._id, batchNumber: b.batchNumber, expiryDate: b.expiryDate, quantity: a.quantity };
          }),
          unitPrice,
          amount: unitPrice === null || unitPrice === undefined ? 0 : Math.round(unitPrice * p.quantity * 100) / 100,
          unpriced: unitPrice === null || unitPrice === undefined,
        };
      });

      const [dispensing] = await DispensingModel.create(
        [
          {
            hospitalId,
            dispenseNumber,
            prescriptionId: rx._id,
            prescriptionNumber: rx.prescriptionNumber,
            patientId: ctx.patient._id,
            lines: dispensedLines,
            totalAmount: Math.round(dispensedLines.reduce((n, l) => n + l.amount, 0) * 100) / 100,
            allergyAcknowledgement: {
              acknowledgedAt: now,
              fingerprint: ctx.allergyFingerprint,
              allergiesRecorded: Boolean(ctx.patient.allergiesRecorded),
              allergies: (ctx.patient.allergies || []).map((a) => ({ substance: a.substance, severity: a.severity })),
              overridesShown: ctx.conflicts.acknowledged.map((c) => ({
                medicineName: c.medicineName,
                substance: c.substance,
                overrideReason: c.overrideReason,
                overriddenByName: c.overriddenByName,
              })),
              note: data.note?.trim() || "",
            },
            dispensedBy: actor.id,
            dispensedByName: actor.name,
            dispensedAt: now,
          },
        ],
        session ? { session } : {},
      );

      // 4. The ledger, last.
      await StockMovementModel.insertMany(
        deductions.map((d) => ({
          hospitalId,
          reference: dispenseNumber,
          type: "dispense",
          itemId: d.p.entry.item._id,
          itemCode: d.p.entry.item.code,
          itemName: d.p.entry.item.name,
          batchId: d.batch._id,
          batchNumber: d.batch.batchNumber,
          expiryDate: d.batch.expiryDate,
          location: "pharmacy",
          quantityChange: -d.quantity,
          balanceAfter: d.balanceAfter,
          prescriptionId: rx._id,
          prescriptionNumber: rx.prescriptionNumber,
          patientId: ctx.patient._id,
          dispensingId: dispensing._id,
          performedBy: actor.id,
          performedByName: actor.name,
          at: now,
        })),
        session ? { session } : {},
      );

      return { dispensing, prescription: updatedRx };
    });

    return result;
  }

  async dispensingsFor(hospitalId, prescriptionId) {
    requireHospital(hospitalId, "pharmacyService.dispensingsFor");
    // An empty list reads as "nothing dispensed yet" — the wrong answer for a
    // prescription this hospital does not have.
    if (!(await PrescriptionModel.exists({ _id: prescriptionId, hospitalId, isDeleted: false }))) {
      throw new AppError("Prescription not found", 404);
    }
    return await DispensingModel.find({ hospitalId, prescriptionId }).sort({ dispensedAt: -1 });
  }

  async pendingCount(hospitalId) {
    requireHospital(hospitalId, "pharmacyService.pendingCount");
    return await PrescriptionModel.countDocuments({ hospitalId, isDeleted: false, status: { $in: QUEUE_STATUSES } });
  }
}

export const pharmacyService = new PharmacyService();
