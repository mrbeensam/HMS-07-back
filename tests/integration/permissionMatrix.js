/**
 * Phase 10 permission matrix: every route with the roles whose default permissions pass its gate.
 * Hand-written on purpose; deriving it from the route files would test code against itself.
 *
 * Entry: method/path as Express registers them; allow = roles that must not get 401/403;
 * denyCode = { role: code } for a domain 403; params = { param: "@fixture" }; body (default {});
 * spec = source line ("5.x" screen access, "6.x" CAN/CANNOT in HMS_User_Stories_and_Flows, or "HMS: <ref>").
 */

export const REC = "receptionist";
export const DOC = "doctor";
export const NUR = "nurse";
export const LAB = "lab";
export const PHA = "pharmacy";
export const BIL = "billing";
export const INV = "inventory";
export const ADM = "admin";

export const ROLE_ORDER = [REC, DOC, NUR, LAB, PHA, BIL, INV, ADM];
const ALL = ROLE_ORDER;

/** A well-formed ObjectId nothing in the database has. */
export const MISSING_ID = "5f00000000000000000000aa";

const V = "/api/v1";

export const MATRIX = [
  // ---- Platform ------------------------------------------------------------
  {
    method: "GET",
    path: "/health",
    allow: ALL,
    spec: "HMS: liveness probe, public, no data",
  },
  {
    method: "GET",
    path: `${V}`,
    allow: ALL,
    spec: "HMS: API name/version, public",
  },

  // ---- 5.1 Authentication & common ----------------------------------------
  {
    method: "POST",
    path: `${V}/auth/hospitals`,
    allow: ALL,
    spec: "5.1 Login: Public (hospital picker before sign-in)",
  },
  {
    method: "POST",
    path: `${V}/auth/login`,
    allow: ALL,
    spec: "5.1 Login: Public",
  },
  {
    method: "POST",
    path: `${V}/auth/refresh`,
    allow: ALL,
    spec: "5.1 Login: Public (token rotation)",
  },
  {
    method: "POST",
    path: `${V}/auth/logout`,
    allow: ALL,
    spec: "5.1 Login: Public (revokes a refresh token)",
  },
  {
    method: "POST",
    path: `${V}/auth/forgot-password`,
    allow: ALL,
    spec: "5.1 Forgot Password: Public",
  },
  {
    method: "POST",
    path: `${V}/auth/reset-password`,
    allow: ALL,
    spec: "5.1 Reset Password: Public",
  },
  {
    method: "POST",
    path: `${V}/auth/register/code`,
    allow: ALL,
    spec: "HMS: hospital self-registration, email code, Public",
  },
  {
    method: "POST",
    path: `${V}/auth/register`,
    allow: ALL,
    spec: "HMS: hospital self-registration, Public (creates a pending hospital)",
  },
  {
    method: "POST",
    path: `${V}/auth/change-password`,
    allow: ALL,
    spec: "5.1 Change Password: All roles (AC-03)",
  },
  {
    method: "GET",
    path: `${V}/auth/me`,
    allow: ALL,
    spec: "5.1 My Profile: All roles",
  },
  {
    method: "GET",
    path: `${V}/auth/sessions`,
    allow: ALL,
    spec: "5.1 My Profile: All roles (own sessions)",
  },
  {
    method: "POST",
    path: `${V}/auth/sessions/sign-out-others`,
    allow: ALL,
    spec: "5.1 My Profile: All roles (own sessions)",
  },
  {
    method: "DELETE",
    path: `${V}/auth/sessions/:id`,
    allow: ALL,
    params: { id: "@missing" },
    spec: "5.1 My Profile: All roles (own sessions)",
  },
  {
    method: "GET",
    path: `${V}/dashboard/summary`,
    allow: ALL,
    spec: "5.1 Dashboard: All roles — layout by role (AC-02)",
  },

  // ---- Hospital configuration ---------------------------------------------
  {
    method: "GET",
    path: `${V}/hospital`,
    allow: ALL,
    spec: "HMS: hospital name/logo on every screen and slip; no patient data",
  },
  {
    method: "PATCH",
    path: `${V}/hospital`,
    allow: [ADM],
    spec: "5.5 Hospital Configuration: ADM",
  },
  {
    method: "GET",
    path: `${V}/departments`,
    allow: ALL,
    spec: "HMS: department labels on every screen; 6.8 configure departments",
  },
  {
    method: "POST",
    path: `${V}/departments`,
    allow: [ADM],
    spec: "6.8 CAN Configure departments",
  },
  {
    method: "GET",
    path: `${V}/departments/:id`,
    allow: ALL,
    params: { id: "@department" },
    spec: "HMS: department labels; no patient data",
  },
  {
    method: "PATCH",
    path: `${V}/departments/:id`,
    allow: [ADM],
    params: { id: "@missing" },
    spec: "6.8 CAN Configure departments",
  },
  {
    method: "DELETE",
    path: `${V}/departments/:id`,
    allow: [ADM],
    params: { id: "@missing" },
    spec: "6.8 CAN Configure departments (deactivates, never deletes)",
  },
  {
    method: "POST",
    path: `${V}/departments/:id/activate`,
    allow: [ADM],
    params: { id: "@missing" },
    spec: "6.8 CAN Configure departments",
  },

  // ---- Beds (5.3 Bed Management: DOC, NUR, ADM) ---------------------------
  {
    method: "GET",
    path: `${V}/beds/wards`,
    allow: [DOC, NUR, ADM],
    spec: "5.3 Bed Management: DOC, NUR, ADM",
  },
  {
    method: "POST",
    path: `${V}/beds/wards`,
    allow: [ADM],
    spec: "6.8 CAN Configure wards",
  },
  {
    method: "PATCH",
    path: `${V}/beds/wards/:id`,
    allow: [ADM],
    params: { id: "@missing" },
    spec: "6.8 CAN Configure wards",
  },
  {
    method: "GET",
    path: `${V}/beds/rooms`,
    allow: [DOC, NUR, ADM],
    spec: "5.3 Bed Management: DOC, NUR, ADM",
  },
  {
    method: "POST",
    path: `${V}/beds/rooms`,
    allow: [ADM],
    spec: "6.8 CAN Configure rooms",
  },
  {
    method: "GET",
    path: `${V}/beds/board`,
    allow: [DOC, NUR, ADM],
    spec: "5.3 Bed Management: DOC, NUR, ADM (counts per ward, no patients)",
  },
  {
    method: "GET",
    path: `${V}/beds/selectable`,
    allow: [DOC, NUR, ADM],
    spec: "5.3 Bed Management: DOC, NUR, ADM",
  },
  {
    method: "GET",
    path: `${V}/beds`,
    allow: [DOC, NUR, ADM],
    spec: "5.3 Bed Management: DOC, NUR, ADM",
  },
  {
    method: "POST",
    path: `${V}/beds`,
    allow: [ADM],
    spec: "6.8 CAN Configure beds",
  },
  {
    method: "POST",
    path: `${V}/beds/bulk`,
    allow: [ADM],
    spec: "6.8 CAN Configure beds",
  },
  {
    method: "PATCH",
    path: `${V}/beds/:id/status`,
    allow: [ADM],
    params: { id: "@missing" },
    spec: "6.8 CAN Configure beds (maintenance only; 7.3 occupancy is never set by hand)",
  },
  {
    method: "PATCH",
    path: `${V}/beds/:id`,
    allow: [ADM],
    params: { id: "@missing" },
    spec: "6.8 CAN Configure beds (charge and equipment; the number is fixed) — HMS: PHASES 13",
  },
  {
    method: "PATCH",
    path: `${V}/beds/rooms/:id`,
    allow: [ADM],
    params: { id: "@missing" },
    spec: "6.8 CAN Configure rooms — HMS: PHASES 13",
  },

  // ---- Users (5.5 User Management: ADM) -----------------------------------
  {
    method: "GET",
    path: `${V}/users/doctors`,
    allow: [REC, DOC, NUR, ADM],
    spec: "AP-01 department filters the doctor list (REC); HMS: PHASES 8 ED doctor picker (DOC, NUR); admission consultant (DOC)",
  },
  {
    method: "GET",
    path: `${V}/users/nurses`,
    allow: [DOC, NUR, ADM],
    spec: "HMS: PHASES 13 NU-01 assigning a nurse by name on the ward (names and designations only)",
  },
  {
    method: "GET",
    path: `${V}/users/permissions`,
    allow: [ADM],
    spec: "5.5 Roles & Permissions: ADM",
  },
  {
    method: "GET",
    path: `${V}/users`,
    allow: [ADM],
    spec: "5.5 User Management: ADM",
  },
  {
    method: "POST",
    path: `${V}/users`,
    allow: [ADM],
    spec: "6.8 CAN Create users",
  },
  {
    method: "GET",
    path: `${V}/users/:id`,
    allow: [ADM],
    params: { id: "@user" },
    spec: "5.5 Create / Edit User: ADM",
  },
  {
    method: "PATCH",
    path: `${V}/users/:id`,
    allow: [ADM],
    params: { id: "@missing" },
    spec: "6.8 CAN Edit users, assign roles and adjust permissions",
  },
  {
    method: "DELETE",
    path: `${V}/users/:id`,
    allow: [ADM],
    params: { id: "@missing" },
    spec: "6.8 CAN Deactivate users (DELETE deactivates; 6.8 CANNOT delete a user)",
  },
  {
    method: "POST",
    path: `${V}/users/:id/activate`,
    allow: [ADM],
    params: { id: "@missing" },
    spec: "6.8 CAN Activate users",
  },
  {
    method: "POST",
    path: `${V}/users/:id/reset-credential`,
    allow: [ADM],
    params: { id: "@missing" },
    spec: "6.8 CAN Reset user credentials",
  },

  // ---- Roles (US-04, User Stories v1.0: permissions configured at role level) ----
  {
    method: "GET",
    path: `${V}/roles`,
    allow: [ADM],
    spec: "5.5 Roles & Permissions: ADM; US-04 configure permissions at role level",
  },
  {
    method: "PUT",
    path: `${V}/roles/:role`,
    allow: [ADM],
    params: { role: "@missing" },
    spec: "5.5 Roles & Permissions: ADM; 6.8 CANNOT grant beyond their own access (role.service)",
  },
  {
    method: "POST",
    path: `${V}/roles/:role/reset`,
    allow: [ADM],
    params: { role: "@missing" },
    spec: "5.5 Roles & Permissions: ADM",
  },

  // ---- Patients (5.2) -----------------------------------------------------
  {
    method: "POST",
    path: `${V}/patients/check-duplicates`,
    allow: [REC],
    spec: "5.2 Register Patient: REC (RG-01)",
  },
  {
    method: "GET",
    path: `${V}/patients/by-patient-id/:patientId`,
    allow: [REC, DOC, NUR, LAB, PHA, BIL],
    params: { patientId: "@patientCode" },
    spec: "5.2 Patient Search: REC, DOC, NUR, LAB, PHA, BIL (lookup by quoted ID; BIL gets the demographic shape only)",
  },
  {
    method: "GET",
    path: `${V}/patients/scan/:code`,
    allow: [REC, DOC, NUR, LAB, PHA],
    params: { code: "@patientCode" },
    spec: "HMS: PHASES 9 scanning — identity band; billing and administration deliberately excluded",
  },
  {
    method: "GET",
    path: `${V}/patients`,
    allow: [REC, DOC, NUR, LAB, PHA, BIL],
    spec: "5.2 Patient Search: REC, DOC, NUR, LAB, PHA, BIL",
  },
  {
    method: "POST",
    path: `${V}/patients`,
    allow: [REC],
    spec: "5.2 Register Patient: REC; 6.1 CAN register; 6.2 CANNOT register a new patient",
  },
  {
    method: "GET",
    path: `${V}/patients/:id`,
    allow: [REC, DOC, NUR, LAB, PHA, BIL],
    params: { id: "@patient" },
    spec: "5.2 Patient Summary: REC, DOC, NUR, LAB, PHA. BIL: HMS deviation — same demographic shape as the search row 5.2 grants it",
  },
  {
    method: "GET",
    path: `${V}/patients/:id/banner`,
    allow: [REC, DOC, NUR, LAB, PHA],
    params: { id: "@patient" },
    spec: "Section 2: BIL 'charges only', ADM 'governance only' — the band carries allergies; 6.5 PHA CAN see allergies",
  },
  {
    method: "PATCH",
    path: `${V}/patients/:id`,
    allow: [REC],
    params: { id: "@missing" },
    spec: "6.1 CAN register/demographics; 6.2 CANNOT edit demographics",
  },
  {
    method: "PUT",
    path: `${V}/patients/:id/allergies`,
    allow: [REC, DOC, NUR],
    params: { id: "@missing" },
    spec: "HMS: CLINICAL_SAFETY §2 allergy status recorded by the desk, doctor or nurse (not a 6.x CANNOT)",
  },

  // ---- Appointments (5.2) -------------------------------------------------
  {
    method: "GET",
    path: `${V}/appointments/roster`,
    allow: [REC, ADM],
    spec: "HMS: PHASES 2 duty roster — read to book (REC), built by administration (ADM)",
  },
  {
    method: "POST",
    path: `${V}/appointments/roster`,
    allow: [ADM],
    spec: "HMS: PHASES 2 duty roster is configuration (6.8)",
  },
  {
    method: "PATCH",
    path: `${V}/appointments/roster/:id`,
    allow: [ADM],
    params: { id: "@missing" },
    spec: "HMS: PHASES 2 duty roster is configuration (6.8)",
  },
  {
    method: "DELETE",
    path: `${V}/appointments/roster/:id`,
    allow: [ADM],
    params: { id: "@missing" },
    spec: "HMS: PHASES 2 duty roster is configuration (6.8)",
  },
  {
    method: "GET",
    path: `${V}/appointments/exceptions`,
    allow: [REC, DOC, ADM],
    spec: "HMS: PHASES 2 roster leave — the desk books around it, a doctor declares their own, admin configures",
  },
  {
    method: "POST",
    path: `${V}/appointments/exceptions`,
    allow: [DOC, ADM],
    spec: "HMS: PHASES 2 roster leave — a doctor declares their own absence",
  },
  {
    method: "DELETE",
    path: `${V}/appointments/exceptions/:id`,
    allow: [DOC, ADM],
    params: { id: "@missing" },
    spec: "HMS: PHASES 2 roster leave",
  },
  {
    method: "GET",
    path: `${V}/appointments/availability`,
    allow: [REC],
    spec: "5.2 Book Appointment: REC (AP-01 only free slots)",
  },
  {
    method: "GET",
    path: `${V}/appointments/doctors-available`,
    allow: [REC],
    spec: "5.2 Book Appointment: REC",
  },
  {
    method: "GET",
    path: `${V}/appointments/queue`,
    allow: [REC, DOC],
    spec: "5.2 OPD Queue: REC, DOC",
  },
  {
    method: "GET",
    path: `${V}/appointments/my-schedule`,
    allow: [DOC],
    spec: "5.2 My Appointments: DOC (AP-04 only their own)",
  },
  {
    method: "GET",
    path: `${V}/appointments/stale`,
    allow: [REC],
    spec: "5.2 Appointment List: REC (AP-03)",
  },
  {
    method: "GET",
    path: `${V}/appointments`,
    allow: [REC],
    spec: "5.2 Appointment List: REC",
  },
  {
    method: "POST",
    path: `${V}/appointments`,
    allow: [REC],
    spec: "5.2 Book Appointment: REC; 6.1 CAN book",
  },
  {
    method: "POST",
    path: `${V}/appointments/walk-in`,
    allow: [REC],
    spec: "6.1 CAN manage the OPD queue / book",
  },
  {
    method: "GET",
    path: `${V}/appointments/:id`,
    allow: [REC],
    params: { id: "@appointment" },
    spec: "5.2 Appointment List / Reschedule: REC",
  },
  {
    method: "POST",
    path: `${V}/appointments/:id/reschedule`,
    allow: [REC],
    params: { id: "@missing" },
    spec: "5.2 Reschedule Appointment: REC; 6.1 CAN reschedule",
  },
  {
    method: "POST",
    path: `${V}/appointments/:id/cancel`,
    allow: [REC],
    params: { id: "@missing" },
    spec: "6.1 CAN cancel appointments",
  },
  {
    method: "POST",
    path: `${V}/appointments/:id/arrived`,
    allow: [REC, DOC],
    params: { id: "@missing" },
    spec: "5.2 OPD Queue: REC, DOC; 6.1 CAN mark patients arrived",
  },
  {
    method: "POST",
    path: `${V}/appointments/:id/no-show`,
    allow: [REC, DOC],
    params: { id: "@missing" },
    spec: "5.2 OPD Queue: REC, DOC",
  },

  // ---- Consultations (5.3) ------------------------------------------------
  {
    method: "GET",
    path: `${V}/consultations/my-drafts`,
    allow: [DOC],
    spec: "5.3 OPD Consultation: DOC",
  },
  {
    method: "GET",
    path: `${V}/consultations/context/:patientId`,
    allow: [DOC, NUR],
    params: { patientId: "@patient" },
    spec: "6.2 CAN open the record (OP-01); 6.3 CAN read the doctor's instructions",
  },
  {
    method: "GET",
    path: `${V}/consultations`,
    allow: [DOC, NUR],
    spec: "6.2 CAN open the record; 6.3 CAN read the doctor's instructions",
  },
  {
    method: "POST",
    path: `${V}/consultations`,
    allow: [DOC],
    spec: "5.3 OPD Consultation: DOC; 6.2 CAN record symptoms/diagnosis; 6.3 CANNOT diagnose; 6.8 CANNOT create clinical entries",
  },
  {
    method: "GET",
    path: `${V}/consultations/:id`,
    allow: [DOC, NUR],
    params: { id: "@consultation" },
    spec: "6.2 CAN open the record; 6.3 CAN read the doctor's instructions",
  },
  {
    method: "PATCH",
    path: `${V}/consultations/:id`,
    allow: [DOC],
    params: { id: "@missing" },
    spec: "6.2 CAN record (draft only — 6.2 CANNOT edit once saved, service-enforced)",
  },
  {
    method: "POST",
    path: `${V}/consultations/:id/sign`,
    allow: [DOC],
    params: { id: "@missing" },
    spec: "6.2 CAN record; 7.3 a saved consultation is immutable",
  },
  {
    method: "POST",
    path: `${V}/consultations/:id/addendum`,
    allow: [DOC],
    params: { id: "@missing" },
    spec: "6.2 CAN add clinical notes; 7.3 corrections as a new note",
  },

  // ---- Admissions (5.3) ---------------------------------------------------
  {
    method: "GET",
    path: `${V}/admissions/my-patients`,
    allow: [NUR],
    spec: "5.4 My Patients (Nursing): NUR; 6.3 CAN see patients assigned for the shift",
  },
  {
    method: "GET",
    path: `${V}/admissions/requests`,
    allow: [DOC],
    spec: "US-17 authorised admission staff access the recommendation; 5.3 Admit Patient: DOC",
  },
  {
    method: "POST",
    path: `${V}/admissions/requests/:consultationId/close`,
    allow: [DOC],
    params: { consultationId: "@missing" },
    spec: "US-17; 5.3 Admit Patient: DOC; 6.1 CANNOT admit",
  },
  {
    method: "GET",
    path: `${V}/admissions`,
    allow: [DOC, NUR],
    spec: "5.3 Admitted Patients: DOC, NUR",
  },
  {
    method: "POST",
    path: `${V}/admissions`,
    allow: [DOC],
    spec: "5.3 Admit Patient: DOC; 6.2 CAN admit; 6.1 CANNOT admit",
  },
  {
    method: "GET",
    path: `${V}/admissions/:id`,
    allow: [DOC, NUR],
    params: { id: "@admission" },
    spec: "5.3 Admitted Patients: DOC, NUR",
  },
  {
    method: "POST",
    path: `${V}/admissions/:id/transfer`,
    allow: [DOC],
    params: { id: "@missing" },
    spec: "6.2 CAN transfer",
  },
  {
    method: "POST",
    path: `${V}/admissions/:id/discharge`,
    allow: [DOC],
    params: { id: "@missing" },
    spec: "5.3 Discharge Patient: DOC; 6.2 CAN discharge; 6.1/6.3 CANNOT discharge",
  },
  {
    method: "POST",
    path: `${V}/admissions/:id/nurse`,
    allow: [DOC, NUR],
    params: { id: "@missing" },
    spec: "HMS: charge nurse assigns the ward nurse (NU-01 assignment); not a treatment plan change",
  },
  {
    method: "POST",
    path: `${V}/admissions/:id/news2-scale`,
    allow: [DOC],
    params: { id: "@missing" },
    spec: "6.2 CAN prescribe; CLINICAL_SAFETY §12 Scale 2 is prescribed; 6.3 CANNOT change a treatment plan",
  },

  // ---- Nursing (5.4) ------------------------------------------------------
  {
    method: "POST",
    path: `${V}/nursing/observations`,
    allow: [NUR],
    spec: "5.4 Record Vitals: NUR; 6.3 CAN record vital signs",
  },
  {
    method: "GET",
    path: `${V}/nursing/observations`,
    allow: [DOC, NUR],
    spec: "6.3 CAN record vitals; 7.3 flagged readings surface to the treating doctor",
  },
  {
    method: "GET",
    path: `${V}/nursing/escalations`,
    allow: [DOC, NUR],
    spec: "6.3 CAN flag abnormal readings; 7.3 surfaced to the treating doctor",
  },
  {
    method: "POST",
    path: `${V}/nursing/escalations/:id/acknowledge`,
    allow: [DOC],
    params: { id: "@missing" },
    spec: "HMS: CLINICAL_SAFETY §13 an escalation is closed by someone who can act, never its raiser",
  },
  {
    method: "POST",
    path: `${V}/nursing/notes`,
    allow: [NUR],
    spec: "5.4 Nursing Notes: NUR; 6.3 CAN add care notes",
  },
  {
    method: "GET",
    path: `${V}/nursing/notes`,
    allow: [DOC, NUR],
    spec: "6.3 CAN add care notes; 6.2 full record",
  },
  {
    method: "GET",
    path: `${V}/nursing/drug-round`,
    allow: [DOC, NUR],
    spec: "5.4 Medication Administration: NUR; 6.2 full record",
  },
  {
    method: "POST",
    path: `${V}/nursing/administrations`,
    allow: [NUR],
    spec: "5.4 Medication Administration: NUR; 6.3 CAN record medication administered",
  },
  {
    method: "POST",
    path: `${V}/nursing/handovers`,
    allow: [NUR],
    spec: "HMS: PHASES 4 SBAR shift handover (NU-05)",
  },
  {
    method: "GET",
    path: `${V}/nursing/handovers`,
    allow: [DOC, NUR],
    spec: "HMS: PHASES 4 SBAR shift handover (NU-05)",
  },
  {
    method: "POST",
    path: `${V}/nursing/handovers/:id/receive`,
    allow: [NUR],
    params: { id: "@missing" },
    spec: "HMS: PHASES 4 SBAR shift handover (NU-05)",
  },
  {
    method: "GET",
    path: `${V}/nursing/bedside/:id`,
    allow: [DOC, NUR],
    params: { id: "@admission" },
    spec: "5.3 ICU / IP-04 bedside chart: DOC, NUR",
  },

  // ---- Laboratory (5.4) ---------------------------------------------------
  {
    method: "GET",
    path: `${V}/laboratory/tests`,
    allow: [DOC, LAB, ADM],
    spec: "5.3 Request Lab Test: DOC; 5.4 Test Queue: LAB; 6.8 configure (prices shown only to billing/admin)",
  },
  {
    method: "POST",
    path: `${V}/laboratory/tests`,
    allow: [ADM],
    spec: "6.4 CANNOT access admin functions (catalogue carries price); PHASES 6 prices by administration",
  },
  {
    method: "POST",
    path: `${V}/laboratory/tests/load-standard`,
    allow: [ADM],
    spec: "6.8 hospital configuration; 6.4 CANNOT access admin functions",
  },
  {
    method: "PATCH",
    path: `${V}/laboratory/tests/:id`,
    allow: [ADM],
    params: { id: "@missing" },
    spec: "6.4 CANNOT access admin functions; PHASES 6 prices by administration",
  },
  {
    method: "GET",
    path: `${V}/laboratory/queue`,
    allow: [LAB],
    spec: "5.4 Test Queue: LAB; 6.4 CAN see the queue with urgency",
  },
  {
    method: "GET",
    path: `${V}/laboratory/inbox`,
    allow: [DOC, LAB],
    spec: "5.4 Lab Reports: LAB, DOC",
  },
  {
    method: "POST",
    path: `${V}/laboratory/orders`,
    allow: [DOC],
    spec: "5.3 Request Lab Test: DOC; 6.2 CAN order; 6.1/6.3/6.4 CANNOT order tests",
  },
  {
    method: "GET",
    path: `${V}/laboratory/orders/:id`,
    allow: [DOC, LAB],
    params: { id: "@labOrder" },
    spec: "5.4 Enter Test Results: LAB; Lab Reports: LAB, DOC",
  },
  {
    method: "POST",
    path: `${V}/laboratory/orders/:id/stage`,
    allow: [LAB],
    params: { id: "@missing" },
    spec: "6.4 CAN move a test through its stages",
  },
  {
    method: "PUT",
    path: `${V}/laboratory/orders/:id/results`,
    allow: [LAB],
    params: { id: "@missing" },
    spec: "5.4 Enter Test Results: LAB; 6.4 CAN enter results; 6.2 CANNOT enter results; 6.8 CANNOT create results",
  },
  {
    method: "POST",
    path: `${V}/laboratory/orders/:id/reject-sample`,
    allow: [LAB],
    params: { id: "@missing" },
    spec: "6.4 CAN move a test through its stages (PHASES 5 sanctioned step back)",
  },
  {
    method: "POST",
    path: `${V}/laboratory/orders/:id/communications`,
    allow: [LAB],
    params: { id: "@missing" },
    spec: "6.4 CAN complete and report; PHASES 5 critical-value call",
  },
  {
    method: "POST",
    path: `${V}/laboratory/orders/:id/cancel`,
    allow: [DOC],
    params: { id: "@missing" },
    spec: "6.2 CAN order tests; 6.4 CANNOT change the test requested",
  },
  {
    method: "POST",
    path: `${V}/laboratory/orders/:id/review`,
    allow: [DOC],
    params: { id: "@missing" },
    spec: "5.4 Lab Reports: DOC",
  },
  {
    method: "POST",
    path: `${V}/laboratory/orders/:id/acknowledge`,
    allow: [DOC],
    params: { id: "@missing" },
    spec: "HMS: PHASES 5 critical value acknowledged by a clinician who can act",
  },

  // ---- Pharmacy (5.4) -----------------------------------------------------
  {
    method: "GET",
    path: `${V}/pharmacy/queue`,
    allow: [PHA],
    spec: "5.4 Prescription Queue: PHA; 6.5 CAN see prescriptions waiting",
  },
  {
    method: "GET",
    path: `${V}/pharmacy/prescriptions/:id/dispense-context`,
    allow: [PHA],
    params: { id: "@prescription" },
    spec: "5.4 Dispense Medicine: PHA; 6.5 CAN see allergies, availability",
  },
  {
    method: "POST",
    path: `${V}/pharmacy/prescriptions/:id/dispense`,
    allow: [PHA],
    params: { id: "@missing" },
    spec: "5.4 Dispense Medicine: PHA; 6.2 CANNOT dispense",
  },
  {
    method: "GET",
    path: `${V}/pharmacy/prescriptions/:id/dispensings`,
    allow: [DOC, NUR, PHA],
    params: { id: "@prescription" },
    spec: "6.5 dispensing record; 6.2 full record; 6.3 read instructions/medication",
  },

  // ---- Inventory (5.5) ----------------------------------------------------
  {
    method: "GET",
    path: `${V}/inventory/items`,
    allow: [PHA, INV, ADM],
    spec: "5.5 Inventory: INV; 5.4 Medicine Stock: PHA; 5.5 Low Stock: ADM + PHASES 6 admin prices items",
  },
  {
    method: "POST",
    path: `${V}/inventory/items`,
    allow: [INV, ADM],
    spec: "PRD 5.16 add inventory items; 6.7 CANNOT change pricing (service: PRICE_NOT_ALLOWED)",
  },
  {
    method: "GET",
    path: `${V}/inventory/items/:id`,
    allow: [PHA, INV, ADM],
    params: { id: "@item" },
    spec: "5.5 Inventory: INV; 5.4 Medicine Stock: PHA; 6.7 CAN track batch and expiry",
  },
  {
    method: "PATCH",
    path: `${V}/inventory/items/:id`,
    allow: [INV, ADM],
    params: { id: "@missing" },
    spec: "6.7 CANNOT change item pricing (service 403); 6.5 CANNOT set medicine prices",
  },
  {
    method: "GET",
    path: `${V}/inventory/suppliers`,
    allow: [PHA, INV, ADM],
    spec: "6.7 CAN receive against supplier; 6.5 CAN record stock received",
  },
  {
    method: "POST",
    path: `${V}/inventory/suppliers`,
    allow: [INV, ADM],
    spec: "PRD 5.16 maintain supplier information (no rate fields — 6.7)",
  },
  {
    method: "POST",
    path: `${V}/inventory/receipts`,
    allow: [PHA, INV],
    spec: "5.5 Record Stock Received: INV; 6.5 CAN record stock received",
  },
  {
    method: "POST",
    path: `${V}/inventory/issues`,
    allow: [PHA, INV],
    spec: "5.5 Record Stock Issued: INV (PHA: pharmacy location only, PHASES 6)",
  },
  {
    method: "POST",
    path: `${V}/inventory/disposals`,
    allow: [PHA, INV],
    spec: "HMS: PHASES 6 disposal with a recorded reason (not an adjustment — 6.5/6.7)",
  },
  {
    method: "GET",
    path: `${V}/inventory/low-stock`,
    allow: [PHA, INV, ADM],
    spec: "5.5 Low Stock Alerts: INV, ADM; 6.5 CAN check availability",
  },
  {
    method: "GET",
    path: `${V}/inventory/movements`,
    allow: [PHA, INV, ADM],
    spec: "6.7 CAN see movement history",
  },

  // ---- Billing (5.5) ------------------------------------------------------
  {
    method: "GET",
    path: `${V}/billing/settings`,
    allow: [BIL, ADM],
    spec: "5.5 Bills: BIL; 6.8 configuration",
  },
  {
    method: "PUT",
    path: `${V}/billing/settings`,
    allow: [ADM],
    spec: "6.6 CANNOT change rates",
  },
  {
    method: "GET",
    path: `${V}/billing/tariff`,
    allow: [BIL, ADM],
    spec: "5.5 Generate Bill: BIL; 6.2 CANNOT see billing rates",
  },
  {
    method: "POST",
    path: `${V}/billing/tariff`,
    allow: [ADM],
    spec: "6.6 CANNOT change consultation rates",
  },
  {
    method: "PATCH",
    path: `${V}/billing/tariff/:id`,
    allow: [ADM],
    params: { id: "@missing" },
    spec: "6.6 CANNOT change consultation rates",
  },
  {
    method: "GET",
    path: `${V}/billing/preview/:patientId`,
    allow: [BIL],
    params: { patientId: "@patient" },
    spec: "5.5 Generate Bill: BIL; 6.6 CAN generate from compiled charges",
  },
  {
    method: "GET",
    path: `${V}/billing/outstanding`,
    allow: [BIL, ADM],
    spec: "5.5 Outstanding Bills: BIL, ADM",
  },
  {
    method: "GET",
    path: `${V}/billing/bills`,
    allow: [BIL, ADM],
    spec: "5.5 Bills: BIL. ADM: HMS — PHASES 7 discount approval needs the bill (6.6 recorded approval)",
  },
  {
    method: "POST",
    path: `${V}/billing/bills`,
    allow: [BIL],
    spec: "5.5 Generate Bill: BIL; 6.1 CANNOT generate bills",
  },
  {
    method: "GET",
    path: `${V}/billing/bills/:id`,
    allow: [BIL, ADM],
    params: { id: "@bill" },
    spec: "5.5 Bills: BIL. ADM: HMS — PHASES 7 discount approval",
  },
  {
    method: "POST",
    path: `${V}/billing/bills/:id/refresh`,
    allow: [BIL],
    params: { id: "@missing" },
    spec: "6.6 CAN generate from compiled charges",
  },
  {
    method: "POST",
    path: `${V}/billing/bills/:id/services`,
    allow: [BIL],
    params: { id: "@missing" },
    spec: "6.6 CAN generate bills (tariff procedures, no typed amounts)",
  },
  {
    method: "POST",
    path: `${V}/billing/bills/:id/lines/:lineId/remove`,
    allow: [BIL],
    params: { id: "@missing", lineId: "@missing" },
    spec: "6.6 draft only; CANNOT alter charges after finalising (service)",
  },
  {
    method: "POST",
    path: `${V}/billing/bills/:id/discount`,
    allow: [BIL],
    params: { id: "@missing" },
    spec: "6.6 CANNOT apply a discount without recorded approval — request only",
  },
  {
    method: "POST",
    path: `${V}/billing/bills/:id/discount/decision`,
    allow: [ADM],
    params: { id: "@missing" },
    spec: "6.6 recorded approval — PHASES 7 two-person rule",
  },
  {
    method: "POST",
    path: `${V}/billing/bills/:id/finalise`,
    allow: [BIL],
    params: { id: "@missing" },
    spec: "6.6 CAN generate bills; 7.2 Draft → Finalised",
  },
  {
    method: "POST",
    path: `${V}/billing/bills/:id/cancel`,
    allow: [BIL],
    params: { id: "@missing" },
    spec: "HMS: PHASES 7 cancel a draft (6.6 CANNOT delete a bill — draft voided, kept)",
  },
  {
    method: "POST",
    path: `${V}/billing/bills/:id/payments`,
    allow: [BIL],
    params: { id: "@missing" },
    spec: "5.5 Record Payment: BIL; 6.6 CAN record payment; 6.1 CANNOT collect payment",
  },
  {
    method: "POST",
    path: `${V}/billing/payments/:paymentId/void`,
    allow: [BIL],
    params: { paymentId: "@missing" },
    spec: "HMS: PHASES 7 void with a reason (6.6 CANNOT delete a payment record)",
  },
  {
    method: "GET",
    path: `${V}/billing/payments/:paymentId/receipt`,
    allow: [BIL, ADM],
    params: { paymentId: "@missing" },
    spec: "5.5 Receipt: BIL; ADM alongside Outstanding Bills",
  },
  {
    method: "POST",
    path: `${V}/billing/bills/:id/credit-notes`,
    allow: [BIL],
    params: { id: "@missing" },
    spec: "HMS: PHASES 13 correcting a finalised bill (6.6 CANNOT change charges once finalised)",
  },
  {
    method: "POST",
    path: `${V}/billing/bills/:id/credit-notes/:creditNoteId/decision`,
    allow: [ADM],
    params: { id: "@missing", creditNoteId: "@missing" },
    spec: "6.6 recorded approval — the PHASES 7 two-person rule, applied to credit notes (PHASES 13)",
  },
  {
    method: "POST",
    path: `${V}/billing/bills/:id/refunds`,
    allow: [BIL],
    params: { id: "@missing" },
    spec: "6.6 CAN record payment — and pay back a credit (PHASES 13)",
  },
  {
    method: "GET",
    path: `${V}/billing/refunds/:refundId/receipt`,
    allow: [BIL, ADM],
    params: { refundId: "@missing" },
    spec: "5.5 Receipt: BIL; ADM alongside Outstanding Bills (refund slip, PHASES 13)",
  },

  // ---- Emergency (HMS: PHASES 8) ------------------------------------------
  {
    method: "GET",
    path: `${V}/emergency/meta`,
    allow: [REC, DOC, NUR],
    spec: "HMS: PHASES 8 emergency department (reception registers, nurse/doctor triage)",
  },
  {
    method: "GET",
    path: `${V}/emergency/board`,
    allow: [REC, DOC, NUR],
    spec: "HMS: PHASES 8 — reception sees acuity, not reasoning (CLINICAL_SAFETY §22)",
  },
  {
    method: "POST",
    path: `${V}/emergency/esi/preview`,
    allow: [DOC, NUR],
    spec: "HMS: PHASES 8 triage is a clinical act",
  },
  {
    method: "POST",
    path: `${V}/emergency/visits`,
    allow: [REC, DOC, NUR],
    spec: "HMS: PHASES 8 ED intake (see PERMISSION_MATRIX.md — unidentified arrivals vs 6.2)",
  },
  {
    method: "GET",
    path: `${V}/emergency/visits/:id`,
    allow: [REC, DOC, NUR],
    params: { id: "@edVisit" },
    spec: "HMS: PHASES 8 (non-clinical shape for reception)",
  },
  {
    method: "POST",
    path: `${V}/emergency/visits/:id/arrive`,
    allow: [REC, DOC, NUR],
    params: { id: "@missing" },
    spec: "HMS: PHASES 8 ambulance pre-alert arrives",
  },
  {
    method: "POST",
    path: `${V}/emergency/visits/:id/triage`,
    allow: [DOC, NUR],
    params: { id: "@missing" },
    spec: "HMS: PHASES 8 triage is a nurse's or doctor's act",
  },
  {
    method: "POST",
    path: `${V}/emergency/visits/:id/assign`,
    allow: [DOC, NUR],
    params: { id: "@missing" },
    spec: "HMS: PHASES 8 nurse doctor-picker",
  },
  {
    method: "POST",
    path: `${V}/emergency/visits/:id/start`,
    allow: [DOC],
    params: { id: "@missing" },
    spec: "HMS: PHASES 8 a doctor opens the emergency consultation (6.2)",
  },
  {
    method: "POST",
    path: `${V}/emergency/visits/:id/dispose`,
    allow: [DOC],
    params: { id: "@missing" },
    spec: "HMS: PHASES 8 disposition (6.2 admit/discharge; 6.3 CANNOT discharge)",
  },
  {
    method: "POST",
    path: `${V}/emergency/visits/:id/left`,
    allow: [REC, DOC, NUR],
    params: { id: "@missing" },
    spec: "HMS: PHASES 8 left without being seen, recorded never deleted",
  },

  // ---- Reports (5.5 Reports: ADM — scoped for BIL, INV) --------------------
  {
    method: "GET",
    path: `${V}/reports`,
    allow: [BIL, INV, ADM],
    spec: "5.5 Reports & Analytics: ADM — scoped reports for BIL, INV; 6.6 CAN run billing reports",
  },
  {
    method: "GET",
    path: `${V}/reports/:key`,
    allow: [BIL, INV, ADM],
    params: { key: "@reportKey" },
    spec: "5.5 Reports: ADM, scoped BIL/INV (other keys REPORT_NOT_ALLOWED, emergency-admin.int.test.js)",
  },

  // ---- Restricted records / break-the-glass (HMS: CLINICAL_SAFETY §23) ----
  {
    method: "POST",
    path: `${V}/access/patients/:patientId/break-glass`,
    allow: [DOC, NUR, LAB, PHA],
    denyCode: {
      [REC]: "NO_CLINICAL_SCOPE",
      [BIL]: "NO_CLINICAL_SCOPE",
      [INV]: "NO_CLINICAL_SCOPE",
      [ADM]: "NO_CLINICAL_SCOPE",
    },
    params: { patientId: "@patient" },
    body: {
      category: "emergency_treatment",
      reason:
        "Permission matrix sweep: gate check only, record is not restricted",
    },
    spec: "HMS: CLINICAL_SAFETY §23 — any user may ask, roles without clinical scope refused and audited; 6.8 CANNOT read records",
  },
  {
    method: "GET",
    path: `${V}/access/patients/:patientId/grant`,
    allow: ALL,
    params: { patientId: "@patient" },
    spec: "HMS: CLINICAL_SAFETY §23 — the caller's own active grant or null; reveals nothing else",
  },
  {
    method: "POST",
    path: `${V}/access/patients/:patientId/restriction`,
    allow: [DOC, ADM],
    params: { patientId: "@patient" },
    spec: "HMS: CLINICAL_SAFETY §23 — 6.8 'manages who may see the record without reading it'; treating doctor",
  },
  {
    method: "GET",
    path: `${V}/access/grants`,
    allow: [ADM],
    spec: "6.8 CAN view the audit trail (emergency-access review queue)",
  },
  {
    method: "POST",
    path: `${V}/access/grants/:id/review`,
    allow: [ADM],
    params: { id: "@grant" },
    spec: "6.8 CAN view the audit trail (review queue, CLINICAL_SAFETY §23)",
  },

  // ---- Prescriptions (5.3) ------------------------------------------------
  {
    method: "GET",
    path: `${V}/prescriptions/medicines`,
    allow: [DOC, PHA, INV, ADM],
    spec: "6.2 CAN prescribe; 6.5 availability; HMS: PHASES 6 store links stock to the formulary (no patient data)",
  },
  {
    method: "POST",
    path: `${V}/prescriptions/medicines`,
    allow: [PHA, ADM],
    spec: "HMS: PHASES 6 formulary kept by pharmacy/administration (no price field — 6.5)",
  },
  {
    method: "PATCH",
    path: `${V}/prescriptions/medicines/:id`,
    allow: [PHA, ADM],
    params: { id: "@missing" },
    spec: "HMS: PHASES 12 formulary edited or retired by pharmacy/administration (no price field — 6.5)",
  },
  {
    method: "POST",
    path: `${V}/prescriptions/check`,
    allow: [DOC],
    spec: "5.3 Create Prescription: DOC (CLINICAL_SAFETY §3)",
  },
  {
    method: "GET",
    path: `${V}/prescriptions`,
    allow: [DOC, NUR, PHA],
    spec: "6.5 CAN see prescriptions; 6.3 read instructions; 6.2 full record",
  },
  {
    method: "POST",
    path: `${V}/prescriptions`,
    allow: [DOC],
    spec: "5.3 Create Prescription: DOC; 6.3/6.5/6.1 CANNOT prescribe; 6.8 CANNOT create prescriptions",
  },
  {
    method: "GET",
    path: `${V}/prescriptions/:id`,
    allow: [DOC, NUR, PHA],
    params: { id: "@prescription" },
    spec: "6.5 CAN see prescriptions (no diagnosis — MR-04)",
  },
  {
    method: "POST",
    path: `${V}/prescriptions/:id/cancel`,
    allow: [DOC],
    params: { id: "@missing" },
    spec: "6.2 CAN prescribe; 6.5 CANNOT change dosage or medicine",
  },

  // ---- Record (5.2 EMR: DOC, NUR, LAB, PHA — scoped view) ------------------
  {
    method: "GET",
    path: `${V}/records/:patientId`,
    allow: [DOC, NUR, LAB, PHA],
    params: { patientId: "@patient" },
    spec: "5.2 Electronic Medical Record: DOC, NUR, LAB, PHA scoped; 6.1/6.6/6.8 CANNOT read clinical records",
  },

  // ---- Audit (5.5 Audit Trail: ADM) ---------------------------------------
  {
    method: "GET",
    path: `${V}/audit`,
    allow: [ADM],
    spec: "5.5 Audit Trail: ADM; 6.8 CAN view the audit trail",
  },
  {
    method: "GET",
    path: `${V}/audit/patient/:patientId`,
    allow: [ADM],
    params: { patientId: "@patient" },
    spec: "5.5 Audit Trail: ADM (who opened this record — entries, not content)",
  },
];
