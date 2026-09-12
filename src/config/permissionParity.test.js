import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PERMISSION_VALUES, ROLES } from "./roles.js";

/**
 * The client keeps its own copy of the permission catalogue so it can decide
 * what to draw. Two copies of anything drift, and when these two drift the
 * symptom is a menu item that leads to a 403 — or worse, a permission the
 * server enforces that the UI never offers, so a role silently loses a
 * capability nobody notices for a month.
 *
 * So the build reads the client's file and fails on disagreement. Skipped
 * rather than failed when the app is not checked out beside the API, because
 * the API must stay buildable on its own.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const FRONT = path.resolve(here, "../../../11-9-26-HMS-front/src/shared/permissions.ts");
const available = fs.existsSync(FRONT);

/** Pulls the string literals out of an `export const X = { ... } as const;` block. */
function parseBlock(source, name) {
  const start = source.indexOf(`export const ${name} = {`);
  if (start === -1) return null;
  const open = source.indexOf("{", start);
  let depth = 0;
  let end = -1;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return null;
  const body = source.slice(open + 1, end);
  const values = [];
  const re = /^\s*[A-Z0-9_]+\s*:\s*"([^"]+)"/gm;
  let m;
  while ((m = re.exec(body)) !== null) values.push(m[1]);
  return values;
}

test(
  "the client's permission catalogue matches the server's",
  { skip: !available && "app not checked out beside the API" },
  () => {
    const source = fs.readFileSync(FRONT, "utf8");
    const clientPermissions = parseBlock(source, "PERMISSIONS");
    assert.ok(clientPermissions, "could not parse PERMISSIONS from the client file");

    const server = [...PERMISSION_VALUES].sort();
    const client = [...clientPermissions].sort();

    const missingOnClient = server.filter((p) => !client.includes(p));
    const extraOnClient = client.filter((p) => !server.includes(p));

    assert.deepEqual(
      missingOnClient,
      [],
      `the server enforces permissions the client does not know about: ${missingOnClient.join(", ")}`,
    );
    assert.deepEqual(
      extraOnClient,
      [],
      `the client offers permissions the server does not enforce: ${extraOnClient.join(", ")}`,
    );
  },
);

test(
  "the client's role list matches the server's",
  { skip: !available && "app not checked out beside the API" },
  () => {
    const source = fs.readFileSync(FRONT, "utf8");
    const clientRoles = parseBlock(source, "ROLES");
    assert.ok(clientRoles, "could not parse ROLES from the client file");

    assert.deepEqual(
      [...clientRoles].sort(),
      [...Object.values(ROLES)].sort(),
      "role catalogues disagree",
    );
  },
);

test(
  "every permission the client describes is one the server has",
  { skip: !available && "app not checked out beside the API" },
  () => {
    const source = fs.readFileSync(FRONT, "utf8");
    // PERMISSION_META is keyed by computed member access, so the referenced
    // constant names are what matter here rather than the string values.
    const referenced = [...source.matchAll(/\[PERMISSIONS\.([A-Z0-9_]+)\]/g)].map(
      (m) => m[1],
    );
    const known = new Set(
      parseBlock(source, "PERMISSIONS") ? Object.keys(PERMISSIONSByName()) : [],
    );
    for (const name of referenced) {
      assert.ok(known.has(name), `client describes unknown permission PERMISSIONS.${name}`);
    }
  },
);

/** Server permission constants keyed by their NAME rather than their value. */
function PERMISSIONSByName() {
  // Re-derived rather than imported as an object so this test keeps working if
  // the export shape changes.
  const out = {};
  const source = fs.readFileSync(path.join(here, "roles.js"), "utf8");
  const re = /^\s{2}([A-Z0-9_]+):\s*"([^"]+)"/gm;
  let m;
  while ((m = re.exec(source)) !== null) out[m[1]] = m[2];
  return out;
}
