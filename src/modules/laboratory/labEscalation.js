import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { emitToUser, emitToRole } from "../../config/socket.js";
import { LabOrderModel } from "./laboratory.model.js";
import { AdmissionModel } from "../admission/admission.model.js";
import { UserModel } from "../user/user.model.js";

/**
 * Critical results escalate until someone acknowledges them.
 *
 * ---------------------------------------------------------------------------
 * Why "it was in the system" is not an endpoint
 * ---------------------------------------------------------------------------
 * A potassium of 7.1 reported at 02:10 to a doctor who has gone off shift sits
 * in an inbox nobody is reading. The report was delivered; the patient was not
 * helped. The safe endpoint is a named clinician saying what they did about it.
 *
 * So an unacknowledged critical result widens its audience every
 * `CRITICAL_RESULT_ESCALATE_MINUTES`:
 *
 *   level 1  at report       the ordering doctor
 *   level 2  one window on   + the assigned nurse and consultant if admitted,
 *                             + every doctor in the ordering department
 *   level 3+ each window on  + every doctor in the hospital (and every nurse,
 *                               if the patient is on a ward)
 *
 * and keeps re-notifying at each window until it is acknowledged.
 *
 * ---------------------------------------------------------------------------
 * Why the sweep is not only a timer
 * ---------------------------------------------------------------------------
 * A free-tier host sleeps an idle process. A safety control that depends on a
 * setInterval in a process that may be asleep is not a safety control. So the
 * sweep also runs whenever anyone opens the critical-results board or the lab
 * queue — the moment there is a human to tell, the overdue escalations fire.
 *
 * Each escalation is CLAIMED with a conditional update on the current level,
 * so two API instances sweeping at once cannot double-escalate one result.
 */

export function escalationWindowMs() {
  return Math.max(1, Number(env.CRITICAL_RESULT_ESCALATE_MINUTES) || 30) * 60000;
}

/**
 * What travels on the socket: which order, and how far it has escalated.
 *
 * Never the test or the value. From level 2 this reaches whole role rooms —
 * every doctor in the hospital by level 3 — and a room cannot tell a clinician
 * with a reason to see this patient from one a restricted record would refuse.
 * The alert says a critical result is waiting; the result itself is read
 * through the API, where access is checked and the view is audited.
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
    if (admission?.doctorId && String(admission.doctorId._id) !== String(order.doctorId)) {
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
        names.push(`${added.length} doctor${added.length === 1 ? "" : "s"} in the department`);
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
 * Escalate every critical result whose window has passed.
 *
 * `now` is injectable so the tests can move time forward instead of waiting
 * thirty minutes.
 */
export async function sweep({ now = new Date(), hospitalId = null } = {}) {
  const cutoff = new Date(now.getTime() - escalationWindowMs());
  const query = {
    "critical.status": "unacknowledged",
    "critical.lastEscalatedAt": { $lte: cutoff },
    isDeleted: false,
  };
  if (hospitalId) query.hospitalId = hospitalId;

  const due = await LabOrderModel.find(query).sort({ "critical.lastEscalatedAt": 1 }).limit(200).lean();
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
        $set: { "critical.escalationLevel": level, "critical.lastEscalatedAt": now },
        $push: { "critical.escalations": { level, at: now, notified: recipients.names } },
      },
      { new: true },
    );
    // Another sweep got there first, or it was acknowledged in between.
    if (!claimed) continue;

    const payload = criticalPayload(claimed, level);
    for (const id of recipients.userIds) emitToUser(id, "lab:critical", payload);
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
  sweep({ hospitalId }).catch((err) => logger.error(err, "Critical result sweep failed"));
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
