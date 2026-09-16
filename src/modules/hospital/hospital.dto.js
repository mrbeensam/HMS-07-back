export function toHospitalDto(h) {
  return {
    id: String(h._id),
    name: h.name,
    code: h.code,
    registrationNumber: h.registrationNumber || "",
    address: {
      line1: h.address?.line1 || "",
      line2: h.address?.line2 || "",
      city: h.address?.city || "",
      state: h.address?.state || "",
      pincode: h.address?.pincode || "",
      country: h.address?.country || "India",
    },
    phone: h.phone || "",
    email: h.email || "",
    website: h.website || "",
    logoUrl: h.logoUrl || "",
    hfrId: h.hfrId || "",
    gstin: h.gstin || "",
    timezone: h.timezone || "Asia/Kolkata",
    currency: h.currency || "INR",
    sessionIdleMinutes: h.sessionIdleMinutes || 30,
    approvalStatus: h.approvalStatus,
    subscription: {
      planCode: h.subscription?.planCode || "trial",
      status: h.subscription?.status || "trial",
      trialEndsAt: h.subscription?.trialEndsAt || null,
      currentPeriodEndsAt: h.subscription?.currentPeriodEndsAt || null,
    },
    isActive: Boolean(h.isActive),
    createdAt: h.createdAt,
  };
}
