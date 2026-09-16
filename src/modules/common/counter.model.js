import mongoose from "mongoose";

/** Atomic per-hospital sequences for human-readable ids (patients, admissions, invoices, samples). */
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
 * Next value for `key`, in the caller's session if given. Retries E11000: two upserts racing
 * on a new key both try to insert, and the loser can safely $inc the row that now exists.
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
      // In a transaction the session is aborted; the caller must retry the whole transaction.
      if (!isDuplicate || session || attempt === 2) throw err;
    }
  }
  // Unreachable: the loop either returns or throws.
  throw new Error(`nextSequence: exhausted retries for ${key}`);
}

/** Prefixed, zero-padded id, e.g. `OPD-000123`. Grows past six digits rather than wrapping. */
export async function nextFormattedId(hospitalId, key, prefix, session = null) {
  const seq = await nextSequence(hospitalId, key, session);
  return `${prefix}-${String(seq).padStart(6, "0")}`;
}

export { CounterModel };
