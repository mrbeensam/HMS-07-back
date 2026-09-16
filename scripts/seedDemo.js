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
import { RosterModel } from "../src/modules/roster/roster.model.js";
import { MedicineModel } from "../src/modules/medicine/medicine.model.js";
import { ServiceTariffModel } from "../src/modules/billing/billing.model.js";
import { toPaise } from "../src/modules/billing/money.js";
import { ROLES, defaultPermissionsFor } from "../src/config/roles.js";
import { withIcuAccess } from "../src/modules/user/user.service.js";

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

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const MON_TO_SAT = [1, 2, 3, 4, 5, 6];

// Starter clinic hours, so the demo has bookable slots before anyone opens Doctor schedules.
const ROSTERS = [
  { employeeId: "DOC001", days: EVERY_DAY, start: "09:00", end: "13:00" },
  { employeeId: "DOC001", days: EVERY_DAY, start: "14:00", end: "21:00" },
  { employeeId: "DOC002", days: MON_TO_SAT, start: "09:00", end: "13:00" },
  { employeeId: "DOC002", days: MON_TO_SAT, start: "17:00", end: "20:00" },
  { employeeId: "DOC003", days: MON_TO_SAT, start: "10:00", end: "16:00" },
];
// In the past, so today's clinic is already open when the seed runs.
const ROSTER_FROM = new Date("2026-01-01T00:00:00Z");

// A starter formulary, picked so the prescribing safety checks can be exercised:
// penicillin and cephalosporin cross-reactivity, NSAIDs, sulfonamides, and two paracetamol brands.
const MEDICINES = [
  {
    name: "Amoxil",
    genericName: "Amoxicillin",
    ingredients: ["amoxicillin"],
    form: "capsule",
    strength: "500 mg",
    schedule: "H",
    drugClass: "Penicillin antibiotic",
    defaultDose: "1 capsule",
    defaultFrequency: "1-1-1",
    defaultDurationDays: 5,
  },
  {
    name: "Augmentin 625 Duo",
    genericName: "Amoxicillin + clavulanic acid",
    ingredients: ["amoxicillin", "clavulanic acid"],
    strength: "625 mg",
    schedule: "H",
    drugClass: "Penicillin antibiotic",
    defaultDose: "1 tablet",
    defaultFrequency: "1-0-1",
    defaultDurationDays: 5,
  },
  {
    name: "Taxim-O",
    genericName: "Cefixime",
    ingredients: ["cefixime"],
    strength: "200 mg",
    schedule: "H",
    drugClass: "Cephalosporin antibiotic",
    defaultDose: "1 tablet",
    defaultFrequency: "1-0-1",
    defaultDurationDays: 5,
  },
  {
    name: "Azithral",
    genericName: "Azithromycin",
    ingredients: ["azithromycin"],
    strength: "500 mg",
    schedule: "H",
    drugClass: "Macrolide antibiotic",
    defaultDose: "1 tablet",
    defaultFrequency: "1-0-0",
    defaultDurationDays: 3,
  },
  {
    name: "Septran DS",
    genericName: "Sulfamethoxazole + trimethoprim",
    ingredients: ["sulfamethoxazole", "trimethoprim"],
    strength: "800/160 mg",
    schedule: "H",
    drugClass: "Sulfonamide antibiotic",
    defaultDose: "1 tablet",
    defaultFrequency: "1-0-1",
    defaultDurationDays: 5,
  },
  {
    name: "Crocin 650",
    genericName: "Paracetamol",
    ingredients: ["paracetamol"],
    strength: "650 mg",
    drugClass: "Analgesic",
    defaultDose: "1 tablet",
    defaultFrequency: "1-1-1",
    defaultDurationDays: 3,
  },
  {
    name: "Dolo 650",
    genericName: "Paracetamol",
    ingredients: ["paracetamol"],
    strength: "650 mg",
    drugClass: "Analgesic",
    defaultDose: "1 tablet",
    defaultFrequency: "SOS",
    defaultDurationDays: 3,
  },
  {
    name: "Brufen",
    genericName: "Ibuprofen",
    ingredients: ["ibuprofen"],
    strength: "400 mg",
    drugClass: "NSAID",
    defaultDose: "1 tablet",
    defaultFrequency: "1-0-1",
    defaultDurationDays: 3,
    cautionNote:
      "Take after food. Avoid in kidney disease and active peptic ulcer.",
  },
  {
    name: "Ecosprin",
    genericName: "Aspirin",
    ingredients: ["aspirin"],
    strength: "75 mg",
    drugClass: "Antiplatelet",
    defaultDose: "1 tablet",
    defaultFrequency: "0-0-1",
    defaultDurationDays: 30,
  },
  {
    name: "Pan 40",
    genericName: "Pantoprazole",
    ingredients: ["pantoprazole"],
    strength: "40 mg",
    drugClass: "Proton pump inhibitor",
    defaultDose: "1 tablet",
    defaultFrequency: "1-0-0",
    defaultDurationDays: 7,
  },
  {
    name: "Glycomet",
    genericName: "Metformin",
    ingredients: ["metformin"],
    strength: "500 mg",
    drugClass: "Antidiabetic",
    defaultDose: "1 tablet",
    defaultFrequency: "1-0-1",
    defaultDurationDays: 30,
  },
  {
    name: "Amlong",
    genericName: "Amlodipine",
    ingredients: ["amlodipine"],
    strength: "5 mg",
    drugClass: "Antihypertensive",
    defaultDose: "1 tablet",
    defaultFrequency: "1-0-0",
    defaultDurationDays: 30,
  },
  {
    name: "Cetzine",
    genericName: "Cetirizine",
    ingredients: ["cetirizine"],
    strength: "10 mg",
    drugClass: "Antihistamine",
    defaultDose: "1 tablet",
    defaultFrequency: "0-0-1",
    defaultDurationDays: 5,
  },
  {
    name: "Tramazac",
    genericName: "Tramadol",
    ingredients: ["tramadol"],
    form: "capsule",
    strength: "50 mg",
    schedule: "H1",
    drugClass: "Opioid analgesic",
    defaultDose: "1 capsule",
    defaultFrequency: "SOS",
    defaultDurationDays: 3,
  },
  {
    name: "Ondem",
    genericName: "Ondansetron",
    ingredients: ["ondansetron"],
    form: "injection",
    route: "iv",
    strength: "4 mg/2 mL",
    schedule: "H",
    drugClass: "Antiemetic",
    defaultDose: "4 mg",
    defaultFrequency: "SOS",
    defaultDurationDays: 1,
  },
  {
    name: "Normal Saline",
    genericName: "Sodium chloride 0.9%",
    ingredients: ["sodium chloride"],
    form: "infusion",
    route: "iv",
    strength: "500 mL",
    drugClass: "IV fluid",
    defaultDose: "500 mL",
    defaultFrequency: "1-0-1",
    defaultDurationDays: 1,
  },
  {
    name: "Asthalin",
    genericName: "Salbutamol",
    ingredients: ["salbutamol"],
    form: "inhaler",
    route: "inhaled",
    strength: "100 mcg/puff",
    drugClass: "Bronchodilator",
    defaultDose: "2 puffs",
    defaultFrequency: "SOS",
    defaultDurationDays: 30,
  },
];

