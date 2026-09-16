import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { emitToUser, emitToRole } from "../../config/socket.js";
import { LabOrderModel } from "./laboratory.model.js";
import { AdmissionModel } from "../admission/admission.model.js";
import { UserModel } from "../user/user.model.js";

/**
 * Unacknowledged critical results widen their audience every CRITICAL_RESULT_ESCALATE_MINUTES:
 * 1 ordering doctor; 2 + nurse, consultant, department; 3+ all doctors (and nurses if admitted).
 */
export function escalationWindowMs() {
  return (
    Math.max(1, Number(env.CRITICAL_RESULT_ESCALATE_MINUTES) || 30) * 60000
  );
}

/**
 * Socket payload: ids and level only, never the test or value, since role rooms are broad.
 * The result is read through the audited, access-checked API.
 */
export function criticalPayload(order, level) {
  return {
    orderId: String(order._id),
    patientId: String(order.patientId?._id ?? order.patientId),
    level,
    reportedAt: order.reportedAt,
  };
}

/** Level 1: the ordering doctor, at the moment of report. */
export function notifyOrderingDoctor(order) {
  emitToUser(String(order.doctorId), "lab:critical", criticalPayload(order, 1));
}

const fullName = (u) => `${u?.firstName ?? ""} ${u?.lastName ?? ""}`.trim();

/** Who hears about it at a given level, with names for the record. */
export async function recipientsFor(order, level) {
  const userIds = new Set([String(order.doctorId)]);
  const roles = [];
  const names = [`${order.doctorName || "Ordering doctor"} (ordering doctor)`];

  const admission = order.admissionId
    ? await AdmissionModel.findOne({
        _id: order.admissionId,
        hospitalId: order.hospitalId,
        status: "admitted",
        isDeleted: false,
      })
        .populate("assignedNurseId", "firstName lastName")
        .populate("doctorId", "firstName lastName")
    : null;

  if (level >= 2) {
    if (admission?.assignedNurseId) {
      userIds.add(String(admission.assignedNurseId._id));
      names.push(`${fullName(admission.assignedNurseId)} (assigned nurse)`);
    }
    if (
      admission?.doctorId &&
      String(admission.doctorId._id) !== String(order.doctorId)
    ) {
      userIds.add(String(admission.doctorId._id));
      names.push(`${fullName(admission.doctorId)} (consultant)`);
    }
    if (order.departmentId) {
      const colleagues = await UserModel.find({
        hospitalId: order.hospitalId,
        departmentId: order.departmentId,
        role: "doctor",
        isActive: true,
        isDeleted: false,
      }).select("_id");
      const added = colleagues.filter((c) => !userIds.has(String(c._id)));
      added.forEach((c) => userIds.add(String(c._id)));
      if (added.length) {
        names.push(
          `${added.length} doctor${added.length === 1 ? "" : "s"} in the department`,
        );
      }
    }
  }

  if (level >= 3) {
    roles.push("doctor");
    names.push("every doctor in the hospital");
    if (admission) {
      roles.push("nurse");
      names.push("every nurse in the hospital");
    }
  }

  return { userIds: [...userIds], roles, names };
}

/**
 * Escalate every critical result whose window has passed. Also run on board/queue reads,
 * as an idle host may sleep the timer. Each step is claimed by a conditional update.
 */
export async function sweep({ now = new Date(), hospitalId = null } = {}) {
  const cutoff = new Date(now.getTime() - escalationWindowMs());
  const query = {
    "critical.status": "unacknowledged",
    "critical.lastEscalatedAt": { $lte: cutoff },
    isDeleted: false,
  };
  if (hospitalId) query.hospitalId = hospitalId;

  const due = await LabOrderModel.find(query)
    .sort({ "critical.lastEscalatedAt": 1 })
    .limit(200)
    .lean();
  const escalated = [];

  for (const order of due) {
    const current = order.critical.escalationLevel || 1;
    const level = current + 1;
    const recipients = await recipientsFor(order, level);

    const claimed = await LabOrderModel.findOneAndUpdate(
      {
        _id: order._id,
        "critical.status": "unacknowledged",
        "critical.escalationLevel": current,
      },
      {
        $set: {
          "critical.escalationLevel": level,
          "critical.lastEscalatedAt": now,
        },
        $push: {
          "critical.escalations": {
            level,
            at: now,
            notified: recipients.names,
          },
        },
      },
      { new: true },
    );
    // Another sweep got there first, or it was acknowledged in between.
    if (!claimed) continue;

    const payload = criticalPayload(claimed, level);
    for (const id of recipients.userIds)
      emitToUser(id, "lab:critical", payload);
    for (const role of recipients.roles) {
      emitToRole(String(order.hospitalId), role, "lab:critical", payload);
    }
    escalated.push(claimed);
  }

  if (escalated.length) {
    logger.warn(
      { count: escalated.length, orders: escalated.map((o) => o.orderNumber) },
      "Escalated unacknowledged critical laboratory results",
    );
  }
  return escalated;
}

/** Fire-and-forget sweep for request paths. Never fails the request. */
export function sweepInBackground(hospitalId) {
  sweep({ hospitalId }).catch((err) =>
    logger.error(err, "Critical result sweep failed"),
  );
}

let timer = null;

export function startEscalationTimer(intervalMs = 60000) {
  if (timer) return;
  timer = setInterval(() => {
    sweep().catch((err) => logger.error(err, "Critical result sweep failed"));
  }, intervalMs);
  timer.unref?.();
}

export function stopEscalationTimer() {
  if (timer) clearInterval(timer);
  timer = null;
}
