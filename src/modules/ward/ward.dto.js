export function toWardDto(w) {
  const dept = w.departmentId;
  return {
    id: String(w._id),
    name: w.name,
    code: w.code,
    type: w.type,
    gender: w.gender,
    floor: w.floor || "",
    dailyCharge: w.dailyCharge || 0,
    department:
      dept && typeof dept === "object" && dept.name
        ? { id: String(dept._id), name: dept.name, code: dept.code }
        : null,
    isActive: Boolean(w.isActive),
  };
}

export function toWardListDto(list) {
  return list.map(toWardDto);
}

export function toRoomDto(r) {
  const ward = r.wardId;
  return {
    id: String(r._id),
    number: r.number,
    type: r.type,
    dailyCharge: r.dailyCharge || 0,
    ward:
      ward && typeof ward === "object" && ward.name
        ? {
            id: String(ward._id),
            name: ward.name,
            code: ward.code,
            type: ward.type,
          }
        : null,
    isActive: Boolean(r.isActive),
  };
}

export function toRoomListDto(list) {
  return list.map(toRoomDto);
}

export function toBedDto(b) {
  const ward = b.wardId;
  const room = b.roomId;
  return {
    id: String(b._id),
    number: b.number,
    status: b.status,
    maintenanceNote: b.maintenanceNote || "",
    // Only the id travels. Who is in a bed is clinical, and the ward board is
    // reachable by roles that hold beds.view without record.view — the patient's
    // name is attached by the admission module for callers entitled to it.
    currentPatientId: b.currentPatientId ? String(b.currentPatientId) : null,
    dailyCharge: b.dailyCharge || 0,
    features: {
      oxygen: Boolean(b.hasOxygen),
      ventilator: Boolean(b.hasVentilator),
      monitor: Boolean(b.hasMonitor),
    },
    ward:
      ward && typeof ward === "object" && ward.name
        ? {
            id: String(ward._id),
            name: ward.name,
            code: ward.code,
            type: ward.type,
          }
        : null,
    room:
      room && typeof room === "object" && room.number
        ? { id: String(room._id), number: room.number, type: room.type }
        : null,
    isActive: Boolean(b.isActive),
  };
}

export function toBedListDto(list) {
  return list.map(toBedDto);
}

/** A bed plus whether it can be chosen, and why not when it cannot. */
export function toSelectableBedDto({ bed, selectable, reason }) {
  return { ...toBedDto(bed), selectable, unavailableReason: reason };
}

export function toSelectableBedListDto(list) {
  return list.map(toSelectableBedDto);
}
