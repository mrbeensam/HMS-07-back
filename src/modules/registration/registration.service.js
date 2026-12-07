import crypto from "node:crypto";
import mongoose from "mongoose";

import { env } from "../../config/env.js";
import { txSupported } from "../../config/db.js";
import { logger } from "../../config/logger.js";
import { ROLES, defaultPermissionsFor } from "../../config/roles.js";
import { AppError } from "../../utils/AppError.js";
import {
  sendRegistrationCodeEmail,
  sendRegistrationReceivedEmail,
  sendNewHospitalNotice,
} from "../../utils/emailService.js";
import { HospitalModel } from "../hospital/hospital.model.js";
import { UserModel, hashPassword } from "../user/user.model.js";
import { withIcuAccess } from "../user/user.service.js";
import { EmailVerificationModel } from "./emailVerification.model.js";

const PURPOSE = "hospital-registration";
const CODE_TTL_MINUTES = 15;
const CODE_MAX_ATTEMPTS = 5;
const FIRST_ADMIN_EMPLOYEE_ID = "ADM001";

/** HMAC keyed by a server secret: a plain hash of a 6-digit code is reversed in milliseconds. */
export function hashRegistrationCode(email, code) {
  return crypto
    .createHmac("sha256", env.JWT_REFRESH_SECRET)
    .update(`${PURPOSE}:${String(email).toLowerCase()}:${String(code)}`)
    .digest("hex");
}

