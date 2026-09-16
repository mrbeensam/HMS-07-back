/**
 * Parses scanned codes: bare 1D ids (`CGH-P000001`) or versioned 2D payloads (`HMS1|P|CGH-P000001`).
 * Unknown payload versions are refused rather than guessed.
 */

export const SCAN_PAYLOAD_VERSION = "HMS1";

/** Loose on shape (hospital codes vary), strict on alphabet so URLs or stray text are refused. */
const IDENTIFIER = /^[A-Z0-9][A-Z0-9-]{1,39}$/;

// Scanners may insert CR, tab or group separators, even mid-read; never part of an id.
const CONTROL_CHARACTERS = /\p{Cc}/gu;

/**
 * @returns {{ ok: true, kind: "patient"|"specimen"|"bare", id: string }
 *         | { ok: false, reason: "empty"|"version"|"format" }}
 */
export function parseScanCode(raw) {
  // Upper-cased: caps-lock inverts scanner case, and all issued ids are upper case.
  const code = String(raw ?? "")
    .replace(CONTROL_CHARACTERS, "")
    .trim()
    .toUpperCase();

  if (!code) return { ok: false, reason: "empty" };

  if (code.includes("|")) {
    const parts = code.split("|");
    if (parts[0] !== SCAN_PAYLOAD_VERSION) {
      return {
        ok: false,
        reason: /^HMS\d+$/.test(parts[0]) ? "version" : "format",
      };
    }
    if (parts.length !== 3) return { ok: false, reason: "format" };
    const [, kind, id] = parts;
    if (!IDENTIFIER.test(id)) return { ok: false, reason: "format" };
    if (kind === "P") return { ok: true, kind: "patient", id };
    if (kind === "S") return { ok: true, kind: "specimen", id };
    return { ok: false, reason: "format" };
  }

  if (!IDENTIFIER.test(code)) return { ok: false, reason: "format" };
  return { ok: true, kind: "bare", id: code };
}

export const SCAN_REFUSAL_MESSAGES = Object.freeze({
  empty: "Nothing was scanned.",
  version:
    "This label was printed by a different version of the system and cannot be read here.",
  format: "That is not a wristband or specimen code from this system.",
});
