import mongoose from "mongoose";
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
import {
  BillModel,
  PaymentModel,
  RefundModel,
} from "../billing/billing.model.js";
import { StockMovementModel } from "../inventory/inventory.model.js";
import { inventoryService } from "../inventory/inventory.service.js";
import { EmergencyVisitModel } from "../emergency/emergency.model.js";
import { ESI_LABELS, ESI_TARGET_MINUTES } from "../emergency/esi.js";

/**
 * AD-03 activity reports by date and department. Aggregate only: no row identifies a patient,
 * since admins cannot read clinical records. Admin runs all; billing and inventory are scoped.
 */

// Aggregation pipelines are not cast by Mongoose, so ids in `$match` must be ObjectIds.
const toObjectId = (id) => new mongoose.Types.ObjectId(String(id));
const round1 = (n) =>
  n === null || n === undefined ? null : Math.round(n * 10) / 10;
const rupees = (paise) => Math.round(paise) / 100;

export const REPORTS = Object.freeze({
  registrations: {
    title: "Patient registrations",
    access: "admin",
    departmentBasis:
      "Patients registered in the range and seen in this department in the range.",
  },
  opd: {
    title: "OPD activity",
    access: "admin",
    departmentBasis: "Appointments and consultations in this department.",
  },
  admissions: {
    title: "Admissions and discharges",
    access: "admin",
    departmentBasis: "Admissions to this department.",
  },
  bed_occupancy: {
    title: "Bed occupancy",
    access: "admin",
    departmentBasis: "Wards belonging to this department.",
  },
  laboratory: {
    title: "Laboratory activity",
    access: "admin",
    departmentBasis: "Tests ordered from this department.",
  },
  pharmacy: {
    title: "Pharmacy activity",
    access: "admin",
    departmentBasis: "Prescriptions written by doctors in this department.",
  },
  billing: {
    title: "Billing and collections",
    access: "billing",
    departmentBasis:
      "Bills for admissions to, or consultations in, this department.",
  },
  inventory: {
    title: "Inventory movement",
    access: "inventory",
    departmentBasis: "Stock issued to this department.",
  },
  emergency: {
    title: "Emergency department",
    access: "admin",
    departmentBasis: "Attendances treated by doctors in this department.",
  },
  doctor_activity: {
    title: "Doctor activity",
    access: "admin",
    departmentBasis: "Doctors who belong to this department.",
  },
});

export function canRun(user, key) {
  const report = REPORTS[key];
  if (!report || !userHasPermission(user, PERMISSIONS.REPORTS_VIEW))
    return false;
  if (userHasPermission(user, PERMISSIONS.HOSPITAL_CONFIG)) return true;
  if (report.access === "billing")
    return userHasPermission(user, PERMISSIONS.BILLING_VIEW);
  if (report.access === "inventory")
    return userHasPermission(user, PERMISSIONS.INVENTORY_VIEW);
  return false;
}

class ReportsService {
  available(user) {
    return Object.entries(REPORTS)
      .filter(([key]) => canRun(user, key))
      .map(([key, r]) => ({
        key,
        title: r.title,
        departmentBasis: r.departmentBasis,
      }));
  }

  async run(user, key, { from, to, departmentId }) {
    const hospitalId = user.hospitalId;
    requireHospital(hospitalId, "reportsService.run");
    if (!REPORTS[key]) throw new AppError("No such report", 404);
    if (!canRun(user, key)) {
      throw new AppError("Your role does not run this report.", 403, {
        code: "REPORT_NOT_ALLOWED",
      });
    }

    const timeZone = await hospitalTimezone(hospitalId);
    const range = parseRange({ from, to, timeZone });
    const department = departmentId
      ? await DepartmentModel.findOne({ _id: departmentId, hospitalId }).select(
          "name code",
        )
      : null;
    if (departmentId && !department)
      throw new AppError("Department not found", 404);

    const ctx = {
      hospitalId,
      timeZone,
      range,
      departmentId: department?._id ?? null,
    };
    const result = await this.#dispatch(key, ctx);

    return {
      key,
      title: REPORTS[key].title,
      range: {
        from: range.fromDate,
        to: range.toDate,
        days: range.days,
        timeZone,
      },
      department: department
        ? { id: String(department._id), name: department.name }
        : null,
      departmentBasis: REPORTS[key].departmentBasis,
      ...result,
    };
  }

