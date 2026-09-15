import multer from "multer";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { env } from "../config/env.js";

/**
 * Allowed types, and the extension each is stored under.
 *
 * The extension comes from this table, never from the uploaded file's name.
 * Kept from `originalname`, a file sent as `image/png` but named `report.html`
 * was stored as `.html` — and served back with the content type its extension
 * implies, as a page running script on the API's origin.
 */
const EXTENSION_FOR = Object.freeze({
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/heic": ".heic",
  "application/pdf": ".pdf",
});

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, path.resolve(env.UPLOAD_DIR)),
  filename: (_req, file, cb) => {
    cb(null, `${Date.now()}-${randomUUID()}${EXTENSION_FOR[file.mimetype] || ""}`);
  },
});

function fileFilter(_req, file, cb) {
  if (!Object.hasOwn(EXTENSION_FOR, file.mimetype)) {
    return cb(new multer.MulterError("LIMIT_UNEXPECTED_FILE", file.fieldname));
  }
  cb(null, true);
}

/** Disk-backed — scanned reports, consent forms, identity documents. */
export const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: env.MAX_FILE_SIZE, files: 5, fields: 20 },
});

/** Memory-backed — anything that gets processed and never needs to hit disk. */
export const uploadMemory = multer({
  storage: multer.memoryStorage(),
  fileFilter,
  limits: { fileSize: env.MAX_FILE_SIZE, files: 5, fields: 20 },
});
