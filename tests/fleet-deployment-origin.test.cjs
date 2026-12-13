const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { stripTypeScriptTypes } = require("node:module");

const functions = [
  "document-access", "drive-upload", "driver-login",
  "admin-create-driver", "admin-reset-driver-password",
];
const production = "https://fleet.simplicity2take.com";
const preview = "https://fleet-preview.example.test";

function handlerFor(name, configured) {
  const file = path.join(__dirname, "..", "supabase", "functions", name, "index.ts");
  const source = stripTypeScriptTypes(fs.readFileSync(file, "utf8").replace(/^import .*;\r?\n/gm, ""));
  let handler;
  vm.runInNewContext(source, {
    URL, Request, Response, Headers, console,
    Deno: {
      env: { get(key) { assert.equal(key, "FLEET_ALLOWED_ORIGIN"); return configured; } },
      serve(callback) { handler = callback; },
    },
  });
  assert.equal(typeof handler, "function");
  return handler;
}

async function check(name, configured, origin, expected) {
  const handler = handlerFor(name, configured);
  for (const method of ["OPTIONS", "GET"]) {
    const request = new Request("https://api.example.test/functions/v1/" + name, {
      method, headers: { Origin: origin, "Access-Control-Request-Method": "POST" },
    });
    const response = await handler(request);
    assert.equal(response.status, method === "OPTIONS" ? 200 : 405);
    assert.equal(response.headers.get("access-control-allow-origin"), expected);
    assert.ok(response.headers.get("access-control-allow-headers").includes("authorization"));
    assert.ok(response.headers.get("access-control-allow-methods").includes("POST"));
  }
}

for (const name of functions) {
  test(name + " preserves the existing origin by default", async () => {
    await check(name, undefined, production, production);
    await check(name, undefined, preview, production);
  });
  test(name + " allows only its configured HTTPS origin, without reflecting requests", async () => {
    await check(name, preview, preview, preview);
    await check(name, preview, production, preview);
    await check(name, preview, "https://unrelated.example.test", preview);
  });
  test(name + " omits the allow-origin header for unsafe or malformed settings", async () => {
    for (const invalid of ["", "*", "null", "http://fleet-preview.example.test",
      preview + "/", preview + "/path", preview + "?x=1", preview + "#x",
      "https://user@fleet-preview.example.test", preview + ", " + production,
      "https://*.example.test", " " + preview, "https://%66leet-preview.example.test"]) {
      await check(name, invalid, preview, null);
    }
  });
}
