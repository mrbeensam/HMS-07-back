import test from "node:test";
import assert from "node:assert/strict";
import { Writable } from "node:stream";
import pino from "pino";
import { REDACT_PATHS, REDACT_CENSOR } from "./logRedaction.js";

/** A logger configured exactly as the app's, writing lines into an array. */
function capture() {
  const lines = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(JSON.parse(chunk.toString()));
      cb();
    },
  });
  const log = pino(
    { redact: { paths: [...REDACT_PATHS], censor: REDACT_CENSOR } },
    stream,
  );
  return { log, lines };
}

test("bearer tokens and cookies in a request log line are redacted", () => {
  const { log, lines } = capture();
  log.info({
    req: {
      headers: {
        authorization: "Bearer eyJ.secret",
        cookie: "sid=1",
        host: "api",
      },
    },
  });
  assert.equal(lines[0].req.headers.authorization, REDACT_CENSOR);
  assert.equal(lines[0].req.headers.cookie, REDACT_CENSOR);
  assert.equal(lines[0].req.headers.host, "api");
});

test("passwords, tokens and reset codes are redacted wherever a caller nests them", () => {
  const { log, lines } = capture();
  log.info({
    password: "p1",
    body: { newPassword: "p2", refreshToken: "r", code: "123456" },
    user: { passwordHash: "$2a$", tempPassword: "Tmp-1" },
    env: { MONGODB_URI: "mongodb+srv://user:pass@cluster" },
  });
  const [line] = lines;
  assert.equal(line.password, REDACT_CENSOR);
  assert.equal(line.body.newPassword, REDACT_CENSOR);
  assert.equal(line.body.refreshToken, REDACT_CENSOR);
  assert.equal(line.body.code, REDACT_CENSOR);
  assert.equal(line.user.passwordHash, REDACT_CENSOR);
  assert.equal(line.user.tempPassword, REDACT_CENSOR);
  assert.equal(line.env.MONGODB_URI, REDACT_CENSOR);
});

test("an error code at the top level survives — it is the useful part of the line", () => {
  const { log, lines } = capture();
  log.error({ code: "ECONNREFUSED" }, "db down");
  assert.equal(lines[0].code, "ECONNREFUSED");
});
