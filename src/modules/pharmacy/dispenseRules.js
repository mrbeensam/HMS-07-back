import crypto from "node:crypto";

/**
 * Dispensing rules (sections 6.5 and 7). No changing medicine or dose, no expired batches,
 * no dispensing against an unacknowledged allergy warning.
 */
const norm = (s) =>
  String(s ?? "")
    .trim()
    .toLowerCase();

/**
 * Fingerprint of the allergy list the pharmacist saw. Sent back with the acknowledgement;
 * a mismatch (allergy changed meanwhile) refuses the dispense.
 */
export function allergyFingerprint(allergies = [], allergiesRecorded = false) {
  const parts = allergies
    .map((a) => `${norm(a.substance)}|${norm(a.severity)}`)
    .sort();
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        recorded: Boolean(allergiesRecorded),
        allergies: parts,
      }),
    )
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
 * The line after dispensing `quantity` more. Over-dispensing is refused; a line with no
 * quantity (e.g. PRN) is closed by its first dispense.
 */
export function applyDispense(line, quantity) {
  if (line.status === "cancelled") {
    return {
      error: {
        code: "LINE_CANCELLED",
        message: `${line.medicineName} was cancelled by the prescriber.`,
      },
    };
  }
  if (line.status === "dispensed") {
    return {
      error: {
        code: "LINE_ALREADY_DISPENSED",
        message: `${line.medicineName} has already been fully dispensed.`,
      },
    };
  }
  if (!Number.isInteger(quantity) || quantity <= 0) {
    return {
      error: {
        code: "INVALID_QUANTITY",
        message: `Enter a whole quantity for ${line.medicineName}.`,
      },
    };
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
    status:
      dispensedQuantity >= line.quantity ? "dispensed" : "partially_dispensed",
  };
}

/** Section 7's prescription state, derived from its lines. */
export function prescriptionStatusFrom(lines) {
  const live = lines.filter((l) => l.status !== "cancelled");
  if (live.length === 0) return "cancelled";
  if (live.every((l) => l.status === "dispensed")) return "dispensed";
  if (
    live.some(
      (l) =>
        l.status === "dispensed" ||
        l.status === "partially_dispensed" ||
        (l.dispensedQuantity || 0) > 0,
    )
  ) {
    return "partially_dispensed";
  }
  return "pending_dispensing";
}

/**
 * Split current critical allergy alerts into those the prescriber overrode (acknowledgeable)
 * and those they never saw, which block the line until the prescriber acts.
 */
export function allergyConflicts(lines) {
  const blocked = [];
  const acknowledged = [];

  for (const line of lines) {
    if (line.status === "cancelled" || line.status === "dispensed") continue;
    const criticals = (line.currentAlerts || []).filter(
      (a) => a.tier === "critical",
    );

    for (const alert of criticals) {
      const prescriberSaw =
        Boolean(String(line.overrideReason || "").trim()) &&
        (line.safetyAlerts || []).some(
          (f) =>
            f.tier === "critical" &&
            norm(f.substance) === norm(alert.substance),
        );

      const entry = {
        lineId: String(line._id ?? line.id),
        medicineName: line.medicineName,
        substance: alert.substance,
        title: alert.title,
        message: alert.message,
      };
      if (prescriberSaw) {
        acknowledged.push({
          ...entry,
          overrideReason: line.overrideReason,
          overriddenByName: line.overriddenByName || "",
        });
      } else {
        blocked.push(entry);
      }
    }
  }
  return { blocked, acknowledged };
}
