/** Shared repository helpers: tenant scoping, paging, soft delete. */

/** Escapes a user-typed search term before it reaches a RegExp. */

export function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Throws on a missing hospitalId; an unscoped query would silently read every tenant's data. */
export function requireHospital(hospitalId, where) {
  if (!hospitalId) {
    throw new Error(
      `${where}: hospitalId is required — refusing to run an unscoped tenant query`,
    );
  }
  return hospitalId;
}

/**
 * Paged query. Pass `lean: true` for read-only lists. `countLimit` caps the costly total count
 * (`totalCapped` flags it). `collation` must match the index the query should use.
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

  let count = model.countDocuments(
    query,
    countLimit ? { limit: countLimit } : {},
  );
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

/** Soft-delete fields for every tenant model; clinical history is never hard-deleted. */
export const softDeleteFields = {
  isDeleted: { type: Boolean, default: false, index: true },
  deletedAt: { type: Date, default: null },
};

/** Merged into every tenant-scoped filter. */
export function activeScope(hospitalId, extra = {}) {
  return { hospitalId, isDeleted: false, ...extra };
}
