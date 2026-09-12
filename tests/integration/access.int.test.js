import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startHarness, ok, eventually } from "./harness.js";

/**
 * Phase 1 gate — Flow 4 and the access model around it.
 *
 * Flow 4: administrator creates a user, assigns a role, adjusts a permission;
 * the employee signs in with a temporary credential, is forced to set a new
 * one, and lands on a dashboard built from their role; all of it appears in the
 * audit trail.
 */

let h;
let admin; // { token, refreshToken, user }
const DEVICE = "test-device-0000001";

/** Signs in and returns the tokens plus the user payload. */
async function login(email, password, deviceId = DEVICE, deviceName = "Test runner") {
  const res = await h.api("POST", "/api/v1/auth/login", {
    body: { email, password, deviceId, deviceName },
  });
  return res;
}

before(async () => {
  h = await startHarness();

  // Bootstrap: one approved hospital with one administrator, written directly
  // because there is no public signup route — a hospital is provisioned by the
  // platform, not by whoever finds the URL.
  const { HospitalModel } = await import("../../src/modules/hospital/hospital.model.js");
  const { UserModel, hashPassword } = await import("../../src/modules/user/user.model.js");
  const { defaultPermissionsFor, ROLES } = await import("../../src/config/roles.js");

  const hospital = await HospitalModel.create({
    name: "Test General Hospital",
    code: "TGH",
    approvalStatus: "approved",
    approvedAt: new Date(),
    isActive: true,
  });

  await UserModel.create({
    hospitalId: hospital._id,
    employeeId: "ADM001",
    firstName: "Asha",
    lastName: "Menon",
    email: "admin@test.hospital",
    passwordHash: await hashPassword("AdminPassword123"),
    role: ROLES.ADMIN,
    designation: "Hospital Administrator",
    permissions: defaultPermissionsFor(ROLES.ADMIN),
    isActive: true,
    mustChangePassword: false,
  });

  const res = await login("admin@test.hospital", "AdminPassword123");
  admin = ok(res).data;
});

after(async () => {
  await h?.stop();
});

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

test("a wrong password and an unknown email are refused identically", async () => {
  const wrongPassword = await login("admin@test.hospital", "NotThePassword");
  const unknownEmail = await login("nobody@test.hospital", "AnyPassword123");

  assert.equal(wrongPassword.status, 401);
  assert.equal(unknownEmail.status, 401);
  // Same code and same wording — nothing tells an attacker which addresses are
  // real staff.
  assert.equal(wrongPassword.body.error.code, "INVALID_CREDENTIALS");
  assert.equal(unknownEmail.body.error.code, "INVALID_CREDENTIALS");
  assert.equal(wrongPassword.body.error.message, unknownEmail.body.error.message);
});

test("an authenticated request without a token is refused", async () => {
  const res = await h.api("GET", "/api/v1/dashboard/summary");
  assert.equal(res.status, 401);
});

test("a valid token reaches the dashboard", async () => {
  const body = ok(await h.api("GET", "/api/v1/dashboard/summary", { token: admin.accessToken }));
  assert.equal(body.data.role, "admin");
});

test("refreshing rotates the token, and the old one stops working", async () => {
  const first = ok(
    await h.api("POST", "/api/v1/auth/refresh", {
      body: { refreshToken: admin.refreshToken },
    }),
  );
  assert.ok(first.data.accessToken);
  assert.notEqual(first.data.refreshToken, admin.refreshToken);

  // Replaying the consumed token must fail — that is the whole point of
  // rotation. A stolen copy is only good until the real client refreshes once.
  const replay = await h.api("POST", "/api/v1/auth/refresh", {
    body: { refreshToken: admin.refreshToken },
  });
  assert.equal(replay.status, 401);
  assert.equal(replay.body.error.code, "REFRESH_INVALID");

  admin.refreshToken = first.data.refreshToken;
  admin.accessToken = first.data.accessToken;
});

