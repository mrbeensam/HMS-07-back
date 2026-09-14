import { parseRange, dayKeys, median, percentile, pct } from "./reportRange.js";
import { PERMISSIONS, userHasPermission } from "../../config/roles.js";
import { hospitalTimezone } from "../roster/roster.service.js";
import { toCalendarDate } from "../../utils/hospitalTime.js";
import { AppError } from "../../utils/AppError.js";
import { requireHospital } from "../common/shared-crud/resourceRepositoryHelpers.js";
import { PatientModel } from "../patient/patient.model.js";
import { AppointmentModel } from "../appointment/appointment.model.js";
import { ConsultationModel } from "../consultation/consultation.model.js";
import { AdmissionModel } from "../admission/admission.model.js";
import { WardModel, BedModel } from "../ward/ward.model.js";
import { DepartmentModel } from "../department/department.model.js";
import { LabOrderModel } from "../laboratory/laboratory.model.js";
import { PrescriptionModel } from "../prescription/prescription.model.js";
import { DispensingModel } from "../pharmacy/pharmacy.model.js";
import { UserModel } from "../user/user.model.js";
import { BillModel, PaymentModel } from "../billing/billing.model.js";
import { StockMovementModel } from "../inventory/inventory.model.js";
import { inventoryService } from "../inventory/inventory.service.js";
import { EmergencyVisitModel } from "../emergency/emergency.model.js";
import { ESI_LABELS, ESI_TARGET_MINUTES } from "../emergency/esi.js";

/**
 * AD-03: reports on hospital activity, filterable by date and department.
 *
 * ---------------------------------------------------------------------------
 * Counts, never people
 * ---------------------------------------------------------------------------
 * The administrator "cannot read patient clinical records". A report that
 * listed "admissions: Anita Case, pneumonia" would be the record by another
 * door. So every report here is aggregate — counts, rates, times, amounts —
 * and no row identifies a patient.
 *
 * ---------------------------------------------------------------------------
 * Who runs which
 * ---------------------------------------------------------------------------
 * Screen 5.5: "ADM — scoped reports for BIL, INV". Administration runs all of
 * them; billing staff run the billing report; store staff run the inventory
 * report.
 *
 * ---------------------------------------------------------------------------
 * What "department" means in each
 * ---------------------------------------------------------------------------
 * Every report takes a department, and each says in its `departmentBasis` what
 * the filter means for it — a patient registration has no department of its
 * own, so the filter there is "registered, and seen in this department". A
 * filter whose meaning is unstated is one whose numbers get misread.
 */

const minutesBetween = (a, b) => (a && b ? (new Date(b) - new Date(a)) / 60000 : null);
const round1 = (n) => (n === null || n === undefined ? null : Math.round(n * 10) / 10);
const rupees = (paise) => Math.round(paise) / 100;

export const REPORTS = Object.freeze({
  registrations: { title: "Patient registrations", access: "admin", departmentBasis: "Patients registered in the range and seen in this department in the range." },
  opd: { title: "OPD activity", access: "admin", departmentBasis: "Appointments and consultations in this department." },
  admissions: { title: "Admissions and discharges", access: "admin", departmentBasis: "Admissions to this department." },
  bed_occupancy: { title: "Bed occupancy", access: "admin", departmentBasis: "Wards belonging to this department." },
  laboratory: { title: "Laboratory activity", access: "admin", departmentBasis: "Tests ordered from this department." },
  pharmacy: { title: "Pharmacy activity", access: "admin", departmentBasis: "Prescriptions written by doctors in this department." },
  billing: { title: "Billing and collections", access: "billing", departmentBasis: "Bills for admissions to, or consultations in, this department." },
  inventory: { title: "Inventory movement", access: "inventory", departmentBasis: "Stock issued to this department." },
  emergency: { title: "Emergency department", access: "admin", departmentBasis: "Attendances treated by doctors in this department." },
});

export function canRun(user, key) {
  const report = REPORTS[key];
  if (!report || !userHasPermission(user, PERMISSIONS.REPORTS_VIEW)) return false;
  if (userHasPermission(user, PERMISSIONS.HOSPITAL_CONFIG)) return true;
  if (report.access === "billing") return userHasPermission(user, PERMISSIONS.BILLING_VIEW);
  if (report.access === "inventory") return userHasPermission(user, PERMISSIONS.INVENTORY_VIEW);
  return false;
}

