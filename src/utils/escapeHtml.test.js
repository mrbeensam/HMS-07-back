import test from "node:test";
import assert from "node:assert/strict";
import { escapeHtml, singleLine } from "./escapeHtml.js";

test("every character that can open a tag or close an attribute is escaped", () => {
  assert.equal(
    escapeHtml(`<a href="x" onclick='y'>&</a>`),
    "&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;",
  );
});

test("already-escaped text is escaped again rather than trusted", () => {
  assert.equal(escapeHtml("&lt;"), "&amp;lt;");
});

test("missing values render as nothing, numbers as themselves", () => {
  assert.equal(escapeHtml(undefined), "");
  assert.equal(escapeHtml(null), "");
  assert.equal(escapeHtml(15), "15");
});

test("a subject cannot be split into extra headers", () => {
  assert.equal(
    singleLine("City General\r\nBcc: someone@evil.example"),
    "City General Bcc: someone@evil.example",
  );
});
