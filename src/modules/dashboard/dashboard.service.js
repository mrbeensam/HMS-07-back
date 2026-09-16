import mongoose from "mongoose";

import { UserModel } from "../user/user.model.js";
import { BedModel } from "../ward/ward.model.js";
import { DepartmentModel } from "../department/department.model.js";
import { PatientModel } from "../patient/patient.model.js";
import { AppointmentModel } from "../appointment/appointment.model.js";
import { AdmissionModel } from "../admission/admission.model.js";
import { admissionService } from "../admission/admission.service.js";
import { laboratoryService } from "../laboratory/laboratory.service.js";
import { pharmacyService } from "../pharmacy/pharmacy.service.js";
import { inventoryService } from "../inventory/inventory.service.js";
import { billingService } from "../billing/billing.service.js";
import { emergencyService } from "../emergency/emergency.service.js";
import { hospitalTimezone } from "../roster/roster.service.js";
import { parseRange } from "../reports/reportRange.js";
import { todayIn } from "../../utils/hospitalTime.js";
import { userHasPermission, PERMISSIONS } from "../../config/roles.js";
import { requireHospital } from "../common/shared-crud/resourceRepositoryHelpers.js";

const toObjectId = (id) => new mongoose.Types.ObjectId(String(id));

/**
 * Role-based dashboard (AC-02, US-05). Each tile is computed only if permitted, never filtered
 * afterwards. Tiles are counts and name no patient.
 */
