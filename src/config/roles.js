/**
 * Roles and permissions — the spine of the whole system.
 *
 * The spec's governing rule is that role decides everything: the dashboard, the
 * left menu and every route derive from the role on the account, and the UI must
 * never show a module the role cannot reach. That is a UI convenience. The real
 * enforcement is here and in `role.middleware.js`, on every request.
 *
 * Two-layer model, because the spec needs both:
 *   - ROLES carry a DEFAULT permission set (AD-02: "Roles carry module
 *     permissions. Changing a role changes what that user sees on next login.")
 *   - A user's stored `permissions` array can then be tuned per person
 *     (Flow 4 step 4: "Adjusts module permissions where the role's default is
 *     not right for this person").
 *
 * A permission a role does not own by default can still be granted to an
 * individual — but never one that is ADMIN_ONLY, and never one the granting
 * admin does not itself hold (the escalation guard in user.service.js).
 */

export const ROLES = Object.freeze({
  RECEPTIONIST: "receptionist",
  DOCTOR: "doctor",
  NURSE: "nurse",
  LAB: "lab",
  PHARMACY: "pharmacy",
  BILLING: "billing",
  INVENTORY: "inventory",
  ADMIN: "admin",
});

/** Short codes used throughout the spec's permission matrix and route table. */
export const ROLE_CODES = Object.freeze({
  [ROLES.RECEPTIONIST]: "REC",
  [ROLES.DOCTOR]: "DOC",
  [ROLES.NURSE]: "NUR",
  [ROLES.LAB]: "LAB",
  [ROLES.PHARMACY]: "PHA",
  [ROLES.BILLING]: "BIL",
  [ROLES.INVENTORY]: "INV",
  [ROLES.ADMIN]: "ADM",
});

export const ROLE_LABELS = Object.freeze({
  [ROLES.RECEPTIONIST]: "Receptionist",
  [ROLES.DOCTOR]: "Doctor",
  [ROLES.NURSE]: "Nurse",
  [ROLES.LAB]: "Laboratory Staff",
  [ROLES.PHARMACY]: "Pharmacy Staff",
  [ROLES.BILLING]: "Billing Staff",
  [ROLES.INVENTORY]: "Inventory Staff",
  [ROLES.ADMIN]: "Administrator",
});

export const PERMISSIONS = Object.freeze({
  // ---- Common ----
  DASHBOARD_VIEW: "dashboard.view",

  // ---- Front office ----
  PATIENTS_VIEW: "patients.view",
  PATIENTS_MANAGE: "patients.manage",
  APPOINTMENTS_VIEW: "appointments.view",
  APPOINTMENTS_MANAGE: "appointments.manage",
  OPD_QUEUE_MANAGE: "opd_queue.manage",

  // ---- Clinical ----
  // The clinical record is split so that "can see the patient" and "can see the
  // clinical record" are different grants. Reception and billing hold the first
  // and must never hold the second.
  RECORD_VIEW: "record.view",
  CONSULTATION_MANAGE: "consultation.manage",
  PRESCRIPTION_CREATE: "prescription.create",
  LAB_REQUEST_CREATE: "lab_request.create",
  ADMISSION_MANAGE: "admission.manage",
  DISCHARGE_MANAGE: "discharge.manage",
  ICU_ACCESS: "icu.access",

  // ---- Nursing ----
  NURSING_PATIENTS_VIEW: "nursing.patients.view",
  VITALS_RECORD: "vitals.record",
  NURSING_NOTES_MANAGE: "nursing.notes.manage",
  MEDICATION_ADMINISTER: "medication.administer",
  HANDOVER_MANAGE: "handover.manage",

  // ---- Beds ----
  BEDS_VIEW: "beds.view",
  BEDS_MANAGE: "beds.manage",

  // ---- Emergency ----
  TRIAGE_MANAGE: "triage.manage",

  // ---- Laboratory ----
  LAB_QUEUE_VIEW: "lab.queue.view",
  LAB_RESULTS_MANAGE: "lab.results.manage",
  LAB_REPORTS_VIEW: "lab.reports.view",

  // ---- Pharmacy ----
  PHARMACY_QUEUE_VIEW: "pharmacy.queue.view",
  PHARMACY_DISPENSE: "pharmacy.dispense",
  PHARMACY_STOCK_VIEW: "pharmacy.stock.view",

  // ---- Billing ----
  BILLING_VIEW: "billing.view",
  BILLING_MANAGE: "billing.manage",
  PAYMENT_RECORD: "payment.record",

  // ---- Inventory ----
  INVENTORY_VIEW: "inventory.view",
  INVENTORY_MANAGE: "inventory.manage",

  // ---- Oversight ----
  REPORTS_VIEW: "reports.view",
  AUDIT_VIEW: "audit.view",

  // ---- Administration (admin-only, never individually assignable) ----
  MANAGE_USERS: "users.manage",
  MANAGE_ROLES: "roles.manage",
  HOSPITAL_CONFIG: "hospital.config",
});

