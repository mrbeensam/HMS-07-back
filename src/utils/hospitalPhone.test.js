import test from "node:test";
import assert from "node:assert/strict";
import {
  isValidHospitalPhone,
  hospitalPhoneSchema,
} from "./validationPrimitives.js";

test("Indian hospital numbers are accepted in the forms already in use", () => {
  for (const v of [
    "9845012345",
    "+91 9845012345",
    "+91-9845012345",
    "+919845012345",
  ]) {
    assert.equal(isValidHospitalPhone(v), true, v);
  }
});

test("an Indian number with the wrong length is refused, even with +91", () => {
  for (const v of ["+91 984501234", "+91 98450123456", "984501234"]) {
    assert.equal(isValidHospitalPhone(v), false, v);
  }
});

test("other countries' numbers are accepted with their country code", () => {
  for (const v of [
    "+44 2071234567",
    "+1 4155550123",
    "+971 43123456",
    "+977 14412345",
  ]) {
    assert.equal(isValidHospitalPhone(v), true, v);
  }
});

test("letters, missing digits and operator objects are refused", () => {
  for (const v of ["", "+44", "+44 12", "call us", "+44 2071 ABC"]) {
    assert.equal(isValidHospitalPhone(v), false, v);
  }
  assert.equal(hospitalPhoneSchema.safeParse({ $gt: "" }).success, false);
});