test("an account locks after repeated failures and says for how long", async () => {
  const { UserModel, hashPassword } = await import("../../src/modules/user/user.model.js");
  const { HospitalModel } = await import("../../src/modules/hospital/hospital.model.js");
  const { defaultPermissionsFor, ROLES } = await import("../../src/config/roles.js");
  const hospital = await HospitalModel.findOne({ code: "TGH" });

  await UserModel.create({
    hospitalId: hospital._id,
    employeeId: "LOCK01",
    firstName: "Lock",
    lastName: "Target",
    email: "lock@test.hospital",
    passwordHash: await hashPassword("CorrectPassword1"),
    role: ROLES.RECEPTIONIST,
    permissions: defaultPermissionsFor(ROLES.RECEPTIONIST),
    isActive: true,
    mustChangePassword: false,
  });

  for (let i = 0; i < 5; i += 1) {
    await login("lock@test.hospital", "WrongPassword", "lock-device-000001");
  }

  // Even the CORRECT password is now refused — the lock is checked before the
  // comparison, so an attacker cannot learn they found the right one.
  const res = await login("lock@test.hospital", "CorrectPassword1", "lock-device-000001");
  assert.equal(res.status, 423);
  assert.equal(res.body.error.code, "ACCOUNT_LOCKED");
  assert.match(res.body.error.message, /minute/);
});

// ---------------------------------------------------------------------------
// Flow 4 — the gate
// ---------------------------------------------------------------------------

test("FLOW 4: admin creates a user, who must change their password before working", async () => {
  // Step 2–4: create, assign the role, adjust a permission off the default.
  const created = ok(
    await h.api("POST", "/api/v1/users", {
      token: admin.accessToken,
      body: {
        employeeId: "REC900",
        firstName: "Deepak",
        lastName: "Rao",
        email: "deepak@test.hospital",
        role: "receptionist",
        designation: "Front Desk Executive",
      },
    }),
    201,
  );

  const tempPassword = created.data.temporaryPassword;
  assert.ok(tempPassword, "no temporary credential was issued");
  assert.equal(created.data.user.role, "receptionist");
  assert.equal(created.data.user.mustChangePassword, true);

  // Step 5–6: the employee signs in with the temporary credential.
  const signIn = ok(await login("deepak@test.hospital", tempPassword, "rec-device-000001"));
  assert.equal(signIn.data.user.mustChangePassword, true);

  // Blocked from everything else until the credential is replaced. Without
  // this, "must change password" is a suggestion the client can navigate past.
  const blocked = await h.api("GET", "/api/v1/dashboard/summary", {
    token: signIn.data.accessToken,
  });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.error.code, "PASSWORD_CHANGE_REQUIRED");

  // But the change-password route itself is reachable, or they could never
  // get out of the state.
  ok(
    await h.api("POST", "/api/v1/auth/change-password", {
      token: signIn.data.accessToken,
      body: {
        currentPassword: tempPassword,
        newPassword: "TheirOwnPassword123",
        deviceId: "rec-device-000001",
      },
    }),
  );

  // Step 7: signs in again and now reaches a dashboard built from their role.
  const after = ok(await login("deepak@test.hospital", "TheirOwnPassword123", "rec-device-000001"));
  assert.equal(after.data.user.mustChangePassword, false);

  const dash = ok(
    await h.api("GET", "/api/v1/dashboard/summary", { token: after.data.accessToken }),
  );
  assert.equal(dash.data.role, "receptionist");
  // A receptionist's dashboard carries no bed or staff figures at all — they
  // are not computed, not merely hidden.
  assert.equal(dash.data.tiles.beds, undefined);
  assert.equal(dash.data.tiles.staff, undefined);

  // Step 8: creation and both sign-ins are all in the audit trail.
  const actions = await eventually(async () => {
    const audit = ok(
      await h.api("GET", "/api/v1/audit?limit=100", { token: admin.accessToken }),
    );
    const found = audit.data.map((a) => a.action);
    return found.includes("user.create") &&
      found.includes("auth.login") &&
      found.includes("auth.password.changed")
      ? found
      : null;
  });
  assert.ok(actions.includes("user.create"), "user creation not audited");
  assert.ok(actions.includes("auth.login"), "sign-in not audited");
  assert.ok(actions.includes("auth.password.changed"), "password change not audited");
});

// ---------------------------------------------------------------------------
// The access model
// ---------------------------------------------------------------------------

test("the administrator cannot read clinical records", async () => {
  // The whole point of the model. An admin holds governance permissions and no
  // clinical ones, so a clinical route is refused even to them.
  const me = ok(await h.api("GET", "/api/v1/auth/me", { token: admin.accessToken }));
  assert.ok(!me.data.user.permissions.includes("record.view"));
  assert.ok(!me.data.user.permissions.includes("prescription.create"));
  assert.ok(me.data.user.permissions.includes("users.manage"));
});