class ReportsService {
  available(user) {
    return Object.entries(REPORTS)
      .filter(([key]) => canRun(user, key))
      .map(([key, r]) => ({ key, title: r.title, departmentBasis: r.departmentBasis }));
  }

  async run(user, key, { from, to, departmentId }) {
    const hospitalId = user.hospitalId;
    requireHospital(hospitalId, "reportsService.run");
    if (!REPORTS[key]) throw new AppError("No such report", 404);
    if (!canRun(user, key)) {
      throw new AppError("Your role does not run this report.", 403, { code: "REPORT_NOT_ALLOWED" });
    }

    const timeZone = await hospitalTimezone(hospitalId);
    const range = parseRange({ from, to, timeZone });
    const department = departmentId
      ? await DepartmentModel.findOne({ _id: departmentId, hospitalId }).select("name code")
      : null;
    if (departmentId && !department) throw new AppError("Department not found", 404);

    const ctx = { hospitalId, timeZone, range, departmentId: department?._id ?? null };
    const result = await this.#dispatch(key, ctx);

    return {
      key,
      title: REPORTS[key].title,
      range: { from: range.fromDate, to: range.toDate, days: range.days, timeZone },
      department: department ? { id: String(department._id), name: department.name } : null,
      departmentBasis: REPORTS[key].departmentBasis,
      ...result,
    };
  }

