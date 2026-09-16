import { describeAge, ageInYears } from "./patient.model.js";
import { PERMISSIONS, userHasPermission } from "../../config/roles.js";

/** Demographic view for reception and billing. Contains no clinical fields. */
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
 * Clinical view: demographics plus clinical fields. `allergiesRecorded` distinguishes
 * "no allergies" from "never asked".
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
    accessRestricted: Boolean(p.accessRestricted),
  };
}

/** The patient shape this user is entitled to. Controllers should always go through this. */
export function toPatientDto(p, user) {
  if (!userHasPermission(user, PERMISSIONS.RECORD_VIEW))
    return toPatientDemographicDto(p);
  const dto = toPatientClinicalDto(p);
  // Why a record is restricted is for whoever can lift it, not every clinical viewer.
  if (
    p.accessRestricted &&
    (userHasPermission(user, PERMISSIONS.CONSULTATION_MANAGE) ||
      userHasPermission(user, PERMISSIONS.HOSPITAL_CONFIG))
  ) {
    dto.restrictionReason = p.restrictionReason || "";
    dto.restrictedAt = p.restrictedAt || null;
    dto.restrictedByName = p.restrictedByName || "";
  }
  return dto;
}

export function toPatientListDto(list, user) {
  return list.map((p) => toPatientDto(p, user));
}

/** Identity banner for every role that may see the patient, allergies included (MR-04). */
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

/** Duplicate-match candidate: enough to recognise the person. */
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
