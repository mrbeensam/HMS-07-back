import mongoose from "mongoose";

/**
 * Atomic sequence generator, scoped per hospital.
 *
 * Patient IDs, admission numbers, invoice numbers and lab accession numbers all
 * need to be gapless-ish, unique and human-quotable. A findOneAndUpdate with
 * $inc is the only way to get that without a transaction.
 */
const CounterSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },
    key: { type: String, required: true },
    seq: { type: Number, default: 0 },
  },
  { timestamps: true },
);

CounterSchema.index({ hospitalId: 1, key: 1 }, { unique: true });

const CounterModel = mongoose.model("Counter", CounterSchema);

/**
 * Next value for `key` in this hospital.
 *
 * Runs inside the caller's session when one is given, so an admission number
 * allocated in a transaction that later aborts is rolled back with it.
 *
 * The retry is not defensive padding. An upsert against a unique index is not
 * atomic with respect to the insert it may perform: when two callers race on a
 * key that does not exist yet — two reception desks registering the first
 * patient of the day, which is exactly when this happens — both miss the
 * document, both attempt the insert, and one loses with E11000. The row exists
 * by then, so the retry finds it and takes the ordinary $inc path.
 *
 * Retrying is safe because the operation is a pure increment: the loser has
 * written nothing, and nothing has been handed out.
 */
export async function nextSequence(hospitalId, key, session = null) {
  const opts = { new: true, upsert: true, setDefaultsOnInsert: true };
  if (session) opts.session = session;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const doc = await CounterModel.findOneAndUpdate(
        { hospitalId, key },
        { $inc: { seq: 1 } },
        opts,
      );
      return doc.seq;
    } catch (err) {
      const isDuplicate = err?.code === 11000;
      // Inside a transaction the session is poisoned by the write conflict and
      // must be retried by the caller as a whole — silently re-running here
      // would operate on an aborted session.
      if (!isDuplicate || session || attempt === 2) throw err;
    }
  }
  // Unreachable: the loop either returns or throws.
  throw new Error(`nextSequence: exhausted retries for ${key}`);
}

/**
 * A padded, prefixed identifier — `OPD-000123`, `IPD-000045`.
 * Width 6 gives a million per key per hospital before it grows a digit, and it
 * grows gracefully rather than wrapping.
 */
export async function nextFormattedId(hospitalId, key, prefix, session = null) {
  const seq = await nextSequence(hospitalId, key, session);
  return `${prefix}-${String(seq).padStart(6, "0")}`;
}

export { CounterModel };
