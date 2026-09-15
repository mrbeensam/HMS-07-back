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
 *
 * `countLimit` stops counting there. The page itself is an index range and
 * costs the same on page one of a year's audit trail as of a day's, but an
 * exact total walks every matching key — over a million of them for an
 * unfiltered trail, most of a second, on every page turn. Past the cap the
 * total says "at least this many" (`totalCapped`) and the page count stops
 * there; filtering narrows it back to an exact figure.
 *
 * `collation` must match the index the query is meant to use — see the
 * patient name search.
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
  countLimit = null,
  collation = null,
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
  if (collation) q = q.collation(collation);

  let count = model.countDocuments(query, countLimit ? { limit: countLimit } : {});
  if (collation) count = count.collation(collation);

  const [items, total] = await Promise.all([q.exec(), count.exec()]);
  const totalCapped = Boolean(countLimit) && total >= countLimit;

  return {
    items,
    total,
    totalCapped,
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
