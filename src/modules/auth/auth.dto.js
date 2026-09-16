/**
 * What the client is told about the signed-in user.
 *
 * `permissions` travels so the app can decide what to draw. It is not a grant —
 * the server re-checks every request against the database record regardless of
 * what the client believes it holds.
 */
export function toAuthUserDto(u, department) {
  return {
    id: String(u._id),
    hospitalId: String(u.hospitalId),
    employeeId: u.employeeId,
    firstName: u.firstName,
    lastName: u.lastName || "",
    fullName: `${u.firstName} ${u.lastName || ""}`.trim(),
    email: u.email,
    phone: u.phone || "",
    avatarUrl: u.avatarUrl || "",
    role: u.role,
    designation: u.designation || "",
    departmentId: u.departmentId ? String(u.departmentId) : null,
    departmentName: department?.name || "",
    permissions: u.permissions || [],
    icuAuthorized: Boolean(u.icuAuthorized),
    wardIds: (u.wardIds || []).map(String),
    mustChangePassword: Boolean(u.mustChangePassword),
    isActive: Boolean(u.isActive),
    registrationNumber: u.registrationNumber || "",
    specialization: u.specialization || "",
    lastLoginAt: u.lastLoginAt || null,
  };
}

export function toHospitalDto(h) {
  return {
    id: String(h._id),
    name: h.name,
    code: h.code,
    logoUrl: h.logoUrl || "",
    timezone: h.timezone || "Asia/Kolkata",
    currency: h.currency || "INR",
    sessionIdleMinutes: h.sessionIdleMinutes || 30,
  };
}

export function toSessionDto(s, currentDeviceId) {
  return {
    id: String(s._id),
    deviceId: s.deviceId,
    deviceName: s.deviceName || "Unknown device",
    ip: s.ip || "",
    lastUsedAt: s.lastUsedAt,
    createdAt: s.createdAt,
    isCurrent: s.deviceId === currentDeviceId,
  };
}

export function toSessionListDto(list, currentDeviceId) {
  return list.map((s) => toSessionDto(s, currentDeviceId));
}
