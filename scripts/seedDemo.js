/**
 * Seeds one explorable demo hospital.
 *
 *   DEMO_PASSWORD='SomethingLong123' npm run seed:demo
 *   DEMO_PASSWORD='SomethingLong123' npm run seed:demo -- --force
 *
 * DEMO_PASSWORD is required so no known credential is committed.
 */
import mongoose from "mongoose";

import { connectDb, disconnectDb } from "../src/config/db.js";
import { HospitalModel } from "../src/modules/hospital/hospital.model.js";
import { DepartmentModel } from "../src/modules/department/department.model.js";
import {
  WardModel,
  RoomModel,
  BedModel,
} from "../src/modules/ward/ward.model.js";
import { UserModel, hashPassword } from "../src/modules/user/user.model.js";
import { SessionModel } from "../src/modules/auth/session.model.js";
import { AuditLogModel } from "../src/modules/audit/audit.model.js";
import { CounterModel } from "../src/modules/common/counter.model.js";
import { ROLES, defaultPermissionsFor } from "../src/config/roles.js";

const FORCE = process.argv.includes("--force");
const PASSWORD = process.env.DEMO_PASSWORD;

if (!PASSWORD || PASSWORD.length < 10) {
  console.error(
    "\nSet DEMO_PASSWORD (at least 10 characters) before seeding.\n" +
      "  DEMO_PASSWORD='ChangeMeNow123' npm run seed:demo\n",
  );
  process.exit(1);
}

const HOSPITAL_CODE = "CGH";

const DEPARTMENTS = [
  {
    name: "General Medicine",
    code: "MED",
    consultationFee: 500,
    opdTimings: "09:00–13:00, 17:00–20:00",
  },
  {
    name: "General Surgery",
    code: "SURG",
    consultationFee: 700,
    opdTimings: "10:00–14:00",
  },
  {
    name: "Paediatrics",
    code: "PAED",
    consultationFee: 500,
    opdTimings: "09:00–13:00",
  },
  {
    name: "Obstetrics & Gynaecology",
    code: "OBG",
    consultationFee: 600,
    opdTimings: "10:00–15:00",
  },
  {
    name: "Orthopaedics",
    code: "ORTHO",
    consultationFee: 700,
    opdTimings: "11:00–15:00",
  },
  {
    name: "Emergency",
    code: "EMER",
    consultationFee: 300,
    opdTimings: "24 hours",
  },
  { name: "Laboratory", code: "LAB", isClinical: false },
  { name: "Pharmacy", code: "PHAR", isClinical: false },
  { name: "Billing", code: "BILL", isClinical: false },
  { name: "Stores", code: "STOR", isClinical: false },
];

const WARDS = [
  {
    name: "Medical Ward A",
    code: "MWA",
    type: "general",
    gender: "mixed",
    dept: "MED",
    dailyCharge: 1500,
    rooms: 4,
    bedsPerRoom: 4,
  },
  {
    name: "Surgical Ward",
    code: "SWA",
    type: "general",
    gender: "mixed",
    dept: "SURG",
    dailyCharge: 1800,
    rooms: 3,
    bedsPerRoom: 4,
  },
  {
    name: "Intensive Care Unit",
    code: "ICU",
    type: "icu",
    gender: "mixed",
    dept: "MED",
    dailyCharge: 8000,
    rooms: 2,
    bedsPerRoom: 4,
    ventilator: true,
    oxygen: true,
    monitor: true,
  },
  {
    name: "Maternity Ward",
    code: "MAT",
    type: "maternity",
    gender: "female",
    dept: "OBG",
    dailyCharge: 2200,
    rooms: 2,
    bedsPerRoom: 4,
  },
  {
    name: "Paediatric Ward",
    code: "PED",
    type: "paediatric",
    gender: "mixed",
    dept: "PAED",
    dailyCharge: 1600,
    rooms: 2,
    bedsPerRoom: 4,
  },
  {
    name: "Private Rooms",
    code: "PVT",
    type: "private",
    gender: "mixed",
    dept: "MED",
    dailyCharge: 4500,
    rooms: 6,
    bedsPerRoom: 1,
  },
];