  #dispatch(key, ctx) {
    switch (key) {
      case "registrations":
        return this.#registrations(ctx);
      case "opd":
        return this.#opd(ctx);
      case "admissions":
        return this.#admissions(ctx);
      case "bed_occupancy":
        return this.#bedOccupancy(ctx);
      case "laboratory":
        return this.#laboratory(ctx);
      case "pharmacy":
        return this.#pharmacy(ctx);
      case "billing":
        return this.#billing(ctx);
      case "inventory":
        return this.#inventory(ctx);
      case "doctor_activity":
        return this.#doctorActivity(ctx);
      default:
        return this.#emergency(ctx);
    }
  }

  #inRange(range) {
    return { $gte: range.fromInstant, $lt: range.toInstantExclusive };
  }

  /** Split the range into up to 12 non-overlapping slices for parallel reads; a month or less is one. */
  #slices(range, maxParts = 12) {
    const from = range.fromInstant.getTime();
    const to = range.toInstantExclusive.getTime();
    const parts = Math.min(
      maxParts,
      Math.max(1, Math.ceil((to - from) / (31 * 86400000))),
    );
    const step = Math.ceil((to - from) / parts);
    return Array.from({ length: parts }, (_, i) => ({
      $gte: new Date(from + i * step),
      $lt: new Date(Math.min(to, from + (i + 1) * step)),
    }));
  }

  #daySeries(range, items, dateOf, keys = ["count"]) {
    const series = new Map(
      dayKeys(range.fromDate, range.toDate).map((d) => [
        d,
        Object.fromEntries(keys.map((k) => [k, 0])),
      ]),
    );
    for (const item of items) {
      const entry = dateOf(item);
      if (!entry) continue;
      const row = series.get(entry.date);
      if (row) row[entry.key ?? "count"] += entry.amount ?? 1;
    }
    return [...series.entries()].map(([date, v]) => ({ date, ...v }));
  }

  async #departmentNames(hospitalId) {
    return new Map(
      (await DepartmentModel.find({ hospitalId }).select("name").lean()).map(
        (d) => [String(d._id), d.name],
      ),
    );
  }

  /** The calendar date of `field` in the hospital's zone, computed by the database. */
  #day(field, timeZone) {
    return {
      $dateToString: { format: "%Y-%m-%d", date: field, timezone: timeZone },
    };
  }

  /** Minutes from `from` to `to`; null when either is missing, as `minutesBetween`. */
  #minutes(from, to) {
    return { $divide: [{ $subtract: [to, from] }, 60000] };
  }

  /** Grouped `{ _id: date, …values }` rows as a series with every day of the range present. */
  #fillSeries(range, rows, keys = ["count"]) {
    const byDate = new Map(rows.map((r) => [r._id, r]));
    return dayKeys(range.fromDate, range.toDate).map((date) => ({
      date,
      ...Object.fromEntries(keys.map((k) => [k, byDate.get(date)?.[k] ?? 0])),
    }));
  }

  // ---- Registrations --------------------------------------------------------
  async #registrations({ hospitalId, timeZone, range, departmentId }) {
    const match = {
      hospitalId: toObjectId(hospitalId),
      isDeleted: false,
      createdAt: this.#inRange(range),
    };
    if (departmentId) {
      match._id = {
        $in: await AppointmentModel.distinct("patientId", {
          hospitalId,
          departmentId,
          scheduledAt: this.#inRange(range),
        }),
      };
    }

    const groups = await PatientModel.aggregate([
      { $match: match },
      {
        $group: {
          _id: { day: this.#day("$createdAt", timeZone), gender: "$gender" },
          count: { $sum: 1 },
          unidentified: {
            $sum: { $cond: [{ $eq: ["$firstName", "Unidentified"] }, 1, 0] },
          },
        },
      },
    ]);

    const byGender = { male: 0, female: 0, other: 0 };
    let registered = 0;
    let unidentified = 0;
    const perDay = new Map();
    for (const g of groups) {
      registered += g.count;
      unidentified += g.unidentified;
      byGender[g._id.gender] = (byGender[g._id.gender] ?? 0) + g.count;
      perDay.set(g._id.day, (perDay.get(g._id.day) ?? 0) + g.count);
    }

    const series = this.#fillSeries(
      range,
      [...perDay].map(([_id, count]) => ({ _id, count })),
    );
    return {
      summary: [
        { label: "Registered", value: registered },
        { label: "Female", value: byGender.female },
        { label: "Male", value: byGender.male },
        { label: "Other", value: byGender.other },
        { label: "Unidentified (emergency)", value: unidentified },
      ],
      series,
      table: {
        columns: [
          { key: "date", label: "Date" },
          { key: "count", label: "Registrations" },
        ],
        rows: series,
      },
    };
  }

  // ---- OPD ------------------------------------------------------------------
  async #opd({ hospitalId, timeZone, range, departmentId }) {
    const aq = {
      hospitalId: toObjectId(hospitalId),
      scheduledAt: this.#inRange(range),
    };
    if (departmentId) aq.departmentId = departmentId;
    const cq = {
      hospitalId: toObjectId(hospitalId),
      isDeleted: false,
      signedAt: this.#inRange(range),
      type: { $in: ["opd", "follow_up", "teleconsult"] },
    };
    if (departmentId) cq.departmentId = departmentId;

    const [[appointments], consultationGroups, names] = await Promise.all([
      AppointmentModel.aggregate([
        { $match: aq },
        {
          $facet: {
            byDepartment: [
              {
                $group: {
                  _id: { dept: "$departmentId", status: "$status" },
                  count: { $sum: 1 },
                },
              },
            ],
            byDay: [
              {
                $group: {
                  _id: this.#day("$scheduledAt", timeZone),
                  count: { $sum: 1 },
                },
              },
            ],
            waits: [
              {
                $project: {
                  wait: this.#minutes("$arrivedAt", "$consultationStartedAt"),
                },
              },
              { $match: { wait: { $gte: 0 } } },
              { $group: { _id: null, values: { $push: "$wait" } } },
            ],
          },
        },
      ]),
      ConsultationModel.aggregate([
        { $match: cq },
        { $group: { _id: "$departmentId", count: { $sum: 1 } } },
      ]),
      this.#departmentNames(hospitalId),
    ]);

    const byDept = new Map();
    const row = (deptId) => {
      const k = String(deptId ?? "none");
      if (!byDept.has(k))
        byDept.set(k, {
          department: names.get(k) ?? "No department",
          booked: 0,
          completed: 0,
          no_show: 0,
          cancelled: 0,
          consultations: 0,
        });
      return byDept.get(k);
    };
    let booked = 0;
    let noShows = 0;
    for (const g of appointments.byDepartment) {
      const r = row(g._id.dept);
      r.booked += g.count;
      booked += g.count;
      if (["completed", "no_show", "cancelled"].includes(g._id.status))
        r[g._id.status] += g.count;
      if (g._id.status === "no_show") noShows += g.count;
    }
    let signed = 0;
    for (const g of consultationGroups) {
      row(g._id).consultations += g.count;
      signed += g.count;
    }

    const waits = appointments.waits[0]?.values ?? [];
    const series = this.#fillSeries(range, appointments.byDay);

    return {
      summary: [
        { label: "Appointments", value: booked },
        { label: "Consultations signed", value: signed },
        { label: "No-show rate", value: pct(noShows, booked), unit: "%" },
        {
          label: "Median wait, arrival to doctor",
          value: round1(median(waits)),
          unit: "min",
        },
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
        rows: [...byDept.values()].sort((a, b) =>
          a.department.localeCompare(b.department),
        ),
      },
    };
  }

  // ---- Admissions and discharges -------------------------------------------
  async #admissions({ hospitalId, timeZone, range, departmentId }) {
    const base = { hospitalId, isDeleted: false };
    if (departmentId) base.departmentId = departmentId;
    const [admitted, discharged] = await Promise.all([
      AdmissionModel.find({ ...base, admittedAt: this.#inRange(range) })
        .select("admittedAt admissionType departmentId")
        .lean(),
      AdmissionModel.find({ ...base, dischargedAt: this.#inRange(range) })
        .select("admittedAt dischargedAt dischargeType status departmentId")
        .lean(),
    ]);

    const los = discharged.map(
      (a) => (new Date(a.dischargedAt) - new Date(a.admittedAt)) / 86400000,
    );
    const deaths = discharged.filter(
      (a) => a.status === "deceased" || a.dischargeType === "deceased",
    ).length;
    const byType = {};
    for (const a of discharged)
      byType[a.dischargeType || "routine"] =
        (byType[a.dischargeType || "routine"] ?? 0) + 1;

    const series = this.#daySeries(
      range,
      [
        ...admitted.map((a) => ({ at: a.admittedAt, key: "admissions" })),
        ...discharged.map((a) => ({ at: a.dischargedAt, key: "discharges" })),
      ],
      (x) => ({ date: toCalendarDate(x.at, timeZone), key: x.key }),
      ["admissions", "discharges"],
    );

    return {
      summary: [
        { label: "Admissions", value: admitted.length },
        {
          label: "Emergency admissions",
          value: admitted.filter((a) => a.admissionType === "emergency").length,
        },
        { label: "Discharges", value: discharged.length },
        {
          label: "Median length of stay",
          value: round1(median(los)),
          unit: "days",
        },
        { label: "Deaths", value: deaths },
      ],
      series,
      table: {
        columns: [
          { key: "type", label: "Discharge type" },
          { key: "count", label: "Discharges" },
        ],
        rows: Object.entries(byType).map(([type, count]) => ({ type, count })),
      },
    };
  }

  // ---- Bed occupancy --------------------------------------------------------
  /** Occupied over available bed-hours per ward, from bed movements so transfers split correctly. */
  async #bedOccupancy({ hospitalId, range, departmentId }) {
    const wq = { hospitalId, isDeleted: false };
    if (departmentId) wq.departmentId = departmentId;
    const wards = await WardModel.find(wq).select("name").lean();
    const wardIds = wards.map((w) => w._id);

    const [beds, admissions] = await Promise.all([
      BedModel.find({
        hospitalId,
        wardId: { $in: wardIds },
        isDeleted: false,
        isActive: true,
      })
        .select("wardId status")
        .lean(),
      AdmissionModel.find({
        hospitalId,
        isDeleted: false,
        admittedAt: { $lt: range.toInstantExclusive },
        $or: [
          { dischargedAt: null },
          { dischargedAt: { $gte: range.fromInstant } },
        ],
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
        const end = Math.min(
          m.to ? new Date(m.to).getTime() : Date.now(),
          rangeEnd,
        );
        if (end > start)
          occupiedHours.set(
            k,
            (occupiedHours.get(k) ?? 0) + (end - start) / 3600000,
          );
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
        {
          label: "Occupied now",
          value: rows.reduce((n, r) => n + r.occupiedNow, 0),
        },
        { label: "Occupied bed-days", value: round1(totalOccupied / 24) },
        {
          label: "Occupancy",
          value: pct(totalOccupied, totalBeds * hours),
          unit: "%",
        },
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
    const q = {
      hospitalId: toObjectId(hospitalId),
      isDeleted: false,
      requestedAt: this.#inRange(range),
    };
    if (departmentId) q.departmentId = departmentId;

    // Range read in parallel slices for speed. Results merge exactly; medians are computed here.
    const slices = await Promise.all(
      this.#slices(range).map((part) =>
        LabOrderModel.aggregate([
          { $match: { ...q, requestedAt: part } },
          {
            $project: {
              testName: 1,
              status: 1,
              day: this.#day("$requestedAt", timeZone),
              target: "$targetMinutes",
              tat: {
                $cond: [
                  { $eq: ["$status", "reported"] },
                  this.#minutes("$requestedAt", "$reportedAt"),
                  null,
                ],
              },
              critical: { $cond: ["$critical.raisedAt", 1, 0] },
              ack: {
                $cond: [
                  "$critical.raisedAt",
                  this.#minutes(
                    "$critical.raisedAt",
                    "$critical.acknowledgedAt",
                  ),
                  null,
                ],
              },
              rejections: { $size: { $ifNull: ["$sampleRejections", []] } },
            },
          },
          {
            $group: {
              _id: { test: "$testName", day: "$day" },
              ordered: { $sum: 1 },
              reported: {
                $sum: { $cond: [{ $eq: ["$status", "reported"] }, 1, 0] },
              },
              cancelled: {
                $sum: { $cond: [{ $eq: ["$status", "cancelled"] }, 1, 0] },
              },
              overTarget: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $eq: ["$status", "reported"] },
                        "$target",
                        { $gt: ["$tat", "$target"] },
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              criticals: { $sum: "$critical" },
              rejections: { $sum: "$rejections" },
              tat: { $push: "$tat" },
              ack: { $push: "$ack" },
            },
          },
        ]),
      ),
    );

    const byTest = new Map();
    const dayCounts = new Map();
    const allTat = [];
    const allAck = [];
    for (const g of slices.flat()) {
      const t = byTest.get(g._id.test) ?? {
        _id: g._id.test,
        ordered: 0,
        reported: 0,
        cancelled: 0,
        overTarget: 0,
        criticals: 0,
        rejections: 0,
        tat: [],
      };
      for (const k of [
        "ordered",
        "reported",
        "cancelled",
        "overTarget",
        "criticals",
        "rejections",
      ])
        t[k] += g[k];
      for (const v of g.tat) if (v !== null) t.tat.push(v);
      for (const v of g.ack) if (v !== null) allAck.push(v);
      byTest.set(g._id.test, t);
      dayCounts.set(g._id.day, (dayCounts.get(g._id.day) ?? 0) + g.ordered);
    }
    const tests = [...byTest.values()];
    for (const t of tests) allTat.push(...t.tat);
    const byDay = [...dayCounts.entries()].map(([_id, count]) => ({
      _id,
      count,
    }));

    const total = (field) => tests.reduce((n, t) => n + t[field], 0);
    const medianTat = median(allTat);
    const p90Tat = percentile(allTat, 90);
    const reported = total("reported");

    return {
      summary: [
        { label: "Tests ordered", value: total("ordered") },
        { label: "Reported", value: reported },
        { label: "Cancelled", value: total("cancelled") },
        { label: "Median turnaround", value: round1(medianTat), unit: "min" },
        {
          label: "90th percentile turnaround",
          value: round1(p90Tat),
          unit: "min",
        },
        {
          label: "Reported past target",
          value: pct(total("overTarget"), reported),
          unit: "%",
        },
        { label: "Critical results", value: total("criticals") },
        {
          label: "Median time to acknowledge a critical result",
          value: round1(median(allAck)),
          unit: "min",
        },
        { label: "Samples rejected", value: total("rejections") },
      ],
      series: this.#fillSeries(range, byDay),
      table: {
        columns: [
          { key: "test", label: "Test" },
          { key: "ordered", label: "Ordered" },
          { key: "reported", label: "Reported" },
          { key: "medianTat", label: "Median turnaround (min)" },
          { key: "overTargetPercent", label: "Past target %" },
        ],
        rows: [...tests]
          .sort((a, b) => String(a._id).localeCompare(String(b._id)))
          .map((r) => ({
            test: r._id,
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
    const tenant = toObjectId(hospitalId);
    let doctorIds = null;
    if (departmentId)
      doctorIds = (
        await UserModel.find({ hospitalId, departmentId }).select("_id").lean()
      ).map((u) => u._id);

    const pq = {
      hospitalId: tenant,
      isDeleted: false,
      createdAt: this.#inRange(range),
    };
    if (doctorIds) pq.doctorId = { $in: doctorIds };

    const dq = { hospitalId: tenant, dispensedAt: this.#inRange(range) };
    if (doctorIds) {
      // Only prescriptions written before the range ended can have been dispensed in it.
      dq.prescriptionId = {
        $in: await PrescriptionModel.distinct("_id", {
          hospitalId,
          doctorId: { $in: doctorIds },
          createdAt: { $lt: range.toInstantExclusive },
        }),
      };
    }

    const [statuses, [dispensed]] = await Promise.all([
      PrescriptionModel.aggregate([
        { $match: pq },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      DispensingModel.aggregate([
        { $match: dq },
        {
          $facet: {
            totals: [
              {
                $group: {
                  _id: null,
                  count: { $sum: 1 },
                  amount: { $sum: "$totalAmount" },
                },
              },
            ],
            byDay: [
              {
                $group: {
                  _id: this.#day("$dispensedAt", timeZone),
                  count: { $sum: 1 },
                },
              },
            ],
            byMedicine: [
              { $unwind: "$lines" },
              {
                $group: {
                  _id: "$lines.medicineName",
                  quantity: { $sum: "$lines.quantity" },
                  value: { $sum: "$lines.amount" },
                  unpricedLines: { $sum: { $cond: ["$lines.unpriced", 1, 0] } },
                },
              },
            ],
          },
        },
      ]),
    ]);

    const written = statuses.reduce((n, s) => n + s.count, 0);
    const fullyDispensed =
      statuses.find((s) => s._id === "dispensed")?.count ?? 0;
    const totals = dispensed.totals[0] ?? { count: 0, amount: 0 };

    return {
      summary: [
        { label: "Prescriptions written", value: written },
        {
          label: "Fully dispensed",
          value: pct(fullyDispensed, written),
          unit: "%",
        },
        { label: "Dispensings", value: totals.count },
        {
          label: "Value dispensed",
          value: Math.round(totals.amount * 100) / 100,
          unit: "₹",
        },
      ],
      series: this.#fillSeries(range, dispensed.byDay),
      table: {
        columns: [
          { key: "medicine", label: "Medicine" },
          { key: "quantity", label: "Units dispensed" },
          { key: "value", label: "Value (₹)" },
          { key: "unpricedLines", label: "Unpriced lines" },
        ],
        rows: dispensed.byMedicine
          .sort(
            (a, b) =>
              b.quantity - a.quantity ||
              String(a._id).localeCompare(String(b._id)),
          )
          .map((r) => ({
            medicine: r._id,
            quantity: r.quantity,
            value: Math.round(r.value * 100) / 100,
            unpricedLines: r.unpricedLines,
          })),
      },
    };
  }

  // ---- Billing --------------------------------------------------------------
  async #billing({ hospitalId, timeZone, range, departmentId }) {
    const tenant = toObjectId(hospitalId);
    const pipeline = [
      {
        $match: {
          hospitalId: tenant,
          isVoid: false,
          status: { $ne: "cancelled" },
          finalisedAt: this.#inRange(range),
        },
      },
      {
        $project: {
          admissionId: 1,
          totalPaise: 1,
          discountPaise: 1,
          taxPaise: 1,
          balanceDuePaise: 1,
          "lines.category": 1,
          "lines.amountPaise": 1,
          "lines.sourceType": 1,
          "lines.sourceId": 1,
        },
      },
    ];

    if (departmentId) {
      // departmentId is stamped on the bill at generation (billing/billDepartment.js).
      pipeline[0].$match.departmentId = departmentId;
    }

    pipeline.push({
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              count: { $sum: 1 },
              total: { $sum: "$totalPaise" },
              discount: { $sum: "$discountPaise" },
              tax: { $sum: "$taxPaise" },
              balance: { $sum: "$balanceDuePaise" },
              // A department's collections are the payments against its bills.
              ...(departmentId ? { ids: { $push: "$_id" } } : {}),
            },
          },
        ],
        byCategory: [
          { $unwind: "$lines" },
          {
            $group: {
              _id: "$lines.category",
              amount: { $sum: "$lines.amountPaise" },
            },
          },
        ],
      },
    });

    const [billed] = await BillModel.aggregate(pipeline);
    const totals = billed.totals[0] ?? {
      count: 0,
      total: 0,
      discount: 0,
      tax: 0,
      balance: 0,
      ids: [],
    };

    const paymentMatch = {
      hospitalId: tenant,
      isVoid: false,
      receivedAt: this.#inRange(range),
    };
    if (departmentId) paymentMatch.billId = { $in: totals.ids ?? [] };
    const [collected] = await PaymentModel.aggregate([
      { $match: paymentMatch },
      {
        $facet: {
          byMethod: [
            { $group: { _id: "$method", amount: { $sum: "$amountPaise" } } },
          ],
          byDay: [
            {
              $group: {
                _id: this.#day("$receivedAt", timeZone),
                amount: { $sum: "$amountPaise" },
              },
            },
          ],
        },
      },
    ]);
    const collectedPaise = collected.byMethod.reduce((n, m) => n + m.amount, 0);

    // Corrections in the same range: credit notes by when they were approved, refunds by when paid.
    const refundMatch = {
      hospitalId: tenant,
      paidOutAt: this.#inRange(range),
    };
    if (departmentId) refundMatch.billId = { $in: totals.ids ?? [] };
    const creditMatch = {
      hospitalId: tenant,
      "creditNotes.status": "approved",
    };
    if (departmentId) creditMatch.departmentId = departmentId;
    const [refunds, credits] = await Promise.all([
      RefundModel.aggregate([
        { $match: refundMatch },
        { $group: { _id: null, amount: { $sum: "$amountPaise" } } },
      ]),
      BillModel.aggregate([
        { $match: creditMatch },
        { $unwind: "$creditNotes" },
        {
          $match: {
            "creditNotes.status": "approved",
            "creditNotes.decidedAt": this.#inRange(range),
          },
        },
        {
          $group: { _id: null, amount: { $sum: "$creditNotes.amountPaise" } },
        },
      ]),
    ]);
    const refundedPaise = refunds[0]?.amount ?? 0;
    const creditedPaise = credits[0]?.amount ?? 0;

    return {
      summary: [
        { label: "Bills finalised", value: totals.count },
        { label: "Billed", value: rupees(totals.total), unit: "₹" },
        { label: "Discounts", value: rupees(totals.discount), unit: "₹" },
        { label: "Tax", value: rupees(totals.tax), unit: "₹" },
        { label: "Collected", value: rupees(collectedPaise), unit: "₹" },
        { label: "Credit notes", value: rupees(creditedPaise), unit: "₹" },
        { label: "Refunded", value: rupees(refundedPaise), unit: "₹" },
        {
          label: "Collected after refunds",
          value: rupees(collectedPaise - refundedPaise),
          unit: "₹",
        },
        {
          label: "Still outstanding on these bills",
          value: rupees(totals.balance),
          unit: "₹",
        },
      ],
      series: this.#fillSeries(range, collected.byDay, ["amount"]).map((r) => ({
        date: r.date,
        collected: rupees(r.amount),
      })),
      table: {
        columns: [
          { key: "group", label: "Charge category or payment method" },
          { key: "amount", label: "Amount (₹)" },
        ],
        rows: [
          ...billed.byCategory
            .sort((a, b) => String(a._id).localeCompare(String(b._id)))
            .map((c) => ({
              group: `Charges — ${c._id}`,
              amount: rupees(c.amount),
            })),
          ...collected.byMethod
            .sort((a, b) => String(a._id).localeCompare(String(b._id)))
            .map((m) => ({
              group: `Collected — ${m._id}`,
              amount: rupees(m.amount),
            })),
        ],
      },
    };
  }

  // ---- Inventory ------------------------------------------------------------
  async #inventory({ hospitalId, timeZone, range, departmentId }) {
    const q = { hospitalId: toObjectId(hospitalId), at: this.#inRange(range) };
    if (departmentId) {
      q.departmentId = departmentId;
      q.type = "issue";
    }
    const value = {
      $multiply: [{ $abs: "$quantityChange" }, { $ifNull: ["$unitCost", 0] }],
    };

    // Parallel passes rather than one $facet, so each can use its own covering index.
    const [byType, byDepartment, byDay, alerts] = await Promise.all([
      StockMovementModel.aggregate([
        { $match: q },
        {
          $group: {
            _id: "$type",
            count: { $sum: 1 },
            units: { $sum: { $abs: "$quantityChange" } },
            value: { $sum: value },
          },
        },
      ]),
      StockMovementModel.aggregate([
        { $match: { ...q, type: "issue" } },
        {
          $group: {
            _id: { $ifNull: ["$departmentName", ""] },
            issues: { $sum: 1 },
            units: { $sum: { $abs: "$quantityChange" } },
            value: { $sum: value },
          },
        },
      ]),
      StockMovementModel.aggregate([
        { $match: q },
        { $group: { _id: this.#day("$at", timeZone), count: { $sum: 1 } } },
      ]),
      inventoryService.pendingCounts(hospitalId),
    ]);
    const movements = { byType, byDepartment, byDay };

    const of = (type) =>
      movements.byType.find((t) => t._id === type) ?? {
        count: 0,
        units: 0,
        value: 0,
      };
    const byDept = new Map();
    for (const g of movements.byDepartment) {
      // Blank and missing department names share one row.
      const k = g._id || "—";
      const row = byDept.get(k) ?? {
        department: k,
        issues: 0,
        units: 0,
        value: 0,
      };
      row.issues += g.issues;
      row.units += g.units;
      row.value += g.value;
      byDept.set(k, row);
    }

    return {
      summary: [
        { label: "Receipts", value: of("receipt").count },
        {
          label: "Value received",
          value: Math.round(of("receipt").value * 100) / 100,
          unit: "₹",
        },
        { label: "Issues to departments", value: of("issue").count },
        { label: "Units dispensed", value: of("dispense").units },
        { label: "Disposed (expired or damaged)", value: of("disposal").units },
        {
          label: "Items at or below reorder level now",
          value: alerts.lowStock,
        },
        {
          label: "Expired batches still on the shelf now",
          value: alerts.expiredOnShelf,
        },
      ],
      series: this.#fillSeries(range, movements.byDay),
      table: {
        columns: [
          { key: "department", label: "Department" },
          { key: "issues", label: "Issues" },
          { key: "units", label: "Units" },
          { key: "value", label: "Value at cost (₹)" },
        ],
        rows: [...byDept.values()]
          .sort((a, b) => a.department.localeCompare(b.department))
          .map((r) => ({ ...r, value: Math.round(r.value * 100) / 100 })),
      },
    };
  }

  // ---- Doctor activity ------------------------------------------------------
  /**
   * US-39: activity per doctor, attributed by the record (author, orderer, consultant, assignee).
   * Active doctors with no activity are still listed.
   */
  async #doctorActivity({ hospitalId, timeZone, range, departmentId }) {
    const tenant = toObjectId(hospitalId);
    const staff = await UserModel.find({
      hospitalId,
      role: "doctor",
      isDeleted: false,
      ...(departmentId ? { departmentId } : {}),
    })
      .select("firstName lastName departmentId isActive")
      .lean();
    const staffIds = staff.map((d) => d._id);
    const scoped = (field) =>
      departmentId ? { [field]: { $in: staffIds } } : {};

    // Per doctor, per slice of the range, side by side (see the laboratory report).
    const perDoctor = (Model, match, dateField, doctorField, extra = {}) =>
      Promise.all(
        this.#slices(range).map((part) =>
          Model.aggregate([
            {
              $match: {
                hospitalId: tenant,
                ...match,
                ...scoped(doctorField),
                [dateField]: part,
              },
            },
            {
              $group: { _id: `$${doctorField}`, count: { $sum: 1 }, ...extra },
            },
          ]),
        ),
      ).then((parts) => parts.flat());

    const [
      appointments,
      consultations,
      prescriptions,
      labOrders,
      admissions,
      discharges,
      emergency,
      names,
    ] = await Promise.all([
      perDoctor(
        AppointmentModel,
        { isDeleted: false },
        "scheduledAt",
        "doctorId",
        {
          completed: {
            $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] },
          },
          noShow: { $sum: { $cond: [{ $eq: ["$status", "no_show"] }, 1, 0] } },
        },
      ),
      // Grouped by day as well, for the series.
      Promise.all(
        this.#slices(range).map((part) =>
          ConsultationModel.aggregate([
            {
              $match: {
                hospitalId: tenant,
                isDeleted: false,
                ...scoped("doctorId"),
                signedAt: part,
              },
            },
            {
              $group: {
                _id: {
                  doctor: "$doctorId",
                  day: this.#day("$signedAt", timeZone),
                },
                count: { $sum: 1 },
              },
            },
          ]),
        ),
      ).then((parts) => parts.flat()),
      perDoctor(
        PrescriptionModel,
        { isDeleted: false },
        "createdAt",
        "doctorId",
      ),
      perDoctor(LabOrderModel, { isDeleted: false }, "requestedAt", "doctorId"),
      perDoctor(AdmissionModel, { isDeleted: false }, "admittedAt", "doctorId"),
      perDoctor(
        AdmissionModel,
        { isDeleted: false },
        "dischargedAt",
        "doctorId",
      ),
      perDoctor(
        EmergencyVisitModel,
        { assignedDoctorId: { $ne: null } },
        "arrivedAt",
        "assignedDoctorId",
      ),
      this.#departmentNames(hospitalId),
    ]);

    const rows = new Map();
    const row = (id) => {
      const key = String(id);
      if (!rows.has(key)) {
        rows.set(key, {
          id: key,
          appointments: 0,
          seen: 0,
          noShows: 0,
          consultations: 0,
          prescriptions: 0,
          labOrders: 0,
          admissions: 0,
          discharges: 0,
          emergency: 0,
        });
      }
      return rows.get(key);
    };
    for (const d of staff) if (d.isActive) row(d._id);
    for (const g of appointments) {
      if (!g._id) continue;
      const r = row(g._id);
      r.appointments += g.count;
      r.seen += g.completed;
      r.noShows += g.noShow;
    }
    const perDay = new Map();
    for (const g of consultations) {
      if (!g._id.doctor) continue;
      row(g._id.doctor).consultations += g.count;
      perDay.set(g._id.day, (perDay.get(g._id.day) ?? 0) + g.count);
    }
    const add = (groups, field) => {
      for (const g of groups) if (g._id) row(g._id)[field] += g.count;
    };
    add(prescriptions, "prescriptions");
    add(labOrders, "labOrders");
    add(admissions, "admissions");
    add(discharges, "discharges");
    add(emergency, "emergency");

    // Names for active-in-range doctors no longer on the staff list (inactive, moved, role changed).
    const known = new Map(staff.map((d) => [String(d._id), d]));
    const missing = [...rows.keys()].filter((id) => !known.has(id));
    if (missing.length) {
      for (const d of await UserModel.find({
        _id: { $in: missing },
        hospitalId,
      })
        .select("firstName lastName departmentId isActive")
        .lean()) {
        known.set(String(d._id), d);
      }
    }

    const table = [...rows.values()]
      .map((r) => {
        const d = known.get(r.id);
        return {
          doctor: d
            ? `${d.firstName} ${d.lastName || ""}`.trim() +
              (d.isActive ? "" : " (inactive)")
            : "Unknown doctor",
          department: d?.departmentId
            ? (names.get(String(d.departmentId)) ?? "—")
            : "—",
          appointments: r.appointments,
          seen: r.seen,
          noShows: r.noShows,
          consultations: r.consultations,
          prescriptions: r.prescriptions,
          labOrders: r.labOrders,
          admissions: r.admissions,
          discharges: r.discharges,
          emergency: r.emergency,
        };
      })
      .sort(
        (a, b) =>
          b.consultations - a.consultations || a.doctor.localeCompare(b.doctor),
      );

    const total = (field) => table.reduce((n, r) => n + r[field], 0);
    const consulting = table.filter((r) => r.consultations > 0);

    return {
      summary: [
        {
          label: "Doctors with activity",
          value: table.filter(
            (r) =>
              r.appointments +
                r.consultations +
                r.prescriptions +
                r.labOrders +
                r.admissions +
                r.discharges +
                r.emergency >
              0,
          ).length,
        },
        { label: "Consultations signed", value: total("consultations") },
        {
          label: "Median consultations per doctor",
          value: round1(median(consulting.map((r) => r.consultations))),
        },
        { label: "Prescriptions written", value: total("prescriptions") },
        { label: "Lab tests ordered", value: total("labOrders") },
        { label: "Admissions", value: total("admissions") },
        { label: "Emergency patients treated", value: total("emergency") },
      ],
      series: this.#fillSeries(
        range,
        [...perDay].map(([_id, count]) => ({ _id, count })),
      ),
      table: {
        columns: [
          { key: "doctor", label: "Doctor" },
          { key: "department", label: "Department" },
          { key: "appointments", label: "Appointments" },
          { key: "seen", label: "Seen" },
          { key: "noShows", label: "No-shows" },
          { key: "consultations", label: "Consultations signed" },
          { key: "prescriptions", label: "Prescriptions" },
          { key: "labOrders", label: "Lab tests ordered" },
          { key: "admissions", label: "Admissions" },
          { key: "discharges", label: "Discharges" },
          { key: "emergency", label: "Emergency patients" },
        ],
        rows: table,
      },
    };
  }

  // ---- Emergency ------------------------------------------------------------
  async #emergency({ hospitalId, timeZone, range, departmentId }) {
    const q = {
      hospitalId: toObjectId(hospitalId),
      arrivedAt: this.#inRange(range),
    };
    if (departmentId) {
      q.assignedDoctorId = {
        $in: (
          await UserModel.find({ hospitalId, departmentId })
            .select("_id")
            .lean()
        ).map((u) => u._id),
      };
    }
    const targets = [
      null,
      ...[1, 2, 3, 4, 5].map((l) => ESI_TARGET_MINUTES[l]),
    ];

    const [facets] = await EmergencyVisitModel.aggregate([
      { $match: q },
      {
        $project: {
          arrivalMode: 1,
          status: 1,
          esi: "$triage.esiLevel",
          overridden: "$triage.overridden",
          dispositionType: "$disposition.type",
          doorToTriage: this.#minutes("$arrivedAt", {
            $first: "$triageHistory.triagedAt",
          }),
          doorToDoctor: this.#minutes("$arrivedAt", "$seenByDoctorAt"),
          day: this.#day("$arrivedAt", timeZone),
        },
      },
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: null,
                arrivals: { $sum: 1 },
                ambulance: {
                  $sum: {
                    $cond: [{ $eq: ["$arrivalMode", "ambulance"] }, 1, 0],
                  },
                },
                lwbs: {
                  $sum: {
                    $cond: [
                      { $eq: ["$status", "left_without_being_seen"] },
                      1,
                      0,
                    ],
                  },
                },
                admitted: {
                  $sum: {
                    $cond: [{ $eq: ["$dispositionType", "admitted"] }, 1, 0],
                  },
                },
                overridden: { $sum: { $cond: ["$overridden", 1, 0] } },
                doorToTriage: { $push: "$doorToTriage" },
                doorToDoctor: { $push: "$doorToDoctor" },
              },
            },
          ],
          byLevel: [
            { $match: { esi: { $gte: 1 } } },
            {
              $group: {
                _id: "$esi",
                arrivals: { $sum: 1 },
                toDoctor: { $push: "$doorToDoctor" },
                overTarget: {
                  $sum: {
                    $cond: [
                      {
                        $and: [
                          { $ne: ["$doorToDoctor", null] },
                          {
                            $gt: [
                              "$doorToDoctor",
                              { $arrayElemAt: [targets, "$esi"] },
                            ],
                          },
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
              },
            },
          ],
          byDay: [
            { $match: { day: { $ne: null } } },
            { $group: { _id: "$day", count: { $sum: 1 } } },
          ],
        },
      },
    ]);

    const totals = facets.totals[0] ?? {
      arrivals: 0,
      ambulance: 0,
      lwbs: 0,
      admitted: 0,
      overridden: 0,
      doorToTriage: [],
      doorToDoctor: [],
    };
    const known = (values) =>
      values.filter((m) => m !== null && m !== undefined);
    const byLevel = new Map(
      [1, 2, 3, 4, 5].map((l) => [
        l,
        {
          level: `ESI ${l} — ${ESI_LABELS[l]}`,
          arrivals: 0,
          toDoctor: [],
          overTarget: 0,
        },
      ]),
    );
    for (const g of facets.byLevel) {
      const row = byLevel.get(g._id);
      if (!row) continue;
      row.arrivals = g.arrivals;
      row.toDoctor = known(g.toDoctor);
      row.overTarget = g.overTarget;
    }

    return {
      summary: [
        { label: "Arrivals", value: totals.arrivals },
        { label: "By ambulance", value: totals.ambulance },
        {
          label: "Median door to triage",
          value: round1(median(known(totals.doorToTriage))),
          unit: "min",
        },
        {
          label: "Median door to doctor",
          value: round1(median(known(totals.doorToDoctor))),
          unit: "min",
        },
        {
          label: "Left without being seen",
          value: pct(totals.lwbs, totals.arrivals),
          unit: "%",
        },
        {
          label: "Admitted",
          value: pct(totals.admitted, totals.arrivals),
          unit: "%",
        },
        { label: "Triage overridden", value: totals.overridden },
      ],
      series: this.#fillSeries(range, facets.byDay),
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
