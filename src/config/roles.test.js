import test from "node:test";
import assert from "node:assert/strict";
import {
  ROLES,
  PERMISSIONS,
  ROLE_DEFAULT_PERMISSIONS,
  ADMIN_ONLY_PERMISSIONS,
  ASSIGNABLE_PERMISSIONS,
  CLINICAL_PERMISSIONS,
  defaultPermissionsFor,
  resolvePermissions,
  userHasPermission,
  isValidRole,
  isValidPermission,
  PERMISSION_VALUES,
} from "./roles.js";

test("every role in the spec has a default permission set", () => {
  for (const role of Object.values(ROLES)) {
    assert.ok(
      Array.isArray(ROLE_DEFAULT_PERMISSIONS[role]),
      `${role} has no default permissions`,
    );
    assert.ok(
      ROLE_DEFAULT_PERMISSIONS[role].length > 0,
      `${role} grants nothing`,
    );
  }
});

test("every default permission is a real permission", () => {
  for (const [role, perms] of Object.entries(ROLE_DEFAULT_PERMISSIONS)) {
    for (const p of perms) {
      assert.ok(
        isValidPermission(p),
        `${role} grants unknown permission "${p}"`,
      );
    }
  }
});

test("admin-only permissions are never assignable to an individual", () => {
  for (const p of ADMIN_ONLY_PERMISSIONS) {
    assert.ok(
      !ASSIGNABLE_PERMISSIONS.includes(p),
      `${p} leaked into the assignable list`,
    );
  }
});

// Section 6.8 of the spec: the administrator CANNOT read patient clinical
// records. This is the test that keeps that true — the obvious "admins pass
// everything" shortcut would break it silently on every route at once.
test("the administrator holds no clinical permission", () => {
  const adminPerms = defaultPermissionsFor(ROLES.ADMIN);
  for (const p of CLINICAL_PERMISSIONS) {
    assert.ok(
      !adminPerms.includes(p),
      `administrator was granted clinical permission "${p}"`,
    );
  }
});

test("there is no role short-circuit — an admin without the permission is denied", () => {
  const admin = {
    role: ROLES.ADMIN,
    permissions: defaultPermissionsFor(ROLES.ADMIN),
  };
  assert.equal(userHasPermission(admin, PERMISSIONS.RECORD_VIEW), false);
  assert.equal(
    userHasPermission(admin, PERMISSIONS.PRESCRIPTION_CREATE),
    false,
  );
  // But they do hold what governance needs.
  assert.equal(userHasPermission(admin, PERMISSIONS.MANAGE_USERS), true);
  assert.equal(userHasPermission(admin, PERMISSIONS.AUDIT_VIEW), true);
});

test("reception sees demographics but never the clinical record", () => {
  const rec = {
    role: ROLES.RECEPTIONIST,
    permissions: defaultPermissionsFor(ROLES.RECEPTIONIST),
  };
  assert.equal(userHasPermission(rec, PERMISSIONS.PATIENTS_VIEW), true);
  assert.equal(userHasPermission(rec, PERMISSIONS.APPOINTMENTS_MANAGE), true);
  assert.equal(userHasPermission(rec, PERMISSIONS.RECORD_VIEW), false);
  assert.equal(userHasPermission(rec, PERMISSIONS.PRESCRIPTION_CREATE), false);
  assert.equal(userHasPermission(rec, PERMISSIONS.BILLING_MANAGE), false);
});

test("billing sees charges but never the clinical reason behind them", () => {
  const bil = {
    role: ROLES.BILLING,
    permissions: defaultPermissionsFor(ROLES.BILLING),
  };
  assert.equal(userHasPermission(bil, PERMISSIONS.BILLING_MANAGE), true);
  assert.equal(userHasPermission(bil, PERMISSIONS.PAYMENT_RECORD), true);
  assert.equal(userHasPermission(bil, PERMISSIONS.RECORD_VIEW), false);
  assert.equal(userHasPermission(bil, PERMISSIONS.LAB_REPORTS_VIEW), false);
});

