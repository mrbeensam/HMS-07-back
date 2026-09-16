import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startHarness } from "./harness.js";

/**
 * US-47 "data loss risk is minimised" — backup and restore: a backup restores
 * into a separate database with every type intact, and a damaged file, a wrong
 * key or a database that already holds a hospital is refused.
 */
let h;
let tmp;
let file;
let source;
let writeBackup;
let verifyBackup;
let restoreBackup;
const PASS = "correct horse battery staple, ward 7";

/** Documents per collection, skipping empty ones that Mongoose creates when building indexes. */
const countsOf = async (db) => {
  const out = {};
  for (const { name } of await db.listCollections().toArray()) {
    if (name.startsWith("system.")) continue;
    const n = await db.collection(name).countDocuments();
    if (n > 0) out[name] = n;
  }
  return out;
};

before(async () => {
  h = await startHarness();
  ({ writeBackup } = await import("../../src/modules/backup/backup.export.js"));
  ({ verifyBackup, restoreBackup } =
    await import("../../src/modules/backup/backup.restore.js"));
  const { HospitalModel } =
    await import("../../src/modules/hospital/hospital.model.js");
  const { SessionModel } =
    await import("../../src/modules/auth/session.model.js");
  const { Decimal128, ObjectId } = h.mongoose.mongo;

  source = h.mongoose.connection.db;
  const hospital = await HospitalModel.create({
    name: "City General Hospital",
    code: "CGH",
    approvalStatus: "approved",
    isActive: true,
  });
  await SessionModel.create({
    hospitalId: hospital._id,
    userId: new ObjectId(),
    tokenId: "live-refresh-token",
    deviceId: "ward-tablet-01",
    expiresAt: new Date(Date.now() + 86400000),
  });
  // crosses the restore's 1,000-document batch, with the types a careless JSON
  // round trip would flatten.
  await source.collection("vitalsigns").insertMany(
    Array.from({ length: 2500 }, (_, i) => ({
      hospitalId: hospital._id,
      takenAt: new Date(Date.UTC(2026, 8, 1, 0, i)),
      temperature: Decimal128.fromString(`37.${i % 10}`),
      note: i % 2 ? "Settled" : "Café au lait — ₹ unicode survives",
    })),
  );

  tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), "hms-backup-test-"));
  file = path.join(tmp, "hms-backup-test.hmsbak");
});

after(async () => {
  await fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => {});
  await h?.stop();
});

test("a backup restores every collection into an empty database with every type intact, and leaves sessions out", async () => {
  const { collections } = await writeBackup({
    db: source,
    filePath: file,
    passphrase: PASS,
  });
  assert.equal(
    collections.some((c) => c.name === "sessions"),
    false,
    "live refresh tokens are never written",
  );

  const plain = await fs.promises.readFile(file);
  assert.equal(
    plain.includes(Buffer.from("City General Hospital")),
    false,
    "the file is not readable without the key",
  );
  assert.equal(plain.includes(Buffer.from("Settled")), false);

  const manifest = await verifyBackup(file, PASS);
  assert.deepEqual(manifest.collections, collections);

  const target = h.mongoose.connection.client.db("hms_restore_one");
  const restored = await restoreBackup({
    db: target,
    filePath: file,
    passphrase: PASS,
  });
  assert.equal(
    restored.collections.find((c) => c.name === "vitalsigns").inserted,
    2500,
  );

  const expected = await countsOf(source);
  delete expected.sessions;
  assert.deepEqual(await countsOf(target), expected);

  const original = await source
    .collection("vitalsigns")
    .find()
    .sort({ _id: 1 })
    .limit(3)
    .toArray();
  const copy = await target
    .collection("vitalsigns")
    .find()
    .sort({ _id: 1 })
    .limit(3)
    .toArray();
  assert.deepEqual(copy, original);
  assert.equal(copy[1].temperature._bsontype, "Decimal128");
  assert.ok(copy[1].takenAt instanceof Date);
});

test("the wrong key, one changed byte, or a truncated file restores nothing at all", async () => {
  const target = h.mongoose.connection.client.db("hms_restore_refused");

  await assert.rejects(
    restoreBackup({
      db: target,
      filePath: file,
      passphrase: "not the passphrase at all",
    }),
    /could not be decrypted/,
  );

  const tampered = path.join(tmp, "tampered.hmsbak");
  const bytes = await fs.promises.readFile(file);
  bytes[Math.floor(bytes.length / 2)] ^= 0x01;
  await fs.promises.writeFile(tampered, bytes);
  await assert.rejects(
    restoreBackup({ db: target, filePath: tampered, passphrase: PASS }),
    /could not be decrypted/,
  );

  const truncated = path.join(tmp, "truncated.hmsbak");
  await fs.promises.writeFile(
    truncated,
    (await fs.promises.readFile(file)).subarray(0, 4000),
  );
  await assert.rejects(
    restoreBackup({ db: target, filePath: truncated, passphrase: PASS }),
  );

  await assert.rejects(
    verifyBackup(
      path.join(tmp, "..", path.basename(tmp), "tampered.hmsbak"),
      PASS,
    ),
    /could not be decrypted/,
  );
  assert.deepEqual(
    await countsOf(target),
    {},
    "nothing was written before the file was checked",
  );
});

test("a database that already holds data is refused, and a forced restore never overwrites what is there", async () => {
  const target = h.mongoose.connection.client.db("hms_restore_one");
  await assert.rejects(
    restoreBackup({ db: target, filePath: file, passphrase: PASS }),
    /not empty/,
  );

  await target
    .collection("vitalsigns")
    .updateOne({}, { $set: { note: "Changed after the backup" } });
  const forced = await restoreBackup({
    db: target,
    filePath: file,
    passphrase: PASS,
    force: true,
  });
  const vitals = forced.collections.find((c) => c.name === "vitalsigns");
  assert.equal(vitals.inserted, 0);
  assert.equal(vitals.duplicates, 2500);
  assert.equal(
    await target
      .collection("vitalsigns")
      .countDocuments({ note: "Changed after the backup" }),
    1,
  );
});

test("a short passphrase is refused, and the nightly job refuses to run without one", async () => {
  await assert.rejects(
    writeBackup({
      db: source,
      filePath: path.join(tmp, "short.hmsbak"),
      passphrase: "short",
    }),
    /at least 16/,
  );
  const { runBackup } =
    await import("../../src/modules/backup/backup.service.js");
  await assert.rejects(runBackup(), /BACKUP_ENCRYPTION_KEY is not set/);
});

test("something that is not a backup is named as such", async () => {
  const junk = path.join(tmp, "junk.hmsbak");
  await fs.promises.writeFile(junk, Buffer.alloc(200, 7));
  await assert.rejects(verifyBackup(junk, PASS), /Not an HMS backup/);
});
