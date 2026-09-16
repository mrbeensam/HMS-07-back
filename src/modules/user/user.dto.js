import { ROLE_LABELS } from "../../config/roles.js";

export function toUserDto(u) {
  const dept = u.departmentId;
  return {
    id: String(u._id),
    employeeId: u.employeeId,
    firstName: u.firstName,
    lastName: u.lastName || "",
    fullName: `${u.firstName} ${u.lastName || ""}`.trim(),
    email: u.email,
    phone: u.phone || "",
    avatarUrl: u.avatarUrl || "",
    role: u.role,
    roleLabel: ROLE_LABELS[u.role] || u.role,
    designation: u.designation || "",
    department:
      dept && typeof dept === "object" && dept.name
        ? { id: String(dept._id), name: dept.name, code: dept.code }
        : null,
    permissions: u.permissions || [],
    registrationNumber: u.registrationNumber || "",
    specialization: u.specialization || "",
    qualifications: u.qualifications || "",
    icuAuthorized: Boolean(u.icuAuthorized),
    wardIds: (u.wardIds || []).map((w) => String(w?._id ?? w)),
    isActive: Boolean(u.isActive),
    mustChangePassword: Boolean(u.mustChangePassword),
    lastLoginAt: u.lastLoginAt || null,
    createdAt: u.createdAt,
  };
}

export function toUserListDto(list) {
  return list.map(toUserDto);
}

/** The shape the appointment and admission pickers need. Nothing more. */
export function toDoctorDto(u) {
  return {
    id: String(u._id),
    fullName: `${u.firstName} ${u.lastName || ""}`.trim(),
    designation: u.designation || "",
    specialization: u.specialization || "",
    registrationNumber: u.registrationNumber || "",
    departmentId: u.departmentId ? String(u.departmentId) : null,
  };
}

export function toDoctorListDto(list) {
  return list.map(toDoctorDto);
}