class DashboardService {
  async summary(user) {
    const hospitalId = user.hospitalId;
    requireHospital(hospitalId, "dashboardService.summary");

    const tiles = {};
    const jobs = [];
    const has = (p) => userHasPermission(user, p);

    // "Today" in the hospital's calendar, looked up once and only if a tile needs it.
    let todayPromise = null;
    const today = () => {
      todayPromise ??= hospitalTimezone(hospitalId).then((timeZone) => {
        const date = todayIn(timeZone);
        return { date, ...parseRange({ from: date, to: date, timeZone }) };
      });
      return todayPromise;
    };

    if (has(PERMISSIONS.PATIENTS_VIEW) || has(PERMISSIONS.HOSPITAL_CONFIG)) {
      jobs.push(
        (async () => {
          const { fromInstant } = await today();
          const [total, registeredToday] = await Promise.all([
            PatientModel.countDocuments({ hospitalId, isDeleted: false }),
            PatientModel.countDocuments({
              hospitalId,
              isDeleted: false,
              createdAt: { $gte: fromInstant },
            }),
          ]);
          tiles.patients = { total, registeredToday };
        })(),
      );
    }

    // Today's appointments: a doctor sees only their own (AP-04); others see the hospital's.
    const ownDay =
      has(PERMISSIONS.CONSULTATION_MANAGE) &&
      !has(PERMISSIONS.APPOINTMENTS_VIEW);
    if (
      has(PERMISSIONS.APPOINTMENTS_VIEW) ||
      has(PERMISSIONS.OPD_QUEUE_MANAGE) ||
      has(PERMISSIONS.CONSULTATION_MANAGE) ||
      has(PERMISSIONS.HOSPITAL_CONFIG)
    ) {
      jobs.push(
        (async () => {
          const { date } = await today();
          const match = {
            hospitalId: toObjectId(hospitalId),
            isDeleted: false,
            scheduledDate: date,
          };
          if (ownDay) match.doctorId = toObjectId(user.id);
          const groups = await AppointmentModel.aggregate([
            { $match: match },
            { $group: { _id: "$status", count: { $sum: 1 } } },
          ]);
          const n = (status) =>
            groups.find((g) => g._id === status)?.count ?? 0;
          tiles.appointments = {
            mine: ownDay,
            date,
            total: groups.reduce((sum, g) => sum + g.count, 0),
            scheduled: n("scheduled"),
            waiting: n("arrived"),
            inConsultation: n("in_consultation"),
            completed: n("completed"),
            cancelled: n("cancelled"),
            noShow: n("no_show"),
          };
        })(),
      );
    }

    if (
      has(PERMISSIONS.ADMISSION_MANAGE) ||
      has(PERMISSIONS.NURSING_PATIENTS_VIEW) ||
      has(PERMISSIONS.BEDS_VIEW)
    ) {
      jobs.push(
        (async () => {
          const { fromInstant } = await today();
          const base = { hospitalId, isDeleted: false };
          const [admitted, admittedToday, dischargedToday] = await Promise.all([
            AdmissionModel.countDocuments({ ...base, status: "admitted" }),
            AdmissionModel.countDocuments({
              ...base,
              admittedAt: { $gte: fromInstant },
            }),
            AdmissionModel.countDocuments({
              ...base,
              dischargedAt: { $gte: fromInstant },
            }),
          ]);
          tiles.inpatients = { admitted, admittedToday, dischargedToday };
        })(),
      );
    }

    if (has(PERMISSIONS.NURSING_PATIENTS_VIEW)) {
      jobs.push(
        (async () => {
          tiles.myPatients = {
            count: await admissionService.myPatientsCount(user),
          };
        })(),
      );
    }

    // US-17: recommendations to admit that are still waiting for a bed.
    if (has(PERMISSIONS.ADMISSION_MANAGE)) {
      jobs.push(
        (async () => {
          tiles.admissionRequests = {
            pending: await admissionService.pendingRequestCount(hospitalId),
          };
        })(),
      );
    }

    if (has(PERMISSIONS.BEDS_VIEW)) {
      jobs.push(
        (async () => {
          const [available, occupied, total] = await Promise.all([
            BedModel.countDocuments({
              hospitalId,
              isDeleted: false,
              isActive: true,
              status: "available",
            }),
            BedModel.countDocuments({
              hospitalId,
              isDeleted: false,
              isActive: true,
              status: "occupied",
            }),
            BedModel.countDocuments({
              hospitalId,
              isDeleted: false,
              isActive: true,
            }),
          ]);
          tiles.beds = {
            available,
            occupied,
            total,
            occupancyPercent: total ? Math.round((occupied / total) * 100) : 0,
          };
        })(),
      );
    }

    if (has(PERMISSIONS.MANAGE_USERS)) {
      jobs.push(
        (async () => {
          const [active, inactive] = await Promise.all([
            UserModel.countDocuments({
              hospitalId,
              isDeleted: false,
              isActive: true,
            }),
            UserModel.countDocuments({
              hospitalId,
              isDeleted: false,
              isActive: false,
            }),
          ]);
          tiles.staff = { active, inactive, total: active + inactive };
        })(),
      );
    }

    // Pending lab tests, plus unacknowledged critical results.
    if (
      has(PERMISSIONS.LAB_QUEUE_VIEW) ||
      has(PERMISSIONS.LAB_REQUEST_CREATE)
    ) {
      jobs.push(
        (async () => {
          tiles.lab = await laboratoryService.pendingCount(hospitalId);
        })(),
      );
    }

    if (has(PERMISSIONS.PHARMACY_QUEUE_VIEW)) {
      jobs.push(
        (async () => {
          tiles.pharmacy = {
            pendingPrescriptions:
              await pharmacyService.pendingCount(hospitalId),
          };
        })(),
      );
    }

    // Stock alerts; expired-on-shelf is counted separately from low stock.
    if (
      has(PERMISSIONS.INVENTORY_VIEW) ||
      has(PERMISSIONS.PHARMACY_STOCK_VIEW)
    ) {
      jobs.push(
        (async () => {
          tiles.inventory = await inventoryService.pendingCounts(hospitalId);
        })(),
      );
    }

    if (has(PERMISSIONS.TRIAGE_MANAGE)) {
      jobs.push(
        (async () => {
          const { expected, active } = await emergencyService.board(hospitalId);
          tiles.emergency = {
            expected: expected.length,
            waitingTriage: active.filter((r) => !r.esiLevel).length,
            inDepartment: active.length,
            overTarget: active.filter((r) => r.overTarget).length,
          };
        })(),
      );
    }

    if (has(PERMISSIONS.BILLING_VIEW)) {
      jobs.push(
        (async () => {
          tiles.billing = await billingService.dashboard(hospitalId);
        })(),
      );
    }

    if (has(PERMISSIONS.HOSPITAL_CONFIG)) {
      jobs.push(
        (async () => {
          tiles.departments = await DepartmentModel.countDocuments({
            hospitalId,
            isDeleted: false,
            isActive: true,
          });
        })(),
      );
    }

    await Promise.all(jobs);

    return {
      role: user.role,
      tiles,
      // Unbuilt modules shown as "coming". All have shipped; kept empty for older app builds.
      pending: [],
    };
  }
}

export const dashboardService = new DashboardService();
