/**
 * What a scanned code means.
 *
 * Two shapes reach the scan endpoint:
 *
 *   - a bare identifier, `CGH-P000001` or `SMP-000123`. The 1D barcode on a
 *     wristband and a tube carries exactly this, so a generic USB scanner, an
 *     analyser or a phone app reads the same characters a person reads off the
 *     label;
 *   - a versioned payload, `HMS1|P|CGH-P000001` or `HMS1|S|SMP-000123`, carried
 *     by the 2D code. It says what KIND of thing was scanned, so nothing has to
 *     be guessed from the shape of an identifier.
 *
 * The version prefix is there for the day the format changes. A band printed
 * by a later release and scanned by this one is refused as unreadable rather
 * than half-understood — a wristband is the one label in the building where
 * "probably this patient" is not an answer.
 *
 * Pure, so the rules are unit-tested without a database.
 */

export const SCAN_PAYLOAD_VERSION = "HMS1";

/**
 * Identifiers this system issues: hospital code, a hyphen, a prefix and digits.
 * Deliberately loose on the hospital-code half — codes are configured per
 * hospital — and strict on the alphabet, so a URL, a GS1 string or a stray
 * sentence pasted into the box is refused as malformed instead of searched for.
 */
const IDENTIFIER = /^[A-Z0-9][A-Z0-9-]{1,39}$/;

// USB scanners commonly append a carriage return, tab or group separator, and
// some add them in the middle of a 2D read. None is ever part of an identifier.
const CONTROL_CHARACTERS = /\p{Cc}/gu;

/**
 * @returns {{ ok: true, kind: "patient"|"specimen"|"bare", id: string }
 *         | { ok: false, reason: "empty"|"version"|"format" }}
 */
export function parseScanCode(raw) {
  // Upper-cased because a scanner left in caps-lock inverts case, and every
  // identifier this system issues is upper case.
  const code = String(raw ?? "")
    .replace(CONTROL_CHARACTERS, "")
    .trim()
    .toUpperCase();

  if (!code) return { ok: false, reason: "empty" };

  if (code.includes("|")) {
    const parts = code.split("|");
    if (parts[0] !== SCAN_PAYLOAD_VERSION) {
      return { ok: false, reason: /^HMS\d+$/.test(parts[0]) ? "version" : "format" };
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

/** Written for the person holding the scanner, not for a developer. */
export const SCAN_REFUSAL_MESSAGES = Object.freeze({
  empty: "Nothing was scanned.",
  version: "This label was printed by a different version of the system and cannot be read here.",
  format: "That is not a wristband or specimen code from this system.",
});