const PERMISSION_VALUES = Object.freeze(Object.values(PERMISSIONS));

/**
 * Permissions the administrator alone may hold. They are filtered out of the
 * assignable list, so an admin cannot hand user-management to a receptionist
 * "just for today" and forget.
 */
export const ADMIN_ONLY_PERMISSIONS = Object.freeze([
  PERMISSIONS.MANAGE_USERS,
  PERMISSIONS.MANAGE_ROLES,
  PERMISSIONS.HOSPITAL_CONFIG,
]);

export const ASSIGNABLE_PERMISSIONS = Object.freeze(
  PERMISSION_VALUES.filter((p) => !ADMIN_ONLY_PERMISSIONS.includes(p)),
);

const P = PERMISSIONS;

/**
 * Default grant per role — a direct transcription of the spec's permission
 * matrix (section 6). Read the CANNOT column as carefully as the CAN column:
 * the omissions are the design.
 */
export const ROLE_DEFAULT_PERMISSIONS = Object.freeze({
  // Demographic only. No clinical record, no prescriptions, no billing.
  [ROLES.RECEPTIONIST]: [
    P.DASHBOARD_VIEW,
    P.PATIENTS_VIEW,
    P.PATIENTS_MANAGE,
    P.APPOINTMENTS_VIEW,
    P.APPOINTMENTS_MANAGE,
    P.OPD_QUEUE_MANAGE,
    P.TRIAGE_MANAGE,
  ],

  // Full clinical. Explicitly NOT billing — "Billing sees what a service cost,
  // never why it was ordered" has a mirror: the doctor never sees the amount.
  //
  // No APPOINTMENTS_VIEW: section 5.2 gives the Appointment List to REC only and
  // AP-04 says a doctor "sees only their own appointments" — that is
  // /appointments/my-schedule (consultation.manage). The OPD queue stays
  // reachable through OPD_QUEUE_MANAGE (5.2 "OPD Queue: REC, DOC").
  [ROLES.DOCTOR]: [
    P.DASHBOARD_VIEW,
    P.PATIENTS_VIEW,
    P.OPD_QUEUE_MANAGE,
    P.RECORD_VIEW,
    P.CONSULTATION_MANAGE,
    P.PRESCRIPTION_CREATE,
    P.LAB_REQUEST_CREATE,
    P.LAB_REPORTS_VIEW,
    P.ADMISSION_MANAGE,
    P.DISCHARGE_MANAGE,
    P.BEDS_VIEW,
    P.TRIAGE_MANAGE,
  ],

  // Care-relevant record only. No diagnosing, no ordering, no discharge.
  [ROLES.NURSE]: [
    P.DASHBOARD_VIEW,
    P.PATIENTS_VIEW,
    P.RECORD_VIEW,
    P.NURSING_PATIENTS_VIEW,
    P.VITALS_RECORD,
    P.NURSING_NOTES_MANAGE,
    P.MEDICATION_ADMINISTER,
    P.HANDOVER_MANAGE,
    P.BEDS_VIEW,
    P.TRIAGE_MANAGE,
  ],

  // Test-relevant record only. Cannot order a test or read a treatment plan.
  [ROLES.LAB]: [
    P.DASHBOARD_VIEW,
    P.PATIENTS_VIEW,
    P.LAB_QUEUE_VIEW,
    P.LAB_RESULTS_MANAGE,
    P.LAB_REPORTS_VIEW,
  ],

  // Allergies and prescriptions only. No diagnosis detail, no price setting.
  [ROLES.PHARMACY]: [
    P.DASHBOARD_VIEW,
    P.PATIENTS_VIEW,
    P.PHARMACY_QUEUE_VIEW,
    P.PHARMACY_DISPENSE,
    P.PHARMACY_STOCK_VIEW,
  ],

  // Charges only. Never the clinical reason behind them.
  [ROLES.BILLING]: [
    P.DASHBOARD_VIEW,
    P.PATIENTS_VIEW,
    P.BILLING_VIEW,
    P.BILLING_MANAGE,
    P.PAYMENT_RECORD,
    P.REPORTS_VIEW,
  ],

  // Stock only. No patient access at all.
  [ROLES.INVENTORY]: [
    P.DASHBOARD_VIEW,
    P.INVENTORY_VIEW,
    P.INVENTORY_MANAGE,
    P.REPORTS_VIEW,
  ],

  // Governance, not clinical. The administrator manages who may see the record
  // without being able to read it — RECORD_VIEW is deliberately absent, and
  // `resolvePermissions` does NOT blanket-grant everything to admins the way a
  // simpler system would.
  //
  // No PATIENTS_VIEW and no APPOINTMENTS_VIEW either (Phase 10 sweep): section
  // 5.2 lists neither patient search nor the appointment list for ADM, section 2
  // gives the administrator "No — governance only", and the appointment payloads
  // carry each patient's allergy band. Roster reads go through HOSPITAL_CONFIG.
  [ROLES.ADMIN]: [
    P.DASHBOARD_VIEW,
    P.BEDS_VIEW,
    P.BEDS_MANAGE,
    P.BILLING_VIEW,
    P.INVENTORY_VIEW,
    P.REPORTS_VIEW,
    P.AUDIT_VIEW,
    P.MANAGE_USERS,
    P.MANAGE_ROLES,
    P.HOSPITAL_CONFIG,
  ],
});

