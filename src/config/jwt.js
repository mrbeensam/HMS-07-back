/**
 * The one algorithm any token of ours is signed with, pinned on every verify.
 *
 * `jsonwebtoken` infers the algorithm from the token header unless told
 * otherwise. Pinning it means a header saying `none`, or naming an asymmetric
 * algorithm in the hope the shared secret is treated as a public key, is refused
 * before the signature is even considered — whatever a future library upgrade
 * decides its defaults are.
 */
export const JWT_ALGORITHM = "HS256";

/**
 * What a token is FOR, carried as the `use` claim and required on verify.
 *
 * Separate secrets already keep the kinds apart; the claim is the second lock,
 * so a deployment that set two secrets to the same value still cannot present a
 * refresh token as a bearer, or a platform-admin token on a tenant route.
 */
export const TOKEN_USE = Object.freeze({
  ACCESS: "access",
  REFRESH: "refresh",
  PLATFORM_ADMIN: "platform-admin",
});