// Starter procedure prices; bills add procedures only from the tariff.
const TARIFF = [
  {
    code: "REG",
    name: "Registration fee",
    category: "registration",
    price: 100,
  },
  {
    code: "DRESS-S",
    name: "Dressing (small wound)",
    category: "procedure",
    price: 200,
  },
  {
    code: "SUTURE",
    name: "Suturing (up to 5 stitches)",
    category: "procedure",
    price: 800,
  },
  {
    code: "INJ",
    name: "Injection administration",
    category: "service",
    price: 100,
  },
  { code: "CANN", name: "IV cannulation", category: "procedure", price: 150 },
  { code: "NEB", name: "Nebulisation", category: "service", price: 250 },
  { code: "ECG", name: "ECG (12-lead)", category: "service", price: 300 },
  {
    code: "POP",
    name: "Plaster of Paris cast",
    category: "procedure",
    price: 1200,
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
      RosterModel.deleteMany({ hospitalId }),
      MedicineModel.deleteMany({ hospitalId }),
      ServiceTariffModel.deleteMany({ hospitalId }),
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
        permissions: withIcuAccess(
          defaultPermissionsFor(s.role),
          s.role,
          Boolean(s.icuAuthorized),
        ),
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

  console.log(`Staff: ${STAFF.length}`);

  // ---- Doctor rosters ------------------------------------------------------
  let rosterRows = 0;
  for (const r of ROSTERS) {
    const doctor = await UserModel.findOne({
      hospitalId,
      employeeId: r.employeeId,
    }).select("_id departmentId");
    for (const dayOfWeek of r.days) {
      await RosterModel.findOneAndUpdate(
        {
          hospitalId,
          doctorId: doctor._id,
          dayOfWeek,
          startTime: r.start,
          isDeleted: false,
        },
        {
          hospitalId,
          doctorId: doctor._id,
          departmentId: doctor.departmentId,
          dayOfWeek,
          startTime: r.start,
          endTime: r.end,
          slotMinutes: 15,
          slotCapacity: 1,
          effectiveFrom: ROSTER_FROM,
          isActive: true,
        },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      );
      rosterRows += 1;
    }
  }
  console.log(`Roster sessions: ${rosterRows}`);

  // ---- Formulary -----------------------------------------------------------
  for (const m of MEDICINES) {
    const doc = { form: "tablet", route: "oral", schedule: "", ...m };
    await MedicineModel.findOneAndUpdate(
      {
        hospitalId,
        name: doc.name,
        strength: doc.strength,
        form: doc.form,
        isDeleted: false,
      },
      { ...doc, hospitalId, isActive: true },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
  }
  console.log(`Formulary medicines: ${MEDICINES.length}`);

  // ---- Service tariff ------------------------------------------------------
  for (const t of TARIFF) {
    await ServiceTariffModel.findOneAndUpdate(
      { hospitalId, code: t.code },
      {
        hospitalId,
        code: t.code,
        name: t.name,
        category: t.category,
        pricePaise: toPaise(t.price),
        taxRate: 0,
        isActive: true,
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
  }
  console.log(`Tariff services: ${TARIFF.length}\n`);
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
