import { UserModel } from "../user/user.model.js";
import { BedModel } from "../ward/ward.model.js";
import { DepartmentModel } from "../department/department.model.js";
import { laboratoryService } from "../laboratory/laboratory.service.js";
import { pharmacyService } from "../pharmacy/pharmacy.service.js";
import { inventoryService } from "../inventory/inventory.service.js";
import { billingService } from "../billing/billing.service.js";
import { emergencyService } from "../emergency/emergency.service.js";
import { userHasPermission, PERMISSIONS } from "../../config/roles.js";
import { requireHospital } from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * The dashboard is assembled from what the user may see, not filtered afterwards.
 *
 * AC-02: after login the dashboard is built from the role. Building it by
 * gathering every figure and then hiding some would mean the numbers a
 * receptionist must never see had already been computed and sent — the tile
 * would be absent from the screen and present in the response body.
 *
 * So each tile is behind its own permission check, and a user without the
 * permission costs no query at all.
 */
class DashboardService {
  async summary(user) {
    const hospitalId = user.hospitalId;
    requireHospital(hospitalId, "dashboardService.summary");

    const tiles = {};
    const jobs = [];

    if (userHasPermission(user, PERMISSIONS.BEDS_VIEW)) {
      jobs.push(
        (async () => {
          const [available, occupied, total] = await Promise.all([
            BedModel.countDocuments({ hospitalId, isDeleted: false, isActive: true, status: "available" }),
            BedModel.countDocuments({ hospitalId, isDeleted: false, isActive: true, status: "occupied" }),
            BedModel.countDocuments({ hospitalId, isDeleted: false, isActive: true }),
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

    if (userHasPermission(user, PERMISSIONS.MANAGE_USERS)) {
      jobs.push(
        (async () => {
          const [active, inactive] = await Promise.all([
            UserModel.countDocuments({ hospitalId, isDeleted: false, isActive: true }),
            UserModel.countDocuments({ hospitalId, isDeleted: false, isActive: false }),
          ]);
          tiles.staff = { active, inactive, total: active + inactive };
        })(),
      );
    }

    // The PRD's dashboard asks for "pending laboratory tests". The critical
    // count sits beside it because a dashboard that says "12 pending" and not
    // "1 critical result nobody has acknowledged" is showing the wrong number.
    if (
      userHasPermission(user, PERMISSIONS.LAB_QUEUE_VIEW) ||
      userHasPermission(user, PERMISSIONS.LAB_REQUEST_CREATE)
    ) {
      jobs.push(
        (async () => {
          tiles.lab = await laboratoryService.pendingCount(hospitalId);
        })(),
      );
    }

    if (userHasPermission(user, PERMISSIONS.PHARMACY_QUEUE_VIEW)) {
      jobs.push(
        (async () => {
          tiles.pharmacy = { pendingPrescriptions: await pharmacyService.pendingCount(hospitalId) };
        })(),
      );
    }

    // Stock alerts for whoever holds stock. Expired-on-the-shelf is counted
    // separately from low stock because it is a different problem with a
    // different fix — and the one that ends with an expired box handed over.
    if (
      userHasPermission(user, PERMISSIONS.INVENTORY_VIEW) ||
      userHasPermission(user, PERMISSIONS.PHARMACY_STOCK_VIEW)
    ) {
      jobs.push(
        (async () => {
          tiles.inventory = await inventoryService.pendingCounts(hospitalId);
        })(),
      );
    }

    if (userHasPermission(user, PERMISSIONS.TRIAGE_MANAGE)) {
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

    if (userHasPermission(user, PERMISSIONS.BILLING_VIEW)) {
      jobs.push(
        (async () => {
          tiles.billing = await billingService.dashboard(hospitalId);
        })(),
      );
    }

    if (userHasPermission(user, PERMISSIONS.HOSPITAL_CONFIG)) {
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
      // Modules not yet built, which the app shows as "coming" rather than as a
      // shorter dashboard that looks like a permissions problem. Every module in
      // the specification has shipped; the field stays, empty, so an older app
      // build still reads it — and it must not claim finished work is missing.
      pending: [],
    };
  }
}

export const dashboardService = new DashboardService();
