/** "https://a.example, https://b.example" → ["https://a.example", "https://b.example"] */
export function parseAllowlist(value) {
  return String(value || "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
}

/**
 * Whether a browser at `origin` may call the API. Shared by HTTP and Socket.IO
 * so the realtime channel cannot quietly be more permissive than the API.
 */
export function isOriginAllowed(origin, { allowlist, isProd }) {
  // No Origin header: same-origin, curl, or a native app. Always allowed —
  // CORS is a browser control and these are not browsers.
  if (!origin) return true;
  if (allowlist.includes(origin)) return true;
  // An empty allowlist in production denies everything rather than defaulting
  // open. Misconfiguration should fail loudly, not silently expose the API to
  // any origin.
  return !isProd && allowlist.length === 0;
}