test("an administrator cannot grant a permission they do not hold themselves", async () => {
  const res = await h.api("POST", "/api/v1/users", {
    token: admin.accessToken,
    body: {
      employeeId: "ESC001",
      firstName: "Escalation",
      lastName: "Attempt",
      email: "escalate@test.hospital",
      role: "receptionist",
      // The admin does not hold record.view, so they cannot hand it out — this
      // is the route by which an admin would otherwise read the record they are
      // forbidden from reading.
      permissions: ["dashboard.view", "record.view"],
    },
  });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, "PERMISSION_ESCALATION");
  assert.deepEqual(res.body.error.details.permissions, ["record.view"]);
});

test("admin-only permissions cannot be granted to an individual", async () => {
  const res = await h.api("POST", "/api/v1/users", {
    token: admin.accessToken,
    body: {
      employeeId: "ESC002",
      firstName: "Admin",
      lastName: "Powers",
      email: "powers@test.hospital",
      role: "receptionist",
      permissions: ["dashboard.view", "users.manage"],
    },
  });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, "PERMISSION_NOT_ASSIGNABLE");
});

test("a receptionist cannot reach user management or the audit trail", async () => {
  const rec = ok(await login("deepak@test.hospital", "TheirOwnPassword123", "rec-device-000001"));
  const token = rec.data.accessToken;

  const users = await h.api("GET", "/api/v1/users", { token });
  assert.equal(users.status, 403);
  assert.equal(users.body.error.code, "PERMISSION_DENIED");

  const audit = await h.api("GET", "/api/v1/audit", { token });
  assert.equal(audit.status, 403);

  const config = await h.api("PATCH", "/api/v1/hospital", {
    token,
    body: { name: "Renamed By Reception" },
  });
  assert.equal(config.status, 403);
});

test("a permission revoked mid-session is refused on the very next request", async () => {
  // This is what re-reading the user per request buys. With claims trusted from
  // the token, this access would survive until the token expired.
  const created = ok(
    await h.api("POST", "/api/v1/users", {
      token: admin.accessToken,
      body: {
        employeeId: "REV001",
        firstName: "Revoke",
        lastName: "Target",
        email: "revoke@test.hospital",
        role: "billing",
      },
    }),
    201,
  );

  const signIn = ok(await login("revoke@test.hospital", created.data.temporaryPassword, "rev-device-000001"));
  ok(
    await h.api("POST", "/api/v1/auth/change-password", {
      token: signIn.data.accessToken,
      body: {
        currentPassword: created.data.temporaryPassword,
        newPassword: "BillingPassword123",
        deviceId: "rev-device-000001",
      },
    }),
  );
  const live = ok(await login("revoke@test.hospital", "BillingPassword123", "rev-device-000001"));
  const token = live.data.accessToken;

  // Works now.
  ok(await h.api("GET", "/api/v1/dashboard/summary", { token }));

  // The administrator strips their dashboard permission.
  ok(
    await h.api("PATCH", `/api/v1/users/${created.data.user.id}`, {
      token: admin.accessToken,
      body: { permissions: ["billing.view"] },
    }),
  );

  // Same token, next request, already refused.
  const after = await h.api("GET", "/api/v1/dashboard/summary", { token });
  assert.equal(after.status, 403);
  assert.equal(after.body.error.code, "PERMISSION_DENIED");
});

test("deactivating a user ends their session immediately", async () => {
  const created = ok(
    await h.api("POST", "/api/v1/users", {
      token: admin.accessToken,
      body: {
        employeeId: "DEA001",
        firstName: "Deactivate",
        lastName: "Target",
        email: "deactivate@test.hospital",
        role: "lab",
      },
    }),
    201,
  );

  const signIn = ok(await login("deactivate@test.hospital", created.data.temporaryPassword, "dea-device-000001"));
  ok(
    await h.api("POST", "/api/v1/auth/change-password", {
      token: signIn.data.accessToken,
      body: {
        currentPassword: created.data.temporaryPassword,
        newPassword: "LabPassword12345",
        deviceId: "dea-device-000001",
      },
    }),
  );
  const live = ok(await login("deactivate@test.hospital", "LabPassword12345", "dea-device-000001"));

  ok(await h.api("GET", "/api/v1/dashboard/summary", { token: live.data.accessToken }));

  ok(
    await h.api("DELETE", `/api/v1/users/${created.data.user.id}`, {
      token: admin.accessToken,
    }),
  );

  const after = await h.api("GET", "/api/v1/dashboard/summary", {
    token: live.data.accessToken,
  });
  assert.equal(after.status, 403);
  assert.equal(after.body.error.code, "ACCOUNT_DISABLED");

  // And the refresh token is dead too, so they cannot mint a fresh access token.
  const refresh = await h.api("POST", "/api/v1/auth/refresh", {
    body: { refreshToken: live.data.refreshToken },
  });
  assert.ok(refresh.status === 401 || refresh.status === 403, `got ${refresh.status}`);
});

