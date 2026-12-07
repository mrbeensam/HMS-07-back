import nodemailer from "nodemailer";
import { env } from "../config/env.js";
import { logger } from "../config/logger.js";
import { escapeHtml, singleLine } from "./escapeHtml.js";

let transporter = null;

function getTransporter() {
  if (transporter) return transporter;
  if (!env.SMTP_HOST || !env.SMTP_USER) return null;
  transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
  });
  return transporter;
}

/** Sends, or logs when SMTP is not configured (a warning in production). */
async function send({ to, subject, text, html }) {
  const tx = getTransporter();
  if (!tx) {
    logger[env.isProd ? "warn" : "info"](
      { to, subject, body: env.isProd ? "[suppressed]" : text },
      env.isProd
        ? "SMTP is not configured — email NOT sent"
        : "SMTP not configured — email logged instead of sent",
    );
    return { delivered: false };
  }
  try {
    await tx.sendMail({
      from: env.EMAIL_FROM,
      to,
      subject: singleLine(subject),
      text,
      html,
    });
    return { delivered: true };
  } catch (err) {
    // Never throws into the caller. A failed notification must not fail the
    // clinical or administrative action that triggered it.
    logger.error({ err, to, subject }, "Email delivery failed");
    return { delivered: false };
  }
}

// Every value in an HTML body goes through escapeHtml: admin-typed names could otherwise
// inject links beside a real reset code. Plain-text bodies need none.
const wrap = (title, body) => `
<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;
            max-width:520px;margin:0 auto;padding:24px;color:#0B1220">
  <h2 style="margin:0 0 16px;font-size:20px;color:#104E82">${escapeHtml(title)}</h2>
  ${body}
  <p style="margin-top:28px;padding-top:16px;border-top:1px solid #DCE1E7;
            font-size:12px;color:#5B6779">
    This is an automated message from your hospital management system.
    Please do not reply.
  </p>
</div>`;

export async function sendPasswordResetEmail({
  to,
  name,
  code,
  expiresInMinutes,
}) {
  const subject = "Your password reset code";
  const text =
    `Hello ${name},\n\n` +
    `Your password reset code is ${code}.\n` +
    `It expires in ${expiresInMinutes} minutes.\n\n` +
    `If you did not request this, tell your administrator — someone may be ` +
    `trying to reach your account.`;

  return send({
    to,
    subject,
    text,
    html: wrap(
      "Password reset code",
      `<p>Hello ${escapeHtml(name)},</p>
       <p>Your reset code is:</p>
       <p style="font-size:30px;font-weight:600;letter-spacing:5px;
                 font-variant-numeric:tabular-nums;color:#104E82;
                 background:#EFF6FD;padding:14px 18px;border-radius:8px;
                 display:inline-block">${escapeHtml(code)}</p>
       <p style="color:#5B6779">Expires in ${escapeHtml(expiresInMinutes)} minutes.</p>
       <p style="color:#8A5304">If you did not request this, tell your
          administrator — someone may be trying to reach your account.</p>`,
    ),
  });
}

export async function sendWelcomeEmail({
  to,
  name,
  hospitalName,
  employeeId,
  tempPassword,
}) {
  const subject = `Your ${singleLine(hospitalName)} account`;
  const text =
    `Hello ${name},\n\n` +
    `An account has been created for you at ${hospitalName}.\n\n` +
    `Employee ID: ${employeeId}\n` +
    `Email: ${to}\n` +
    `Temporary password: ${tempPassword}\n\n` +
    `You will be asked to set your own password the first time you sign in.\n\n` +
    `Everything you do is recorded against this account. Do not share it, and ` +
    `do not sign in on behalf of a colleague.`;

  return send({
    to,
    subject,
    text,
    html: wrap(
      `Your ${hospitalName} account`,
      `<p>Hello ${escapeHtml(name)},</p>
       <p>An account has been created for you.</p>
       <table style="border-collapse:collapse;margin:14px 0">
         <tr><td style="padding:5px 14px 5px 0;color:#5B6779">Employee ID</td>
             <td style="font-weight:600">${escapeHtml(employeeId)}</td></tr>
         <tr><td style="padding:5px 14px 5px 0;color:#5B6779">Email</td>
             <td style="font-weight:600">${escapeHtml(to)}</td></tr>
         <tr><td style="padding:5px 14px 5px 0;color:#5B6779">Temporary password</td>
             <td style="font-weight:600;font-family:monospace">${escapeHtml(tempPassword)}</td></tr>
       </table>
       <p>You will be asked to set your own password the first time you sign in.</p>
       <p style="color:#8A5304">Everything you do is recorded against this
          account. Do not share it, and do not sign in on behalf of a
          colleague.</p>`,
    ),
  });
}

