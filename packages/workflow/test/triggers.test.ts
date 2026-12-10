import assert from "node:assert/strict";
import { test } from "node:test";
import { sandboxPublicationTriggers } from "../src/index.ts";

const branch = "daggler/publish/draft-1";

test("sandbox publication allows manual dispatch and literal push filters away from the new branch", () => {
  const manual = sandboxPublicationTriggers("on: workflow_dispatch", branch);
  assert(manual);
  for (const source of [
    "on: [workflow_dispatch]",
    '"on": {workflow_dispatch: null}',
  ]) {
    assert.deepEqual(sandboxPublicationTriggers(source, branch), manual);
  }
  assert(
    sandboxPublicationTriggers(
      "on:\n  push:\n    branches: [main, reserve/test]\n  workflow_dispatch:\n    inputs: {}",
      branch,
    ),
  );
});

test("sandbox publication rejects uncertain or matching triggers", () => {
  for (const source of [
    "on: push",
    "on: [push]",
    "on: [workflow_dispatch, create]",
    "on: {push: null}",
    "on: {push: {tags: [release]}}",
    "on: {push: {branches-ignore: [main]}}",
    'on: {push: {branches: ["!main"]}}',
    'on: {push: {branches: ["**"]}}',
    `on: {push: {branches: [${branch}]}}`,
    "on: workflow_dispatch\non: push",
    "triggers: &triggers {push: null}\non: *triggers",
    "%YAML 1.1\n---\non: workflow_dispatch",
    '"<<": {on: push}\non: workflow_dispatch',
  ]) {
    assert.equal(sandboxPublicationTriggers(source, branch), undefined, source);
  }
});
