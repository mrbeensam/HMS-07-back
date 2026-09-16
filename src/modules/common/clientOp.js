/**
 * Idempotency for writes replayed from an offline device.
 * A retried push must not duplicate vitals, which would distort trends and early-warning scores.
 */

export const clientOpIndex = [
  { hospitalId: 1, clientOpId: 1 },
  {
    unique: true,
    // Partial, not sparse: a sparse compound index still includes docs with only hospitalId,
    // so every null clientOpId in a hospital would collide.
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