test("a nurse may chart but may not diagnose, order or discharge", () => {
  const nur = {
    role: ROLES.NURSE,
    permissions: defaultPermissionsFor(ROLES.NURSE),
  };
  assert.equal(userHasPermission(nur, PERMISSIONS.VITALS_RECORD), true);
  assert.equal(userHasPermission(nur, PERMISSIONS.MEDICATION_ADMINISTER), true);
  assert.equal(userHasPermission(nur, PERMISSIONS.CONSULTATION_MANAGE), false);
  assert.equal(userHasPermission(nur, PERMISSIONS.LAB_REQUEST_CREATE), false);
  assert.equal(userHasPermission(nur, PERMISSIONS.DISCHARGE_MANAGE), false);
  assert.equal(userHasPermission(nur, PERMISSIONS.BILLING_VIEW), false);
});

test("lab may report results but may not order a test", () => {
  const lab = {
    role: ROLES.LAB,
    permissions: defaultPermissionsFor(ROLES.LAB),
  };
  assert.equal(userHasPermission(lab, PERMISSIONS.LAB_RESULTS_MANAGE), true);
  assert.equal(userHasPermission(lab, PERMISSIONS.LAB_REQUEST_CREATE), false);
  assert.equal(userHasPermission(lab, PERMISSIONS.PHARMACY_DISPENSE), false);
});

test("pharmacy may dispense but may not prescribe", () => {
  const pha = {
    role: ROLES.PHARMACY,
    permissions: defaultPermissionsFor(ROLES.PHARMACY),
  };
  assert.equal(userHasPermission(pha, PERMISSIONS.PHARMACY_DISPENSE), true);
  assert.equal(userHasPermission(pha, PERMISSIONS.PRESCRIPTION_CREATE), false);
  assert.equal(userHasPermission(pha, PERMISSIONS.RECORD_VIEW), false);
});

test("inventory staff reach no patient data at all", () => {
  const inv = {
    role: ROLES.INVENTORY,
    permissions: defaultPermissionsFor(ROLES.INVENTORY),
  };
  assert.equal(userHasPermission(inv, PERMISSIONS.PATIENTS_VIEW), false);
  assert.equal(userHasPermission(inv, PERMISSIONS.RECORD_VIEW), false);
  assert.equal(userHasPermission(inv, PERMISSIONS.INVENTORY_MANAGE), true);
});

test("ICU access is not granted by default to anyone", () => {
  for (const role of Object.values(ROLES)) {
    assert.ok(
      !defaultPermissionsFor(role).includes(PERMISSIONS.ICU_ACCESS),
      `${role} was granted ICU access by default`,
    );
  }
});

test("defaultPermissionsFor returns a copy, not the shared array", () => {
  const a = defaultPermissionsFor(ROLES.DOCTOR);
  a.push("tampered");
  assert.ok(!ROLE_DEFAULT_PERMISSIONS[ROLES.DOCTOR].includes("tampered"));
});

test("an unknown role grants nothing rather than throwing", () => {
  assert.deepEqual(defaultPermissionsFor("janitor"), []);
  assert.equal(isValidRole("janitor"), false);
});

test("a missing user is denied, never crashed on", () => {
  assert.deepEqual(resolvePermissions(null), []);
  assert.equal(userHasPermission(null, PERMISSIONS.DASHBOARD_VIEW), false);
  assert.equal(userHasPermission(undefined, PERMISSIONS.RECORD_VIEW), false);
});

test("a user with a malformed permissions field is denied, not crashed on", () => {
  assert.deepEqual(resolvePermissions({ permissions: "admin" }), []);
  assert.equal(
    userHasPermission({ permissions: null }, PERMISSIONS.RECORD_VIEW),
    false,
  );
});

test("permission values are unique", () => {
  assert.equal(new Set(PERMISSION_VALUES).size, PERMISSION_VALUES.length);
});
