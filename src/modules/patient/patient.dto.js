import { describeAge, ageInYears } from "./patient.model.js";
import { PERMISSIONS, userHasPermission } from "../../config/roles.js";

/**
 * What reception and billing may see.
 *
 * Section 2 of the specification: the receptionist sees "demographic only", and
 * billing sees "charges only". Neither sees allergies, conditions or anything
 * clinical — so the clinical fields are not in this shape at all. Filtering them
 * out in the UI would mean they had already been computed, serialised and sent
 * to a device that must not have them.
 */
export function toPatientDemographicDto(p) {
  return {
    id: String(p._id),
    patientId: p.patientId,
    firstName: p.firstName,
    lastName: p.lastName || "",
    fullName: `${p.firstName} ${p.lastName || ""}`.trim(),
    age: describeAge(p),
    ageYears: ageInYears(p),
    ageIsApproximate: !p.dateOfBirth,
    dateOfBirth: p.dateOfBirth || null,
    gender: p.gender,
    mobile: p.mobile,
    alternatePhone: p.alternatePhone || "",
    email: p.email || "",
    address: {
      line1: p.address?.line1 || "",
      line2: p.address?.line2 || "",
      city: p.address?.city || "",
      state: p.address?.state || "",
      pincode: p.address?.pincode || "",
      country: p.address?.country || "India",
    },
    emergencyContact: {
      name: p.emergencyContact?.name || "",
      relationship: p.emergencyContact?.relationship || "",
      phone: p.emergencyContact?.phone || "",
    },
    abhaNumber: p.abhaNumber || "",
    governmentIdType: p.governmentIdType || "",
    governmentIdLast4: p.governmentIdLast4 || "",
    status: p.status,
    isMlc: Boolean(p.isMlc),
    lastVisitAt: p.lastVisitAt || null,
    visitCount: p.visitCount || 0,
    registeredAt: p.createdAt,
    registeredByName: p.registeredByName || "",
  };
}

/**
 * The clinical view. Everything above, plus what a clinician needs.
 *
 * `allergiesRecorded` travels alongside the list precisely because an empty
 * list is ambiguous without it, and the banner renders the two cases
 * differently.
 */
export function toPatientClinicalDto(p) {
  return {
    ...toPatientDemographicDto(p),
    bloodGroup: p.bloodGroup || "unknown",
    allergies: (p.allergies || []).map((a) => ({
      id: String(a._id),
      substance: a.substance,
      severity: a.severity,
      reaction: a.reaction || "",
      category: a.category || "drug",
      notedAt: a.notedAt,
      notedByName: a.notedByName || "",
    })),
    allergiesRecorded: Boolean(p.allergiesRecorded),
    allergiesRecordedAt: p.allergiesRecordedAt || null,
    chronicConditions: p.chronicConditions || [],
    mlcNumber: p.mlcNumber || "",
  };
}

/**
 * Picks the shape this user is entitled to.
 *
 * One call site rather than a decision repeated in every controller, so a new
 * endpoint cannot accidentally serve the clinical shape to reception by
 * forgetting the check.
 */
export function toPatientDto(p, user) {
  return userHasPermission(user, PERMISSIONS.RECORD_VIEW)
    ? toPatientClinicalDto(p)
    : toPatientDemographicDto(p);
}

export function toPatientListDto(list, user) {
  return list.map((p) => toPatientDto(p, user));
}

/**
 * The identity band.
 *
 * Deliberately available to any role that may see the patient at all, INCLUDING
 * reception and pharmacy — the allergy strip is the one piece of clinical data
 * that must reach everyone who touches the patient, because its whole purpose
 * is to be impossible to miss. MR-04 makes this explicit for pharmacy;
 * extending it to the front desk costs nothing and means an allergy is on
 * screen from the moment the patient is identified.
 */
export function toPatientBannerDto(p) {
  return {
    id: String(p._id),
    patientId: p.patientId,
    fullName: `${p.firstName} ${p.lastName || ""}`.trim(),
    age: describeAge(p),
    gender: p.gender,
    bloodGroup: p.bloodGroup || "unknown",
    allergies: (p.allergies || []).map((a) => ({
      substance: a.substance,
      severity: a.severity,
      reaction: a.reaction || "",
    })),
    allergiesRecorded: Boolean(p.allergiesRecorded),
    status: p.status,
    isMlc: Boolean(p.isMlc),
  };
}

/** The shape a duplicate warning needs: enough to recognise a person by. */
export function toDuplicateMatchDto(match) {
  const c = match.candidate;
  return {
    id: String(c._id),
    patientId: c.patientId,
    fullName: `${c.firstName} ${c.lastName || ""}`.trim(),
    age: describeAge(c),
    gender: c.gender,
    mobile: c.mobile,
    lastVisitAt: c.lastVisitAt || null,
    score: match.score,
    reasons: match.reasons,
  };
}
