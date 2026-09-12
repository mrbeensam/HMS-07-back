export function toDepartmentDto(d) {
  const head = d.headOfDepartmentId;
  return {
    id: String(d._id),
    name: d.name,
    code: d.code,
    description: d.description || "",
    isClinical: Boolean(d.isClinical),
    headOfDepartment:
      head && typeof head === "object" && head.firstName
        ? {
            id: String(head._id),
            name: `${head.firstName} ${head.lastName || ""}`.trim(),
            designation: head.designation || "",
          }
        : null,
    consultationFee: d.consultationFee || 0,
    opdTimings: d.opdTimings || "",
    isActive: Boolean(d.isActive),
    createdAt: d.createdAt,
  };
}

export function toDepartmentListDto(list) {
  return list.map(toDepartmentDto);
}
