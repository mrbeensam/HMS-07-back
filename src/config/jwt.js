/**
 * The only algorithm tokens are signed with, pinned on every verify so a header
 * claiming `none` or an asymmetric algorithm is rejected before the signature.
 */
export const JWT_ALGORITHM = "HS256";

/** What a token is for, carried as the `use` claim and required on verify. */
export const TOKEN_USE = Object.freeze({
  ACCESS: "access",
  REFRESH: "refresh",
  PLATFORM_ADMIN: "platform-admin",
});