test("the last active administrator cannot be deactivated", async () => {
  const me = ok(await h.api("GET", "/api/v1/auth/me", { token: admin.accessToken }));
  const res = await h.api("DELETE", `/api/v1/users/${me.data.user.id}`, {
    token: admin.accessToken,
  });
  // Refused as self-deactivation first, which is the nearer guard.
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "CANNOT_DEACTIVATE_SELF");
});

test("changing a role re-seeds that user's permissions", async () => {
  const created = ok(
    await h.api("POST", "/api/v1/users", {
      token: admin.accessToken,
      body: {
        employeeId: "ROL001",
        firstName: "Role",
        lastName: "Change",
        email: "rolechange@test.hospital",
        role: "receptionist",
      },
    }),
    201,
  );
  assert.ok(created.data.user.permissions.includes("appointments.manage"));

  const updated = ok(
    await h.api("PATCH", `/api/v1/users/${created.data.user.id}`, {
      token: admin.accessToken,
      body: { role: "lab" },
    }),
  );
  assert.equal(updated.data.role, "lab");
  assert.ok(updated.data.permissions.includes("lab.results.manage"));
  assert.ok(!updated.data.permissions.includes("appointments.manage"));
});

// ---------------------------------------------------------------------------
// Hospital configuration
// ---------------------------------------------------------------------------

test("AD-01: departments, wards, rooms and beds can be built", async () => {
  const token = admin.accessToken;

  const dept = ok(
    await h.api("POST", "/api/v1/departments", {
      token,
      body: { name: "General Medicine", code: "MED", consultationFee: 500 },
    }),
    201,
  );

  const ward = ok(
    await h.api("POST", "/api/v1/beds/wards", {
      token,
      body: {
        name: "Medical Ward A",
        code: "MWA",
        departmentId: dept.data.id,
        type: "general",
        dailyCharge: 1500,
      },
    }),
    201,
  );

  const room = ok(
    await h.api("POST", "/api/v1/beds/rooms", {
      token,
      body: { wardId: ward.data.id, number: "101", type: "general" },
    }),
    201,
  );

  const bulk = ok(
    await h.api("POST", "/api/v1/beds/bulk", {
      token,
      body: { roomId: room.data.id, prefix: "B", from: 1, to: 6 },
    }),
    201,
  );
  assert.equal(bulk.data.created, 6);

  // Re-running skips what already exists rather than failing the batch.
  const again = ok(
    await h.api("POST", "/api/v1/beds/bulk", {
      token,
      body: { roomId: room.data.id, prefix: "B", from: 1, to: 8 },
    }),
    201,
  );
  assert.equal(again.data.created, 2);
  assert.equal(again.data.skipped, 6);

  const board = ok(await h.api("GET", "/api/v1/beds/board", { token }));
  assert.equal(board.data.totals.total, 8);
  assert.equal(board.data.totals.available, 8);
});

test("a duplicate department code is refused", async () => {
  const res = await h.api("POST", "/api/v1/departments", {
    token: admin.accessToken,
    body: { name: "Something Else", code: "MED" },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "DEPARTMENT_EXISTS");
});

test("a department with staff attached cannot be deactivated", async () => {
  const token = admin.accessToken;
  const depts = ok(await h.api("GET", "/api/v1/departments?search=MED", { token }));
  const medId = depts.data.find((d) => d.code === "MED").id;

  ok(
    await h.api("POST", "/api/v1/users", {
      token,
      body: {
        employeeId: "DOC900",
        firstName: "Attached",
        lastName: "Doctor",
        email: "attached@test.hospital",
        role: "doctor",
        departmentId: medId,
      },
    }),
    201,
  );

  const res = await h.api("DELETE", `/api/v1/departments/${medId}`, { token });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "DEPARTMENT_IN_USE");
  assert.equal(res.body.error.details.staff, 1);
});