/**
 * Permissions no administrator may grant themselves or anyone else, because
 * holding them would let governance read the clinical record it governs.
 *
 * This is the one place this system deliberately departs from the reference
 * architecture it is modelled on, where `role === admin` short-circuits every
 * check. Here an administrator is a role like any other: powerful over accounts
 * and configuration, blind to clinical content. Section 6.8 of the spec is
 * explicit — "CANNOT read patient clinical records" — and a blanket admin pass
 * would quietly violate it on every route.
 */
export const CLINICAL_PERMISSIONS = Object.freeze([
  P.RECORD_VIEW,
  P.CONSULTATION_MANAGE,
  P.PRESCRIPTION_CREATE,
  P.LAB_REQUEST_CREATE,
  P.LAB_RESULTS_MANAGE,
  P.PHARMACY_DISPENSE,
  P.VITALS_RECORD,
  P.NURSING_NOTES_MANAGE,
  P.MEDICATION_ADMINISTER,
  P.ICU_ACCESS,
]);

export function isValidRole(role) {
  return Object.values(ROLES).includes(role);
}

export function isValidPermission(permission) {
  return PERMISSION_VALUES.includes(permission);
}

/** The default grant for a role, or an empty list for an unknown role. */
export function defaultPermissionsFor(role) {
  return [...(ROLE_DEFAULT_PERMISSIONS[role] || [])];
}

/**
 * What this user actually holds.
 *
 * The stored `permissions` array is authoritative — it is written from the role
 * default at creation and whenever the role changes, then tuned per person. No
 * role short-circuit: see CLINICAL_PERMISSIONS above for why.
 */
export function resolvePermissions(user) {
  if (!user) return [];
  return Array.isArray(user.permissions) ? user.permissions : [];
}

export function userHasPermission(user, permission) {
  if (!user) return false;
  return resolvePermissions(user).includes(permission);
}

/** Does this user hold every permission in the list? */
export function userHasAllPermissions(user, permissions) {
  const held = resolvePermissions(user);
  return permissions.every((p) => held.includes(p));
}

export { PERMISSION_VALUES };
