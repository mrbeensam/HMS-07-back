/**
 * Shared repository plumbing.
 *
 * The single most important function here is `requireHospital`. Every
 * tenant-scoped query must carry a hospitalId, and the failure mode of
 * forgetting one is silent: `find({ isDeleted: false })` returns every patient
 * in every hospital on the cluster rather than throwing. So it throws instead.
 */

/** Escapes a user-typed search term before it reaches a RegExp. */
export function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Refuses to run an unscoped tenant query.
 *
 * Loud on purpose. A missing hospitalId is not a "no results" situation — it is
 * a cross-tenant data leak that would look like a working feature.
 */
export function requireHospital(hospitalId, where) {
  if (!hospitalId) {
    throw new Error(
      `${where}: hospitalId is required — refusing to run an unscoped tenant query`,
    );
  }
  return hospitalId;
}

/**
 * One paged query, one shape back.
 *
 * `lean` defaults to false because callers usually pass the documents on to a
 * service that may save them. Read-only list endpoints should pass `lean: true`.
 */
export async function runPagedQuery({
  model,
  query,
  page = 1,
  limit = 20,
  sortBy = "createdAt",
  sortDir = "desc",
  select,
  populate,
  lean = false,
}) {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 20));
  const skip = (safePage - 1) * safeLimit;

  let q = model
    .find(query)
    .sort({ [sortBy]: sortDir === "asc" ? 1 : -1 })
    .skip(skip)
    .limit(safeLimit);

  if (select) q = q.select(select);
  if (populate) q = q.populate(populate);
  if (lean) q = q.lean();

  const [items, total] = await Promise.all([q.exec(), model.countDocuments(query)]);

  return {
    items,
    total,
    page: safePage,
    limit: safeLimit,
    totalPages: Math.max(1, Math.ceil(total / safeLimit)),
  };
}

/**
 * The soft-delete triple every tenant model carries.
 *
 * Nothing clinical is ever hard-deleted — the spec is explicit that clinical
 * history is append-only and that users are deactivated rather than removed so
 * their history stays attributable.
 */
export const softDeleteFields = {
  isDeleted: { type: Boolean, default: false, index: true },
  deletedAt: { type: Date, default: null },
};

/** Merged into every tenant-scoped filter. */
export function activeScope(hospitalId, extra = {}) {
  return { hospitalId, isDeleted: false, ...extra };
}