const STAFF = [
  {
    employeeId: "ADM001",
    firstName: "Asha",
    lastName: "Menon",
    role: ROLES.ADMIN,
    designation: "Hospital Administrator",
    dept: null,
  },
  {
    employeeId: "DOC001",
    firstName: "Rajesh",
    lastName: "Iyer",
    role: ROLES.DOCTOR,
    designation: "Senior Consultant",
    dept: "MED",
    specialization: "Internal Medicine",
    registrationNumber: "KMC-48210",
    icuAuthorized: true,
  },
  {
    employeeId: "DOC002",
    firstName: "Priya",
    lastName: "Nair",
    role: ROLES.DOCTOR,
    designation: "Consultant",
    dept: "PAED",
    specialization: "Paediatrics",
    registrationNumber: "KMC-51884",
  },
  {
    employeeId: "DOC003",
    firstName: "Vikram",
    lastName: "Shetty",
    role: ROLES.DOCTOR,
    designation: "Consultant Surgeon",
    dept: "SURG",
    specialization: "General Surgery",
    registrationNumber: "KMC-44907",
  },
  {
    employeeId: "NUR001",
    firstName: "Meera",
    lastName: "Pillai",
    role: ROLES.NURSE,
    designation: "Staff Nurse",
    dept: "MED",
    icuAuthorized: true,
  },
  {
    employeeId: "NUR002",
    firstName: "Fatima",
    lastName: "Sheikh",
    role: ROLES.NURSE,
    designation: "Senior Staff Nurse",
    dept: "SURG",
  },
  {
    employeeId: "REC001",
    firstName: "Deepak",
    lastName: "Rao",
    role: ROLES.RECEPTIONIST,
    designation: "Front Desk Executive",
    dept: null,
  },
  {
    employeeId: "LAB001",
    firstName: "Sunita",
    lastName: "Kulkarni",
    role: ROLES.LAB,
    designation: "Lab Technician",
    dept: "LAB",
  },
  {
    employeeId: "PHA001",
    firstName: "Imran",
    lastName: "Qureshi",
    role: ROLES.PHARMACY,
    designation: "Pharmacist",
    dept: "PHAR",
  },
  {
    employeeId: "BIL001",
    firstName: "Lakshmi",
    lastName: "Venkat",
    role: ROLES.BILLING,
    designation: "Billing Executive",
    dept: "BILL",
  },
  {
    employeeId: "INV001",
    firstName: "Suresh",
    lastName: "Patil",
    role: ROLES.INVENTORY,
    designation: "Store Keeper",
    dept: "STOR",
  },
];

