const HTML_ESCAPES = Object.freeze({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
});

/**
 * Escapes a value for HTML text and quoted attribute contexts.
 *
 * Exists for the emails. A staff member's first name and the hospital's name
 * are typed by an administrator, and an email client renders what it is sent:
 * a name of `<a href="https://evil.example">Reset here</a>` would put a working
 * phishing link inside a genuine message from the hospital, next to a genuine
 * reset code. Quotes are escaped as well so a value can never close an
 * attribute it sits in.
 */
export function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

/** A header value on one line — a subject built from a hospital name included. */
export function singleLine(value) {
  return String(value ?? "").replace(/[\r\n]+/g, " ").trim();
}