  #dispatch(key, ctx) {
    switch (key) {
      case "registrations": return this.#registrations(ctx);
      case "opd": return this.#opd(ctx);
      case "admissions": return this.#admissions(ctx);
      case "bed_occupancy": return this.#bedOccupancy(ctx);
      case "laboratory": return this.#laboratory(ctx);
      case "pharmacy": return this.#pharmacy(ctx);
      case "billing": return this.#billing(ctx);
      case "inventory": return this.#inventory(ctx);
      default: return this.#emergency(ctx);
    }
  }

  #inRange(range) {
    return { $gte: range.fromInstant, $lt: range.toInstantExclusive };
  }

  #daySeries(range, items, dateOf, keys = ["count"]) {
    const series = new Map(dayKeys(range.fromDate, range.toDate).map((d) => [d, Object.fromEntries(keys.map((k) => [k, 0]))]));
    for (const item of items) {
      const entry = dateOf(item);
      if (!entry) continue;
      const row = series.get(entry.date);
      if (row) row[entry.key ?? "count"] += entry.amount ?? 1;
    }
    return [...series.entries()].map(([date, v]) => ({ date, ...v }));
  }

  async #departmentNames(hospitalId) {
    return new Map((await DepartmentModel.find({ hospitalId }).select("name")).map((d) => [String(d._id), d.name]));
  }

  // ---- Registrations --------------------------------------------------------
  async #registrations({ hospitalId, timeZone, range, departmentId }) {
    let patients = await PatientModel.find({ hospitalId, isDeleted: false, createdAt: this.#inRange(range) })
      .select("createdAt gender firstName")
      .lean();

    if (departmentId) {
      const seen = await AppointmentModel.distinct("patientId", {
        hospitalId,
        departmentId,
        scheduledAt: this.#inRange(range),
      });
      const seenSet = new Set(seen.map(String));
      patients = patients.filter((p) => seenSet.has(String(p._id)));
    }

    const byGender = { male: 0, female: 0, other: 0 };
    let unidentified = 0;
    for (const p of patients) {
      byGender[p.gender] = (byGender[p.gender] ?? 0) + 1;
      if (p.firstName === "Unidentified") unidentified += 1;
    }

    const series = this.#daySeries(range, patients, (p) => ({ date: toCalendarDate(p.createdAt, timeZone) }));
    return {
      summary: [
        { label: "Registered", value: patients.length },
        { label: "Female", value: byGender.female },
        { label: "Male", value: byGender.male },
        { label: "Other", value: byGender.other },
        { label: "Unidentified (emergency)", value: unidentified },
      ],
      series,
      table: { columns: [{ key: "date", label: "Date" }, { key: "count", label: "Registrations" }], rows: series },
    };
  }

  // ---- OPD ------------------------------------------------------------------
  async #opd({ hospitalId, timeZone, range, departmentId }) {
    const aq = { hospitalId, scheduledAt: this.#inRange(range) };
    if (departmentId) aq.departmentId = departmentId;
    const appointments = await AppointmentModel.find(aq)
      .select("status departmentId scheduledAt arrivedAt consultationStartedAt")
      .lean();

    const cq = { hospitalId, isDeleted: false, signedAt: this.#inRange(range), type: { $in: ["opd", "follow_up", "teleconsult"] } };
    if (departmentId) cq.departmentId = departmentId;
    const consultations = await ConsultationModel.find(cq).select("departmentId").lean();

    const names = await this.#departmentNames(hospitalId);
    const byDept = new Map();
    const bump = (deptId, field) => {
      const k = String(deptId ?? "none");
      if (!byDept.has(k)) byDept.set(k, { department: names.get(k) ?? "No department", booked: 0, completed: 0, no_show: 0, cancelled: 0, consultations: 0 });
      byDept.get(k)[field] += 1;
    };
    for (const a of appointments) {
      bump(a.departmentId, "booked");
      if (["completed", "no_show", "cancelled"].includes(a.status)) bump(a.departmentId, a.status);
    }
    for (const c of consultations) bump(c.departmentId, "consultations");

    const waits = appointments.map((a) => minutesBetween(a.arrivedAt, a.consultationStartedAt)).filter((m) => m !== null && m >= 0);
    const noShows = appointments.filter((a) => a.status === "no_show").length;
    const series = this.#daySeries(range, appointments, (a) => ({ date: toCalendarDate(a.scheduledAt, timeZone) }));

    return {
      summary: [
        { label: "Appointments", value: appointments.length },
        { label: "Consultations signed", value: consultations.length },
        { label: "No-show rate", value: pct(noShows, appointments.length), unit: "%" },
        { label: "Median wait, arrival to doctor", value: round1(median(waits)), unit: "min" },
      ],
      series,
      table: {
        columns: [
          { key: "department", label: "Department" },
          { key: "booked", label: "Booked" },
          { key: "completed", label: "Completed" },
          { key: "no_show", label: "No-show" },
          { key: "cancelled", label: "Cancelled" },
          { key: "consultations", label: "Consultations signed" },
        ],
        rows: [...byDept.values()],
      },
    };
  }

  // ---- Admissions and discharges -------------------------------------------
  async #admissions({ hospitalId, timeZone, range, departmentId }) {
    const base = { hospitalId, isDeleted: false };
    if (departmentId) base.departmentId = departmentId;
    const [admitted, discharged] = await Promise.all([
      AdmissionModel.find({ ...base, admittedAt: this.#inRange(range) }).select("admittedAt admissionType departmentId").lean(),
      AdmissionModel.find({ ...base, dischargedAt: this.#inRange(range) }).select("admittedAt dischargedAt dischargeType status departmentId").lean(),
    ]);

    const los = discharged.map((a) => (new Date(a.dischargedAt) - new Date(a.admittedAt)) / 86400000);
    const deaths = discharged.filter((a) => a.status === "deceased" || a.dischargeType === "deceased").length;
    const byType = {};
    for (const a of discharged) byType[a.dischargeType || "routine"] = (byType[a.dischargeType || "routine"] ?? 0) + 1;

    const series = this.#daySeries(
      range,
      [...admitted.map((a) => ({ at: a.admittedAt, key: "admissions" })), ...discharged.map((a) => ({ at: a.dischargedAt, key: "discharges" }))],
      (x) => ({ date: toCalendarDate(x.at, timeZone), key: x.key }),
      ["admissions", "discharges"],
    );

    return {
      summary: [
        { label: "Admissions", value: admitted.length },
        { label: "Emergency admissions", value: admitted.filter((a) => a.admissionType === "emergency").length },
        { label: "Discharges", value: discharged.length },
        { label: "Median length of stay", value: round1(median(los)), unit: "days" },
        { label: "Deaths", value: deaths },
      ],
      series,
      table: {
        columns: [{ key: "type", label: "Discharge type" }, { key: "count", label: "Discharges" }],
        rows: Object.entries(byType).map(([type, count]) => ({ type, count })),
      },
    };
  }

  // ---- Bed occupancy --------------------------------------------------------
  /**
   * Occupied bed-hours over available bed-hours, per ward.
   *
   * Computed from bed movements, so a patient moved from a ward to ICU mid-range
   * counts against each ward only for the time they were in it.
   */
  async #bedOccupancy({ hospitalId, range, departmentId }) {
    const wq = { hospitalId, isDeleted: false };
    if (departmentId) wq.departmentId = departmentId;
    const wards = await WardModel.find(wq).select("name").lean();
    const wardIds = wards.map((w) => w._id);

    const [beds, admissions] = await Promise.all([
      BedModel.find({ hospitalId, wardId: { $in: wardIds }, isDeleted: false, isActive: true }).select("wardId status").lean(),
      AdmissionModel.find({
        hospitalId,
        isDeleted: false,
        admittedAt: { $lt: range.toInstantExclusive },
        $or: [{ dischargedAt: null }, { dischargedAt: { $gte: range.fromInstant } }],
        "bedMovements.wardId": { $in: wardIds },
      })
        .select("bedMovements")
        .lean(),
    ]);

    const rangeStart = range.fromInstant.getTime();
    const rangeEnd = Math.min(range.toInstantExclusive.getTime(), Date.now());
    const hours = Math.max(0, (rangeEnd - rangeStart) / 3600000);

    const occupiedHours = new Map();
    for (const a of admissions) {
      for (const m of a.bedMovements) {
        const k = String(m.wardId);
        const start = Math.max(new Date(m.from).getTime(), rangeStart);
        const end = Math.min(m.to ? new Date(m.to).getTime() : Date.now(), rangeEnd);
        if (end > start) occupiedHours.set(k, (occupiedHours.get(k) ?? 0) + (end - start) / 3600000);
      }
    }

    let totalBeds = 0;
    let totalOccupied = 0;
    const rows = wards.map((w) => {
      const wardBeds = beds.filter((b) => String(b.wardId) === String(w._id));
      const occ = occupiedHours.get(String(w._id)) ?? 0;
      totalBeds += wardBeds.length;
      totalOccupied += occ;
      return {
        ward: w.name,
        beds: wardBeds.length,
        occupiedNow: wardBeds.filter((b) => b.status === "occupied").length,
        occupiedBedDays: round1(occ / 24),
        occupancyPercent: pct(occ, wardBeds.length * hours),
      };
    });

    return {
      summary: [
        { label: "Beds", value: totalBeds },
        { label: "Occupied now", value: rows.reduce((n, r) => n + r.occupiedNow, 0) },
        { label: "Occupied bed-days", value: round1(totalOccupied / 24) },
        { label: "Occupancy", value: pct(totalOccupied, totalBeds * hours), unit: "%" },
      ],
      table: {
        columns: [
          { key: "ward", label: "Ward" },
          { key: "beds", label: "Beds" },
          { key: "occupiedNow", label: "Occupied now" },
          { key: "occupiedBedDays", label: "Occupied bed-days" },
          { key: "occupancyPercent", label: "Occupancy %" },
        ],
        rows,
      },
    };
  }

  // ---- Laboratory -----------------------------------------------------------
  async #laboratory({ hospitalId, timeZone, range, departmentId }) {
    const q = { hospitalId, isDeleted: false, requestedAt: this.#inRange(range) };
    if (departmentId) q.departmentId = departmentId;
    const orders = await LabOrderModel.find(q)
      .select("testName status requestedAt reportedAt targetMinutes urgency critical.raisedAt critical.acknowledgedAt hasCritical sampleRejections")
      .lean();

    const reported = orders.filter((o) => o.status === "reported");
    const tat = reported.map((o) => minutesBetween(o.requestedAt, o.reportedAt));
    const overdue = reported.filter((o) => o.targetMinutes && minutesBetween(o.requestedAt, o.reportedAt) > o.targetMinutes).length;
    const criticals = orders.filter((o) => o.critical?.raisedAt);
    const ack = criticals.map((o) => minutesBetween(o.critical.raisedAt, o.critical.acknowledgedAt)).filter((m) => m !== null);

    const byTest = new Map();
    for (const o of orders) {
      if (!byTest.has(o.testName)) byTest.set(o.testName, { test: o.testName, ordered: 0, reported: 0, tat: [], overTarget: 0 });
      const row = byTest.get(o.testName);
      row.ordered += 1;
      if (o.status === "reported") {
        row.reported += 1;
        const m = minutesBetween(o.requestedAt, o.reportedAt);
        row.tat.push(m);
        if (o.targetMinutes && m > o.targetMinutes) row.overTarget += 1;
      }
    }

    return {
      summary: [
        { label: "Tests ordered", value: orders.length },
        { label: "Reported", value: reported.length },
        { label: "Cancelled", value: orders.filter((o) => o.status === "cancelled").length },
        { label: "Median turnaround", value: round1(median(tat)), unit: "min" },
        { label: "90th percentile turnaround", value: round1(percentile(tat, 90)), unit: "min" },
        { label: "Reported past target", value: pct(overdue, reported.length), unit: "%" },
        { label: "Critical results", value: criticals.length },
        { label: "Median time to acknowledge a critical result", value: round1(median(ack)), unit: "min" },
        { label: "Samples rejected", value: orders.reduce((n, o) => n + (o.sampleRejections?.length ?? 0), 0) },
      ],
      series: this.#daySeries(range, orders, (o) => ({ date: toCalendarDate(o.requestedAt, timeZone) })),
      table: {
        columns: [
          { key: "test", label: "Test" },
          { key: "ordered", label: "Ordered" },
          { key: "reported", label: "Reported" },
          { key: "medianTat", label: "Median turnaround (min)" },
          { key: "overTargetPercent", label: "Past target %" },
        ],
        rows: [...byTest.values()].map((r) => ({
          test: r.test,
          ordered: r.ordered,
          reported: r.reported,
          medianTat: round1(median(r.tat)),
          overTargetPercent: pct(r.overTarget, r.reported),
        })),
      },
    };
  }

  // ---- Pharmacy -------------------------------------------------------------
  async #pharmacy({ hospitalId, timeZone, range, departmentId }) {
    let doctorIds = null;
    if (departmentId) doctorIds = (await UserModel.find({ hospitalId, departmentId }).select("_id")).map((u) => u._id);

    const pq = { hospitalId, isDeleted: false, createdAt: this.#inRange(range) };
    if (doctorIds) pq.doctorId = { $in: doctorIds };
    const prescriptions = await PrescriptionModel.find(pq).select("status createdAt").lean();

    const dq = { hospitalId, dispensedAt: this.#inRange(range) };
    if (doctorIds) {
      const rxIds = (await PrescriptionModel.find({ hospitalId, doctorId: { $in: doctorIds } }).select("_id")).map((p) => p._id);
      dq.prescriptionId = { $in: rxIds };
    }
    const dispensings = await DispensingModel.find(dq).select("lines totalAmount dispensedAt").lean();

    const byMedicine = new Map();
    for (const d of dispensings) {
      for (const l of d.lines) {
        if (!byMedicine.has(l.medicineName)) byMedicine.set(l.medicineName, { medicine: l.medicineName, quantity: 0, value: 0, unpricedLines: 0 });
        const row = byMedicine.get(l.medicineName);
        row.quantity += l.quantity;
        row.value += l.amount;
        if (l.unpriced) row.unpricedLines += 1;
      }
    }

    return {
      summary: [
        { label: "Prescriptions written", value: prescriptions.length },
        { label: "Fully dispensed", value: pct(prescriptions.filter((p) => p.status === "dispensed").length, prescriptions.length), unit: "%" },
        { label: "Dispensings", value: dispensings.length },
        { label: "Value dispensed", value: Math.round(dispensings.reduce((n, d) => n + d.totalAmount, 0) * 100) / 100, unit: "₹" },
      ],
      series: this.#daySeries(range, dispensings, (d) => ({ date: toCalendarDate(d.dispensedAt, timeZone) })),
      table: {
        columns: [
          { key: "medicine", label: "Medicine" },
          { key: "quantity", label: "Units dispensed" },
          { key: "value", label: "Value (₹)" },
          { key: "unpricedLines", label: "Unpriced lines" },
        ],
        rows: [...byMedicine.values()].sort((a, b) => b.quantity - a.quantity).map((r) => ({ ...r, value: Math.round(r.value * 100) / 100 })),
      },
    };
  }

  // ---- Billing --------------------------------------------------------------
  async #billing({ hospitalId, timeZone, range, departmentId }) {
    let bills = await BillModel.find({ hospitalId, isVoid: false, status: { $ne: "cancelled" }, finalisedAt: this.#inRange(range) })
      .select("billType admissionId lines subtotalPaise discountPaise taxPaise totalPaise balanceDuePaise finalisedAt")
      .lean();

    const billDepartment = new Map();
    if (departmentId) {
      const admissionIds = bills.filter((b) => b.admissionId).map((b) => b.admissionId);
      const consultationIds = bills.flatMap((b) => b.lines.filter((l) => l.sourceType === "consultation").map((l) => l.sourceId));
      const [admissions, consultations] = await Promise.all([
        AdmissionModel.find({ _id: { $in: admissionIds } }).select("departmentId").lean(),
        ConsultationModel.find({ _id: { $in: consultationIds } }).select("departmentId").lean(),
      ]);
      const admDept = new Map(admissions.map((a) => [String(a._id), String(a.departmentId)]));
      const conDept = new Map(consultations.map((c) => [String(c._id), String(c.departmentId)]));
      for (const b of bills) {
        const dept = b.admissionId
          ? admDept.get(String(b.admissionId))
          : b.lines.map((l) => conDept.get(String(l.sourceId))).find(Boolean);
        billDepartment.set(String(b._id), dept);
      }
      bills = bills.filter((b) => billDepartment.get(String(b._id)) === String(departmentId));
    }
    const billIds = new Set(bills.map((b) => String(b._id)));

    const payments = await PaymentModel.find({ hospitalId, isVoid: false, receivedAt: this.#inRange(range) })
      .select("billId amountPaise method receivedAt")
      .lean();
    const scopedPayments = departmentId
      ? payments.filter((p) => billIds.has(String(p.billId)))
      : payments;

    const byCategory = {};
    for (const b of bills) for (const l of b.lines) byCategory[l.category] = (byCategory[l.category] ?? 0) + l.amountPaise;
    const byMethod = {};
    for (const p of scopedPayments) byMethod[p.method] = (byMethod[p.method] ?? 0) + p.amountPaise;

    const sum = (list, f) => list.reduce((n, x) => n + (x[f] ?? 0), 0);

    return {
      summary: [
        { label: "Bills finalised", value: bills.length },
        { label: "Billed", value: rupees(sum(bills, "totalPaise")), unit: "₹" },
        { label: "Discounts", value: rupees(sum(bills, "discountPaise")), unit: "₹" },
        { label: "Tax", value: rupees(sum(bills, "taxPaise")), unit: "₹" },
        { label: "Collected", value: rupees(sum(scopedPayments, "amountPaise")), unit: "₹" },
        { label: "Still outstanding on these bills", value: rupees(sum(bills, "balanceDuePaise")), unit: "₹" },
      ],
      series: this.#daySeries(range, scopedPayments, (p) => ({ date: toCalendarDate(p.receivedAt, timeZone), amount: p.amountPaise / 100 }), ["count"]).map((r) => ({ date: r.date, collected: Math.round(r.count * 100) / 100 })),
      table: {
        columns: [{ key: "group", label: "Charge category or payment method" }, { key: "amount", label: "Amount (₹)" }],
        rows: [
          ...Object.entries(byCategory).map(([k, v]) => ({ group: `Charges — ${k}`, amount: rupees(v) })),
          ...Object.entries(byMethod).map(([k, v]) => ({ group: `Collected — ${k}`, amount: rupees(v) })),
        ],
      },
    };
  }

  // ---- Inventory ------------------------------------------------------------
  async #inventory({ hospitalId, timeZone, range, departmentId }) {
    const q = { hospitalId, at: this.#inRange(range) };
    if (departmentId) {
      q.departmentId = departmentId;
      q.type = "issue";
    }
    const movements = await StockMovementModel.find(q)
      .select("type quantityChange unitCost departmentName itemName at")
      .lean();
    const alerts = await inventoryService.pendingCounts(hospitalId);

    const value = (m) => Math.abs(m.quantityChange) * (m.unitCost ?? 0);
    const of = (type) => movements.filter((m) => m.type === type);
    const byDept = new Map();
    for (const m of of("issue")) {
      const k = m.departmentName || "—";
      if (!byDept.has(k)) byDept.set(k, { department: k, issues: 0, units: 0, value: 0 });
      const row = byDept.get(k);
      row.issues += 1;
      row.units += Math.abs(m.quantityChange);
      row.value += value(m);
    }

    return {
      summary: [
        { label: "Receipts", value: of("receipt").length },
        { label: "Value received", value: Math.round(of("receipt").reduce((n, m) => n + value(m), 0) * 100) / 100, unit: "₹" },
        { label: "Issues to departments", value: of("issue").length },
        { label: "Units dispensed", value: of("dispense").reduce((n, m) => n + Math.abs(m.quantityChange), 0) },
        { label: "Disposed (expired or damaged)", value: of("disposal").reduce((n, m) => n + Math.abs(m.quantityChange), 0) },
        { label: "Items at or below reorder level now", value: alerts.lowStock },
        { label: "Expired batches still on the shelf now", value: alerts.expiredOnShelf },
      ],
      series: this.#daySeries(range, movements, (m) => ({ date: toCalendarDate(m.at, timeZone) })),
      table: {
        columns: [
          { key: "department", label: "Department" },
          { key: "issues", label: "Issues" },
          { key: "units", label: "Units" },
          { key: "value", label: "Value at cost (₹)" },
        ],
        rows: [...byDept.values()].map((r) => ({ ...r, value: Math.round(r.value * 100) / 100 })),
      },
    };
  }

  // ---- Emergency ------------------------------------------------------------
  async #emergency({ hospitalId, timeZone, range, departmentId }) {
    const q = { hospitalId, arrivedAt: this.#inRange(range) };
    if (departmentId) {
      q.assignedDoctorId = { $in: (await UserModel.find({ hospitalId, departmentId }).select("_id")).map((u) => u._id) };
    }
    const visits = await EmergencyVisitModel.find(q)
      .select("arrivalMode arrivedAt triage triageHistory seenByDoctorAt status disposition")
      .lean();

    const doorToTriage = visits.map((v) => minutesBetween(v.arrivedAt, v.triageHistory?.[0]?.triagedAt)).filter((m) => m !== null);
    const doorToDoctor = visits.map((v) => minutesBetween(v.arrivedAt, v.seenByDoctorAt)).filter((m) => m !== null);
    const lwbs = visits.filter((v) => v.status === "left_without_being_seen").length;
    const admitted = visits.filter((v) => v.disposition?.type === "admitted").length;

    const byLevel = new Map([1, 2, 3, 4, 5].map((l) => [l, { level: `ESI ${l} — ${ESI_LABELS[l]}`, arrivals: 0, toDoctor: [], overTarget: 0 }]));
    for (const v of visits) {
      const level = v.triage?.esiLevel;
      if (!level) continue;
      const row = byLevel.get(level);
      row.arrivals += 1;
      const m = minutesBetween(v.arrivedAt, v.seenByDoctorAt);
      if (m !== null) {
        row.toDoctor.push(m);
        if (m > ESI_TARGET_MINUTES[level]) row.overTarget += 1;
      }
    }
    const modes = {};
    for (const v of visits) modes[v.arrivalMode] = (modes[v.arrivalMode] ?? 0) + 1;

    return {
      summary: [
        { label: "Arrivals", value: visits.length },
        { label: "By ambulance", value: modes.ambulance ?? 0 },
        { label: "Median door to triage", value: round1(median(doorToTriage)), unit: "min" },
        { label: "Median door to doctor", value: round1(median(doorToDoctor)), unit: "min" },
        { label: "Left without being seen", value: pct(lwbs, visits.length), unit: "%" },
        { label: "Admitted", value: pct(admitted, visits.length), unit: "%" },
        { label: "Triage overridden", value: visits.filter((v) => v.triage?.overridden).length },
      ],
      series: this.#daySeries(range, visits, (v) => ({ date: toCalendarDate(v.arrivedAt, timeZone) })),
      table: {
        columns: [
          { key: "level", label: "Triage level" },
          { key: "arrivals", label: "Arrivals" },
          { key: "medianToDoctor", label: "Median door to doctor (min)" },
          { key: "overTargetPercent", label: "Past target %" },
        ],
        rows: [...byLevel.values()].map((r) => ({
          level: r.level,
          arrivals: r.arrivals,
          medianToDoctor: round1(median(r.toDoctor)),
          overTargetPercent: pct(r.overTarget, r.toDoctor.length),
        })),
      },
    };
  }
}

export const reportsService = new ReportsService();
