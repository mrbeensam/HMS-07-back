import fs from "node:fs";
import { env } from "../../config/env.js";

/**
 * Minimal Google Drive v3 client for backups — plain REST over fetch, as in
 * the reference project, because the official client is a very large
 * dependency for the four calls needed (token refresh, folder, resumable
 * upload, prune).
 *
 * Auth: a refresh token for a dedicated backup account, minted once with
 * scripts/googleDriveAuth.js under the `drive.file` scope, so the app can see
 * only the files it created. The files are encrypted before they get here.
 */

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD_API = "https://www.googleapis.com/upload/drive/v3";

export function isDriveConfigured() {
  return Boolean(env.GOOGLE_DRIVE_CLIENT_ID && env.GOOGLE_DRIVE_CLIENT_SECRET && env.GOOGLE_DRIVE_REFRESH_TOKEN);
}

async function accessToken() {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_DRIVE_CLIENT_ID,
      client_secret: env.GOOGLE_DRIVE_CLIENT_SECRET,
      refresh_token: env.GOOGLE_DRIVE_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) throw new Error(`Google token refresh failed (${res.status}): ${await res.text()}`);
  return (await res.json()).access_token;
}

async function driveFetch(token, url, init = {}) {
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
  if (!res.ok) {
    throw new Error(`Drive API ${init.method || "GET"} ${url.split("?")[0]} failed (${res.status}): ${await res.text()}`);
  }
  return res;
}

async function ensureFolder(token, name) {
  const q = encodeURIComponent(
    `name = '${name.replace(/'/g, "\\'")}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
  );
  const found = await (await driveFetch(token, `${API}/files?q=${q}&fields=files(id,name)`)).json();
  if (found.files?.length) return found.files[0].id;
  const created = await (
    await driveFetch(token, `${API}/files?fields=id`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder" }),
    })
  ).json();
  return created.id;
}

async function uploadFile(token, { filePath, fileName, folderId }) {
  const { size } = await fs.promises.stat(filePath);
  const start = await driveFetch(token, `${UPLOAD_API}/files?uploadType=resumable&fields=id`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Upload-Content-Type": "application/octet-stream",
      "X-Upload-Content-Length": String(size),
    },
    body: JSON.stringify({ name: fileName, parents: [folderId] }),
  });
  const sessionUrl = start.headers.get("location");
  if (!sessionUrl) throw new Error("Drive did not return an upload session");

  const put = await fetch(sessionUrl, {
    method: "PUT",
    headers: { "Content-Type": "application/octet-stream", "Content-Length": String(size) },
    body: fs.createReadStream(filePath),
    duplex: "half",
  });
  if (!put.ok) throw new Error(`Drive upload failed (${put.status}): ${await put.text()}`);
  return (await put.json()).id;
}

async function pruneFolder(token, folderId, retentionDays) {
  const cutoff = new Date(Date.now() - retentionDays * 86400000).toISOString();
  const q = encodeURIComponent(`'${folderId}' in parents and createdTime < '${cutoff}' and trashed = false`);
  const list = await (await driveFetch(token, `${API}/files?q=${q}&fields=files(id,name)&pageSize=100`)).json();
  const removed = [];
  for (const f of list.files || []) {
    await driveFetch(token, `${API}/files/${f.id}`, { method: "DELETE" });
    removed.push(f.name);
  }
  return removed;
}

export async function uploadBackupToDrive({ filePath, fileName }) {
  const token = await accessToken();
  const folderId = await ensureFolder(token, env.BACKUP_DRIVE_FOLDER);
  const fileId = await uploadFile(token, { filePath, fileName, folderId });
  const pruned = await pruneFolder(token, folderId, env.BACKUP_RETENTION_DAYS);
  return { fileId, folderId, pruned };
}
