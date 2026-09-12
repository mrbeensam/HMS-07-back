export function toAuditDto(a) {
  return {
    id: String(a._id),
    action: a.action,
    user: {
      id: a.userId ? String(a.userId) : null,
      name: a.userName || "System",
      role: a.userRole || "",
      employeeId: a.employeeId || "",
    },
    entityType: a.entityType || "",
    entityId: a.entityId ? String(a.entityId) : null,
    patientId: a.patientId ? String(a.patientId) : null,
    description: a.description || "",
    outcome: a.outcome || "success",
    breakGlass: Boolean(a.breakGlass),
    reason: a.reason || "",
    requestId: a.requestId || "",
    ip: a.ip || "",
    createdAt: a.createdAt,
  };
}

export function toAuditListDto(list) {
  return list.map(toAuditDto);
}
