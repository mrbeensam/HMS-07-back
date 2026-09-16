import test from "node:test";
import assert from "node:assert/strict";
import { parseAllowlist, isOriginAllowed } from "./corsPolicy.js";

const allowlist = parseAllowlist(
  " https://hms.example.com, https://staging.hms.example.com ,",
);

test("the allowlist is parsed from a comma-separated env value", () => {
  assert.deepEqual(allowlist, [
    "https://hms.example.com",
    "https://staging.hms.example.com",
  ]);
});

test("production allows only listed origins", () => {
  assert.equal(
    isOriginAllowed("https://hms.example.com", { allowlist, isProd: true }),
    true,
  );
  assert.equal(
    isOriginAllowed("https://evil.example", { allowlist, isProd: true }),
    false,
  );
  // A lookalike prefix is not a match.
  assert.equal(
    isOriginAllowed("https://hms.example.com.evil.example", {
      allowlist,
      isProd: true,
    }),
    false,
  );
});

test("production with no allowlist refuses every browser origin rather than opening up", () => {
  assert.equal(
    isOriginAllowed("https://hms.example.com", { allowlist: [], isProd: true }),
    false,
  );
});

test("requests without an Origin header are not a CORS question", () => {
  assert.equal(
    isOriginAllowed(undefined, { allowlist: [], isProd: true }),
    true,
  );
});

test("development with no allowlist is open, so a local web build just works", () => {
  assert.equal(
    isOriginAllowed("http://localhost:8082", { allowlist: [], isProd: false }),
    true,
  );
});