function sameHash(a, b) {
  const left = Buffer.from(String(a || ""), "utf8");
  const right = Buffer.from(String(b || ""), "utf8");
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

const codeInvalid = () =>
  new AppError("That code is not valid or has expired", 400, {
    code: "VERIFICATION_CODE_INVALID",
  });

/** "City General Hospital" -> "CGH". Falls back to the first letters of a one-word name. */
export function suggestHospitalCode(name) {
  const words = String(name)
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  let code = words
    .map((w) => w[0])
    .join("")
    .slice(0, 4);
  if (code.length < 2) code = (words[0] || "HOSP").slice(0, 4);
  return code.length < 2 ? "HOSP" : code;
}

async function codeTaken(code) {
  return Boolean(await HospitalModel.exists({ code, isDeleted: false }));
}

/** The first free code from the name: CGH, then CGH2, CGH3... */
async function freeHospitalCode(name) {
  const base = suggestHospitalCode(name);
  if (!(await codeTaken(base))) return base;
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${base.slice(0, 6 - String(n).length)}${n}`;
    if (!(await codeTaken(candidate))) return candidate;
  }
  throw new AppError("Could not choose a hospital code. Enter one.", 409, {
    code: "HOSPITAL_CODE_TAKEN",
  });
}

class RegistrationService {
  /** Email a 6-digit code. Requesting again replaces the previous code. */
  async sendCode({ email }) {
    const address = String(email).toLowerCase().trim();
    const code = String(crypto.randomInt(100000, 1000000));

    await EmailVerificationModel.findOneAndUpdate(
      { email: address, purpose: PURPOSE },
      {
        email: address,
        purpose: PURPOSE,
        codeHash: hashRegistrationCode(address, code),
        attempts: 0,
        consumedAt: null,
        expiresAt: new Date(Date.now() + CODE_TTL_MINUTES * 60_000),
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );

    sendRegistrationCodeEmail({
      to: address,
      code,
      expiresInMinutes: CODE_TTL_MINUTES,
    }).catch((err) =>
      logger.error({ err }, "Registration code email could not be queued"),
    );

    return {
      message: `We sent a 6-digit code to ${address}. It expires in ${CODE_TTL_MINUTES} minutes.`,
      expiresInMinutes: CODE_TTL_MINUTES,
    };
  }

  /**
   * Check the code and hold it, so a second submission with the same code
   * cannot create a second hospital. Returns the held record.
   */
  async #claimCode(email, code) {
    const record = await EmailVerificationModel.findOne({
      email,
      purpose: PURPOSE,
      expiresAt: { $gt: new Date() },
    }).select("+codeHash");
    if (!record || record.consumedAt) throw codeInvalid();

    if (record.attempts >= CODE_MAX_ATTEMPTS) {
      await EmailVerificationModel.deleteOne({ _id: record._id });
      throw new AppError("Too many incorrect codes. Request a new one.", 429, {
        code: "VERIFICATION_ATTEMPTS_EXCEEDED",
      });
    }

    if (!sameHash(hashRegistrationCode(email, code), record.codeHash)) {
      await EmailVerificationModel.updateOne(
        { _id: record._id },
        { $inc: { attempts: 1 } },
      );
      throw codeInvalid();
    }

    const held = await EmailVerificationModel.findOneAndUpdate(
      { _id: record._id, consumedAt: null },
      { consumedAt: new Date() },
      { new: true },
    );
    if (!held) throw codeInvalid();
    return held;
  }

  /**
   * Create a hospital awaiting approval, with its first administrator. Nobody
   * can sign in to it until the platform approves it.
   */
  async register({ code, hospital, admin }) {
    const adminEmail = admin.email.toLowerCase();
    const held = await this.#claimCode(adminEmail, code);

    try {
      const owned = (
        await UserModel.find({
          email: adminEmail,
          role: ROLES.ADMIN,
          isDeleted: false,
        })
          .select("hospitalId")
          .populate("hospitalId", "approvalStatus isDeleted createdAt")
      )
        .map((u) => u.hospitalId)
        .filter((h) => h && !h.isDeleted);
      if (owned.some((h) => h.approvalStatus === "pending")) {
        throw new AppError(
          "A hospital registered with this email is already awaiting approval",
          409,
          { code: "REGISTRATION_PENDING" },
        );
      }
      // With approval automatic, this is what stops one address minting hospitals in a loop.
      const dayAgo = Date.now() - 24 * 60 * 60_000;
      if (owned.some((h) => h.createdAt && h.createdAt.getTime() > dayAgo)) {
        throw new AppError(
          "This email registered a hospital in the last 24 hours. Try again tomorrow.",
          409,
          { code: "REGISTRATION_TOO_SOON" },
        );
      }

      let hospitalCode = hospital.code;
      if (hospitalCode) {
        if (await codeTaken(hospitalCode)) {
          throw new AppError(
            `The code ${hospitalCode} is already in use. Choose another.`,
            409,
            { code: "HOSPITAL_CODE_TAKEN" },
          );
        }
      } else {
        hospitalCode = await freeHospitalCode(hospital.name);
      }

      const passwordHash = await hashPassword(admin.password);
      const now = new Date();
      const approval = env.AUTO_APPROVE_HOSPITALS
        ? { approvalStatus: "approved", approvedAt: now }
        : { approvalStatus: "pending" };
      const created = await this.#create({
        hospital: {
          name: hospital.name,
          code: hospitalCode,
          registrationNumber: hospital.registrationNumber || "",
          phone: hospital.phone,
          email: hospital.email || adminEmail,
          address: {
            line1: hospital.address.line1 || "",
            line2: hospital.address.line2 || "",
            city: hospital.address.city,
            state: hospital.address.state,
            pincode: hospital.address.pincode || "",
            country: hospital.address.country || "India",
          },
          ...approval,
          subscription: {
            planCode: "trial",
            status: "trial",
            trialEndsAt: new Date(now.getTime() + env.TRIAL_DAYS * 86_400_000),
          },
          isActive: true,
        },
        admin: {
          employeeId: FIRST_ADMIN_EMPLOYEE_ID,
          firstName: admin.firstName,
          lastName: admin.lastName || "",
          email: adminEmail,
          phone: admin.phone || "",
          passwordHash,
          role: ROLES.ADMIN,
          designation: "Hospital Administrator",
          permissions: withIcuAccess(
            defaultPermissionsFor(ROLES.ADMIN),
            ROLES.ADMIN,
            false,
          ),
          // They chose this password themselves, so there is nothing temporary to replace.
          mustChangePassword: false,
          isActive: true,
        },
      });

      await EmailVerificationModel.deleteOne({ _id: held._id });
      this.#notify(created);
      return created;
    } catch (err) {
      // Give the code back, so fixing the form does not need a fresh email.
      await EmailVerificationModel.updateOne(
        { _id: held._id },
        { consumedAt: null },
      ).catch(() => {});
      if (err?.code === 11000) {
        throw new AppError(
          "That hospital code was taken a moment ago. Try again.",
          409,
          { code: "HOSPITAL_CODE_TAKEN" },
        );
      }
      throw err;
    }
  }

  /** Hospital and administrator together, or neither. */
  async #create({ hospital, admin }) {
    if (txSupported()) {
      const session = await mongoose.startSession();
      try {
        let result;
        await session.withTransaction(async () => {
          const [h] = await HospitalModel.create([hospital], { session });
          const [u] = await UserModel.create(
            [{ ...admin, hospitalId: h._id }],
            {
              session,
            },
          );
          result = { hospital: h, admin: u };
        });
        return result;
      } finally {
        await session.endSession();
      }
    }

    const h = await HospitalModel.create(hospital);
    try {
      const u = await UserModel.create({ ...admin, hospitalId: h._id });
      return { hospital: h, admin: u };
    } catch (err) {
      await HospitalModel.deleteOne({ _id: h._id }).catch(() => {});
      throw err;
    }
  }

  #notify({ hospital, admin }) {
    const adminName = `${admin.firstName} ${admin.lastName || ""}`.trim();
    const approved = hospital.approvalStatus === "approved";
    sendRegistrationReceivedEmail({
      to: admin.email,
      name: admin.firstName,
      hospitalName: hospital.name,
      hospitalCode: hospital.code,
      approved,
    }).catch((err) =>
      logger.error({ err }, "Registration email could not be queued"),
    );
    if (env.PLATFORM_ADMIN_EMAIL) {
      sendNewHospitalNotice({
        to: env.PLATFORM_ADMIN_EMAIL,
        hospitalName: hospital.name,
        hospitalCode: hospital.code,
        city: hospital.address?.city || "",
        state: hospital.address?.state || "",
        adminName,
        adminEmail: admin.email,
        approved,
      }).catch((err) =>
        logger.error({ err }, "New-hospital notice could not be queued"),
      );
    }
  }
}

export const registrationService = new RegistrationService();
