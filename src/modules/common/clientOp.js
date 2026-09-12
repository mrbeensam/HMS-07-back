/**
 * Idempotency for writes replayed from a device that was offline.
 *
 * A nurse charts vitals during a power cut; the tablet queues it; the network
 * returns and the op is pushed. If that push times out on the wire and the
 * tablet retries, the ward must not end up with the same observation twice —
 * duplicated vitals are not a cosmetic problem, they distort a trend and an
 * early-warning score computed from it.
 */

export const clientOpIndex = [
  { hospitalId: 1, clientOpId: 1 },
  {
    unique: true,
    // Partial, not sparse. A sparse compound index still includes documents
    // where only hospitalId is set, which would make every null clientOpId in
    // a hospital collide with every other.
    partialFilterExpression: { clientOpId: { $type: "string" } },
  },
];

export function isDuplicateClientOp(err) {
  return (
    err?.code === 11000 &&
    Object.prototype.hasOwnProperty.call(err?.keyPattern || {}, "clientOpId")
  );
}

/** The field itself, spread into a schema that accepts queued writes. */
export const clientOpField = {
  clientOpId: { type: String, default: null },
};
