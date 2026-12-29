import assert from "node:assert/strict";
import test from "node:test";
import { parseRemoteArgs } from "./verify-remote-plugin.mjs";

test("parseRemoteArgs accepts valid HTTPS origin and mode flags", () => {
  const parsed = parseRemoteArgs(["--events", "https://daggler.example"]);
  assert.equal(parsed.origin.href, "https://daggler.example/");
  assert.equal(parsed.events, true);
  assert.equal(parsed.anonymous, false);

  const anon = parseRemoteArgs(["--anonymous", "https://daggler.example"]);
  assert.equal(anon.anonymous, true);
  assert.equal(anon.events, false);
});

test("parseRemoteArgs rejects HTTP, credentials, paths, queries, and conflicting flags", () => {
  assert.throws(() => parseRemoteArgs(["http://daggler.example"]));
  assert.throws(() => parseRemoteArgs(["https://user:pass@daggler.example"]));
  assert.throws(() => parseRemoteArgs(["https://daggler.example/mcp"]));
  assert.throws(() => parseRemoteArgs(["https://daggler.example?a=1"]));
  assert.throws(() => parseRemoteArgs(["https://daggler.example#frag"]));
  assert.throws(() =>
    parseRemoteArgs(["--anonymous", "--events", "https://daggler.example"]),
  );
  assert.throws(() => parseRemoteArgs([]));
});
