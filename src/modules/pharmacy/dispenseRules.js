import crypto from "node:crypto";

/**
 * Dispensing rules — what the counter may and may not do.
 *
 * Section 7: a prescription is "set by the doctor on save, then advanced only
 * by pharmacy", through Pending Dispensing, Partially Dispensed and Dispensed.
 * Section 6.5: the pharmacist cannot change the medicine or the dose, cannot
 * dispense an expired batch, and cannot dispense against an unacknowledged
 * allergy warning.
 */

const norm = (s) => String(s ?? "").trim().toLowerCase();

/**
 * A fingerprint of the allergy list as the pharmacist saw it.
 *
 * The dispensing screen loads it and must send it back with the
 * acknowledgement. If a colleague records a new allergy while the screen is
 * open, the fingerprints differ and the dispense is refused — "acknowledged"
 * then means acknowledged the list that is actually true, not the one that was
 * true when the page loaded ten minutes ago.
 */
export function allergyFingerprint(allergies = [], allergiesRecorded = false) {
  const parts = allergies.map((a) => `${norm(a.substance)}|${norm(a.severity)}`).sort();
  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ recorded: Boolean(allergiesRecorded), allergies: parts }))
    .digest("hex")
    .slice(0, 16);
}

/** How much of a line is still to be handed over. `null` when the line has no set quantity. */
export function remainingForLine(line) {
  if (line.status === "cancelled" || line.status === "dispensed") return 0;
  if (line.quantity === null || line.quantity === undefined) return null;
  return Math.max(0, line.quantity - (line.dispensedQuantity || 0));
}

/**
 * The line after handing over `quantity` more.
 *
 * A line with a quantity cannot be over-dispensed: the doctor wrote a course,
 * and handing over more than it is a change to the prescription the pharmacist
 * is not allowed to make. A line WITHOUT a quantity — "as needed", no duration —
 * is closed by its first dispensing, because there is no course to be partway
 * through.
 */
export function applyDispense(line, quantity) {
  if (line.status === "cancelled") {
    return { error: { code: "LINE_CANCELLED", message: `${line.medicineName} was cancelled by the prescriber.` } };
  }
  if (line.status === "dispensed") {
    return { error: { code: "LINE_ALREADY_DISPENSED", message: `${line.medicineName} has already been fully dispensed.` } };
  }
  if (!Number.isInteger(quantity) || quantity <= 0) {
    return { error: { code: "INVALID_QUANTITY", message: `Enter a whole quantity for ${line.medicineName}.` } };
  }

  const dispensedQuantity = (line.dispensedQuantity || 0) + quantity;

  if (line.quantity === null || line.quantity === undefined) {
    return { dispensedQuantity, status: "dispensed" };
  }
  if (dispensedQuantity > line.quantity) {
    const remaining = line.quantity - (line.dispensedQuantity || 0);
    return {
      error: {
        code: "OVER_DISPENSE",
        message: `${line.medicineName}: ${remaining} remaining on this prescription, ${quantity} requested. The course cannot be changed at the counter.`,
      },
    };
  }
  return {
    dispensedQuantity,
    status: dispensedQuantity >= line.quantity ? "dispensed" : "partially_dispensed",
  };
}

/** Section 7's prescription state, derived from its lines. */
export function prescriptionStatusFrom(lines) {
  const live = lines.filter((l) => l.status !== "cancelled");
  if (live.length === 0) return "cancelled";
  if (live.every((l) => l.status === "dispensed")) return "dispensed";
  if (live.some((l) => l.status === "dispensed" || l.status === "partially_dispensed" || (l.dispensedQuantity || 0) > 0)) {
    return "partially_dispensed";
  }
  return "pending_dispensing";
}

/**
 * Serious allergy alerts at the counter that the PRESCRIBER never answered.
 *
 * `line.currentAlerts` is the allergy check re-run now, against the patient's
 * allergies as they stand today. Each critical finding is either:
 *
 *  - one the prescriber was shown and overrode with a reason — the pharmacist
 *    sees that reason and acknowledges it; or
 *  - one they never saw, because the allergy was recorded after the
 *    prescription was written, or the reason covers a different substance.
 *
 * The second kind blocks that line. The pharmacist cannot resolve it: they may
 * not change the medicine, and an allergy the prescriber has not considered is
 * a question only the prescriber can answer.
 */
export function allergyConflicts(lines) {
  const blocked = [];
  const acknowledged = [];

  for (const line of lines) {
    if (line.status === "cancelled" || line.status === "dispensed") continue;
    const criticals = (line.currentAlerts || []).filter((a) => a.tier === "critical");

    for (const alert of criticals) {
      const prescriberSaw =
        Boolean(String(line.overrideReason || "").trim()) &&
        (line.safetyAlerts || []).some(
          (f) => f.tier === "critical" && norm(f.substance) === norm(alert.substance),
        );

      const entry = {
        lineId: String(line._id ?? line.id),
        medicineName: line.medicineName,
        substance: alert.substance,
        title: alert.title,
        message: alert.message,
      };
      if (prescriberSaw) {
        acknowledged.push({ ...entry, overrideReason: line.overrideReason, overriddenByName: line.overriddenByName || "" });
      } else {
        blocked.push(entry);
      }
    }
  }
  return { blocked, acknowledged };
}
