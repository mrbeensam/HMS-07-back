import test from "node:test";
import assert from "node:assert/strict";

import { parseScanCode } from "./scanCode.js";

test("a bare identifier is read as typed, whatever it identifies", () => {
  assert.deepEqual(parseScanCode("CGH-P000001"), {
    ok: true,
    kind: "bare",
    id: "CGH-P000001",
  });
  assert.deepEqual(parseScanCode("SMP-000123"), {
    ok: true,
    kind: "bare",
    id: "SMP-000123",
  });
});

test("the versioned payload says what was scanned", () => {
  assert.deepEqual(parseScanCode("HMS1|P|CGH-P000001"), {
    ok: true,
    kind: "patient",
    id: "CGH-P000001",
  });
  assert.deepEqual(parseScanCode("HMS1|S|SMP-000123"), {
    ok: true,
    kind: "specimen",
    id: "SMP-000123",
  });
});

/** What a USB scanner actually sends: a trailing Enter, sometimes caps-lock. */
test("scanner noise is stripped, and case does not matter", () => {
  assert.deepEqual(parseScanCode("  cgh-p000001\r\n"), {
    ok: true,
    kind: "bare",
    id: "CGH-P000001",
  });
  assert.deepEqual(parseScanCode("hms1|p|cgh-p000001\t"), {
    ok: true,
    kind: "patient",
    id: "CGH-P000001",
  });
  assert.deepEqual(parseScanCode("HMS1|S|SMP-000123"), {
    ok: true,
    kind: "specimen",
    id: "SMP-000123",
  });
});

test("a later payload version is refused, not half-understood", () => {
  assert.deepEqual(parseScanCode("HMS2|P|CGH-P000001"), {
    ok: false,
    reason: "version",
  });
});

test("anything else is malformed rather than searched for", () => {
  for (const bad of [
    "HMS1|X|CGH-P000001",
    "HMS1|P",
    "HMS1|P|CGH-P000001|extra",
    "HMS1|P|<script>",
    "https://example.com/p/1",
    "DROP TABLE patients",
    "A",
    "x".repeat(60),
  ]) {
    assert.equal(parseScanCode(bad).ok, false, bad);
  }
  assert.deepEqual(parseScanCode("   "), { ok: false, reason: "empty" });
  assert.deepEqual(parseScanCode(undefined), { ok: false, reason: "empty" });
});
