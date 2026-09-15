/**
 * One seeding worker: validates and inserts batches through the models.
 *
 * See the Writer in seedVolume.js for why this runs off the main thread. Each
 * worker has its own connection and its own copy of the models; batches
 * arrive BSON-encoded so ObjectIds and Dates survive the thread boundary.
 */
import { parentPort, workerData } from "node:worker_threads";
import mongoose from "mongoose";

import { pinEnv } from "./perfDb.js";

// Production mode only so the logger skips its pretty-printing transport thread;
// a worker logs nothing.
pinEnv(workerData.uri, { nodeEnv: "production" });
// Indexes are built once, after the data is in — see seedVolume.
mongoose.set("autoIndex", false);

let ready;
let chain = new Promise((resolve) => {
  ready = resolve;
});

// Listening before the first await, so no batch posted during start-up is lost.
parentPort.on("message", (msg) => {
  if (msg.close) {
    chain = chain.finally(async () => {
      await mongoose.disconnect();
      process.exit(0);
    });
    return;
  }
  chain = chain.then(async ({ models }) => {
    try {
      const { docs } = mongoose.mongo.BSON.deserialize(msg.bytes);
      await models.get(msg.model).insertMany(docs, { ordered: true });
      parentPort.postMessage({ id: msg.id, model: msg.model, count: docs.length });
    } catch (err) {
      const details = err?.errors ? Object.values(err.errors).slice(0, 3).map((e) => e.message).join("; ") : "";
      parentPort.postMessage({ id: msg.id, model: msg.model, error: `${err.message}${details ? ` — ${details}` : ""}` });
    }
    return { models };
  });
});

await mongoose.connect(workerData.uri, { serverSelectionTimeoutMS: 10_000, maxPoolSize: 4 });
const { loadDomain } = await import("./seedVolume.js");
const { m } = await loadDomain();
ready({ models: new Map(Object.values(m).map((model) => [model.modelName, model])) });
