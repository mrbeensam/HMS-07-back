/** "https://a.example, https://b.example" → ["https://a.example", "https://b.example"] */
export function parseAllowlist(value) {
  return String(value || "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
}

/** Whether a browser at `origin` may call the API. Shared by HTTP and Socket.IO. */
export function isOriginAllowed(origin, { allowlist, isProd }) {
  // no Origin header means same-origin, curl or a native app, not a browser
  if (!origin) return true;
  if (allowlist.includes(origin)) return true;
  // an empty allowlist denies everything in production rather than defaulting open
  return !isProd && allowlist.length === 0;
}