export async function sendCredentialResetEmail({ to, name, tempPassword }) {
  const subject = "Your password has been reset by an administrator";
  const text =
    `Hello ${name},\n\n` +
    `An administrator has reset your password.\n\n` +
    `Temporary password: ${tempPassword}\n\n` +
    `You will be asked to set a new one when you sign in.`;

  return send({
    to,
    subject,
    text,
    html: wrap(
      "Password reset by an administrator",
      `<p>Hello ${escapeHtml(name)},</p>
       <p>Your temporary password is:</p>
       <p style="font-family:monospace;font-size:17px;font-weight:600;
                 background:#EFF6FD;padding:10px 14px;border-radius:8px;
                 display:inline-block">${escapeHtml(tempPassword)}</p>
       <p>You will be asked to set a new one when you sign in.</p>`,
    ),
  });
}

export async function sendRegistrationCodeEmail({
  to,
  code,
  expiresInMinutes,
}) {
  const subject = "Your hospital registration code";
  const text =
    `Your verification code is ${code}.\n` +
    `It expires in ${expiresInMinutes} minutes.\n\n` +
    `Someone is registering a hospital with this email address as its ` +
    `administrator. If that was not you, ignore this email.`;

  return send({
    to,
    subject,
    text,
    html: wrap(
      "Verify your email",
      `<p>Your verification code is:</p>
       <p style="font-size:30px;font-weight:600;letter-spacing:5px;
                 font-variant-numeric:tabular-nums;color:#104E82;
                 background:#EFF6FD;padding:14px 18px;border-radius:8px;
                 display:inline-block">${escapeHtml(code)}</p>
       <p style="color:#5B6779">Expires in ${escapeHtml(expiresInMinutes)} minutes.</p>
       <p style="color:#8A5304">Someone is registering a hospital with this
          email address as its administrator. If that was not you, ignore
          this email.</p>`,
    ),
  });
}

export async function sendRegistrationReceivedEmail({
  to,
  name,
  hospitalName,
  hospitalCode,
  approved = false,
}) {
  const subject = approved
    ? `${singleLine(hospitalName)} is ready`
    : `${singleLine(hospitalName)} registration received`;
  const next = approved
    ? "You can sign in now with this email address and the password you chose, then add your departments, wards and staff."
    : "It will be reviewed shortly. You can sign in with this email address and the password you chose once it is approved.";
  const text =
    `Hello ${name},\n\n` +
    `${hospitalName} (code ${hospitalCode}) has been registered.\n\n` +
    next;

  return send({
    to,
    subject,
    text,
    html: wrap(
      approved ? "Your hospital is ready" : "Registration received",
      `<p>Hello ${escapeHtml(name)},</p>
       <p><strong>${escapeHtml(hospitalName)}</strong>
          (code ${escapeHtml(hospitalCode)}) has been registered.</p>
       <p>${escapeHtml(next)}</p>`,
    ),
  });
}

/** Tells the platform owner a hospital is waiting for approval. */
export async function sendNewHospitalNotice({
  to,
  hospitalName,
  hospitalCode,
  city,
  state,
  adminName,
  adminEmail,
  approved = false,
}) {
  const headline = approved
    ? "New hospital registered"
    : "New hospital awaiting approval";
  const footer = approved
    ? "It was approved automatically and its trial has started."
    : "Its staff cannot sign in until it is approved.";
  const subject = `${headline}: ${singleLine(hospitalName)}`;
  const text =
    `${hospitalName} (${hospitalCode}), ${city}, ${state}\n` +
    `Administrator: ${adminName} <${adminEmail}>\n\n` +
    footer;

  return send({
    to,
    subject,
    text,
    html: wrap(
      headline,
      `<table style="border-collapse:collapse;margin:14px 0">
         <tr><td style="padding:5px 14px 5px 0;color:#5B6779">Hospital</td>
             <td style="font-weight:600">${escapeHtml(hospitalName)} (${escapeHtml(hospitalCode)})</td></tr>
         <tr><td style="padding:5px 14px 5px 0;color:#5B6779">Location</td>
             <td>${escapeHtml(city)}, ${escapeHtml(state)}</td></tr>
         <tr><td style="padding:5px 14px 5px 0;color:#5B6779">Administrator</td>
             <td>${escapeHtml(adminName)} &lt;${escapeHtml(adminEmail)}&gt;</td></tr>
       </table>
       <p>${escapeHtml(footer)}</p>`,
    ),
  });
}

export { send };