async function main() {
  await connectDb();
  console.log("Connected.\n");

  let hospital = await HospitalModel.findOne({ code: HOSPITAL_CODE });

  if (hospital && FORCE) {
    console.log("--force: clearing existing demo data…");
    const hospitalId = hospital._id;
    await Promise.all([
      BedModel.deleteMany({ hospitalId }),
      RoomModel.deleteMany({ hospitalId }),
      WardModel.deleteMany({ hospitalId }),
      DepartmentModel.deleteMany({ hospitalId }),
      UserModel.deleteMany({ hospitalId }),
      SessionModel.deleteMany({ hospitalId }),
      AuditLogModel.deleteMany({ hospitalId }),
      CounterModel.deleteMany({ hospitalId }),
    ]);
  }

  if (!hospital) {
    hospital = await HospitalModel.create({
      name: "City General Hospital",
      code: HOSPITAL_CODE,
      registrationNumber: "REG/2019/00842",
      address: {
        line1: "14 Residency Road",
        city: "Bengaluru",
        state: "Karnataka",
        pincode: "560025",
        country: "India",
      },
      phone: "08041234567",
      email: "contact@citygeneral.example",
      approvalStatus: "approved",
      approvedAt: new Date(),
      isActive: true,
    });
    console.log(`Hospital: ${hospital.name} (${hospital.code})`);
  } else {
    console.log(`Hospital exists: ${hospital.name} (${hospital.code})`);
  }

  const hospitalId = hospital._id;

  // ---- Departments ---------------------------------------------------------
  const deptByCode = new Map();
  for (const d of DEPARTMENTS) {
    const dept = await DepartmentModel.findOneAndUpdate(
      { hospitalId, code: d.code },
      {
        hospitalId,
        name: d.name,
        code: d.code,
        isClinical: d.isClinical !== false,
        consultationFee: d.consultationFee || 0,
        opdTimings: d.opdTimings || "",
        isActive: true,
        isDeleted: false,
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    deptByCode.set(d.code, dept);
  }
  console.log(`Departments: ${deptByCode.size}`);

  // ---- Wards, rooms, beds --------------------------------------------------
  let bedCount = 0;
  for (const w of WARDS) {
    const ward = await WardModel.findOneAndUpdate(
      { hospitalId, code: w.code },
      {
        hospitalId,
        name: w.name,
        code: w.code,
        type: w.type,
        gender: w.gender,
        departmentId: deptByCode.get(w.dept)?._id || null,
        dailyCharge: w.dailyCharge,
        isActive: true,
        isDeleted: false,
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );

    for (let r = 1; r <= w.rooms; r += 1) {
      const number = `${w.code}-${String(r).padStart(2, "0")}`;
      const room = await RoomModel.findOneAndUpdate(
        { hospitalId, wardId: ward._id, number },
        {
          hospitalId,
          wardId: ward._id,
          number,
          type:
            w.type === "icu"
              ? "icu"
              : w.type === "private"
                ? "private"
                : "general",
          dailyCharge: w.dailyCharge,
          isActive: true,
          isDeleted: false,
        },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      );

      for (let b = 1; b <= w.bedsPerRoom; b += 1) {
        const bedNumber = `${number}-${b}`;
        await BedModel.findOneAndUpdate(
          { hospitalId, roomId: room._id, number: bedNumber },
          {
            hospitalId,
            wardId: ward._id,
            roomId: room._id,
            number: bedNumber,
            // Occupancy only ever results from an admission, so never seed it.
            status: "available",
            dailyCharge: w.dailyCharge,
            hasOxygen: Boolean(w.oxygen),
            hasVentilator: Boolean(w.ventilator),
            hasMonitor: Boolean(w.monitor),
            isActive: true,
            isDeleted: false,
          },
          { upsert: true, new: true, setDefaultsOnInsert: true },
        );
        bedCount += 1;
      }
    }
  }
  console.log(`Wards: ${WARDS.length}, beds: ${bedCount}`);

  // ---- Staff ---------------------------------------------------------------
  const passwordHash = await hashPassword(PASSWORD);
  for (const s of STAFF) {
    await UserModel.findOneAndUpdate(
      { hospitalId, employeeId: s.employeeId },
      {
        hospitalId,
        employeeId: s.employeeId,
        firstName: s.firstName,
        lastName: s.lastName,
        email: `${s.employeeId.toLowerCase()}@citygeneral.example`,
        passwordHash,
        role: s.role,
        designation: s.designation,
        departmentId: s.dept ? deptByCode.get(s.dept)?._id || null : null,
        permissions: defaultPermissionsFor(s.role),
        specialization: s.specialization || "",
        registrationNumber: s.registrationNumber || "",
        icuAuthorized: Boolean(s.icuAuthorized),
        isActive: true,
        // Demo accounts skip the forced password change; UI-created accounts do not.
        mustChangePassword: false,
        isDeleted: false,
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
  }

  console.log(`Staff: ${STAFF.length}\n`);
  console.log(
    "Sign in with any of these and the password you set in DEMO_PASSWORD:\n",
  );
  for (const s of STAFF) {
    console.log(
      `  ${s.role.padEnd(13)} ${`${s.employeeId.toLowerCase()}@citygeneral.example`.padEnd(34)} ${s.firstName} ${s.lastName}`,
    );
  }
  console.log("");

  await disconnectDb();
}

main().catch(async (err) => {
  console.error("\nSeed failed:", err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