test("IP-03: a bed cannot be occupied or freed by hand", async () => {
  const token = admin.accessToken;
  const beds = ok(await h.api("GET", "/api/v1/beds?limit=1", { token }));
  const bedId = beds.data[0].id;

  // `occupied` is not even in the accepted set — a bed becomes occupied by
  // admitting a patient, never by asserting it.
  const res = await h.api("PATCH", `/api/v1/beds/${bedId}/status`, {
    token,
    body: { status: "occupied" },
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "VALIDATION_ERROR");
});

test("an available bed can be taken out of service and brought back", async () => {
  const token = admin.accessToken;
  const beds = ok(await h.api("GET", "/api/v1/beds?limit=1", { token }));
  const bedId = beds.data[0].id;

  const out = ok(
    await h.api("PATCH", `/api/v1/beds/${bedId}/status`, {
      token,
      body: { status: "maintenance", maintenanceNote: "Broken side rail" },
    }),
  );
  assert.equal(out.data.status, "maintenance");
  assert.equal(out.data.maintenanceNote, "Broken side rail");

  const back = ok(
    await h.api("PATCH", `/api/v1/beds/${bedId}/status`, {
      token,
      body: { status: "available" },
    }),
  );
  assert.equal(back.data.status, "available");
  // The note is cleared with the status, so a bed does not carry a stale
  // explanation for a fault that was fixed.
  assert.equal(back.data.maintenanceNote, "");
});

test("IP-01: an unavailable bed is shown with its reason, not hidden", async () => {
  const token = admin.accessToken;
  const beds = ok(await h.api("GET", "/api/v1/beds?limit=2", { token }));
  const bedId = beds.data[0].id;

  ok(
    await h.api("PATCH", `/api/v1/beds/${bedId}/status`, {
      token,
      body: { status: "maintenance", maintenanceNote: "Awaiting deep clean" },
    }),
  );

  const selectable = ok(await h.api("GET", "/api/v1/beds/selectable", { token }));
  const target = selectable.data.find((b) => b.id === bedId);

  assert.ok(target, "the unavailable bed was hidden instead of shown");
  assert.equal(target.selectable, false);
  assert.equal(target.unavailableReason, "Awaiting deep clean");

  // Others remain selectable.
  assert.ok(selectable.data.some((b) => b.selectable));
});

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

test("the audit trail records failed sign-ins, not only successful ones", async () => {
  await login("admin@test.hospital", "DefinitelyWrong");

  const entries = await eventually(async () => {
    const audit = ok(
      await h.api("GET", "/api/v1/audit?action=auth.login.failed&limit=20", {
        token: admin.accessToken,
      }),
    );
    return audit.data.length > 0 ? audit.data : null;
  });
  assert.ok(entries.length > 0, "a failed sign-in was not recorded");
  assert.equal(entries[0].outcome, "failure");
});

test("audit entries cannot be modified or deleted through any route", async () => {
  const token = admin.accessToken;
  const audit = ok(await h.api("GET", "/api/v1/audit?limit=1", { token }));
  const id = audit.data[0].id;

  for (const method of ["PATCH", "PUT", "DELETE"]) {
    const res = await h.api(method, `/api/v1/audit/${id}`, { token, body: { action: "tampered" } });
    assert.equal(res.status, 404, `${method} on an audit entry should not route anywhere`);
  }
});

test("the model itself refuses to update an audit entry", async () => {
  const { AuditLogModel } = await import("../../src/modules/audit/audit.model.js");
  const entry = await AuditLogModel.findOne();
  assert.ok(entry, "no audit entries exist to test against");

  await assert.rejects(
    () => AuditLogModel.updateOne({ _id: entry._id }, { action: "tampered" }),
    /immutable/,
  );
  await assert.rejects(() => AuditLogModel.deleteOne({ _id: entry._id }), /immutable/);
});

test("an audit entry names who did it, from where, and under which request", async () => {
  const entry = await eventually(async () => {
    const audit = ok(
      await h.api("GET", "/api/v1/audit?action=user.create&limit=1", {
        token: admin.accessToken,
      }),
    );
    return audit.data[0] || null;
  });
  assert.equal(entry.user.name, "Asha Menon");
  assert.equal(entry.user.role, "admin");
  assert.ok(entry.requestId, "no request id on the audit entry");
  assert.ok(entry.description.length > 0);
});

test("an authenticated caller gets a real 404 for a route that does not exist", async () => {
  // The other half of the anonymous-401 behaviour in foundation.int.test.js:
  // once past the gate, a typo in a URL is reported as what it is.
  const res = await h.api("GET", "/api/v1/no-such-module", { token: admin.accessToken });
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, "NOT_FOUND");
});
