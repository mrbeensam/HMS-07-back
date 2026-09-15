import test from "node:test";
import assert from "node:assert/strict";
import { passwordWeakness } from "./passwordPolicy.js";

test("the passwords at the top of every stuffing list are refused, whatever the case", () => {
  assert.ok(passwordWeakness("Password@123"));
  assert.ok(passwordWeakness("1234567890"));
  assert.ok(passwordWeakness("HOSPITAL@123"));
});

test("a long run of one or two characters is refused", () => {
  assert.ok(passwordWeakness("aaaaaaaaaaaa"));
  assert.ok(passwordWeakness("1212121212"));
});

test("an ordinary passphrase is accepted", () => {
  assert.equal(passwordWeakness("AdminPassword123"), null);
  assert.equal(passwordWeakness("correct horse battery"), null);
});
